#!/usr/bin/env node
/*
 * AI×工业软件聚合 → data/industry.js（window.__INDUSTRY__）+ data/industry.json
 *
 * 三路来源（全部只读、本机）：
 *   curated  tools/industry.json：客户画像 / 工作沉淀 / 行业案例 / 沙龙案例与视频映射（个人配置，模板 .example 入库）
 *   history  Qoder 会话自动发现：~/.qoder/projects + ~/.qoderwork/projects 下一层 <session>.jsonl，
 *            只读文件头尾片段（不读全文、不落原文），按工业软件词表打分；命中会话进「工作沉淀」，
 *            标 auto:true；curated 里用 session:<short> 引用的条目以人工口径为准。
 *            产物：transcript 里 Write/Edit/... 的落盘路径 + ~/Documents/Qoder/<day>/<short>/ 导出目录，
 *            token→真身索引写 data/artifacts.index.json（gitignore），预览走桥 /artifact/<token>。
 *   videos   tools/industry.json videos.dirs 独立挂载（复用 videomount 口径，但不进案例库视频列表），
 *            按 salon.videos[].file 匹配出 token / 时长 / 大小，播放走桥 /media/video/<token>。
 *
 * 护栏：不存会话原文、不存绝对路径（cwd 折成 ~）、不复制视频本体；产物快照只留 token/名称/大小，
 * 绝对路径只在本机索引里；工具/配置缺失时保留旧快照并退出 0。
 * 用法：node tools/fetch/industry_fetch.js [--discover=0]
 */
'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const VM = require('../../scripts/lib/videomount.js');

const ROOT = path.join(__dirname, '..', '..');
const CONFIG = path.join(__dirname, '..', 'industry.json');
const OUT_JS = path.join(ROOT, 'data', 'industry.js');
const OUT_JSON = path.join(ROOT, 'data', 'industry.json');
const CACHE = path.join(ROOT, 'data', 'industry.cache.json');
/* 解析口径变更时递增，旧缓存自动作废重扫 */
const CACHE_VERSION = 8;
const HEAD_BYTES = 256 * 1024;
const TAIL_BYTES = 64 * 1024;
const MAX_CACHE = 8000;

/* 会话产物：transcript 里的写文件工具调用 + ~/Documents/Qoder/<day>/<short>/ 导出目录。
 * token = sha1(realpath) 前 12 位，桥 /artifact/<token> 反查 data/artifacts.index.json；
 * 快照里只有 token/名称/大小，绝对路径只落本机索引（gitignore）。 */
