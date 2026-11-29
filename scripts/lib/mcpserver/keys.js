'use strict';
/*
 * Open Workbench · MCP 服务 API key 库（多 key + scope + 限流）
 *
 * 存储：~/.open-workbench/mcp-keys.json（OW_HOME 可覆盖，secureWrite 0600）。
 * 只存 sha256 哈希与前 8 位 hint，明文仅在 add 时返回一次，永不回显。
 * mtime 缓存热重载：CLI 吊销后下一请求即生效，无需重启桥。
 * 限流：每 key 一个令牌桶（scripts/lib/live/gate.js 同款算法），默认 capacity 20 / refill 0.2/s。
 *
 * 工厂化（P4）：create({prefix, scopes, file}) 起独立 keyspace（本体 MCP 用 sao_ 前缀 +
 * ontology-mcp-keys.json）；module.exports 默认实例保持 owk_ + mcp-keys.json 行为不变。
 */
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const config = require('../config');
const gate = require('../live/gate');

const DEFAULT_LIMIT = { capacity: 20, refillPerSec: 0.2 };
const FLUSH_MS = 60000;
/* 默认 scope 只放核心只读面：live / report 属业务面，需显式勾选（能力/包就绪才在线上出现） */
const DEFAULT_SCOPES = ['snapshot', 'kb', 'meta', 'task'];
/* pack scope 由包安装期命名空间保证，不属固定白名单，必须原样保留 */
const PACK_SCOPE_RE = /^pack:[a-z][a-z0-9-]{1,31}$/;

