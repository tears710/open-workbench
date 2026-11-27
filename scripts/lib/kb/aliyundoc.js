'use strict';
/*
 * 阿里云官方文档（help.aliyun.com 的 llms.txt 体系）——零凭据只读源
 * 官方两级索引：根索引列产品（每条含一句话摘要）→ 产品索引列文档条目（标题+摘要+.md 链接）→ 按需取 .md 正文。
 * 索引随文档发布同步更新；.md 去掉后缀即 HTML 页面，可直接贴给客户作为出处。
 * 安全口径：只走 allowlist 主机、手动跟随重定向并逐跳校验；索引解析结果缓存 OW_HOME/cache/kb-aliyundoc（TTL 24h），
 * 取新失败时回落上次结果（last-good）。缓存目录随 OW_HOME 隔离，不进 data/ 快照登记。
 */
const path = require('path');
const config = require('../config');
const cacheMod = require('../live/cache');
const { trunc } = require('./util');

const SITES = {
  cn: { base: 'https://help.aliyun.com', host: 'help.aliyun.com', langs: ['zh', 'en'] },
  intl: { base: 'https://www.alibabacloud.com/help', host: 'www.alibabacloud.com', langs: ['zh', 'en', 'ja', 'id', 'tc', 'pt-br'] }
};
const HOSTS = Object.keys(SITES).map(k => SITES[k].host);
const TTL = 24 * 60 * 60 * 1000;
const MAX_BYTES = 8 * 1024 * 1024, MAX_BODY = 200 * 1024, MAX_LIST = 300;
/* 一次检索最多新拉 6 个产品索引（约 4MB）；已缓存的产品全量参与，不受此限 */
const COLD_PER_SEARCH = 6, MAX_PRODUCTS = 40;
const CODE_RE = /^[A-Za-z0-9._/-]{1,160}$/, DOT_RE = /(^|\/)\.\.?(\/|$)/;
const ENTRY_RE = /^- \[([^\]]{1,300})\]\((https:\/\/[^)\s]{1,900})\)(?::\s*(.*))?$/;

let CACHE = null;
function cache() {
  if (!CACHE) CACHE = cacheMod.create({ dir: path.join(config.paths().home, 'cache', 'kb-aliyundoc') });
  return CACHE;
}

function norm(src) {
  const s = src && typeof src === 'object' ? src : {};
  const site = SITES[s.site] ? s.site : 'cn';
  const lang = SITES[site].langs.includes(s.lang) ? s.lang : SITES[site].langs[0];
  const seen = new Set(), products = [];
  for (const p of Array.isArray(s.products) ? s.products : []) {
    const id = p && typeof p.id === 'string' ? p.id.trim() : '';
    if (!id || !CODE_RE.test(id) || DOT_RE.test(id) || id.includes('//') || seen.has(id) || products.length >= MAX_PRODUCTS) continue;
    seen.add(id);
    products.push({ id, name: trunc(p && p.name ? p.name : id, 60) });
  }
  return { site, lang, products };
}

/* URL 构造与解析都会规范化掉 `..`，故先按原始串拒绝，再校验主机与后缀 */
function allowed(u) {
  if (typeof u !== 'string' || u.includes('..')) return null;
  let p;
  try { p = new URL(u); } catch (e) { return null; }
  if (p.protocol !== 'https:' || !HOSTS.includes(p.hostname) || p.search || p.hash) return null;
  return DOT_RE.test(p.pathname) ? null : p;
}

/* 只接受 allowlist 主机上的 .md 绝对地址：read() 的 id 来自前端，必须先过这道校验 */
function mdUrl(u) {
  if (typeof u !== 'string' || u.length > 1024 || !/\.md$/.test(u)) return '';
  const p = allowed(u);
  return p ? p.href : '';
}

function indexUrl(site, lang, code) {
  const s = SITES[site] || SITES.cn;
  const l = s.langs.includes(lang) ? lang : s.langs[0];
  return s.base + '/' + l + (code ? '/' + String(code).replace(/^\/+|\/+$/g, '') : '') + '/llms.txt';
}

async function getText(url, timeout) {
  let cur = url;
  for (let hop = 0; hop < 5; hop++) {
    if (!allowed(cur)) throw new Error('非白名单地址：' + trunc(cur, 120));
    const ac = new AbortController();
    const t = setTimeout(() => ac.abort(), timeout || 30000);
    let res;
    try {
      res = await fetch(cur, { redirect: 'manual', signal: ac.signal, headers: { accept: 'text/plain,*/*' } });
    } catch (e) {
      throw new Error(e && e.name === 'AbortError' ? '取数超时' : '网络错误：' + trunc(e && e.message, 120));
    } finally { clearTimeout(t); }
    if (res.status >= 300 && res.status < 400) {
      const loc = res.headers.get('location');
      if (!loc) throw new Error('重定向缺少 location');
      cur = new URL(loc, cur).href;
      continue;
    }
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length > MAX_BYTES) throw new Error('响应超过 ' + Math.round(MAX_BYTES / 1048576) + 'MB');
    return buf.toString('utf8');
  }
  throw new Error('重定向次数过多');
}

