'use strict';
/*
 * 知识库统一接入：配置（config.json 的 kb 段）· 多源扇出检索 + RRF 融合 · /kb/* 路由
 * 适配器契约：{ type, label, discover(src), test(src), spaces(src), list(src, space, parent), search(src, q, k), read(src, id) }
 * 只读：不写回任何知识库；所有 CLI 参数以数组传给 execFile，不经 shell。
 */
const crypto = require('crypto');
const path = require('path');
const config = require('../config');
const summary = require('./summary');
const classify = require('../ask/classify');
const { snippetOf, terms } = require('./util');

const ADAPTERS = {
  obsidian: require('./obsidian'), folder: require('./folder'), dingtalk: require('./dingtalk'),
  bailian: require('./bailian'), aliyundoc: require('./aliyundoc')
};
const TIMEOUT = 25000, RRF_K = 60;

const str = (v, max, re) => typeof v === 'string' && v.length <= max && !/[\0\n\r<>]/.test(v) && (!re || re.test(v));
const ID = /^[\w-]{1,40}$/, NODE = /^[A-Za-z0-9_-]{1,80}$/;

/* 阿里云官方文档零凭据、无需授权，默认开启并预置常用产品；其余 400+ 产品在设置页勾选 */
const ALIYUNDOC_PRODUCTS = [
  { id: 'ecs', name: '云服务器 ECS' },
  { id: 'oss', name: '对象存储 OSS' },
  { id: 'model-studio', name: '大模型服务平台百炼' },
  { id: 'pai', name: '人工智能平台 PAI' },
  { id: 'functioncompute', name: '函数计算 FC' },
  { id: 'sls', name: '日志服务 SLS' },
  { id: 'vpc', name: '专有网络 VPC' },
  { id: 'redis', name: '云数据库 Tair（兼容 Redis）' },
  { id: 'security-center', name: '云安全中心' },
  { id: 'cdn', name: 'CDN' }
];

function defaults() {
  const sources = ADAPTERS.obsidian.discover().map(v => ({
    id: 'obs-' + crypto.createHash('sha1').update(v.path).digest('hex').slice(0, 8),
    type: 'obsidian', name: v.name, enabled: v.open && v.exists, vault: v.path, dirs: []
  }));
  sources.push({ id: 'dingtalk', type: 'dingtalk', name: '钉钉知识库', enabled: false, spaces: [], enterprise: false });
  sources.push({
    id: 'aliyundoc', type: 'aliyundoc', name: '阿里云官方文档', enabled: true,
    site: 'cn', lang: 'zh', products: ALIYUNDOC_PRODUCTS.map(p => Object.assign({}, p))
  });
  return { sources, summary: { model: 'Auto', topN: 8 } };
}

function cleanList(arr, max, fn) {
  return (Array.isArray(arr) ? arr : []).slice(0, max).map(fn).filter(Boolean);
}
function cleanSource(s) {
  if (!s || typeof s !== 'object' || !ADAPTERS[s.type] || !str(s.id, 40, ID)) return null;
  const o = { id: s.id, type: s.type, name: str(s.name, 40) && s.name.trim() ? s.name.trim() : ADAPTERS[s.type].label, enabled: s.enabled === true };
  const w = Number(s.weight);
  if (isFinite(w) && w >= 0.1 && w <= 5 && w !== 1) o.weight = w;
  if (s.type === 'obsidian' || s.type === 'folder') {
    const key = s.type === 'folder' ? 'dir' : 'vault';
    if (!str(s[key], 512) || !s[key].trim()) return null;
    o[key] = s[key].trim();
    o.dirs = cleanList(s.dirs, 20, d => str(d, 200) && d.trim() && !d.split('/').includes('..') ? d.trim().replace(/^\/+|\/+$/g, '') : null);
  } else if (s.type === 'dingtalk') {
    o.spaces = cleanList(s.spaces, 50, x => x && str(x.id, 80, NODE) ? { id: x.id, name: str(x.name, 80) ? x.name : x.id } : null);
    o.enterprise = s.enterprise === true;
  } else if (s.type === 'bailian') {
    o.profile = str(s.profile, 64, /^[\w.-]*$/) ? s.profile : '';
    o.region = str(s.region, 32, /^([a-z]{2}-[a-z0-9-]{2,28})?$/) ? s.region : '';
    o.workspaceId = str(s.workspaceId, 64, /^[\w-]*$/) ? s.workspaceId : '';
    o.indices = cleanList(s.indices, 30, x => x && str(x.id, 64, /^[\w-]+$/) ? { id: x.id, name: str(x.name, 80) ? x.name : x.id } : null);
  } else if (s.type === 'aliyundoc') {
    o.site = s.site === 'intl' ? 'intl' : 'cn';
    o.lang = str(s.lang, 8, /^[a-z]{2}(-[a-z]{2,4})?$/) ? s.lang : '';
    /* 产品 code 取自官方索引路径（形如 ecs 或 document_detail/95798.html），越界与 .. 一律丢弃 */
    o.products = cleanList(s.products, 40, x => x && str(x.id, 160, /^[A-Za-z0-9._/-]+$/) && !x.id.includes('..') && !x.id.includes('//')
      ? { id: x.id, name: str(x.name, 60) && x.name.trim() ? x.name.trim() : x.id } : null);
  }
  return o;
}
function sanitize(kb) {
  const k = kb && typeof kb === 'object' ? kb : {};
  const seen = new Set();
  const sources = cleanList(k.sources, 30, cleanSource).filter(s => !seen.has(s.id) && seen.add(s.id));
  const sm = k.summary || {}, n = Math.round(Number(sm.topN));
  return {
    sources,
    summary: { model: str(sm.model, 80, summary.MODEL_RE) ? sm.model : 'Auto', topN: isFinite(n) && n >= 3 && n <= 12 ? n : 8 }
  };
}

