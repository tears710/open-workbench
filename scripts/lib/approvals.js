'use strict';
/*
 * Open Workbench · 一次性审批令牌（OW_HOME/approvals.json，0600，仓库外）
 *
 * 用途：给外部 Agent 的写类动作（任务面 scope: task）补上「人工确认」这一步。
 * 操作者在终端签发一枚令牌（绑 kind，可选绑 ref / by），Agent 提交时带上 approval，
 * 校验通过即消费——默认 10 分钟、单次有效、过期或吊销即失效。
 *
 * 只存元数据：kind / ref / by / 时间 / 状态，不放正文与凭据；账本本身就是审批审计。
 */
const path = require('path');
const config = require('./config');

const VERSION = 1;
const MAX_ITEMS = 200;
const DEF_TTL_MS = 10 * 60000;
const MAX_TTL_MS = 30 * 60000;
const ID_RE = /^apr_[a-z0-9]{8,24}$/;

function clip(s, n) {
  const t = String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
  return t.length > n ? t.slice(0, n - 1) + '…' : t;
}

function create(opts) {
  const o = opts || {};
  const home = String(o.home || config.paths().home);
  const nowFn = o.now || Date.now;
  const file = path.join(home, 'approvals.json');

  function read() {
    const d = config.readJson(file);
    if (d && d.version === VERSION && Array.isArray(d.items)) return d;
    return { version: VERSION, items: [] };
  }
  function write(doc) {
    config.secureWrite(file, JSON.stringify(doc, null, 2));
  }
  function expire(doc, now) {
    for (const it of doc.items) {
      if (it.state === 'issued' && Date.parse(it.expiresAt) <= now) it.state = 'expired';
    }
    if (doc.items.length > MAX_ITEMS) doc.items = doc.items.slice(-MAX_ITEMS);
  }
  function newId(now) {
    return 'apr_' + Number(now).toString(36) + Math.random().toString(36).slice(2, 6);
  }

  /* 签发：kind 必填；ref / by 非空时即为该令牌的绑定条件 */
  function issue(input) {
    const i = input || {};
    const kind = clip(i.kind, 60);
    if (!kind) return { ok: false, code: 'bad_kind', note: '缺少任务类型' };
    const ttl = Number(i.ttlMs) > 0 ? Math.min(Number(i.ttlMs), MAX_TTL_MS) : DEF_TTL_MS;
    const now = nowFn();
    const doc = read();
    expire(doc, now);
    const item = {
      id: newId(now), kind: kind,
      ref: i.ref == null || i.ref === '' ? null : clip(i.ref, 200),
      by: i.by == null || i.by === '' ? null : clip(i.by, 60),
      note: i.note == null ? '' : clip(i.note, 120),
      state: 'issued', issuedAt: new Date(now).toISOString(),
      expiresAt: new Date(now + ttl).toISOString(), usedAt: null, usedBy: null
    };
    doc.items.push(item);
    write(doc);
    return { ok: true, approval: item };
  }

  /* 消费：校验 id / 状态 / 过期 / 绑定条件，成功后置 used（不可重放） */
  function consume(input) {
    const i = input || {};
    const id = String(i.id == null ? '' : i.id);
    if (!ID_RE.test(id)) return { ok: false, code: 'bad_id', note: '审批令牌格式不合法' };
    const now = nowFn();
    const doc = read();
    expire(doc, now);
    const it = doc.items.filter(x => x.id === id)[0];
    if (!it) { write(doc); return { ok: false, code: 'not_found', note: '审批令牌不存在' }; }
    if (it.state === 'used') { write(doc); return { ok: false, code: 'used', note: '审批令牌已使用（单次有效）' }; }
    if (it.state === 'revoked') { write(doc); return { ok: false, code: 'revoked', note: '审批令牌已吊销' }; }
    if (it.state === 'expired') { write(doc); return { ok: false, code: 'expired', note: '审批令牌已过期' }; }
    if (it.kind !== clip(i.kind, 60)) { write(doc); return { ok: false, code: 'kind_mismatch', note: '审批令牌绑定的任务类型不符' }; }
    if (it.ref != null && it.ref !== (i.ref == null || i.ref === '' ? null : clip(i.ref, 200))) {
      write(doc); return { ok: false, code: 'ref_mismatch', note: '审批令牌绑定的引用不符' };
    }
    if (it.by != null && it.by !== clip(i.by, 60)) { write(doc); return { ok: false, code: 'by_mismatch', note: '审批令牌绑定的调用方不符' }; }
    it.state = 'used';
    it.usedAt = new Date(now).toISOString();
    it.usedBy = i.usedBy == null ? null : clip(i.usedBy, 60);
    write(doc);
    return { ok: true, approval: it };
  }

  function revoke(id) {
    const s = String(id == null ? '' : id);
    if (!ID_RE.test(s)) return { ok: false, code: 'bad_id', note: '审批令牌格式不合法' };
    const now = nowFn();
    const doc = read();
    expire(doc, now);
    const it = doc.items.filter(x => x.id === s)[0];
    if (!it) { write(doc); return { ok: false, code: 'not_found', note: '审批令牌不存在' }; }
    if (it.state === 'used') { write(doc); return { ok: false, code: 'used', note: '已使用的令牌不能吊销' }; }
    it.state = 'revoked';
    write(doc);
    return { ok: true, approval: it };
  }

  function list(input) {
    const i = input || {};
    const limit = Math.min(Math.max(Number(i.limit) || 20, 1), 100);
    const now = nowFn();
    const doc = read();
    expire(doc, now);
    const state = i.state ? String(i.state) : '';
    const rows = doc.items.filter(x => !state || x.state === state).slice(-limit).reverse();
    return { ok: true, items: rows, count: rows.length };
  }

  return { issue, consume, revoke, list, file };
}

module.exports = { create, ID_RE, DEF_TTL_MS, MAX_TTL_MS };