function create(opts) {
  opts = opts || {};
  const PREFIX = typeof opts.prefix === 'string' && /^[a-z][a-z0-9_]{1,11}$/.test(opts.prefix) ? opts.prefix : 'owk_';
  const SCOPES = Array.isArray(opts.scopes) && opts.scopes.length ? opts.scopes.slice(0, 16) : ['live', 'snapshot', 'kb', 'report', 'meta', 'task'];
  const file = typeof opts.file === 'function' ? opts.file : () => path.join(config.paths().home, 'mcp-keys.json');
  const KEY_RE = new RegExp('^' + PREFIX + '[0-9a-f]{32}$');

  /* cache = { fp, mtimeMs, doc, hmap, gates, used, lastFlush }；fp/mtime 变化即整体重建 */
  let cache = null;

  function sha256(s) { return crypto.createHash('sha256').update(s).digest('hex'); }
  function generateKey() { return PREFIX + crypto.randomBytes(16).toString('hex'); }

  function isScope(s) {
    const v = String(s == null ? '' : s);
    return SCOPES.indexOf(v) >= 0 || PACK_SCOPE_RE.test(v);
  }
  function cleanScopes(list) {
    if (!Array.isArray(list)) return DEFAULT_SCOPES.slice();
    const out = [];
    for (const s of list) {
      const v = String(s == null ? '' : s);
      if (isScope(v) && out.indexOf(v) < 0) out.push(v);
    }
    return out;
  }
  function cleanLimit(x) {
    /* 注意 Number(null)=0 是有限值：非对象直接判 null，否则 rateLimit:null 会在重载时被
     * 误读成 {capacity:1}（令牌桶退化成一次一发的 429 风暴） */
    if (x == null || typeof x !== 'object') return null;
    const cap = Number(x.capacity), ref = Number(x.refillPerSec);
    if (!isFinite(cap) && !isFinite(ref)) return null;
    return {
      capacity: isFinite(cap) ? Math.min(Math.max(Math.round(cap), 1), 1000) : DEFAULT_LIMIT.capacity,
      refillPerSec: isFinite(ref) ? Math.min(Math.max(ref, 0.01), 10) : DEFAULT_LIMIT.refillPerSec
    };
  }
  /* 手工编辑/损坏容错：结构不对的记录丢弃，绝不因坏文件拒绝全部 key */
  function normalize(doc) {
    const keys = (doc && Array.isArray(doc.keys) ? doc.keys : [])
      .filter(k => k && typeof k === 'object' && Number.isInteger(k.id) && k.id >= 1 && /^[0-9a-f]{64}$/.test(String(k.hash)))
      .map(k => ({
        id: k.id,
        name: typeof k.name === 'string' && k.name.trim() ? k.name.trim().slice(0, 60) : 'key-' + k.id,
        hint: typeof k.hint === 'string' ? k.hint.slice(0, 12) : '',
        hash: String(k.hash),
        scopes: cleanScopes(k.scopes),
        rateLimit: cleanLimit(k.rateLimit),
        createdAt: typeof k.createdAt === 'string' ? k.createdAt : null,
        lastUsedAt: typeof k.lastUsedAt === 'string' ? k.lastUsedAt : null,
        revokedAt: typeof k.revokedAt === 'string' ? k.revokedAt : null,
        note: typeof k.note === 'string' ? k.note.slice(0, 200) : ''
      }))
      .sort((a, b) => a.id - b.id);
    return { version: 1, nextId: keys.length ? keys[keys.length - 1].id + 1 : 1, keys };
  }

  function load(force) {
    const fp = file();
    let mtimeMs = 0;
    try { mtimeMs = fs.statSync(fp).mtimeMs; } catch (e) { /* 无文件 */ }
    if (!force && cache && cache.fp === fp && cache.mtimeMs === mtimeMs) return cache;
    const doc = normalize(config.readJson(fp));
    cache = { fp, mtimeMs, doc, hmap: new Map(), gates: new Map(), used: new Map(), lastFlush: Date.now() };
    for (const k of doc.keys) cache.hmap.set(k.hash, k);
    return cache;
  }
  function persist() {
    const fp = file();
    config.secureWrite(fp, JSON.stringify(cache.doc, null, 2));
    try { cache.mtimeMs = fs.statSync(fp).mtimeMs; } catch (e) { /* 下次 load 自会重读 */ }
  }
  /* lastUsedAt 懒落盘：60s 才写一次，且写前从磁盘重读——不覆盖 CLI 并发写入的吊销/新增 */
  function flushUsed() {
    const c = cache;
    c.lastFlush = Date.now();
    if (!c.used.size) return;
    const fp = file();
    const disk = normalize(config.readJson(fp));
    let changed = false;
    for (const k of disk.keys) {
      const at = c.used.get(k.id);
      if (at && at !== k.lastUsedAt) { k.lastUsedAt = at; changed = true; }
    }
    if (!changed) return;
    config.secureWrite(fp, JSON.stringify(disk, null, 2));
    c.doc = disk;
    c.hmap = new Map();
    for (const k of disk.keys) c.hmap.set(k.hash, k);
    c.used.clear();
    try { c.mtimeMs = fs.statSync(fp).mtimeMs; } catch (e) { /* 下次 load 自会重读 */ }
  }
  function touch(rec) {
    const at = new Date().toISOString();
    rec.lastUsedAt = at;
    cache.used.set(rec.id, at);
    if (Date.now() - cache.lastFlush >= FLUSH_MS) flushUsed();
  }

  /* —— 对外面 —— */
  function add(name, o) {
    o = o || {};
    const c = load();
    const key = generateKey();
    const rec = {
      id: c.doc.nextId,
      name: typeof name === 'string' && name.trim() ? name.trim().slice(0, 60) : 'key-' + c.doc.nextId,
      hint: key.slice(0, 12),
      hash: sha256(key),
      scopes: cleanScopes(o.scopes),
      rateLimit: cleanLimit({ capacity: o.capacity, refillPerSec: o.refillPerSec }),
      createdAt: new Date().toISOString(),
      lastUsedAt: null,
      revokedAt: null,
      note: typeof o.note === 'string' ? o.note.slice(0, 200) : ''
    };
    c.doc.keys.push(rec);
    c.doc.nextId = rec.id + 1;
    c.hmap.set(rec.hash, rec);
    persist();
    return { key, record: view(rec) };
  }
  function revoke(ref) {
    const c = load();
    const s = String(ref || '').trim();
    const h = KEY_RE.test(s) ? sha256(s) : null;
    /* 匹配序：id / 全 key / hint / 名称（同名多 key 时取第一个，CLI 提示用 list 核对） */
    const rec = c.doc.keys.find(k => !k.revokedAt
      && (String(k.id) === s || k.hint === s || k.hint === s.slice(0, 12) || k.name === s || (h && k.hash === h)));
    if (!rec) return null;
    rec.revokedAt = new Date().toISOString();
    persist();
    return view(rec);
  }
  function verify(raw) {
    const s = String(raw || '').trim();
    if (!KEY_RE.test(s)) return null;
    const rec = load().hmap.get(sha256(s));
    if (!rec || rec.revokedAt) return null;
    touch(rec);
    return rec;
  }
  /* 每 key 令牌桶：false = 应答 429 */
  function allow(rec) {
    const c = load();
    let g = c.gates.get(rec.id);
    if (!g) {
      const rl = rec.rateLimit || DEFAULT_LIMIT;
      g = gate.create({ capacity: rl.capacity, refillPerSec: rl.refillPerSec });
      c.gates.set(rec.id, g);
    }
    return g.allow('mcp');
  }
  function enabled() { return load().doc.keys.some(k => !k.revokedAt); }
  function list() { return load().doc.keys.map(view); }
  function state() {
    const doc = load().doc;
    return { file: file(), total: doc.keys.length, active: doc.keys.filter(k => !k.revokedAt).length, revoked: doc.keys.filter(k => !!k.revokedAt).length };
  }
  const view = rec => ({
    id: rec.id, name: rec.name, hint: rec.hint, scopes: rec.scopes.slice(),
    rateLimit: rec.rateLimit ? { ...rec.rateLimit } : null,
    createdAt: rec.createdAt, lastUsedAt: rec.lastUsedAt, revokedAt: rec.revokedAt, note: rec.note
  });

  return { SCOPES, DEFAULT_SCOPES, PACK_SCOPE_RE, isScope, DEFAULT_LIMIT, generateKey, add, revoke, verify, allow, enabled, list, state, file };
}

/* 默认实例：owk_ 前缀 + ~/.open-workbench/mcp-keys.json（既有消费方零改动） */
module.exports = create();
module.exports.create = create;