const ART_INDEX = path.join(ROOT, 'data', 'artifacts.index.json');
const ART_EXT = ['.md', '.html', '.htm', '.pdf', '.pptx', '.docx', '.xlsx', '.csv', '.txt', '.json', '.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg'];
const ART_MAX_BYTES = 64 * 1024 * 1024;
const MAX_ARTS = 20;
const ART_DENY = /(?:^|\/)(?:\.env[^/]*|\.ssh|\.aws|\.git|node_modules|Library|tools\/industry\.json|tools\/cases\.json)(?:\/|$)|(?:^|\/)\.qoder(?:work)?\/projects(?:\/|$)|\.(?:pem|key|p12|keystore)$/i;
const ART_INDEX_MAP = {};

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
  let t = String(s || '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/<[^>]{0,200}>/g, ' ')
    .replace(/https?:\/\/\S+/g, '[链接]')
    .replace(/&[a-z]+;/gi, ' ')
    .replace(/\s+/g, ' ').trim();
  if (max && t.length > max) t = t.slice(0, max) + '…';
  return t;
}
/* 会话首条人类消息常带工具注入的环境块 / 待办回显：只取可读标题，不把机器前缀当主题 */
function headlineOf(s) {
  let t = String(s || '').split('\n')[0].trim();
  t = t.replace(/^(?:Your questions have been answered|Successfully updated the todo list\.[^:]*:)\s*/i, '');
  t = t.split(/\s+(?:User environment\b|Environment\s*—|Working directory:|Timezone:|Locale:|OS:)/i)[0];
  /* 弹窗作答会落成 `问题"="选项",` 的序列化片段，只留问题本身 */
  t = t.split('"="')[0].replace(/^[:\s"'“”]+|[:\s"'“”]+$/g, '').trim();
  return clean(t, 110);
}
/* Qoder 会话 timestamp 可能是 ISO 字符串，也可能是 10/13 位 epoch */
function dateOf(ts) {
  const s = String(ts || '').trim();
  if (/^\d{10}$/.test(s)) return new Date(+s * 1000).toISOString().slice(0, 10);
  if (/^\d{13}$/.test(s)) return new Date(+s).toISOString().slice(0, 10);
  return s.slice(0, 10);
}

/* ---------------- 词表与打分 ---------------- */
/* 名称 / 权重（重复命中按 3 次封顶，避免一篇文档灌满分数） */
const TERMS = [
  { k: '工业软件', re: /工业软件/g, w: 10 },
  { k: 'CAD', re: /\bCAD\b/gi, w: 7 },
  { k: 'CAE', re: /\bCAE\b/gi, w: 7 },
  { k: 'CAM', re: /\bCAM\b/gi, w: 6 },
  { k: 'PLM', re: /\bPLM\b/gi, w: 7 },
  { k: 'PDM', re: /\bPDM\b/gi, w: 5 },
  { k: 'MOM', re: /\bMOM\b/gi, w: 6 },
  { k: 'MES', re: /\bMES\b/gi, w: 6 },
  { k: 'EDA', re: /\bEDA\b/gi, w: 5 },
  { k: '几何内核', re: /几何(?:内核|引擎)/g, w: 10 },
  { k: '约束求解', re: /约束求解/g, w: 8 },
  { k: 'CrownCAD', re: /CrownCAD|皇冠\s*CAD/gi, w: 10 },
  { k: '示例客户辛软件', re: /示例客户辛软件|示例软件/g, w: 9 },
  { k: 'DGM', re: /\bDGM\b/g, w: 6 },
  { k: 'HTGC', re: /\bHTGC\b/g, w: 6 },
  { k: 'SolidWorks', re: /\bSolid\s?Works\b/gi, w: 9 },
  { k: 'CATIA', re: /\bCATIA\b/gi, w: 9 },
  { k: 'Creo', re: /\bCreo\b/gi, w: 7 },
  { k: 'NX/UG', re: /\b(?:NX|UG)\b/gi, w: 4 },
  { k: 'Onshape', re: /\bOnshape\b/gi, w: 7 },
  { k: 'Fusion 360', re: /\bFusion\s*360\b/gi, w: 7 },
  { k: 'AutoCAD', re: /\bAutoCAD\b/gi, w: 6 },
  { k: 'FreeCAD', re: /\bFreeCAD\b/gi, w: 7 },
  { k: '3DEXPERIENCE', re: /3DEXPERIENCE/gi, w: 7 },
  { k: 'nTop', re: /\bnTop(?:ology)?\b/gi, w: 7 },
  { k: '拓扑优化', re: /拓扑优化/g, w: 7 },
  { k: '生成式设计', re: /生成式设计/g, w: 5 },
  { k: '参数化', re: /参数化(?:建模|设计)/g, w: 5 },
  { k: '增材制造', re: /增材制造|3D\s*打印/gi, w: 4 },
  { k: '数字孪生', re: /数字孪生/g, w: 3 },
  { k: '仿真', re: /仿真/g, w: 2 },
  { k: 'CAX', re: /\bCAX\b/gi, w: 5 },
  { k: 'Text-to-CAD', re: /Text2Script|Text-to-CAD/gi, w: 7 },
  { k: '零件检索', re: /零件(?:库|检索)/g, w: 3 },
  { k: '工业设计', re: /工业设计/g, w: 5 }
];
const STRONG = new Set(['工业软件', '几何内核', '示例客户辛软件', 'CrownCAD', 'SolidWorks', 'CATIA', 'Creo', 'Onshape', 'Fusion 360', 'AutoCAD', 'FreeCAD', '3DEXPERIENCE', 'nTop', 'Text-to-CAD']);

function scoreText(text) {
  const hits = {};
  let score = 0;
  TERMS.forEach(function (t) {
    t.re.lastIndex = 0;
    const n = (String(text || '').match(t.re) || []).length;
    if (!n) return;
    hits[t.k] = Math.min(n, 3);
    score += Math.min(n, 3) * t.w;
  });
  return { score, hits };
}

/* ---------------- 会话读取（头尾片段，不读全文） ---------------- */
const INJECT = /^(?:Base directory for this skill|This session is being continued|<system-reminder>|<command-message>|The user selected the following skills|#\s*$)|DWS_RUNTIME_CONTRACT|SKILL\.md\s*$/;
function readSlice(fp, size) {
  let fd;
  try { fd = fs.openSync(fp, 'r'); } catch (e) { return ''; }
  try {
    const len = Math.min(size, HEAD_BYTES);
    const b = Buffer.alloc(len);
    const n = fs.readSync(fd, b, 0, len, 0);
    let out = b.slice(0, n).toString('utf8');
    if (size > HEAD_BYTES + TAIL_BYTES) {
      const tlen = Math.min(TAIL_BYTES, size - HEAD_BYTES);
      const tb = Buffer.alloc(tlen);
      const tn = fs.readSync(fd, tb, 0, tlen, size - tlen);
      out += '\n' + tb.slice(0, tn).toString('utf8');
    }
    return out;
  } finally { try { fs.closeSync(fd); } catch (e) { /* 已关 */ } }
}
function textOfContent(c) {
  if (typeof c === 'string') return c;
  if (Array.isArray(c)) return c.map(function (x) { return x && (x.text || x.content || ''); }).join('\n');
  return '';
}
/* 工具结果也以 type:"user" 落盘（tool_result / toolUseResult），不属于人类发言 */
function isToolResult(o) {
  if (o && o.toolUseResult) return true;
  const c = o && o.message && o.message.content;
  return Array.isArray(c) && c.some(function (x) { return x && x.type === 'tool_result'; });
}
/* 会话里真正写过盘的路径（Write/Edit/NotebookEdit/...）；Bash 里的重定向无法可靠判定，不收 */
const WRITE_TOOL = /write|edit|replace|create_file|apply_patch|notebook/i;
function writePathsOf(o) {
  const c = o && o.message && o.message.content;
  if (!Array.isArray(c)) return [];
  const out = [];
  c.forEach(function (item) {
    if (!item || item.type !== 'tool_use') return;
    const inp = item.input || {};
    /* present_files 是 QoderWork 的产物呈现工具，files[].file_path 就是本轮交出的文件 */
    if (/present_files/i.test(String(item.name || ''))) {
      (Array.isArray(inp.files) ? inp.files : []).forEach(function (f) {
        if (f && typeof f.file_path === 'string' && f.file_path[0] === '/') out.push(f.file_path);
      });
      return;
    }
    if (!WRITE_TOOL.test(String(item.name || ''))) return;
    const p = inp.file_path || inp.path || inp.notebook_path;
    if (typeof p === 'string' && p[0] === '/') out.push(p);
  });
  return out;
}
function tokenOfPath(real) {
  return crypto.createHash('sha1').update(real).digest('hex').slice(0, 12);
}
/* 单个文件 → 产物条目；扩展名 / 敏感路径 / 体积任一不合规返回 null */
function artEntry(p) {
  let real, st;
  try { real = fs.realpathSync(p); st = fs.statSync(real); } catch (e) { return null; }
  if (!st.isFile() || !st.size || st.size > ART_MAX_BYTES) return null;
  if (ART_DENY.test(real)) return null;
  const ext = path.extname(real).toLowerCase();
  if (ART_EXT.indexOf(ext) < 0) return null;
  const name = path.basename(real);
  let title = name.replace(/\.[^.]+$/, '');
  if (ext === '.html' || ext === '.htm') {
    try {
      const head = fs.readFileSync(real, 'utf8').slice(0, 8000);
      const m = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(head);
      if (m && clean(m[1], 80)) title = clean(m[1], 80);
    } catch (e) { /* 用文件名 */ }
  }
  return { token: tokenOfPath(real), name: name, title: clean(title, 80), ext: ext.slice(1), size: st.size, path: real };
}
function dedupeArts(list) {
  const out = [], seen = {};
  (list || []).forEach(function (a) {
    if (!a || !a.token || seen[a.token]) return;
    seen[a.token] = true; out.push(a);
  });
  return out.slice(0, MAX_ARTS);
}
/* curated 会话读全文找写文件调用：头尾切片会漏掉中段的 Write/Edit（大 transcript 常见） */
function fullArtifacts(fp, st) {
  if (!st || st.size > 32 * 1024 * 1024) return [];
  let raw;
  try { raw = fs.readFileSync(fp, 'utf8'); } catch (e) { return []; }
  const arts = [], seen = {};
  for (const line of raw.split('\n')) {
    if (line.indexOf('tool_use') < 0 && line.indexOf('present_files') < 0) continue;
    let o;
    try { o = JSON.parse(line); } catch (e) { continue; }
    for (const p of writePathsOf(o)) {
      const a = artEntry(p);
      if (!a || seen[a.token]) continue;
      seen[a.token] = true; arts.push(a);
      if (arts.length >= MAX_ARTS) return arts;
    }
  }
  return arts;
}
/* 内部条目 → 快照条目，同时把真身路径登记进桥索引 */
function registerArts(list) {
  const arts = dedupeArts(list);
  arts.forEach(function (a) {
    if (a.path) ART_INDEX_MAP[a.token] = { path: a.path, name: a.name, size: a.size };
  });
  return arts.map(function (a) {
    return { token: a.token, name: a.name, title: a.title, ext: a.ext, size: a.size };
  });
}
/* user 类型的条目里混着工具回显（ls/grep/JSON/命令输出），不能拿来当标题或摘要 */
const NOISE = /^(?:total\s+\d|[-dl][rwxStTs-]{9}|(?:drwx|-rw)[-\w@+]{0,12}\s|\{|\[|Chunk ID:|Wall time:|Process exited|Output:|<|Successfully updated the todo list|Web search results for query|Your questions have been answered)/;
function isNoise(t) {
  const s = String(t || '').trim();
  if (!s) return true;
  return NOISE.test(s);
}
function analyzeFile(fp, st) {
  const raw = readSlice(fp, st.size);
  const lines = raw.split('\n');
  const humans = [], usable = [], writes = [];
  let cwd = '', firstTs = '', lastTs = '';
  for (const line of lines) {
    const s = line.trim();
    if (!s || s[0] !== '{') continue;
    let o;
    try { o = JSON.parse(s); } catch (e) { continue; }
    if (o.cwd && !cwd) cwd = String(o.cwd);
    const ts = o.timestamp || o.time || '';
    if (ts) { if (!firstTs) firstTs = ts; lastTs = ts; }
    writePathsOf(o).forEach(function (p) { if (writes.length < 120) writes.push(p); });
    if (o.type !== 'user' || isToolResult(o)) continue;
    if (humans.length >= 12) continue;
    const t = textOfContent(o.message && o.message.content).trim();
    if (!t || t.length < 4) continue;
    if (INJECT.test(t)) continue;
    humans.push(t.slice(0, 4000));
    if (!isNoise(t)) usable.push(t.slice(0, 4000));
  }
  const joined = usable.join('\n');
  const scored = scoreText(joined + '\n' + cwd);
  const title = headlineOf(usable[0] || humans[0] || '');
  const summary = clean(usable.filter(function (t) { return headlineOf(t) !== title; })[0] || '', 150);
  const artifacts = [];
  for (const p of writes) {
    if (artifacts.length >= MAX_ARTS) break;
    const a = artEntry(p);
    if (a) artifacts.push(a);
  }
  return {
    score: scored.score, hits: scored.hits, cwd: tilde(cwd), dir: cwd, ts: firstTs || lastTs,
    title: title, summary: summary, humans: humans.length,
    artifacts: dedupeArts(artifacts)
  };
}

function listSessions(roots) {
  const out = [], missing = [];
  roots.forEach(function (dir) {
    let ents;
    try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { missing.push(dir); return; }
    for (const d of ents) {
      if (!d.isDirectory() || d.name[0] === '.') continue;
      const sub = path.join(dir, d.name);
      let files;
      try { files = fs.readdirSync(sub, { withFileTypes: true }); } catch (e) { continue; }
      for (const f of files) {
        if (!f.isFile() || !f.name.endsWith('.jsonl')) continue;
        const fp = path.join(sub, f.name);
        let st;
        try { st = fs.statSync(fp); } catch (e) { continue; }
        if (st.size < 64) continue;
        out.push({ fp, size: st.size, mtimeMs: st.mtimeMs, sid: f.name.replace(/\.jsonl$/, ''), project: d.name });
      }
    }
  });
  return { sessions: out, missing };
}

/* ---------------- 工业相关性判定 ----------------
 * 自动发现只做线索：必须「标题」里有工业信号，避免正文偶然出现 CAD/仿真 就把无关会话收进来。
 * 放行条件：① 标题含强特征词（工业软件 / 厂商名 / 几何内核）；② 标题含 ≥2 个工业词；
 * ③ 标题含 1 个工业词且正文得分够高（如「工业设计软件 UG」）；④ 工作目录本身是工业主题。
 * 不按正文词表单独放行——那会把「布料特效 / FDE / 日报」这类顺带提到几何内核的会话误收进来。 */
function isIndustrial(a) {
  if (!a || !a.title) return false;
  if (a.score < 12) return false;
  const titleHits = scoreText(a.title).hits;
  const names = Object.keys(titleHits);
  if (names.some(function (n) { return STRONG.has(n); })) return true;
  if (names.length >= 2) return true;
  if (names.length >= 1 && a.score >= 25) return true;
  return /\b(?:CAD|CAE|PLM|MOM|MES|EDA)\b|工业软件|示例客户辛|CrownCAD/i.test(a.cwd || '');
}

function inferDomain(text) {
  const s = String(text || '');
  const D = [
    ['eda', /\bEDA\b|芯片|流片|布局布线|PPA/i],
    ['quality', /质检|视觉检测|缺陷|良品/],
    ['gis', /\bGIS\b|遥感|空间分析|地理/],
    ['mom', /\bMOM\b|\bMES\b|制造运营|车间|工艺编排|\bCAPP\b/],
    ['plm', /\bPLM\b|\bPDM\b|数字孪生|零部件|BOM|Teamcenter|Windchill/i],
    ['cae', /\bCAE\b|仿真|拓扑优化|Ansys|SimAI|多物理场/i],
    ['kernel', /几何内核|几何引擎|\bDGM\b|\bHTGC\b|约束求解|MCP|插件|工具链|Text2Script|Text-to-CAD/i],
    ['cad', /\bCAD\b|建模|Solid\s?Works|CATIA|Creo|Onshape|Fusion|AutoCAD|FreeCAD|CrownCAD|皇冠\s*CAD|参数化|工业设计/i]
  ];
  for (const [id, re] of D) if (re.test(s)) return id;
  return 'cad';
}
function inferKind(text) {
  const s = String(text || '');
  if (/POC|验证|打通/i.test(s)) return 'POC';
  if (/沙龙|分享|演讲|大会|分享材料/i.test(s)) return '分享';
  if (/培训|教程|手册|录屏/i.test(s)) return '培训';
  if (/调研|研究|全景|选型|案例清单|评估/i.test(s)) return '调研';
  if (/客户|示例客户辛|拜访|交流/i.test(s)) return '客户';
  if (/方案|架构|规划|蓝图/i.test(s)) return '方案';
  return '其他';
}

/* 工作区产物目录：
 *   ① ~/Documents/Qoder/<YYYY-MM-DD>/<short>/（导出/落盘副本）
 *   ② <cwd>/outputs/**（QoderWork 会话产物；transcript 里 often 只有 present_files 引用） */
function scanArtDir(dir, depth, out) {
  let ents;
  try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { return; }
  for (const f of ents) {
    if (f.name[0] === '.') continue;
    const fp = path.join(dir, f.name);
    if (f.isDirectory()) { if (depth > 0) scanArtDir(fp, depth - 1, out); }
    else if (f.isFile()) {
      const a = artEntry(fp);
      if (a) out.push(a);
    }
    if (out.length >= MAX_ARTS) return;
  }
}
function artifactsOf(sid, ts, cwd) {
  const short = String(sid).slice(0, 8);
  const day = dateOf(ts);
  const dirs = [];
  if (cwd && !ART_DENY.test(cwd)) dirs.push(path.join(cwd, 'outputs'));
  if (day) dirs.push(path.join(os.homedir(), 'Documents', 'Qoder', day, short));
  const base = path.join(os.homedir(), 'Documents', 'Qoder');
  let days = [];
  try { days = fs.readdirSync(base, { withFileTypes: true }).filter(d => d.isDirectory()).map(d => d.name); } catch (e) { days = []; }
  days.sort().reverse().slice(0, 20).forEach(function (d) {
    const p = path.join(base, d, short);
    if (dirs.indexOf(p) < 0) dirs.push(p);
  });
  const out = [];
  for (const dir of dirs) {
    scanArtDir(dir, 2, out);
    if (out.length >= MAX_ARTS) break;
  }
  return out;
}

/* ---------------- curated + 自动发现合并 ---------------- */
function loadCurated() {
  const cfg = readJson(CONFIG, null);
  if (!cfg || typeof cfg !== 'object') return null;
  if (/your-(?:bucket|group|domain)/.test(JSON.stringify(cfg))) return null;
  return cfg;
}

/* 同一工作区的重复会话（同标题 + 同 cwd）只留一条，避免一题六卡 */
function dedupeDiscovered(list) {
  const seen = {};
  return list.filter(function (d) {
    const k = String(d.title || '').toLowerCase().replace(/\s+/g, ' ').slice(0, 80) + '|' + String(d.cwd || '');
    const old = seen[k];
    if (old) { if ((d.turns || 0) > (old.turns || 0)) old.turns = d.turns; return false; }
    seen[k] = d; return true;
  });
}
/* 人工口径的产物名单与自动发现按文件名对齐：命中就用带 token 的真身，未命中保留名单 */
function mergeArtifacts(declared, found) {
  const base = (found || []).slice();
  if (!declared || !declared.length) return base.slice(0, MAX_ARTS);
  const out = [];
  declared.forEach(function (x) {
    const d = typeof x === 'string' ? { name: x } : (x || {});
    const name = String(d.name || d.title || '');
    const hit = base.filter(function (b) { return b.name === name || b.title === name || b.title === d.title; })[0];
    out.push(hit || { token: '', name: name, title: clean(d.title || name, 80), ext: String(d.ext || '').replace(/^\./, ''), size: +d.size || 0 });
  });
  base.forEach(function (b) { if (!out.some(function (o) { return o.token && o.token === b.token; })) out.push(b); });
  return out.slice(0, MAX_ARTS);
}
function mergeWorks(cfg, discovered, artsBySid) {  const curated = Array.isArray(cfg.works) ? cfg.works : [];
  const used = {};
  const bySid = {};
  discovered.forEach(function (d) { bySid[d.sessionId] = d; });
  const out = [];
  curated.forEach(function (w, i) {
    if (!w || !w.title) return;
    const sid = String(w.session || '').replace(/[^0-9a-zA-Z-]/g, '');
    const hit = sid ? (bySid[sid] || bySid[sid.slice(0, 8)]) : null;
    if (hit) used[hit.id] = true;
    const found = (hit && hit.artifacts) || (sid && artsBySid[sid.slice(0, 8)]) || [];
    out.push({
      id: 'w' + (i + 1), title: clean(w.title, 120), summary: clean(w.summary || (hit && hit.summary) || '', 240),
      domain: w.domain || (hit && hit.domain) || inferDomain(w.title + ' ' + (w.tags || []).join(' ')),
      kind: w.kind || inferKind(w.title + ' ' + (w.summary || '')),
      date: w.date || (hit && hit.date) || '', tags: (w.tags || []).slice(0, 8),
      session: hit ? { id: hit.sessionId, cwd: hit.cwd, turns: hit.turns } : null,
      artifacts: mergeArtifacts(w.artifacts, found), auto: false
    });
  });
  discovered.forEach(function (d) {
    if (used[d.id]) return;
    out.push({
      id: d.id, title: d.title, summary: d.summary, domain: d.domain, kind: d.kind, date: d.date,
      tags: Object.keys(d.hits).slice(0, 6), session: { id: d.sessionId, cwd: d.cwd, turns: d.turns },
      artifacts: d.artifacts, auto: true
    });
  });
  return out.sort(function (a, b) { return String(b.date || '').localeCompare(String(a.date || '')); });
}

function normalizeCases(cfg) {
  return (Array.isArray(cfg.cases) ? cfg.cases : []).filter(c => c && c.title).map(function (c, i) {
    return {
      id: String(c.id || 'c' + (i + 1)), title: clean(c.title, 140), domain: c.domain || inferDomain(c.title + ' ' + (c.tags || []).join(' ')),
      vendor: clean(c.vendor || '', 60), customer: clean(c.customer || '', 60), what: clean(c.what || '', 320),
      metrics: (c.metrics || []).map(function (m) { return clean(m, 60); }).slice(0, 5),
      year: String(c.year || ''), tags: (c.tags || []).slice(0, 8),
      links: (c.links || []).filter(l => l && l.url && /^https?:\/\//.test(l.url)).map(function (l) {
        return { label: clean(l.label || '来源', 40), url: l.url };
      }).slice(0, 4),
      note: clean(c.note || '', 240)
    };
  });
}

function buildSalon(cfg, videoSnap) {
  const s = cfg.salon;
  if (!s || typeof s !== 'object') return null;
  const videos = (Array.isArray(s.videos) ? s.videos : []).map(function (v, i) {
    const item = VMVIDEO(videoSnap, v.file);
    return {
      file: String(v.file || ''), title: clean(v.title || (item && item.title) || '', 120),
      desc: clean(v.desc || '', 260), steps: (v.steps || []).map(function (x) { return clean(x, 80); }).slice(0, 4),
      order: i + 1, id: item ? item.token : '', url: item ? '/media/video/' + item.token : '',
      cover: item && item.cover ? item.cover : '',
      dur: item && item.ext !== '.webm' ? VM.mp4Duration(item.abs) : null,
      size: item ? item.size : 0, mtime: item ? item.mtime : '',
      ext: item ? item.ext : '', group: item ? item.group : '',
      oss: item && item.oss ? { share: item.oss.share, open: item.oss.open } : null,
      missing: !item
    };
  });
  return {
    title: clean(s.title || '', 140), event: clean(s.event || '', 120), date: clean(s.date || '', 30),
    summary: clean(s.summary || '', 400),
    points: (s.points || []).map(function (x) { return clean(x, 120); }).slice(0, 6),
    guardrail: clean(s.guardrail || '', 240),
    videos: videos
  };
}
function VMVIDEO(snap, file) {
  const base = String(file || '').split('/').pop();
  const items = ((snap || {}).items) || [];
  return items.filter(function (v) { return String(v.file || '').split('/').pop() === base; })[0] || null;
}

function main() {
  const cfg = loadCurated();
  if (!cfg) {
    console.log(JSON.stringify({ ok: false, status: 'unconfigured', note: '未配置 tools/industry.json（复制 .example 填写；缺失时页面隐藏）' }));
    process.exit(0);
  }
  const started = Date.now();
  const now = nowIso();
  const notes = [];

  /* 1) 会话自动发现（可关：--discover=0 或 config.discover.enabled=false） */
  const flag = process.argv.find(a => a.indexOf('--discover=') === 0);
  const wantDiscover = flag ? flag.split('=')[1] !== '0' : !(cfg.discover && cfg.discover.enabled === false);
  const cache = readJson(CACHE, { version: CACHE_VERSION, files: {} });
  if (!cache.files || cache.version !== CACHE_VERSION) cache.files = {};
  cache.version = CACHE_VERSION;
  const roots = (Array.isArray(cfg.discover && cfg.discover.roots) && cfg.discover.roots.length
    ? cfg.discover.roots : ['~/.qoder/projects', '~/.qoderwork/projects']).map(homePath);
  let discovered = [], dStatus = 'off', dNote = '', scanned = 0;
  /* 会话清单无论如何都要列：curated 用 session 引用的条目即使没进自动发现，也要能拿到产物 */
  const ls = listSessions(roots);
  scanned = ls.sessions.length;
  const byShort = {};
  ls.sessions.forEach(function (s) {
    const k = s.sid.slice(0, 8);
    if (!byShort[k] || s.mtimeMs > byShort[k].mtimeMs) byShort[k] = s;
  });
  const aOf = function (s) {
    const old = cache.files[s.fp];
    if (old && old.m === s.mtimeMs && old.s === s.size && old.a) return old.a;
    try { return analyzeFile(s.fp, s); } catch (e) { return null; }
  };
  if (wantDiscover) {
    if (ls.missing.length === roots.length) { dStatus = 'degraded'; dNote = '会话目录不可读：' + ls.missing.map(tilde).join('、'); }
    else {
      dStatus = 'ok';
      if (ls.missing.length) notes.push('会话目录缺失：' + ls.missing.map(tilde).join('、'));
      const nextFiles = {};
      for (const s of ls.sessions) {
        const a = aOf(s);
        nextFiles[s.fp] = { m: s.mtimeMs, s: s.size, a: a };
        if (!a || !isIndustrial(a)) continue;
        const day = dateOf(a.ts);
        discovered.push({
          id: 'q-' + s.sid.slice(0, 8), sessionId: s.sid.slice(0, 8), title: a.title || ('Qoder 会话 ' + s.sid.slice(0, 8)),
          summary: a.summary, domain: inferDomain(a.title + ' ' + a.summary + ' ' + Object.keys(a.hits).join(' ')),
          kind: inferKind(a.title + ' ' + a.summary), date: day, cwd: a.cwd, turns: a.humans,
          hits: a.hits, score: a.score,
          artifacts: registerArts(dedupeArts(fullArtifacts(s.fp, s)
            .concat(a.artifacts || [], artifactsOf(s.sid, a.ts, a.dir))))
        });
      }
      const keys = Object.keys(nextFiles);
      if (keys.length > MAX_CACHE) {
        keys.sort(function (a, b) { return nextFiles[b].m - nextFiles[a].m; });
        keys.slice(MAX_CACHE).forEach(function (k) { delete nextFiles[k]; });
      }
      cache.files = nextFiles;
      cache.updatedAt = now;
      atomicWrite(CACHE, JSON.stringify(cache));
      if (cfg.discover && Array.isArray(cfg.discover.excludeSessions)) {
        const ex = {}; cfg.discover.excludeSessions.forEach(function (x) { ex[String(x).slice(0, 8)] = true; });
        discovered = discovered.filter(function (d) { return !ex[d.sessionId]; });
      }
      const before = discovered.length;
      discovered = dedupeDiscovered(discovered);
      dNote = '扫描 ' + scanned + ' 个会话，命中 ' + before + ' 个' + (before > discovered.length ? '（去重后 ' + discovered.length + '）' : '');
    }
  } else dNote = '配置已关闭自动发现';

  /* curated 里引用的会话：即使没进自动发现，也补产物的 token（没有会话文件则跳过） */
  const artsBySid = {};
  (Array.isArray(cfg.works) ? cfg.works : []).forEach(function (w) {
    const sid = String((w && w.session) || '').replace(/[^0-9a-zA-Z-]/g, '').slice(0, 8);
    if (!sid || artsBySid[sid]) return;
    const s = byShort[sid];
    if (!s) return;
    const a = aOf(s);
    if (!a) return;
    artsBySid[sid] = registerArts(dedupeArts(fullArtifacts(s.fp, s)
      .concat(a.artifacts || [], artifactsOf(s.sid, a.ts, a.dir))));
  });

  const works = mergeWorks(cfg, discovered, artsBySid);
  const cases = normalizeCases(cfg);

  /* 2) 沙龙视频：独立挂载（tools/industry.json videos），不混入案例库视频列表 */
  const vCfg = cfg.videos && Array.isArray(cfg.videos.dirs) && cfg.videos.dirs.length ? cfg.videos : null;
  const vSnap = vCfg ? VM.scan(ROOT, vCfg) : { status: 'unconfigured', note: '未配置 tools/industry.json videos.dirs', items: [], groups: [], count: 0 };
  /* 封面：刷新期抽帧（缓存按源 mtime），沙龙卡面当海报帧用；失败回落渐变底 */
  if ((vSnap.items || []).length) { VM.makeCovers(ROOT, vSnap.items); VM.stampCovers(ROOT, vSnap.items); }
  const videoSnap = {
    status: vSnap.status, note: vSnap.note || '', count: (vSnap.items || []).length, at: now,
    groups: vSnap.groups || [],
    items: (vSnap.items || []).map(function (it) {
      return { id: it.token, group: it.group, title: it.title, file: it.file, ext: it.ext, size: it.size, mtime: it.mtime, url: '/media/video/' + it.token };
    })
  };
  const salon = buildSalon(cfg, vSnap);
  if (salon && salon.videos.some(v => v.missing)) notes.push('沙龙视频未在挂载目录找到：' + salon.videos.filter(v => v.missing).map(v => v.file).join('、'));

  const profile = cfg.profile && typeof cfg.profile === 'object' ? {
    name: clean(cfg.profile.name || '', 60), pos: clean(cfg.profile.pos || '', 200),
    kernel: clean(cfg.profile.kernel || '', 260),
    customers: (cfg.profile.customers || []).map(function (x) { return clean(x, 30); }).slice(0, 20),
    lines: (cfg.profile.lines || []).map(function (x) { return { t: clean(x.t || '', 30), d: clean(x.d || '', 100) }; }).slice(0, 8),
    ai: (cfg.profile.ai || []).map(function (x) { return { t: clean(x.t || '', 40), d: clean(x.d || '', 120) }; }).slice(0, 8),
    entry: (cfg.profile.entry || []).map(function (x) { return { t: clean(x.t || '', 10), d: clean(x.d || '', 120) }; }).slice(0, 6)
  } : null;

  const status = vSnap.status === 'error' ? 'degraded' : 'ok';
  const snap = {
    fetchedAt: now, status: status, note: notes.join('；'),
    domains: cfg.domains || undefined,
    profile: profile,
    works: works,
    cases: cases,
    salon: salon,
    videos: videoSnap,
    discover: { status: dStatus, note: dNote, scanned: scanned, matched: discovered.length, roots: roots.map(tilde) }
  };
  /* domains 只作为可选覆盖，缺省由前端内置表提供 */
  if (!snap.domains) delete snap.domains;

  atomicWrite(ART_INDEX, JSON.stringify({ version: 1, updatedAt: now, items: ART_INDEX_MAP }));
  atomicWrite(OUT_JS, 'window.__INDUSTRY__ = ' + JSON.stringify(snap) + ';\n');
  atomicWrite(OUT_JSON, JSON.stringify(snap, null, 2));
  console.log(JSON.stringify({
    ok: true, status: status, works: works.length, curated: works.filter(w => !w.auto).length,
    auto: works.filter(w => w.auto).length, cases: cases.length,
    videos: videoSnap.count, salonVideos: salon ? salon.videos.filter(v => v.id).length : 0,
    sessions: scanned, artifacts: works.reduce(function (n, w) { return n + (w.artifacts || []).filter(a => a.token).length; }, 0),
    ms: Date.now() - started
  }));
}

if (require.main === module) main();

module.exports = { analyzeFile, scoreText, isIndustrial, inferDomain, inferKind, mergeWorks, normalizeCases, buildSalon, listSessions };
