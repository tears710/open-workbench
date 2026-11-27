#!/usr/bin/env node
/*
 * 千问办公案例库 → data/qwc.js（window.__QWC__）+ data/qwc.json
 *
 * 来源是本机一份「MKT 千问办公最佳实践弹药库」目录（只读、不外传）：
 *   ① 弹药库 xlsx 的两张表：最佳实践弹药库（客户级营销材料）/ 场景实践案例库（可复现场景）
 *   ② 表格所在目录的 -FILE 素材树：PPT / 案例卡 / GIF / 还原产物 html / 操作视频 / 逐字稿
 *
 * 表格里的素材列写的是文件名，按 basename 在素材树里反查真身；命中即登记 token，
 * 播放与预览走桥 /artifact/<token>（视频同口径，不另开挂载）。快照只留 token/名称/扩展名/大小，
 * 绝对路径只落 data/qwc.index.json（gitignore），页面拿不到本机路径。
 *
 * 护栏：素材树缺失 / xlsx 不可读 → 保留旧快照、退出 0（refresh 记为 unconfigured）；
 * 单文件超过 64MB 或扩展名不在白名单 → 跳过并计入 missing，不阻塞其它条目。
 * 用法：node tools/fetch/qwc_fetch.js
 */
'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const XLSX = require('../../scripts/lib/xlsx.js');

const ROOT = path.join(__dirname, '..', '..');
const CONFIG = path.join(__dirname, '..', 'qwc.json');
const OUT_JS = path.join(ROOT, 'data', 'qwc.js');
const OUT_JSON = path.join(ROOT, 'data', 'qwc.json');
const OUT_INDEX = path.join(ROOT, 'data', 'qwc.index.json');

/* Excel 之外的本地案例（企业案例合集 PDF、客户汇报 PPT、Demo 包等）：
 * 条目放 tools/qwc-extras.json（本机文件，不入库），结构见 tools/qwc-extras.example。
 * qwc_media.js 会为每条渲染一帧展示图到 EXTRAS_MEDIA（<key>.png），有图就挂成「案例页」素材当封面。 */
const EXTRAS_DEFAULT = path.join(__dirname, '..', 'qwc-extras.json');
const EXTRAS_MEDIA = path.join(ROOT, 'data', 'qwc-extras-media');

const ART_EXT = ['.md', '.html', '.htm', '.pdf', '.pptx', '.docx', '.xlsx', '.csv', '.txt', '.json',
  '.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg', '.mp4', '.mov', '.m4v', '.webm'];
const ART_MAX = 64 * 1024 * 1024;
const MAX_MISSING = 24;

/* 列位口径：合并单元格的值落在最左列，表头会重复出现，所以按固定列位取；
 * 若上游改了列序，headerAt() 会用表头文字纠偏（见 pickCols）。 */
const PRACTICE_COLS = {
  customer: 0, title: 1, pr: 2, scenes: 3, transcript: 8, html: 10,
  deck1: 12, deckEdit: 14, slide1: 18, deck2: 20, slide2: 22, cards: 24,
  article: 26, owner: 32, industry: 33, date: 38
};
const SCENE_COLS = {
  customer: 0, scene: 1, tags: 2, industry: 3, roles: 4,
  gif: 9, html: 11, prompt: 13, video: 14, tryUrl: 16
};
/* 表头文字只用于纠偏：列位对不上时按文字重新定位 */
const PRACTICE_HEADS = {
  customer: '客户名称', title: '最佳实践文档链接', pr: '是否可PR', scenes: '覆盖场景',
  transcript: '销售三分钟逐字稿', html: 'AI实践html', deck1: '风格1-AI实践PPT',
  deckEdit: '风格1-AI实践PPT（可编辑）', slide1: '风格1-AI实践PPT页', deck2: '风格2-AI实践PPT',
  slide2: '风格2-AI实践PPT页', cards: '外发案例卡（中英版）', article: '公众号文档链接',
  owner: '对应BP同学', industry: '所属行业', date: '创建时间'
};
const SCENE_HEADS = {
  customer: '客户名称', scene: '核心场景', tags: '场景标签', industry: '所属行业', roles: '覆盖角色',
  gif: '场景示例效果GIF', html: '场景还原产物', prompt: '提示词Prompt', video: '操作视频', tryUrl: '制作同款链接'
};
const DEFAULT_SHEETS = { practices: '最佳实践弹药库', scenes: '场景实践案例库' };

