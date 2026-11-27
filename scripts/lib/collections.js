'use strict';
/*
 * Open Workbench · 统一数据集目录 v1（Unified Collections，只读）
 *
 * 把四类本地数据收进同一张清单，供 MCP / 页面 / 后续数据市场共用：
 *   core       datasets.js 的高频数据集（schema 契约、全局变量、产出脚本）
 *   connector  通用 CSV / JSON 连接器产物（data/connectors.json 索引）
 *   im         已注册 IM 适配器的待办快照（data/<id>.json）
 *   plugin     已安装且启用的插件包声明数据集（清单 data[]，经 /plugin-data/ 读取）
 *
 * v1：core 带 schema 指针；plugin 带安装时的签名来源（signed / trusted / keyId）；
 * 顶层 version 固定为 1，调用方可据此判定字段面。
 *
 * 只回目录与元数据（文件 / 行数 / 字节 / mtime），不读行内容、不回显字段明细。
 * 每次调用实时 stat，不做缓存：目录小、开销低，且能立即反映刚导入的数据。
 */
const fs = require('fs');
const path = require('path');
const DATASETS = require('./datasets').DATASETS;
const im = require('./im');
const PLUGINS = require('./plugins');

const KINDS = ['core', 'connector', 'im', 'plugin'];
const MAX_FIELDS = 64;

function statOf(root, rel) {
  try {
    const st = fs.statSync(path.join(root, rel));
    if (!st.isFile()) return { present: false };
    return { present: true, bytes: st.size, mtime: new Date(st.mtimeMs).toISOString() };
  } catch { return { present: false }; }
}

function coreList(root) {
  return DATASETS.map(d => Object.assign({
    kind: 'core', id: d.id, title: d.title, file: d.file, global: d.global,
    group: d.group, page: d.page, producer: d.producer, schema: d.schema || '', description: d.description
  }, statOf(root, d.file)));
}

function readJson(fp) {
  try { return JSON.parse(fs.readFileSync(fp, 'utf8')); } catch { return null; }
}

function connectorList(root) {
  const idx = readJson(path.join(root, 'data', 'connectors.json'));
  const rows = idx && Array.isArray(idx.datasets) ? idx.datasets.slice(0, 50) : [];
  return rows.map(d => {
    const name = String(d.name || '').slice(0, 32);
    const file = /^data\/conn_[a-z0-9_]{1,32}\.json$/.test(String(d.file || '')) ? d.file : 'data/conn_' + name + '.json';
    return Object.assign({
      kind: 'connector', id: 'conn.' + name, title: '连接器 · ' + name, file: file,
      rows: Number(d.count) || 0, fields: Math.min(Array.isArray(d.fields) ? d.fields.length : 0, MAX_FIELDS),
      redacted: Array.isArray(d.redacted) ? d.redacted.length : 0,
      updatedAt: d.updatedAt || null
    }, statOf(root, file));
  });
}

function imList(root) {
  return im.ids().map(id => {
    const p = im.providerOf(id);
    const rel = im.snapshotPath('', id);
    return Object.assign({
      kind: 'im', id: id, title: (p && p.label ? p.label : id) + '待办快照', file: rel
    }, statOf(root, rel));
  });
}

/* 插件只暴露清单 data[] 声明过的文件；未安装/停用的包不进目录 */
function pluginList(home) {
  if (!home) return [];
  let packs = [];
  try { packs = PLUGINS.activePacks({ home: home }); } catch { return []; }
  const out = [];
  for (const it of packs) {
    const m = it.manifest;
    for (const d of (Array.isArray(m.data) ? m.data : []).slice(0, 20)) {
      const name = String(d.name || '').slice(0, 32);
      if (!name) continue;
      out.push(Object.assign({
        kind: 'plugin', id: 'plugin.' + m.id + '.' + name, title: (m.name || m.id) + ' · ' + name,
        file: '/plugin-data/' + m.id + '/' + name, pack: m.id, version: it.meta.version,
        publisher: m.publisher || '',
        signed: it.meta.signed === true, trusted: it.meta.trusted === true, keyId: it.meta.keyId || '',
        updatedAt: it.meta.installedAt || null
      }, statOf(it.dir, d.file)));
    }
  }
  return out;
}

/* 入参校验：kind 枚举、present 只保留已就位项；未知 kind 直接报错而不是静默忽略 */
function list(input) {
  const i = input || {};
  const root = i.root ? String(i.root) : '';
  if (!root) return { ok: false, code: 'bad_root', note: '缺少数据根目录' };
  const kinds = i.kind ? [String(i.kind)] : KINDS.slice();
  for (const k of kinds) if (KINDS.indexOf(k) < 0) return { ok: false, code: 'bad_kind', note: '未知数据类型：' + k.slice(0, 20) };
  const all = [];
  if (kinds.indexOf('core') >= 0) all.push.apply(all, coreList(root));
  if (kinds.indexOf('connector') >= 0) all.push.apply(all, connectorList(root));
  if (kinds.indexOf('im') >= 0) all.push.apply(all, imList(root));
  if (kinds.indexOf('plugin') >= 0) all.push.apply(all, pluginList(i.home ? String(i.home) : ''));
  const rows = i.present === true ? all.filter(x => x.present) : all;
  const counts = { total: rows.length, present: rows.filter(x => x.present).length };
  for (const k of KINDS) counts[k] = rows.filter(x => x.kind === k).length;
  return { ok: true, version: 1, kinds: kinds, counts: counts, collections: rows };
}

module.exports = { KINDS, list, statOf };