function load() {
  const raw = config.readJson(config.paths().config) || {};
  return raw.kb ? sanitize(raw.kb) : defaults();
}
function save(kb) {
  const fp = config.paths().config;
  const cur = config.readJson(fp) || { version: 1 };
  cur.kb = sanitize(kb);
  cur.updatedAt = new Date().toISOString();
  config.secureWrite(fp, JSON.stringify(cur, null, 2));
  return cur.kb;
}

function withTimeout(p, ms) {
  let t;
  return Promise.race([p, new Promise((_, rej) => { t = setTimeout(() => rej(new Error('超时（' + ms / 1000 + 's）')), ms); })]).finally(() => clearTimeout(t));
}

/* 各源分数口径不可比，按名次融合：score = Σ weight / (60 + rank)；同一 key（同一文档）跨路命中累加 */
function rrf(lists, weights) {
  const by = new Map();
  for (const { sourceId, hits } of lists) {
    const w = weights[sourceId] || 1;
    for (const h of hits) {
      const s = w / (RRF_K + (h.rank || 1));
      const cur = by.get(h.key);
      if (cur) { cur.score += s; if (!cur.snippet && h.snippet) cur.snippet = h.snippet; }
      else by.set(h.key, Object.assign({}, h, { srcScore: h.score, score: s }));
    }
  }
  return Array.from(by.values()).sort((a, b) => b.score - a.score);
}

async function search(q, only, k) {
  const kb = load();
  const srcs = kb.sources.filter(s => s.enabled && (!only || only.includes(s.id)));
  const status = [], lists = [], weights = {};
  await Promise.all(srcs.map(async s => {
    const t0 = Date.now();
    weights[s.id] = s.weight || 1;
    try {
      const hits = await withTimeout(ADAPTERS[s.type].search(s, q, k), TIMEOUT);
      lists.push({ sourceId: s.id, hits: hits.map(h => Object.assign(h, { sourceName: s.name })) });
      status.push({ sourceId: s.id, name: s.name, type: s.type, ok: true, n: hits.length, ms: Date.now() - t0 });
    } catch (e) {
      status.push({ sourceId: s.id, name: s.name, type: s.type, ok: false, n: 0, ms: Date.now() - t0, note: String(e.message || e).slice(0, 200) });
    }
  }));
  return { hits: rrf(lists, weights).slice(0, 40), status };
}

function find(id) {
  const s = load().sources.find(x => x.id === id);
  if (!s) throw Object.assign(new Error('未知知识库来源'), { code: 404 });
  return s;
}

async function sourcesView() {
  const kb = load();
  return Promise.all(kb.sources.filter(s => s.enabled).map(async s => {
    const base = { id: s.id, type: s.type, name: s.name, label: ADAPTERS[s.type].label };
    try { return Object.assign(base, { ok: true, spaces: await withTimeout(ADAPTERS[s.type].spaces(s), TIMEOUT) }); }
    catch (e) { return Object.assign(base, { ok: false, spaces: [], note: String(e.message || e).slice(0, 200) }); }
  }));
}

/* 总结前补全文：命中片段常很短（钉钉标题检索无片段），读正文后取命中词附近 800 字；失败沿用原片段 */
async function enrich(cfg, q, hits) {
  const ts = terms(q);
  await Promise.all(hits.map(async h => {
    const s = cfg.sources.find(x => x.id === h.sourceId && x.enabled);
    if (!s || !h.id) return;
    try {
      const doc = await withTimeout(ADAPTERS[s.type].read(s, h.id), 15000);
      if (doc && doc.body) h.snippet = snippetOf(doc.body.replace(/^---[\s\S]*?\n---/, ''), ts, 800);
    } catch (e) { /* 保留原片段 */ }
  }));
}

/* 路由：命中返回 true。ctx = { m, url, u, body, send(code, obj), redact(text), onSaved() }
 * onSaved：配置落盘后由桥重物化 data/_caps.js（新增源后页面可见性立即生效，无需手动 refresh） */
