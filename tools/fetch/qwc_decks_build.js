#!/usr/bin/env node
/* 千问办公「客户实践整册」快照构建
 *
 * 源：内网 Slide / UI 资产库（page-*.ei-proxy.qwenwork.cn）的 /api/fulldecks + /api/slides。
 * 该站只有 SSO 会话可读，抓取时在浏览器里取回 { site, capturedAt, decks, slides }，
 * 存到 tools/inbox/qwc-site.json（含原始字段，gitignored），再由本脚本归一化：
 *   - 去掉 owner / owner_id / source_path / dkey 等本机与内部标识；
 *   - 只保留「整册 / 单页 / 标签 / 分享口径 / 页缩略图」；
 *   - 缩略图落 data/qwc-shots/<hash>.jpg（同样 gitignored），页面走本地相对路径；
 *   - 输出 data/qwc-decks.json 与 data/qwc-decks.js（window.__QWC_DECKS__）。
 *
 * 用法：node tools/fetch/qwc_decks_build.js [--in tools/inbox/qwc-site.json]
 */
'use strict';
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '../..');
const args = process.argv.slice(2);
function argOf(name, dflt) {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : dflt;
}
const IN = path.resolve(ROOT, argOf('--in', 'tools/inbox/qwc-site.json'));
const OUT_JSON = path.join(ROOT, 'data/qwc-decks.json');
const OUT_JS = path.join(ROOT, 'data/qwc-decks.js');
const SHOT_DIR = path.join(ROOT, 'data/qwc-shots');
/* 页面在 pages/ 下，缩略图相对该目录 ../data/qwc-shots/ */
const SHOT_REL = '../data/qwc-shots/';

const PR_LABEL = { yes: '可对外', yes_auth: '单独授权', no: '需先沟通' };
const USE_LABEL = { '客户案例': '客户案例', '产品页面': '产品页面', '理念': '理念', '方法论': '方法论', '数据证据': '数据证据', '结尾行动': '结尾行动' };

function day(v) { return v ? String(v).slice(0, 10) : ''; }
function uniq(arr) {
  const out = [];
  (arr || []).forEach(function (x) {
    const v = String(x == null ? '' : x).trim();
    if (v && out.indexOf(v) < 0) out.push(v);
  });
  return out;
}
function mb(bytes) { return bytes ? Math.round(bytes / 1048576 * 10) / 10 : 0; }
function shotName(thumb) {
  if (!thumb) return '';
  const seg = String(thumb).split('/')[2] || '';
  return seg.split('.')[0];
}
function shotOf(thumb, haveShots) {
  const name = shotName(thumb);
  if (!name) return '';
  const file = haveShots.get(name);
  return file ? SHOT_REL + file : '';
}
function prOf(p) {
  const s = p && p.pr && p.pr.state ? p.pr.state : (typeof p.pr === 'string' ? p.pr : null);
  return s || null;
}
function prLabel(s) { return PR_LABEL[s] || '分享口径未标注'; }

function pageOf(s, haveShots) {
  const tg = s.tg || {};
  return {
    n: s.n || 0,
    t: s.t || ('第 ' + (s.n || '?') + ' 页'),
    use: uniq(tg.use),
    industry: uniq(tg.industry),
    scene: uniq(tg.scene),
    audience: uniq(tg.audience),
    chain: uniq(tg.chain),
    pr: prOf(s),
    up: day(s.up),
    shot: shotOf(s.th, haveShots),
    path: s.h || '',
    pv: s.pv || 0,
    l: s.l || 0
  };
}