/* 索引行格式：`- [标题](URL): 摘要`，`## 小节` 作为分组；根索引与产品索引同构 */
function parseIndex(text) {
  const out = [];
  let sec = '';
  for (const raw of String(text || '').split('\n')) {
    const line = raw.trim();
    if (line.startsWith('## ')) { sec = trunc(line.slice(3), 80); continue; }
    const m = ENTRY_RE.exec(line);
    if (!m) continue;
    out.push({ title: trunc(m[1], 200), url: m[2], desc: trunc(m[3] || '', 400), sec });
  }
  return out;
}

/* 从产品级 llms.txt 地址反推产品 code（根索引 → 产品索引的寻址键） */
function codeOf(u, site, lang) {
  const s = SITES[site] || SITES.cn;
  const l = s.langs.includes(lang) ? lang : s.langs[0];
  const pre = s.base + '/' + l + '/', suf = '/llms.txt';
  const str = String(u || '');
  if (!str.startsWith(pre) || !str.endsWith(suf) || str.length <= pre.length + suf.length) return '';
  const c = str.slice(pre.length, -suf.length);
  return CODE_RE.test(c) && !DOT_RE.test(c) ? c : '';
}

/* 缓存读取：新鲜直接用；过期先取新，取新失败回落上次结果（离线/文档站抖动不阻断检索） */
async function cached(key, fetcher) {
  const c = cache(), hit = c.get(key);
  if (hit.hit && hit.fresh) return hit.entry.data;
  try {
    const data = await fetcher();
    c.set(key, data, TTL);
    return data;
  } catch (e) {
    if (hit.hit) return hit.entry.data;
    throw e;
  }
}

function rootIndex(s) {
  return cached('root:' + s.site + ':' + s.lang, async () => parseIndex(await getText(indexUrl(s.site, s.lang, ''), 30000))
    .map(e => Object.assign({ code: codeOf(e.url, s.site, s.lang) }, e)));
}
function productIndex(s, code) {
  return cached('prod:' + s.site + ':' + s.lang + ':' + code, () => getText(indexUrl(s.site, s.lang, code), 30000).then(parseIndex));
}