async function handle(ctx) {
  const { m, url, u, body, send } = ctx;
  if (!url.startsWith('/kb/')) return false;
  const qp = k => String(u.searchParams.get(k) || '');
  const fail = (e, code) => send(e.code === 404 ? 404 : (code || 502), { ok: false, note: ctx.redact(String(e.message || e)).slice(0, 300) });
  try {
    switch (m + ' ' + url) {
      case 'GET /kb/config':
        send(200, { ok: true, kb: load(), types: Object.values(ADAPTERS).map(a => ({ type: a.type, label: a.label })) }); return true;
      case 'PUT /kb/config': {
        const saved = save(body.kb);
        if (typeof ctx.onSaved === 'function') { try { ctx.onSaved(saved); } catch { /* 快照物化失败不阻塞保存 */ } }
        send(200, { ok: true, kb: saved }); return true;
      }
      case 'GET /kb/discover': {
        const type = qp('type');
        if (type === 'obsidian') { send(200, { ok: true, items: ADAPTERS.obsidian.discover() }); return true; }
        if (type === 'dingtalk') { send(200, { ok: true, items: await ADAPTERS.dingtalk.discover() }); return true; }
        if (type === 'bailian') {
          const s = cleanSource({ id: 'probe', type: 'bailian', workspaceId: qp('workspaceId'), profile: qp('profile'), region: qp('region') });
          send(200, { ok: true, items: await ADAPTERS.bailian.discover(s) }); return true;
        }
        if (type === 'aliyundoc') {
          const s = cleanSource({ id: 'probe', type: 'aliyundoc', site: qp('site'), lang: qp('lang') });
          send(200, { ok: true, items: await withTimeout(ADAPTERS.aliyundoc.discover(s), 60000) }); return true;
        }
        send(400, { ok: false, note: '未知类型' }); return true;
      }
      case 'POST /kb/test': {
        const s = cleanSource(body.source);
        if (!s) { send(400, { ok: false, note: '配置不合法' }); return true; }
        const r = await withTimeout(ADAPTERS[s.type].test(s), TIMEOUT);
        send(200, { ok: r.ok, note: r.note }); return true;
      }
      case 'GET /kb/sources':
        send(200, { ok: true, sources: await sourcesView() }); return true;
      case 'GET /kb/list': {
        const s = find(qp('source'));
        const parent = qp('parent');
        if (parent && !NODE.test(parent)) { send(400, { ok: false, note: '非法节点 ID' }); return true; }
        send(200, { ok: true, items: await withTimeout(ADAPTERS[s.type].list(s, qp('space'), parent), 60000) }); return true;
      }
      case 'GET /kb/search': {
        const q = qp('q').trim();
        if (!q || q.length > 200) { send(400, { ok: false, note: '关键词为空或超过 200 字' }); return true; }
        const only = qp('sources') ? qp('sources').split(',').filter(x => ID.test(x)) : null;
        send(200, Object.assign({ ok: true, q }, await search(q, only, 10))); return true;
      }
      case 'GET /kb/read': {
        const s = find(qp('source'));
        const doc = await withTimeout(ADAPTERS[s.type].read(s, qp('id')), 60000);
        send(200, Object.assign({ ok: true }, doc)); return true;
      }
      case 'GET /kb/models':
        send(200, { ok: true, models: await summary.models() }); return true;
      case 'POST /kb/summary': {
        const q = typeof body.q === 'string' ? body.q.trim().slice(0, 200) : '';
        const cfg = load();
        const hits = (Array.isArray(body.hits) ? body.hits : []).slice(0, cfg.summary.topN)
          .filter(h => h && typeof h.title === 'string' && typeof h.snippet === 'string')
          .map(h => ({ sourceId: String(h.sourceId || ''), id: String(h.id || '').slice(0, 1024), title: h.title.slice(0, 200), snippet: h.snippet.slice(0, 1000), source: String(h.source || '').slice(0, 60) }));
        if (!q || !hits.length) { send(400, { ok: false, note: '缺少问题或检索片段' }); return true; }
        await enrich(cfg, q, hits);
        /* 判型（2026-10-25）：规则+百炼决策，结论只进提示词的侧重提示与回包徽章；失败不挡总结 */
        const root = ctx.root || path.join(__dirname, '..', '..', '..');
        let cls = null;
        try { cls = await classify.classify(root, q); } catch (e) { /* 判型失败按未分类 */ }
        const typeLine = cls && cls.type !== classify.MISC && cls.answerGuide
          ? cls.label + '；侧重：' + cls.answerGuide : '';
        const r = await summary.summarize(q, hits, cfg.summary.model, typeLine);
        send(200, Object.assign({
          ok: true, n: hits.length,
          type: cls ? { id: cls.type, label: cls.label, by: cls.by, confidence: cls.confidence } : null
        }, r)); return true;
      }
      default:
        return false;
    }
  } catch (e) { fail(e); return true; }
}

module.exports = { ADAPTERS, defaults, sanitize, cleanSource, load, save, rrf, search, handle };