function readJson(fp, fallback) { try { return JSON.parse(fs.readFileSync(fp, 'utf8')); } catch (e) { return fallback; } }
function atomicWrite(fp, content) {
  fs.mkdirSync(path.dirname(fp), { recursive: true });
  const tmp = fp + '.tmp'; fs.writeFileSync(tmp, content, 'utf8'); fs.renameSync(tmp, fp);
}
function nowIso() {
  const d = new Date(), p = n => String(n).padStart(2, '0'), tz = -d.getTimezoneOffset();
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`
    + (tz >= 0 ? '+' : '-') + p(Math.floor(Math.abs(tz) / 60)) + ':' + p(Math.abs(tz) % 60);
}
function homePath(p) { return String(p || '').replace(/^~(?=\/|$)/, os.homedir()); }
function tilde(p) { return String(p || '').replace(os.homedir(), '~'); }
function clean(s, max) {
  let t = String(s == null ? '' : s)
    .replace(/<[^>]{0,200}>/g, ' ')
    .replace(/&[a-z]+;/gi, ' ')
    .replace(/\s+/g, ' ').trim();
  if (max && t.length > max) t = t.slice(0, max) + '…';
  return t;
}
/* 中文表格里一格里塞多个文件名，分隔符中英文混用；
 * 人工填写时常以「...」收尾表示后面还有（如 PPT 页 png 只列前三张），截断项直接丢弃——
 * 这类素材一律由素材树的客户目录补齐，见 folderExtras()。 */
function parseList(v) {
  return String(v == null ? '' : v).split(/[,，;；\n\r、]+/)
    .map(function (s) { return s.trim(); })
    .filter(function (s) { return s && !/(?:\.\.\.|…)$/.test(s); });
}
function normDate(v) {
  const s = String(v == null ? '' : v).trim();
  if (!s) return '';
  if (/^\d{5}(?:\.\d+)?$/.test(s)) return XLSX.serialToDate(+s);
  const m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/.exec(s);
  return m ? m[1] + '-' + m[2].padStart(2, '0') + '-' + m[3].padStart(2, '0') : s.slice(0, 10);
}
function tokenOfPath(real) {
  return crypto.createHash('sha1').update(real).digest('hex').slice(0, 12);
}

/* ---------------- 素材树 ---------------- */
function scanTree(dir) {
  const out = [];
  (function walk(d, rel, depth) {
    if (depth > 6) return;
    let ents;
    try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch (e) { return; }
    for (const e of ents) {
      if (e.name[0] === '.' || e.name.indexOf('~$') === 0) continue;
      const abs = path.join(d, e.name), r = rel ? rel + '/' + e.name : e.name;
      if (e.isDirectory()) walk(abs, r, depth + 1);
      else if (e.isFile()) out.push({ abs, rel: r, name: e.name, ext: path.extname(e.name).toLowerCase() });
    }
  })(dir, '', 0);
  return out;
}

/* 文件名 → 真身：同名多份时优先表格所属的那棵子树（hint），再退回第一份 */
function makeResolver(files, indexMap, missing) {
  const byName = new Map();
  files.forEach(function (f) { const k = f.name.toLowerCase(); if (!byName.has(k)) byName.set(k, []); byName.get(k).push(f); });
  function entryOf(f) {
    if (ART_EXT.indexOf(f.ext) < 0) { missing.push(f.name + '（扩展名不支持）'); return null; }
    let real, st;
    try { real = fs.realpathSync(f.abs); st = fs.statSync(real); } catch (e) { missing.push(f.name + '（不可读）'); return null; }
    if (!st.isFile() || !st.size || st.size > ART_MAX) { missing.push(f.name + '（体积超限）'); return null; }
    const token = tokenOfPath(real);
    indexMap[token] = { path: real, name: f.name, size: st.size, rel: f.rel };
    return { token: token, name: f.name, ext: f.ext.slice(1), size: st.size };
  }
  function resolve(declared, hint) {
    const name = String(declared || '').trim();
    if (!name) return null;
    const key = path.basename(name).toLowerCase();
    const cands = byName.get(key) || [];
    const hit = (hint && cands.filter(function (f) { return f.rel.indexOf(hint) === 0; })[0]) || cands[0];
    if (!hit) { missing.push(name); return null; }
    return entryOf(hit);
  }
  resolve.entryOf = entryOf;
  return resolve;
}

/* 客户目录型素材（PPT 页 png / 外发案例卡 png）：表格里只列了前几张或干脆没列，
 * 一律以素材树为准，避免「表格截断 → 页面少图」 */
const CUSTOMER_DIRS = {
  slide1: '最佳实践弹药库/风格1-AI实践PPT页',
  slide2: '最佳实践弹药库/风格2-AI实践PPT页',
  cards: '最佳实践弹药库/外发案例卡（中英版）'
};
function folderExtras(files) {
  const out = {};
  Object.keys(CUSTOMER_DIRS).forEach(function (kind) {
    const base = CUSTOMER_DIRS[kind] + '/';
    const byCust = new Map();
    files.forEach(function (f) {
      if (f.rel.indexOf(base) !== 0) return;
      const seg = f.rel.slice(base.length).split('/');
      if (seg.length !== 2) return;
      if (!byCust.has(seg[0])) byCust.set(seg[0], []);
      byCust.get(seg[0]).push(f);
    });
    byCust.forEach(function (list) { list.sort(function (a, b) { return a.name.localeCompare(b.name, 'zh', { numeric: true }); }); });
    out[kind] = byCust;
  });
  return out;
}

/* ---------------- 表格 → 条目 ---------------- */
function headerCells(rows) {
  const r = rows && rows[0];
  return (r && r.cells) || [];
}
/* 固定列位 + 表头纠偏：列序变了也不至于把 PPT 读成逐字稿 */
function pickCols(head, cols, heads) {
  const out = {};
  Object.keys(cols).forEach(function (k) {
    const want = heads[k];
    if (!want) { out[k] = cols[k]; return; }
    if (String(head[cols[k]] || '').trim() === want) { out[k] = cols[k]; return; }
    const at = head.findIndex(function (h) { return String(h || '').trim() === want; });
    out[k] = at >= 0 ? at : cols[k];
  });
  return out;
}
function cell(row, cols, key) {
  const i = cols[key];
  return i == null ? '' : String((row.cells || [])[i] == null ? '' : row.cells[i]).trim();
}

/* 一张表 → 原始条目（只做字段归一，素材留给 attachAssets 解析） */
function mapPractice(row, cols) {
  return {
    customer: clean(cell(row, cols, 'customer'), 40),
    title: clean(cell(row, cols, 'title'), 160),
    pr: clean(cell(row, cols, 'pr'), 20),
    scenes: parseList(cell(row, cols, 'scenes')).map(function (s) { return clean(s, 20); }),
    industry: clean(cell(row, cols, 'industry'), 20),
    owner: clean(cell(row, cols, 'owner'), 20),
    date: normDate(cell(row, cols, 'date')),
    article: /^https?:\/\//.test(cell(row, cols, 'article')) ? cell(row, cols, 'article') : '',
    decl: {
      transcript: parseList(cell(row, cols, 'transcript')),
      html: parseList(cell(row, cols, 'html')),
      deck1: parseList(cell(row, cols, 'deck1')),
      deckEdit: parseList(cell(row, cols, 'deckEdit')),
      deck2: parseList(cell(row, cols, 'deck2')),
      slide1: parseList(cell(row, cols, 'slide1')),
      slide2: parseList(cell(row, cols, 'slide2')),
      cards: parseList(cell(row, cols, 'cards'))
    }
  };
}
function mapScene(row, cols) {
  return {
    customer: clean(cell(row, cols, 'customer'), 40),
    scene: clean(cell(row, cols, 'scene'), 60),
    tags: parseList(cell(row, cols, 'tags')).map(function (s) { return clean(s, 20); }),
    industry: clean(cell(row, cols, 'industry'), 20),
    roles: parseList(cell(row, cols, 'roles')).map(function (s) { return clean(s, 20); }),
    prompt: String(cell(row, cols, 'prompt') || '').slice(0, 6000),
    tryUrl: /^https?:\/\//.test(cell(row, cols, 'tryUrl')) ? cell(row, cols, 'tryUrl') : '',
    decl: {
      gif: parseList(cell(row, cols, 'gif')),
      html: parseList(cell(row, cols, 'html')),
      video: parseList(cell(row, cols, 'video'))
    }
  };
}
/* 单项素材组：按类目优先在自己的子目录里找（同名文件跨目录时，如 风格1/风格2 的
 * 「X-AI实践.pptx」只差大小写，落在同一 byName 桶里，必须靠目录 hint 区分） */
const PRACTICE_HINT = {
  transcript: '最佳实践弹药库/销售三分钟逐字稿/',
  html: '最佳实践弹药库/AI实践html/',
  deck1: '最佳实践弹药库/风格1-AI实践PPT/',
  deckEdit: '最佳实践弹药库/风格1-AI实践PPT（可编辑）/',
  deck2: '最佳实践弹药库/风格2-AI实践PPT/'
};
const SCENE_HINT = {
  gif: '场景实践案例库/场景示例效果GIF/',
  html: '场景实践案例库/场景还原产物/',
  video: '场景实践案例库/操作视频/'
};
function attach(decl, resolve, hints, fallback) {
  const out = {};
  Object.keys(decl || {}).forEach(function (k) {
    const hint = (hints && hints[k]) || fallback;
    out[k] = (decl[k] || []).map(function (n) { return resolve(n, hint); }).filter(Boolean);
  });
  return out;
}

function buildPractices(rows, cols, resolve, extras) {
  const out = [];
  (rows || []).slice(1).forEach(function (row, i) {
    const p = mapPractice(row, cols);
    if (!p.customer) return;
    if (!p.title && !Object.keys(p.decl).some(function (k) { return p.decl[k].length; })) return;
    const assets = attach(p.decl, resolve, PRACTICE_HINT, '最佳实践弹药库');
    /* 客户目录型素材以目录为准：先目录、再表格里能对上的（表格可能漏列或截断） */
    Object.keys(CUSTOMER_DIRS).forEach(function (kind) {
      const list = (extras[kind] && extras[kind].get(p.customer)) || [];
      const fromDir = list.map(function (f) { return resolve.entryOf(f); }).filter(Boolean);
      const seen = {};
      assets[kind] = fromDir.concat(assets[kind] || []).filter(function (a) {
        if (seen[a.token]) return false;
        seen[a.token] = true; return true;
      });
    });
    const n = Object.keys(assets).reduce(function (a, k) { return a + assets[k].length; }, 0);
    if (!p.title && !n) return;
    delete p.decl;
    p.id = 'p' + (i + 2);
    p.assets = assets;
    out.push(p);
  });
  return out;
}
function buildScenes(rows, cols, resolve) {
  const out = [];
  (rows || []).slice(1).forEach(function (row, i) {
    const s = mapScene(row, cols);
    if (!s.customer || !s.scene) return;
    s.id = 's' + (i + 2);
    s.assets = attach(s.decl, resolve, SCENE_HINT, '场景实践案例库');
    delete s.decl;
    out.push(s);
  });
  return out;
}
/* 客户索引：两表并集，用于页头筛选与「同一客户的实践 ↔ 场景」互链 */
function buildCustomers(practices, scenes) {
  const m = new Map();
  function put(name, industry) {
    if (!name) return null;
    if (!m.has(name)) m.set(name, { name: name, industry: industry || '', practices: 0, scenes: 0 });
    const it = m.get(name);
    if (!it.industry && industry) it.industry = industry;
    return it;
  }
  practices.forEach(function (p) { const it = put(p.customer, p.industry); if (it) it.practices += 1; });
  scenes.forEach(function (s) { const it = put(s.customer, s.industry); if (it) it.scenes += 1; });
  const list = Array.from(m.values());
  const order = new Map(list.map(function (c) { return [c.name, c]; }));
  scenes.forEach(function (s) {
    const c = order.get(s.customer);
    s.hasPractice = !!(c && c.practices);
  });
  return list.sort(function (a, b) { return (b.practices + b.scenes) - (a.practices + a.scenes) || a.name.localeCompare(b.name, 'zh'); });
}

/* ---------------- 本机补充案例 ----------------
 * 官方弹药库 Excel 没收录、但本机已有材料的案例：按条目登记客户 / 标题 / 场景标签与素材，
 * 素材给 path（相对案例根目录，支持 ~ 与绝对路径）或 name（按素材树反查）；PDF 可给 page 定位。
 * 沿用 token 索引与 /artifact/<token> 预览，素材不复制不转码。 */
function loadExtras(src) {
  const want = src && typeof src.extras === 'string' && src.extras.trim() ? src.extras.trim() : '';
  const fp = want ? path.resolve(path.join(__dirname, '..'), homePath(want)) : EXTRAS_DEFAULT;
  if (!fs.existsSync(fp)) return { file: '', practices: [], scenes: [], error: '' };
  try {
    const doc = JSON.parse(fs.readFileSync(fp, 'utf8'));
    return {
      file: fp,
      practices: Array.isArray(doc.practices) ? doc.practices : [],
      scenes: Array.isArray(doc.scenes) ? doc.scenes : [],
      error: ''
    };
  } catch (e) {
    return { file: fp, practices: [], scenes: [], error: (e && e.message) || '解析失败' };
  }
}

/* 条目 → 渲染图文件名：客户+标题哈希，条目顺序变了也不会串图（qwc_media.js 用同一套命名） */
function extrasKey(raw, i) {
  const base = String((raw && raw.customer) || '').trim() + '|' + String((raw && raw.title) || '').trim();
  const slug = base.replace(/[^\w\u4e00-\u9fa5]+/g, '').slice(0, 18);
  return (slug || 'x' + (i + 1)) + '-' + crypto.createHash('sha1').update(base).digest('hex').slice(0, 8);
}

function extraAsset(decl, resolve, root) {
  if (!decl || typeof decl !== 'object') return null;
  let hit = null;
  if (typeof decl.path === 'string' && decl.path.trim()) {
    const abs = path.resolve(root, homePath(decl.path.trim()));
    const name = path.basename(abs);
    hit = resolve.entryOf({ abs: abs, rel: path.relative(root, abs), name: name, ext: path.extname(name).toLowerCase() });
  } else if (typeof decl.name === 'string' && decl.name.trim()) {
    hit = resolve(decl.name.trim(), '');
  }
  if (!hit) return null;
  const page = Number(decl.page);
  if (isFinite(page) && page > 0) hit.page = Math.floor(page);
  if (typeof decl.title === 'string' && decl.title.trim()) hit.title = clean(decl.title, 80);
  return hit;
}

function buildExtras(list, resolve, root, missing, mediaDir) {
  const out = [];
  const media = mediaDir || EXTRAS_MEDIA;
  (list || []).forEach(function (raw, i) {
    if (!raw || typeof raw !== 'object') return;
    const customer = clean(raw.customer, 40);
    const title = clean(raw.title, 160);
    if (!customer || !title) return;
    const assets = {};
    Object.keys(raw.assets || {}).forEach(function (k) {
      const got = (Array.isArray(raw.assets[k]) ? raw.assets[k] : [])
        .map(function (d) { return extraAsset(d, resolve, root); }).filter(Boolean);
      if (got.length) assets[k] = got;
    });
    /* 展示图：qwc_media.js 从原始材料取的那一帧（PDF 页 / PPT 页截图 / Demo 首屏），
     * 挂成「案例页」素材，卡片封面与弹层预览都走它 */
    const png = path.join(media, extrasKey(raw, i) + '.png');
    if (fs.existsSync(png)) {
      const first = (raw.assets && (raw.assets.pdf || raw.assets.deck || raw.assets.html)) || [];
      const label = (first[0] && clean(first[0].title, 80)) || (title + ' 案例页');
      const shot = extraAsset({ path: png, title: label }, resolve, root);
      if (shot) assets.page = [shot];
    }
    if (!Object.keys(assets).length) {
      (missing || []).push(customer + '（本机补充条目无可读素材）');
      return;
    }
    out.push({
      id: 'x' + (i + 1),
      origin: 'local',
      customer: customer,
      title: title,
      pr: clean(raw.pr, 20),
      scenes: (Array.isArray(raw.scenes) ? raw.scenes : []).map(function (s) { return clean(s, 20); }).filter(Boolean),
      industry: clean(raw.industry, 20),
      owner: clean(raw.owner, 20),
      date: normDate(raw.date),
      article: /^https?:\/\//.test(String(raw.article || '')) ? String(raw.article) : '',
      assets: assets
    });
  });
  return out;
}

/* ---------------- 来源定位 ---------------- */
function findXlsx(root, want) {
  if (want) {
    const fp = path.join(root, want);
    return fs.existsSync(fp) ? fp : '';
  }
  let names = [];
  try {
    names = fs.readdirSync(root, { withFileTypes: true })
      .filter(function (d) { return d.isFile() && /\.xlsx$/i.test(d.name) && d.name[0] !== '~' && d.name.indexOf('.~') !== 0; })
      .map(function (d) { return d.name; });
  } catch (e) { return ''; }
  return names.length === 1 ? path.join(root, names[0]) : '';
}
function findAssets(root, xlsxName, want) {
  if (want) {
    const p = path.join(root, want);
    return fs.existsSync(p) && fs.statSync(p).isDirectory() ? p : '';
  }
  const guess = path.join(root, xlsxName.replace(/\.xlsx$/i, '') + '-FILE');
  if (fs.existsSync(guess) && fs.statSync(guess).isDirectory()) return guess;
  try {
    const dirs = fs.readdirSync(root, { withFileTypes: true }).filter(function (d) { return d.isDirectory() && d.name[0] !== '.'; });
    return dirs.length === 1 ? path.join(root, dirs[0].name) : '';
  } catch (e) { return ''; }
}

function main() {
  const cfg = readJson(CONFIG, null);
  const src = cfg && cfg.source && typeof cfg.source === 'object' ? cfg.source : null;
  if (!src || !src.root) {
    console.log(JSON.stringify({ ok: false, status: 'unconfigured', note: '未配置 tools/qwc.json（复制 .example 填写 root；缺失时页面隐藏）' }));
    process.exit(0);
  }
  const started = Date.now();
  const root = homePath(src.root);
  const xlsxPath = findXlsx(root, src.xlsx);
  if (!xlsxPath) {
    console.log(JSON.stringify({ ok: false, status: 'unconfigured', note: '素材目录下未找到唯一 xlsx：' + tilde(root) }));
    process.exit(0);
  }
  const assetsDir = findAssets(root, path.basename(xlsxPath), src.assets);
  if (!assetsDir) {
    console.log(JSON.stringify({ ok: false, status: 'unconfigured', note: '未找到素材子树（<xlsx名>-FILE）：' + tilde(root) }));
    process.exit(0);
  }

  const now = nowIso();
  const missing = [];
  const indexMap = {};
  const files = scanTree(assetsDir);
  const resolve = makeResolver(files, indexMap, missing);

  const sheets = [XLSX.readXlsx(xlsxPath)];
  const wantNames = Object.assign({}, DEFAULT_SHEETS, src.sheets || {});
  const sheetOf = function (name) {
    const s = sheets[0].filter(function (x) { return x.name === name; })[0];
    return s && s.rows && s.rows.length > 1 ? s : null;
  };
  const pSheet = sheetOf(wantNames.practices);
  const sSheet = sheetOf(wantNames.scenes);
  if (!pSheet && !sSheet) {
    console.log(JSON.stringify({ ok: false, status: 'error', note: 'xlsx 内未找到预期工作表：' + wantNames.practices + ' / ' + wantNames.scenes }));
    process.exit(0);
  }

  const pCols = pickCols(headerCells(pSheet && pSheet.rows), PRACTICE_COLS, PRACTICE_HEADS);
  const sCols = pickCols(headerCells(sSheet && sSheet.rows), SCENE_COLS, SCENE_HEADS);
  const extras = loadExtras(src);
  const supplement = buildExtras(extras.practices, resolve, root, missing);
  const practices = (pSheet ? buildPractices(pSheet.rows, pCols, resolve, folderExtras(files)) : []).concat(supplement);
  const scenes = sSheet ? buildScenes(sSheet.rows, sCols, resolve) : [];
  const customers = buildCustomers(practices, scenes);

  const linked = Object.keys(indexMap).length;
  const notes = [];
  if (missing.length) notes.push('素材缺失 ' + missing.length + ' 个：' + missing.slice(0, MAX_MISSING).join('、') + (missing.length > MAX_MISSING ? ' 等' : ''));
  if (!pSheet) notes.push('缺工作表：' + wantNames.practices);
  if (!sSheet) notes.push('缺工作表：' + wantNames.scenes);
  if (extras.error) notes.push('本机补充解析失败：' + extras.error);
  else if (supplement.length) notes.push('本机补充案例 ' + supplement.length + ' 条');

  const snap = {
    fetchedAt: now,
    status: missing.length ? 'degraded' : 'ok',
    note: notes.join('；'),
    source: { root: tilde(root), xlsx: path.basename(xlsxPath), assets: path.basename(assetsDir), extras: extras.file ? path.basename(extras.file) : '' },
    stats: { practices: practices.length, scenes: scenes.length, customers: customers.length, files: files.length, linked: linked, missing: missing.length, supplement: supplement.length },
    customers: customers,
    practices: practices,
    scenes: scenes
  };

  atomicWrite(OUT_INDEX, JSON.stringify({ version: 1, updatedAt: now, items: indexMap }, null, 1));
  atomicWrite(OUT_JS, 'window.__QWC__ = ' + JSON.stringify(snap) + ';\n');
  atomicWrite(OUT_JSON, JSON.stringify(snap, null, 2));
  console.log(JSON.stringify({
    ok: true, status: snap.status, practices: practices.length, scenes: scenes.length,
    customers: customers.length, files: Object.keys(indexMap).length,
    linked: linked, missing: missing.length, ms: Date.now() - started
  }));
}

if (require.main === module) {
  try { main(); } catch (e) {
    console.log(JSON.stringify({ ok: false, status: 'error', note: '采集失败（保留旧快照）：' + (e && e.message) }));
    process.exit(1);
  }
}

module.exports = { parseList, normDate, pickCols, mapPractice, mapScene, buildPractices, buildScenes, buildCustomers, loadExtras, buildExtras, extrasKey, EXTRAS_MEDIA, PRACTICE_COLS, SCENE_COLS };