/* 中文查询常不带空格：空格词权重高，CJK 二元组权重低；只中二元组时要求 ≥2 个才算命中，压噪声 */
function tokenize(q) {
  const s = String(q || '').toLowerCase();
  const words = Array.from(new Set(s.split(/[\s,，。、;；:：!！?？()（）[\]【】"'`|/\\]+/).filter(x => x && x.length <= 40))).slice(0, 8);
  const cjk = s.replace(/[^\u4e00-\u9fff]/g, '');
  const grams = [];
  for (let i = 0; i + 2 <= cjk.length && grams.length < 24; i++) grams.push(cjk.slice(i, i + 2));
  return { words, grams: Array.from(new Set(grams)) };
}
function occurrences(hay, needle) {
  let n = 0, i = hay.indexOf(needle);
  while (i >= 0 && n < 3) { n++; i = hay.indexOf(needle, i + needle.length); }
  return n;
}
function scoreText(title, desc, tk, wTitle, wDesc) {
  const t = String(title || '').toLowerCase(), d = String(desc || '').toLowerCase();
  let sc = 0, wordHit = 0, gramHit = 0;
  for (const w of tk.words) {
    const inT = t.includes(w), inD = d.includes(w);
    if (!inT && !inD) continue;
    wordHit++;
    sc += (inT ? wTitle : 0) + (inD ? wDesc : 0) + occurrences(d, w);
  }
  for (const g of tk.grams) {
    const inT = t.includes(g), inD = d.includes(g);
    if (!inT && !inD) continue;
    gramHit++;
    sc += (inT ? wTitle : 0) * 0.15 + (inD ? wDesc : 0) * 0.15;
  }
  return wordHit || gramHit >= 2 ? sc : 0;
}

function item(src, prod, e) {
  const url = mdUrl(e.url);
  return {
    sourceId: src.id, type: 'aliyundoc', id: url, key: url, title: e.title,
    space: prod, path: e.sec, ext: 'md', url: url.replace(/\.md$/, '')
  };
}

/* 根索引有重复条目、个别产品地址不带语言段（如飞天企业版），按 code 去重后才是可选产品集 */
function productsOf(roots) {
  const seen = new Set();
  return roots.filter(p => p.code && !seen.has(p.code) && seen.add(p.code))
    .map(p => ({ id: p.code, name: p.title, desc: trunc(p.desc, 160), cat: p.sec }));
}

async function discover(src) {
  return productsOf(await rootIndex(norm(src)));
}

async function test(src) {
  const s = norm(src);
  const n = productsOf(await rootIndex(s)).length;
  if (!s.products.length) return { ok: true, note: '根索引 ' + n + ' 个产品 · 尚未选择产品' };
  const idx = await productIndex(s, s.products[0].id);
  return { ok: true, note: '根索引 ' + n + ' 个产品 · 已选 ' + s.products.length + ' 个 · ' + s.products[0].name + ' 下 ' + idx.length + ' 篇' };
}

async function spaces(src) {
  return norm(src).products.map(p => ({ id: p.id, name: p.name, leaf: true }));
}

async function list(src, space) {
  const s = norm(src);
  const code = String(space || '');
  const p = s.products.find(x => x.id === code);
  if (!p) throw new Error('未选择该产品');
  const idx = await productIndex(s, code);
  return idx.slice(0, MAX_LIST).map(e => {
    const url = mdUrl(e.url);
    return url ? Object.assign(item(src, p.name, e), { id: url, key: url, snippet: trunc(e.desc, 200) }) : null;
  }).filter(Boolean);
}

async function search(src, q, k) {
  const s = norm(src);
  if (!s.products.length) throw new Error('未选择产品');
  const tk = tokenize(q);
  if (!tk.words.length && !tk.grams.length) return [];
  const roots = await rootIndex(s);
  const byCode = new Map(roots.filter(r => r.code).map(r => [r.code, r]));
  const pscore = new Map();
  for (const p of s.products) {
    const r = byCode.get(p.id);
    pscore.set(p.id, scoreText(r ? r.title : p.name, r ? r.desc : '', tk, 4, 1));
  }
  /* 已缓存的产品索引零成本全查；未缓存的按产品分取前 N，把冷启开销压在 6 次请求内 */
  const warm = [], cold = [];
  for (const p of s.products) (cache().get('prod:' + s.site + ':' + s.lang + ':' + p.id).hit ? warm : cold).push(p.id);
  cold.sort((a, b) => (pscore.get(b) || 0) - (pscore.get(a) || 0));
  const picked = warm.concat(cold.slice(0, COLD_PER_SEARCH));

  const hits = [], errs = [];
  await Promise.all(picked.map(async code => {
    const prod = s.products.find(x => x.id === code);
    try {
      const idx = await productIndex(s, code);
      const bonus = Math.min(pscore.get(code) || 0, 8) * 0.3;
      for (const e of idx) {
        const sc = scoreText(e.title, e.desc, tk, 6, 2);
        if (sc <= 0) continue;
        const it = item(src, prod ? prod.name : code, e);
        if (it.id) hits.push(Object.assign(it, { score: sc + bonus, snippet: trunc(e.desc, 240) }));
      }
    } catch (err) { errs.push(String(err && err.message || err).slice(0, 160)); }
  }));
  if (!hits.length && errs.length === picked.length && errs.length) throw new Error(errs[0]);
  hits.sort((a, b) => b.score - a.score || a.title.localeCompare(b.title));
  return hits.slice(0, k).map((h, i) => Object.assign(h, { rank: i + 1 }));
}

/* 官方 md 夹带检索锚点（整行 <meta og:title>、标题尾随 <span id=…/>）与整行注释，预览前剥掉；
 * 代码示例里的 < 不受影响（只匹配 meta/注释/空锚点三种形态） */
function cleanMd(text) {
  return String(text || '')
    .replace(/^\s*<meta\b[^>\n]*>\s*$/gim, '')
    .replace(/^\s*<!--[^\n]*?-->\s*$/gm, '')
    .replace(/<span id="[^"]*"\s*\/>/g, '')
    .replace(/<a id="[^"]*"\s*>\s*<\/a>/g, '')
    .replace(/\n{3,}/g, '\n\n');
}

async function read(src, id) {
  const url = mdUrl(id);
  if (!url) throw new Error('非法文档地址');
  const text = await getText(url, 30000);
  /* 个别 .md 地址服务端回 200 的 HTML 壳而非 Markdown：不假装是正文，交给「打开原文」 */
  const head = text.slice(0, 200).toLowerCase();
  if (head.includes('<!doctype html') || /<html[\s>]/.test(head)) throw new Error('该文档暂无 Markdown 源，请打开原文查看');
  const body = cleanMd(text).slice(0, MAX_BODY);
  const h1 = body.match(/^#\s+(.+)$/m);
  const title = h1 ? trunc(h1[1], 200) : trunc(url.split('/').pop().replace(/\.md$/, ''), 200);
  return { title, format: 'md', body, url: url.replace(/\.md$/, '') };
}

module.exports = {
  type: 'aliyundoc', label: '阿里云官方文档',
  discover, test, spaces, list, search, read,
  SITES, norm, allowed, mdUrl, indexUrl, parseIndex, codeOf, tokenize, scoreText, cleanMd, _cache: cache
};
