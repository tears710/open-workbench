'use strict';
/* Open Workbench · 本体动作层（Palantir Actions 对应物）
 *
 * execute(action, payload, ctx{root, by}) → 校验 → 追加 overlay op（幂等键去重）→ 审计行（jsonl）。
 * 只写操作日志，不直接改图；生效由 build 的 replay 完成（读侧永远可重建、可审计）。
 * 校验两层：动作自身输入（类型/uid 存在性/链接类型已注册）+ schema 约束前置（create/retag 的类型必须已注册）。
 * 入口：CLI `node scripts/lib/ontology/index.js act <action> --payload '<json>'`；P5b 桥路由、P5d MCP 写面复用本模块。
 */
const fs = require('fs');
const path = require('path');
const overlay = require('./overlay');
const SCHEMA = require('../../../assets/models/ontology-schema');

const AUDIT_FILE = path.join('data', 'ontology_audit.jsonl');
const STR = (v, n) => typeof v === 'string' && v.length > 0 && v.length <= (n || 200);

const ACTIONS = {
  'entity.create': {
    check(p, ctx) {
      if (!STR(p.type, 40) || !ctx.schema.objectTypes[p.type]) return 'type 必填且须为已注册对象类型';
      if (!p.props || typeof p.props !== 'object' || !STR((p.props || {}).name, 200)) return 'props.name 必填（≤200 字符）';
      return null;
    }
  },
  'entity.rename': { check: (p) => (p.uid && STR(p.name, 200) ? null : 'uid 与 name 必填') },
  'entity.setProp': {
    check(p, ctx) {
      if (!p.uid || !p.props || typeof p.props !== 'object') return 'uid 与 props 对象必填';
      const bad = Object.keys(p.props).filter(k => !/^[\w-]{1,40}$/.test(k));
      return bad.length ? '属性键不合法：' + bad.join(',') : null;
    }
  },
  'entity.retag': { check: (p, ctx) => (p.uid && ctx.schema.objectTypes[p.type] ? null : 'uid 与已注册 type 必填') },
  'entity.archive': { check: (p) => (p.uid ? null : 'uid 必填') },
  'entity.merge': { check: (p) => (p.uid && p.fromUid && p.uid !== p.fromUid ? null : 'uid 与 fromUid 必填且不可相同') },
  'entity.split': { check: (p) => (p.uid && Array.isArray(p.absorbedKeys) && p.absorbedKeys.length ? null : 'uid 与 absorbedKeys（≥1）必填') },
  'link.assert': {
    check(p, ctx) {
      if (!p.fromUid || !p.toUid || p.fromUid === p.toUid) return 'fromUid/toUid 必填且不可自环';
      if (!STR(p.type, 40) || !ctx.schema.linkTypes[p.type]) return 'type 须为已注册链接类型';
      if (p.basis && !ctx.schema.basis[p.basis]) return 'basis 不合法';
      return null;
    }
  },
  'link.retract': { check: (p) => (p.fromUid && p.toUid && STR(p.type, 40) ? null : 'fromUid/toUid/type 必填') },
  'schema.addType': {
    check(p, ctx) {
      if (!/^[a-z][\w-]{0,31}$/.test(String(p.id || ''))) return 'id 须为小写字母开头的 ≤32 位标识';
      if (SCHEMA.objectTypes[p.id]) return '共享类型不可被个人层覆盖：' + p.id;
      if (!STR((p.type || {}).label, 40)) return 'type.label 必填';
      return null;
    }
  },
  'schema.addLink': {
    check(p, ctx) {
      if (!/^[a-z][\w-]{0,31}$/.test(String(p.id || ''))) return 'id 不合法';
      if (SCHEMA.linkTypes[p.id]) return '共享链接类型不可被个人层覆盖：' + p.id;
      const l = p.link || {};
      if (!ctx.schema.objectTypes[l.from] || !ctx.schema.objectTypes[l.to]) return 'link.from/to 须为已注册对象类型';
      return null;
    }
  },
  'schema.addConstraint': {
    check(p) {
      const r = p.rule || {};
      return STR(r.id, 60) ? null : 'rule.id 必填';
    }
  }
};

function audit(root, line) {
  const fp = path.join(root, AUDIT_FILE);
  fs.mkdirSync(path.dirname(fp), { recursive: true });
  fs.appendFileSync(fp, JSON.stringify(line) + '\n', { encoding: 'utf8', mode: 0o600 });
}

function execute(action, payload, ctx) {
  ctx = ctx || {};
  const root = ctx.root;
  const def = ACTIONS[action];
  if (!def) return { ok: false, code: 'unknown_action', note: '未知动作：' + String(action).slice(0, 60) };
  const p = payload && typeof payload === 'object' ? payload : {};
  const doc = overlay.load(root);
  const schema = SCHEMA.mergePersonal(overlay.personalSchema(doc));
  const cctx = { schema: schema };

  /* 幂等键：同 key 已落账即直接返回既有结果，不重复追加 */
  if (STR(p.key, 120)) {
    const hit = doc.ops.filter(o => o.key === p.key)[0];
    if (hit) return { ok: true, dup: true, at: hit.at, note: '幂等键已落账：' + p.key };
  }
  /* uid 存在性（对引用 uid 的动作） */
  const knownUids = new Set(Object.values(doc.uids));
  for (const k of ['uid', 'fromUid', 'toUid', 'newUid']) {
    if (p[k] && !knownUids.has(p[k]) && !(k === 'uid' && (action === 'entity.create' || action === 'schema.addType')) && !(k === 'newUid'))
      return { ok: false, code: 'unknown_uid', note: 'uid 未在本体登记：' + p[k] };
  }
  const err = def.check(p, cctx);
  if (err) return { ok: false, code: 'invalid_payload', note: err };

  const at = new Date().toISOString();
  const op = Object.assign({ op: action, at: at, by: ctx.by || 'cli' }, p);
  if (action === 'entity.create' && !op.uid) op.uid = overlay.newUid();
  doc.ops.push(op);
  overlay.persist(root, doc);
  audit(root, { at: at, action: action, by: ctx.by || 'cli', key: p.key || null, payload: p, result: 'applied' });
  return { ok: true, at: at, uid: op.uid || p.uid || null, ops: doc.ops.length };
}

function list() { return Object.keys(ACTIONS); }

module.exports = { execute, list, AUDIT_FILE };