function main() {
  if (!fs.existsSync(IN)) {
    console.error('缺少输入：' + IN + '\n先在带 SSO 的浏览器里抓 /api/fulldecks 与 /api/slides，按该文件结构落盘。');
    process.exit(2);
  }
  const src = JSON.parse(fs.readFileSync(IN, 'utf8'));
  const site = String(src.site || '').replace(/\/$/, '');
  /* base 名 → 真实文件名（缩略图多数是 jpg，个别是站点直出的 svg） */
  const haveShots = new Map();
  if (fs.existsSync(SHOT_DIR)) {
    fs.readdirSync(SHOT_DIR).forEach(function (f) { haveShots.set(f.replace(/\.[a-z]+$/i, ''), f); });
  }

  const slides = (src.slides || []).map(function (s) { return pageOf(s, haveShots); });
  const slideById = {};
  (src.slides || []).forEach(function (s, i) { slideById[s.d + '#' + s.n] = slides[i]; });

  const decks = (src.decks || []).map(function (d) {
    const tg = d.tg || {};
    const own = slides.filter(function (p, i) { return (src.slides[i] || {}).d === d.sd; });
    own.sort(function (a, b) { return a.n - b.n; });
    const customer = (String(d.cu || '').trim() || String(tg.customer && tg.customer[0] || '').trim()).replace(/\uFFFD/g, '');
    const pageInd = uniq(own.flatMap(function (p) { return p.industry; }));
    const deckInd = uniq(tg.industry);
    let industry = deckInd.length ? deckInd : pageInd;
    const named = industry.filter(function (x) { return x !== '通用'; });
    industry = named.length ? named : industry;
    const pr = prLabel(prOf({ pr: d.pr })) === '分享口径未标注'
      ? (own.map(function (p) { return p.pr; }).filter(Boolean)[0] || null)
      : prOf({ pr: d.pr });
    return {
      id: d.sd,
      title: String(d.t || '').trim(),
      sub: String(d.dn || '').replace(/\s*·\s*QwenWork\s*$/, '').trim(),
      customer: customer,
      kind: customer ? 'customer' : 'solution',
      pr: pr,
      prLabel: prLabel(pr),
      fmt: String(d.fmt || 'html').toUpperCase(),
      pages: d.pg || own.length,
      indexed: own.length,
      sizeMB: mb(d.b),
      createdAt: day(d.ca),
      updatedAt: day(d.ua),
      use: uniq([].concat(tg.use || [], own.flatMap(function (p) { return p.use; }))),
      industry: industry,
      scene: uniq([].concat(tg.scene || [], own.flatMap(function (p) { return p.scene; }))),
      audience: uniq(own.flatMap(function (p) { return p.audience; })),
      chain: uniq(own.flatMap(function (p) { return p.chain; })),
      cover: own.filter(function (p) { return p.shot; }).slice(0, 3).map(function (p) { return p.shot; }),
      pagesList: own,
      run: d.run ? site + d.run : '',
      raw: d.raw ? site + d.raw : '',
      download: d.dlurl ? site + d.dlurl : ''
    };
  });

  /* 同客户多版：批注「另一版」，让用户知道重复的来源不同 */
  const custCount = {};
  decks.forEach(function (d) { if (d.customer) custCount[d.customer] = (custCount[d.customer] || 0) + 1; });
  decks.forEach(function (d) { d.dup = d.customer ? (custCount[d.customer] - 1) : 0; });

  /* 未成册散页：deck_id 不在 39 册里的页面，按 deck_id 分组，保证 380 页一页不丢 */
  const known = new Set(decks.map(function (d) { return d.id; }));
  const looseMap = {};
  (src.slides || []).forEach(function (s, i) {
    if (known.has(s.d)) return;
    const g = looseMap[s.d] || (looseMap[s.d] = { id: s.d, title: String(s.dt || s.d), customer: [], pr: null, pages: [] });
    const p = slides[i];
    if (p.pr && !g.pr) g.pr = p.pr;
    uniq((s.cu || []).concat([])).forEach(function (c) { if (g.customer.indexOf(c) < 0) g.customer.push(c); });
    g.pages.push(p);
  });
  const loose = Object.keys(looseMap).map(function (k) {
    const g = looseMap[k];
    g.pages.sort(function (a, b) { return a.n - b.n; });
    g.prLabel = prLabel(g.pr);
    g.pages = g.pages;
    return g;
  }).sort(function (a, b) { return b.pages.length - a.pages.length; });

  const customers = uniq(decks.map(function (d) { return d.customer; }));
  const prStats = { yes: 0, yes_auth: 0, no: 0, none: 0 };
  decks.forEach(function (d) { if (!d.pr) prStats.none++; else prStats[d.pr] = (prStats[d.pr] || 0) + 1; });

  const out = {
    site: site,
    fetchedAt: src.capturedAt || new Date().toISOString(),
    status: 'ok',
    note: '',
    prLabel: PR_LABEL,
    useLabel: USE_LABEL,
    stats: {
      decks: decks.length,
      deckPages: decks.reduce(function (a, d) { return a + d.indexed; }, 0),
      slides: slides.length,
      loosePages: slides.length - decks.reduce(function (a, d) { return a + d.indexed; }, 0),
      looseGroups: loose.length,
      customers: customers.length,
      pr: prStats
    },
    decks: decks,
    loose: loose
  };

  fs.mkdirSync(path.dirname(OUT_JSON), { recursive: true });
  const json = JSON.stringify(out);
  const js = '/* 千问办公 · 客户实践整册快照（自动生成，node tools/fetch/qwc_decks_build.js）\n'
    + ' * 源：' + site + ' @ ' + out.fetchedAt + '\n'
    + ' * 39 册 / ' + out.stats.slides + ' 页；缩略图 data/qwc-shots/*.jpg（gitignored）。*/\n'
    + 'window.__QWC_DECKS__ = ' + json + ';\n';
  const tmpJ = OUT_JSON + '.tmp';
  const tmpS = OUT_JS + '.tmp';
  fs.writeFileSync(tmpJ, JSON.stringify(out, null, 1));
  fs.writeFileSync(tmpS, js);
  fs.renameSync(tmpJ, OUT_JSON);
  fs.renameSync(tmpS, OUT_JS);

  console.log('qwc-decks: ' + out.stats.decks + ' 册 / ' + out.stats.slides + ' 页（册内 ' + out.stats.deckPages
    + ' · 散页 ' + out.stats.loosePages + '）· 客户 ' + out.stats.customers + ' 家'
    + ' · 缩略图 ' + (haveShots.size) + ' 张');
  console.log('样本：' + decks[0].title + ' / ' + decks[0].pages + ' 页 / ' + decks[0].prLabel
    + (decks[0].cover.length ? ' / cover ' + decks[0].cover.length : ' / 无缩略图'));
}

main();
