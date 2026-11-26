'use strict';
/*
 * IM 只读适配器契约（v1）
 *
 * 目的：让飞书 / 企业微信 / 其它 IM 以同一份本机快照汇入待办与消息中心，
 * 核心代码只认下面的标准条目，不认各家 API 字段。适配器约定：
 *
 *   1. 纯函数：collect(doc, ctx) -> { updatedAt, note, items[] }，不联网、不读写凭据
 *   2. 快照：data/<id>.json，用户自行导出或由采集脚本落盘（本模块只读）
 *   3. 标准条目：
 *        id        字符串，可缺省（缺省时上层用标题+时间派生稳定 id）
 *        title     必填，最长 300（页面层再截断到 120）
 *        detail    可选，最长 500
 *        dueMs     截止时间：毫秒或秒级时间戳 / ISO 文本，二义性交给 msOf
 *        atMs      发生时间，同上
 *        priority  high | mid | low，缺省 mid
 *        atMe      布尔
 *        tags      ≤4 个短标签
 *        link      仅 http(s)，其它协议直接丢弃
 *        done      true 的条目不进入待办
 *
 * 新增一个 IM：在 PROVIDERS 注册 { id, label, collect }，把快照放到 data/<id>.json，
 * 上层（scripts/lib/todo）按 im.ids() 自动汇总，不需要再改业务代码。
 */
const fs = require('fs');
const path = require('path');
const identity = require('../identity');
const feishu = require('./feishu');

const MAX_ITEMS = 200;
const MAX_TITLE = 300;
const MAX_DETAIL = 500;
const MAX_TAGS = 4;
const MAX_TAG = 24;
const MAX_ID = 96;

const PROVIDERS = Object.freeze({ feishu });

function ids() { return Object.keys(PROVIDERS); }
function providerOf(id) {
  return Object.prototype.hasOwnProperty.call(PROVIDERS, id) ? PROVIDERS[id] : null;
}
function snapshotPath(root, id) { return path.join(root, 'data', id + '.json'); }
function readSnapshot(root, id) {
  try { return JSON.parse(fs.readFileSync(snapshotPath(root, id), 'utf8')); } catch { return null; }
}

function text(v, n) {
  const s = typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : '';
  return s ? s.slice(0, n) : '';
}

/* 秒 / 毫秒时间戳与 ISO 文本统一成毫秒；无法判定时返回 null，绝不猜 */
function msOf(v) {
  if (typeof v === 'number') {
    if (!isFinite(v) || v <= 0) return null;
    return v < 1e12 ? Math.round(v * 1000) : Math.round(v);
  }
  const s = typeof v === 'string' ? v.trim() : '';
  if (!s) return null;
  if (/^\d+$/.test(s)) return msOf(Number(s));
  const t = Date.parse(s.replace(' ', 'T'));
  return isFinite(t) ? t : null;
}

function normItem(raw) {
  const r = raw && typeof raw === 'object' ? raw : {};
  const title = text(r.title != null ? r.title : r.summary, MAX_TITLE);
  if (!title) return null;
  const tags = Array.isArray(r.tags)
    ? r.tags.map(function (t) { return text(t, MAX_TAG); }).filter(Boolean).slice(0, MAX_TAGS)
    : [];
  const due = r.dueMs != null ? r.dueMs : (r.due && typeof r.due === 'object' ? r.due.timestamp : r.due);
  return {
    id: text(r.id != null ? r.id : r.guid, MAX_ID),
    title: title,
    detail: text(r.detail != null ? r.detail : r.description, MAX_DETAIL),
    dueMs: msOf(due),
    atMs: msOf(r.atMs != null ? r.atMs : r.at),
    priority: r.priority === 'high' || r.priority === 'low' ? r.priority : 'mid',
    atMe: !!r.atMe,
    tags: tags,
    link: identity.httpUrl(r.link != null ? r.link : r.url),
    done: !!(r.done || r.completed)
  };
}

/* 统一出口：校验 → 丢弃已完成 → 截断条目数 */
function collect(id, doc, ctx) {
  const out = { ok: false, updatedAt: null, count: 0, note: '', items: [] };
  const p = providerOf(id);
  if (!p) { out.note = '未注册的 IM 适配器'; return out; }
  if (!doc) { out.note = '未接入'; return out; }
  let res;
  try { res = p.collect(doc, ctx || {}); } catch { out.note = '快照解析失败'; return out; }
  out.ok = true;
  out.updatedAt = res && res.updatedAt ? String(res.updatedAt).slice(0, 40) : null;
  const rows = res && Array.isArray(res.items) ? res.items : [];
  for (const raw of rows.slice(0, MAX_ITEMS)) {
    const it = normItem(raw);
    if (!it || it.done) continue;
    out.items.push(it);
  }
  out.count = out.items.length;
  if (!out.count) out.note = (res && res.note) || '快照里没有未完成条目';
  return out;
}

module.exports = {
  PROVIDERS, MAX_ITEMS, ids, providerOf, snapshotPath, readSnapshot, normItem, msOf, collect
};
