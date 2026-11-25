#!/usr/bin/env node
/*
 * 凌云直上精品案例 → 内部案例索引（intel）
 *
 * 源：tools/lingyun.json 登记的两份宜搭「精品案例」导出 xlsx（新表是旧表的超集）
 * 产物：tools/case-index.json 里 id 以 ix-ly- 开头的条目（重跑整批替换，其余条目不动）
 *       data/lingyun.index.json（本机素材 / 封面图的 token → 真身路径，桥按 ART_INDEX_FILES 反查）
 *
 * 去重口径（材料级，2026-11-16 用户拍板）：
 *   1) 两份表按「创建时间+创建人」归并（同一宜搭实例），新表字段优先、相对下载地址补全域名；
 *   2) 跨实例正文去掉标点后完全相同、且客户归一同名的，合并为一条（森马、百胜各两版材料）；
 *   3) 同客户不同场景 / 不同版本各自保留，只在 note 里互指，不硬并。
 *
 * 口径：一律 C 仅内部（表单无对外授权字段），links 为内网宜搭地址 + 本机素材。
 * 用法：node tools/fetch/lingyun_import.js
 *       加 --dry 只看统计不写文件。
 */
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { readXlsx } = require('../../scripts/lib/xlsx.js');

const ROOT = path.join(__dirname, '..', '..');
const CONFIG = path.join(__dirname, '..', 'lingyun.json');
const SRC = path.join(ROOT, 'tools', 'case-index.json');
const ART = path.join(ROOT, 'data', 'lingyun.index.json');
const ID_PREFIX = 'ix-ly-';
const DRY = process.argv.indexOf('--dry') >= 0;

/* ---------------- 基础工具 ---------------- */
function homePath(p) {
  const s = String(p || '');
  return s === '~' || s.indexOf('~/') === 0 ? path.join(os.homedir(), s.slice(1)) : s;
}
function readJson(fp, fallback) {
  try { return JSON.parse(fs.readFileSync(fp, 'utf8')); } catch (e) { return fallback; }
}
function sha1(s) { return crypto.createHash('sha1').update(String(s)).digest('hex'); }
function ext(fp) { return (String(fp).match(/\.[a-z0-9]+$/i) || [''])[0].toLowerCase(); }
function fileSize(fp) {
  try { return fs.statSync(fp).size; } catch (e) { return 0; }
}
function mb(n) { return n >= 1024 * 1024 ? (n / 1024 / 1024).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB'; }
function nowStamp() {
  const d = new Date(), p = n => String(n).padStart(2, '0');
  const tz = -d.getTimezoneOffset(), sg = tz >= 0 ? '+' : '-';
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`
    + `${sg}${p(Math.floor(Math.abs(tz) / 60))}${p(Math.abs(tz) % 60)}`;
}
const normName = s => String(s || '').toLowerCase()
  .replace(/[\s·・\-_（）()【】\[\]「」“”"'’：:，,。.&、]/g, '');

/* ---------------- 读表 ---------------- */
function parseFiles(cell, host) {
  const s = String(cell == null ? '' : cell).trim();
  if (!s || s === '\\N') return [];
  const abs = u => (/^https?:\/\//i.test(u) ? u : (/^\//.test(u) ? host + u : u));
  if (s.charAt(0) === '[') {
    try {
      return JSON.parse(s).map(f => ({
        name: String(f.name || ''), url: abs(String(f.downloadUrl || '')),
        preview: abs(String(f.previewUrl || '')), uuid: String(f.fileUuid || '')
      })).filter(f => f.url || f.name);
    } catch (e) {
      return [{ name: '', url: abs(s), preview: '', uuid: '' }];
    }
  }
  const m = /originalFileName=([^&]+)/.exec(s);
  const fu = /fileName=([^&]+)/.exec(s);
  return [{ name: m ? decodeURIComponent(m[1]) : '', url: abs(s), preview: '', uuid: fu ? decodeURIComponent(fu[1]) : '' }];
}

function parseWorkbook(fp, host) {
  const sheet = readXlsx(fp)[0];
  if (!sheet) return [];
  const head = sheet.rows[0].cells.map(x => String(x).trim());
  const idx = {};
  head.forEach((h, i) => { if (h) idx[h] = i; });
  const pick = (cells, k) => (idx[k] == null ? '' : String(cells[idx[k]] == null ? '' : cells[idx[k]]).trim());
  const out = [];
  sheet.rows.slice(1).forEach(r => {
    const c = r.cells;
    const row = {
      formTitle: pick(c, '表单标题'), creator: pick(c, '创建人'), createdAt: pick(c, '创建时间'),
      modelType: pick(c, '模型类型'), scene: pick(c, '应用场景'), files: parseFiles(pick(c, '下载地址'), host),
      modelTags: pick(c, '模型标签'), modalTags: pick(c, '模态标签'), deployTags: pick(c, '部署标签'),
      ind1: pick(c, '行业'), ind2: pick(c, '二级行业'), ind3: pick(c, '三级行业'),
      caseName: pick(c, '案例名称'), team: pick(c, '案例团队'), owner: pick(c, '案例负责人'),
      from: path.basename(fp)
    };
    if (!row.formTitle && !row.scene && !row.files.length) return;
    if (!row.createdAt || !row.creator) return;
    out.push(row);
  });
  return out;
}
const rowKey = r => r.createdAt + '|' + r.creator;

/* 同一宜搭实例：新表优先，旧表的绝对地址补进新表 */
function mergeSameRow(oldRow, newRow) {
  const out = Object.assign({}, newRow);
  out.scene = String(newRow.scene || '').length >= String(oldRow.scene || '').length ? newRow.scene : oldRow.scene;
  out.files = (newRow.files.length ? newRow.files : oldRow.files).map(f => {
    if (/^https?:\/\//i.test(f.url)) return f;
    const hit = oldRow.files.find(o => o.uuid && o.uuid === f.uuid && /^https?:\/\//i.test(o.url));
    return hit ? Object.assign({}, f, { url: hit.url }) : f;
  });
  if (!out.caseName) out.caseName = oldRow.caseName;
  if (!out.team) out.team = oldRow.team;
  if (!out.owner) out.owner = oldRow.owner;
  return out;
}

/* ---------------- 字段派生 ---------------- */
function cleanName(s) {
  return String(s || '').replace(/\s+/g, ' ').replace(/\s*([()（）])\s*/g, '$1')
    .replace(/[（(]\s*[）)]/g, '').trim();
}
const GENERIC_TITLE = /^(ai)?(应用)?案例(分享|模版|总结|介绍)?$/i;

function materialTitle(fileName, subject) {
  let s = String(fileName || '').replace(/\.[a-z0-9]+$/i, '');
  s = s.replace(/[（(]\d+[）)]/g, ' ')
    .replace(/[\s\-_]+v\.?\d+(\.\d+)?/gi, ' ')
    .replace(/\bv\.?\d+(\.\d+)?/gi, ' ')
    .replace(/(^|[\s\-_])20\d{6}(?=$|[\s\-_])/g, ' ')
    .replace(/(^|[\s\-_])20\d{2}[-.年]?\d{1,2}([-.月]?\d{1,2})?(?=$|[\s\-_])/g, ' ')
    .replace(/(^|[\s\-_])v?\d{1,4}(?=$|[\s\-_])/g, ' ')
    .replace(/终版|精简版|完整版|副本|合集/g, ' ')
    .replace(/[【】「」]/g, ' ')
    .replace(/[\s\-_]*[\u4e00-\u9fa5]{2,4}[（(][\u4e00-\u9fa5]{1,4}[）)]\s*$/, '');
  const names = [subject, String(subject || '').replace(/(有限责任公司|股份有限公司|有限公司|集团|控股|科技|技术|信息|网络)$/g, '')]
    .map(cleanName).filter(n => n.length >= 2);
  names.forEach(n => { s = s.split(n).join(' '); });
  s = s.replace(/[\s\-_—·、]{2,}/g, ' ')
    .replace(/^[\s\-_—·、]+|[\s\-_—·、]+$/g, '')
    .trim();
  return GENERIC_TITLE.test(s) ? '' : s;
}

function stripLabel(s) {
  return String(s || '').replace(/^(客户介绍|客户价值|主要价值|案例价值|使用场景|主要应用场景|应用场景|项目背景|业务痛点|痛点|客户|价值|场景)\s*[:：]\s*/, '').trim();
}

function splitSentences(text) {
  return String(text || '').replace(/\r/g, '')
    .split(/[\n。；;]/)
    .map(s => stripLabel(s.replace(/^[\s\-•·]+/, '').trim()))
    .filter(s => s.length >= 8)
    .filter(s => !/^(客户介绍|使用场景|主要应用场景|应用场景|客户价值|主要价值|案例价值|项目背景|业务痛点|痛点)$/.test(s))
    .filter(s => !/^客户[:：][^，。；]{1,12}$/.test(s));
}
const FACT_RE = /(\d+(?:\.\d+)?\s*%|\d+(?:\.\d+)?\s*(?:倍|万|亿|家|个|台|张|人|天|小时|分钟)|\bTop\s?\d|第一|首个|首例|首家|唯一|NO\.?\d|DAU|下降|提升|降低|节省|压缩|翻倍)/i;

function deriveText(scene) {
  const all = splitSentences(scene);
  const factAt = [];
  all.forEach((s, i) => { if (FACT_RE.test(s) && factAt.length < 3 && s.length >= 10) factAt.push(i); });
  const facts = factAt.map(i => (all[i].length > 160 ? all[i].slice(0, 160) + '…' : all[i]));
  const rest = all.filter((s, i) => factAt.indexOf(i) < 0 && !(s.length > 160 && FACT_RE.test(s)));
  /* 价值句优先取叙述句；叙述句太短（只有一句收尾）时退回前两句原文，避免摘要变成半句话 */
  let value = rest.join('。').replace(/[。；;，,]+$/, '');
  if (value.length < 25) value = all.slice(0, 2).join('。').replace(/[。；;，,]+$/, '');
  if (value.length > 160) value = value.slice(0, 160) + '…';
  if (value && !/[。！？…]$/.test(value)) value += '。';
  return { value, facts };
}

const DEPLOY_MAP = [
  [/百炼API/, '通义/百炼'],
  [/私有化IDC部署/, 'AI Infra'],
  [/公共云VPC部署/, '云基础']
];
const PRODUCT_RULES = [
  [/\bPPU\b|PPU|GPU|算力卡|智算|训推|推理集群|万卡/i, 'AI Infra'],
  [/AI\s?网关|模型网关|API\s?网关/i, 'AI Infra'],
  [/PAI\b/i, 'PAI'],
  [/通义灵码|灵码|Qoder|AI\s?Coding|智能编码|代码生成/i, '通义灵码'],
  [/千问办公|QwenWork/i, '千问办公'],
  [/百炼|通义千问|Qwen|大模型|模型服务|后训练|微调/i, '通义/百炼'],
  [/Dify|Agent|智能体|智能助理/i, 'Agent'],
  [/MaxCompute/i, 'MaxCompute'],
  [/DataWorks|数据中台|数据治理/i, 'DataWorks'],
  [/向量|RAG|知识库/i, '通义/百炼'],
  [/OSS|ECS|ACK|K8s|Kubernetes|PolarDB|RDS|Hologres|Elasticsearch|SLS|日志服务|云原生/i, '云基础'],
  [/安全|合规|风控/i, '安全合规']
];
const SCENE_RULES = [
  [/客服|坐席|售后|工单/, '客户服务'],
  [/外呼|电销|营销|广告|投放|线索|导购|点餐|增长/, '营销'],
  [/投研|投顾|研报|财富|基金|理财|证券/, '投研投顾'],
  [/风控|反欺诈|授信|信贷|尽调/, '风控'],
  [/理赔|核保|保险/, '理赔核保'],
  [/审核|审批|单据|票据|识别录入/, '智能审核'],
  [/代码|编程|研发提效|灵码|IDE/, '研发提效'],
  [/数据分析|BI\b|报表|问数|指标/, '数据分析'],
  [/知识库|RAG|检索|知识图谱/, '知识工程'],
  [/自动驾驶|智驾|车路|感知/, '自动驾驶'],
  [/座舱|车载|车机/, '智驾座舱'],
  [/语音|ASR|TTS|对话/, '语音交互'],
  [/图像|视觉|OCR|识别|渲染/, '图像识别'],
  [/视频|短视频|数字人|直播/, '内容创作'],
  [/训练|推理|算力|集群|GPU|PPU|模型部署/, '模型服务'],
  [/Agent|智能体|数字员工|数字分身/, '数字员工'],
  [/文档|办公|会议|合同|邮件|写作/, '办公提效'],
  [/翻译/, '翻译'],
  [/质检|巡检|缺陷/, '质检'],
  [/补货|库存|供应链|物流|仓储/, '供应链'],
  [/诊疗|病历|医院|医药|医疗|健康/, '医疗'],
  [/教育|学习|留学|题库|课程/, '教育'],
  [/招聘|人才|简历/, '招聘'],
  [/游戏|棋牌|电竞/, '游戏AI'],
  [/舆情|监测|社媒/, '舆情监测'],
  [/推荐|搜索|召回/, '推荐搜索']
];
function detect(rules, text, cap) {
  const out = [];
  rules.forEach(([re, label]) => { if (re.test(text) && out.indexOf(label) < 0) out.push(label); });
  return out.slice(0, cap);
}
const INDUSTRY_MAP = {
  '互联网': '互联网&电商', '金融': '金融', '零售': '大消费', '消费电子': '制造',
  '制造': '制造', '汽车': '汽车'
};
function mapIndustry(ind1, ind2) {
  const a = String(ind1 || '').trim(), b = String(ind2 || '').trim();
  if (INDUSTRY_MAP[a]) return INDUSTRY_MAP[a];
  if (a === '其他行业' && /生物医药|医疗|医药/.test(b)) return '医疗';
  return '通用';
}
function mapLib(text) {
  if (/通义灵码|Qoder|AI\s?Coding|智能编码|代码生成/i.test(text)) return 'ai-coding';
  if (/千问办公|QwenWork/i.test(text)) return 'qwc';
  return 'ai-project';
}
function shortTeam(team) {
  const parts = String(team || '').split(/[-－]/).map(s => s.trim()).filter(Boolean);
  return parts.slice(-2).join('·').slice(0, 24);
}
function flower(name) {
  const s = String(name || '').trim();
  const m = /[（(]([^）)]{1,6})[）)]/.exec(s);
  if (m) return m[1].trim() || s.replace(/[（(][）)]/g, '').trim();
  return s;
}
function ymd(ms) {
  const n = Number(ms);
  if (!isFinite(n) || n <= 0) return '';
  return new Date(n).toISOString().slice(0, 10);
}

/* ---------------- 合并：跨实例正文重复 ---------------- */
const flatScene = s => String(s || '').toLowerCase().replace(/[\s。；;，,、.!！?？「」“”"'’：:（）()\-—_·]/g, '');
/* 字符二元组覆盖率：同一段话被不同提报人改过标点/个别措辞时仍能识别 */
function sceneSim(a, b) {
  const grams = s => {
    const t = flatScene(s), out = new Set();
    for (let i = 0; i < t.length - 1; i++) out.add(t.slice(i, i + 2));
    return out;
  };
  const A = grams(a), B = grams(b);
  if (!A.size || !B.size) return 0;
  let n = 0;
  A.forEach(g => { if (B.has(g)) n++; });
  return n / Math.min(A.size, B.size);
}

function groupRows(rows) {
  const groups = [];
  /* 正文高度相似（≥0.95）且客户核心词一致，才视为同一案件的两份提报 */
  const custCore = s => normName(s)
    .replace(/(中国|集团|控股|股份|有限责任|有限公司|公司|咨询|科技|技术|信息|网络|上海|北京|广州|深圳|杭州|成都|苏州|浙江|江苏|厦门|山东|河南|湖南|湖北|安徽|福建|广西|四川|重庆|天津|青岛|宁波|大连|南京|武汉|西安|合肥|济南|烟台|苏州|无锡)/g, '');
  const custOk = (a, b) => {
    const x = custCore(a), y = custCore(b);
    if (!x || !y) return false;
    return x === y || x.indexOf(y) >= 0 || y.indexOf(x) >= 0;
  };
  rows.forEach(r => {
    const hit = groups.find(g => custOk(g.primary.caseName, r.caseName) && sceneSim(g.primary.scene, r.scene) >= 0.95);
    if (hit) hit.rows.push(r);
    else groups.push({ rows: [r], primary: r });
  });
  groups.forEach(g => {
    g.rows.sort((a, b) => (+b.createdAt) - (+a.createdAt));
    g.primary = g.rows[0];
    g.merged = g.rows.length > 1;
  });
  return groups;
}

/* ---------------- 本机素材 ---------------- */
function listMaterials(dir) {
  let names = [];
  try { names = fs.readdirSync(dir); } catch (e) { return []; }
  return names.filter(n => /\.(pptx?|pdf|docx?)$/i.test(n) && n.charAt(0) !== '.' && n.indexOf('~$') !== 0)
    .map(n => path.join(dir, n))
    .filter(fp => { try { return fs.statSync(fp).isFile(); } catch (e) { return false; } });
}
const loose = s => normName(String(s).replace(/\.[a-z0-9]+$/i, ''))
  .replace(/v\d+(\.\d+)?/g, '').replace(/20\d{6}/g, '').replace(/\d{4,}/g, '')
  .replace(/终版|精简版|完整版|副本/g, '');

function assignLocal(groups, dir) {
  const files = listMaterials(dir);
  const byExact = new Map();
  files.forEach(fp => byExact.set(path.basename(fp).toLowerCase(), fp));
  const assigned = new Map(); /* item index → [{ fp, file }] */
  const used = new Set();

  const matchFile = (f) => {
    const exact = byExact.get(String(f.name).toLowerCase());
    return exact && !used.has(exact) ? { fp: exact, how: 'exact' } : null;
  };
  /* 第一轮：文件名精确匹配（同案两版也能各归各位） */
  groups.forEach((g, gi) => g.rows.forEach(row => row.files.forEach(f => {
    const hit = matchFile(f);
    if (!hit) return;
    used.add(hit.fp);
    if (!assigned.has(gi)) assigned.set(gi, []);
    assigned.get(gi).push({ fp: hit.fp, name: f.name });
  })));
  /* 第二轮：去掉版本/日期后的模糊匹配，只在候选唯一时采用，避免一份素材挂给两条 */
  const looseMap = new Map();
  files.forEach(fp => {
    if (used.has(fp)) return;
    const k = loose(path.basename(fp));
    if (!looseMap.has(k)) looseMap.set(k, []);
    looseMap.get(k).push(fp);
  });
  groups.forEach((g, gi) => g.rows.forEach(row => row.files.forEach(f => {
    if ((assigned.get(gi) || []).some(x => x.name === f.name)) return;
    const cands = (looseMap.get(loose(f.name)) || []).filter(fp => !used.has(fp));
    if (cands.length !== 1) return;
    used.add(cands[0]);
    if (!assigned.has(gi)) assigned.set(gi, []);
    assigned.get(gi).push({ fp: cands[0], name: f.name, how: 'loose' });
  })));
  return { files, assigned };
}

/* ---------------- 生成条目 ---------------- */
function buildItem(g, gi, local, artItems) {
  const p = g.primary;
  const subject = cleanName(p.caseName) || '未标注客户';
  const allFiles = [];
  g.rows.forEach(r => r.files.forEach(f => {
    if (!allFiles.some(x => (x.uuid && f.uuid && x.uuid === f.uuid) || (x.url === f.url && f.url))) allFiles.push(f);
  }));
  const primaryFile = allFiles[0] || { name: '', url: '', uuid: '' };
  const id = ID_PREFIX + sha1(primaryFile.uuid || rowKey(p)).slice(0, 10);
  const date = ymd(p.createdAt);
  const text = [subject, p.scene, p.modelType, p.deployTags, primaryFile.name].join(' ');
  const { value, facts: factTexts } = deriveText(p.scene);
  const asOf = date;
  const facts = factTexts.map(t => ({
    text: t, basis: '宜搭精品案例表单「应用场景」原文摘录（提报人口径，未复核）', asOf
  }));
  if (!facts.length) {
    facts.push({ text: value || (subject + ' AI 应用案例（表单未填应用场景）'), basis: '宜搭精品案例表单原文（无量化表述）', asOf });
  }
  const products = detect(PRODUCT_RULES, text, 5);
  String(p.deployTags || '').split(',').forEach(d => {
    DEPLOY_MAP.forEach(([re, label]) => { if (re.test(d) && products.indexOf(label) < 0) products.push(label); });
  });
  if (!products.length) products.push('通义/百炼');
  const scenes = detect(SCENE_RULES, text, 3);
  if (!scenes.length) scenes.push('AI 应用');
  const mt = materialTitle(primaryFile.name, subject);
  const title = mt && normName(mt).indexOf(normName(subject)) < 0 ? subject + '：' + mt
    : subject + '：AI 应用案例';
  const team = shortTeam(p.team);

  const links = [];
  allFiles.forEach((f, i) => {
    if (!f.url) return;
    const fname = f.name || '';
    const kind = ext(fname).replace('.', '') || '下载地址';
    links.push({
      label: (i === 0 ? '宜搭材料' : '同案另版') + '（' + kind + '）',
      url: f.url, system: '宜搭', access: 'intranet',
      locator: (fname || '表单未填文件名') + (i === 0 ? '' : ' · 另一版材料')
    });
  });
  const locals = local.assigned.get(gi) || [];
  let cover = '';
  const materialTokens = [];
  locals.forEach((m, i) => {
    const size = fileSize(m.fp);
    const token = sha1(fs.realpathSync(m.fp)).slice(0, 12);
    materialTokens.push(token);
    artItems[token] = { path: fs.realpathSync(m.fp), name: path.basename(m.fp), size, role: 'material', itemId: id };
    links.push({
      label: i === 0 ? '本机素材' : '本机素材·另版',
      url: '/artifact/' + token, system: '本机', access: 'local',
      locator: path.basename(m.fp) + ' · ' + mb(size)
    });
    const mtok = sha1('lingyun-cover:' + token).slice(0, 12); /* 封面 token 由 import 固定，media 脚本按同名落盘 */
    const mdir = path.join(ROOT, cfgMediaDir());
    const mfp = path.join(mdir, token + '.png');
    if (!cover && fileSize(mfp) > 0) {
      cover = mtok;
      artItems[mtok] = { path: mfp, name: token + '.png', size: fileSize(mfp), role: 'cover', itemId: id };
    }
  });

  const notes = [
    '宜搭「凌云直上精品案例」表单提报：' + cleanName(p.creator) + ' · ' + date + '；提报人：' + cleanName(p.owner || p.creator)
    + (team ? '；团队：' + team : '') + '。',
    g.merged ? '同案多版材料已合并：' + allFiles.map(f => f.name || '未填文件名').join(' / ') + '。' : '',
    '对外使用前需征得客户与提报人同意（表单未标注对外授权）。'
  ].filter(Boolean);

  return {
    id, title, subject,
    source: 'lingyun', sourceLib: mapLib(text),
    industry: mapIndustry(p.ind1, p.ind2),
    products, scenes, value, facts, links,
    form: '客户案例', publicity: 'C', date, publishedAt: date,
    author: cleanName(p.owner || p.creator),
    owner: flower(p.owner || p.creator),
    tags: ['凌云直上', '精品案例'].concat(g.merged ? ['同案多版'] : []),
    note: notes.join(' '),
    cover,
    _materialTokens: materialTokens
  };
}

/* ---------------- 主流程 ---------------- */
let CFG = null;
function cfgMediaDir() { return CFG.mediaDir || 'data/lingyun-media'; }

function main() {
  CFG = readJson(CONFIG, null);
  if (!CFG) {
    console.error('缺少配置 tools/lingyun.json（示例见 tools/lingyun.json.example）');
    process.exit(1);
  }
  const host = String(CFG.yidaHost || 'https://yida-group.example.com').replace(/\/+$/, '');
  const doc = readJson(SRC, null);
  if (!doc || !Array.isArray(doc.items)) {
    console.error('源 tools/case-index.json 不存在或结构不对');
    process.exit(1);
  }
  const existing = new Set(doc.items.map(x => x.id));

  /* 1. 读表 + 同实例归并 */
  const rowsByKey = new Map();
  (CFG.xlsx || []).map(homePath).forEach(fp => {
    if (!fs.existsSync(fp)) { console.warn('warn  缺文件：' + path.basename(fp)); return; }
    parseWorkbook(fp, host).forEach(r => {
      const prev = rowsByKey.get(rowKey(r));
      rowsByKey.set(rowKey(r), prev ? mergeSameRow(prev, r) : r);
    });
  });
  const rows = [...rowsByKey.values()];
  if (!rows.length) { console.error('两份表都没读到数据'); process.exit(1); }

  /* 2. 跨实例正文重复合并 */
  const groups = groupRows(rows);
  const mergedGroups = groups.filter(g => g.merged);

  /* 3. 本机素材 */
  const local = assignLocal(groups, homePath(CFG.materialDir || ''));

  /* 4. 生成条目 + 素材索引 */
  const artItems = {};
  const items = groups.map((g, gi) => buildItem(g, gi, local, artItems));

  /* 5. 同客户互指 */
  const byCust = new Map();
  items.forEach(it => {
    const k = normName(it.subject);
    if (!byCust.has(k)) byCust.set(k, []);
    byCust.get(k).push(it);
  });
  byCust.forEach(list => {
    if (list.length < 2) return;
    list.forEach(it => {
      const others = list.filter(o => o !== it).map(o => o.title);
      it.note = it.note.replace(/同客户其他材料：[^。]*。/, '')
        + ' 同客户其他材料：' + others.join('；') + '。';
    });
  });

  /* 6. 合并进源文件：只替换 ix-ly-*，人类条目原样保留 */
  const kept = doc.items.filter(x => String(x.id).indexOf(ID_PREFIX) !== 0);
  doc.items = kept.concat(items.map(x => {
    const o = Object.assign({}, x);
    delete o._materialTokens;
    return o;
  }));
  if (!(doc.taxonomy && doc.taxonomy.sources)) doc.taxonomy = doc.taxonomy || {};
  if (!Array.isArray(doc.taxonomy.sources)) doc.taxonomy.sources = [];
  if (!doc.taxonomy.sources.some(s => s.id === 'lingyun')) {
    doc.taxonomy.sources.push({ id: 'lingyun', t: '宜搭·凌云直上' });
  }
  doc.note = '内部案例索引人工维护源：近半年 ATA、云知道与钉钉文档上的优秀案例；另含宜搭「凌云直上」精品案例（ix-ly-*，由 tools/fetch/lingyun_import.js 从表单导出生成，重跑整批替换）。只存标题、摘要、可引用事实、口径、索引地址与对客等级，不复制正文。改完跑 npm run case-index。';
  doc.updatedAt = new Date().toISOString().slice(0, 10);

  const idx = {
    version: 1,
    note: '凌云直上本机素材 / 封面图 token 索引（由 tools/fetch/lingyun_import.js 与 lingyun_media.js 生成，勿手改）',
    builtAt: nowStamp(),
    items: artItems
  };

  /* 7. 统计 */
  const withLocal = items.filter(x => (x.links || []).some(l => l.access === 'local')).length;
  const withCover = items.filter(x => x.cover).length;
  console.log('读表 ' + rows.length + ' 条（' + (CFG.xlsx || []).length + ' 份文件）· 跨实例合并 ' + mergedGroups.length + ' 组（'
    + mergedGroups.map(g => cleanName(g.primary.caseName) + '×' + g.rows.length).join('、') + '）→ ' + items.length + ' 条');
  console.log('本机素材命中 ' + withLocal + ' 条 · 已有封面 ' + withCover + ' 条 · 素材索引 ' + Object.keys(artItems).length + ' 项 · 原文条目保留 ' + kept.length + ' 条');
  console.log('来源分布：' + JSON.stringify(items.reduce((m, x) => (m[x.source] = (m[x.source] || 0) + 1, m), {})));
  console.log('主题库：' + JSON.stringify(items.reduce((m, x) => (m[x.sourceLib] = (m[x.sourceLib] || 0) + 1, m), {})));
  console.log('行业：' + JSON.stringify(items.reduce((m, x) => (m[x.industry] = (m[x.industry] || 0) + 1, m), {})));
  const ids = items.map(x => x.id);
  if (new Set(ids).size !== ids.length) { console.error('id 冲突，停止写入'); process.exit(1); }
  const pre = items.filter(x => existing.has(x.id)).length;
  console.log('其中已存在（重跑更新）' + pre + ' 条，新增 ' + (items.length - pre) + ' 条');

  if (process.argv.indexOf('--debug') >= 0) {
    console.log('\n== 本机目录里没被采用的素材 ==');
    const usedPaths = new Set(Object.values(artItems).filter(a => a.role === 'material').map(a => a.path));
    local.files.filter(fp => !usedPaths.has(fs.realpathSync(fp))).forEach(fp => console.log('  -', path.basename(fp)));
    console.log('\n== 无本机素材、但文件名在目录里能找到的条目 ==');
    const locals = listMaterials(homePath(CFG.materialDir || ''));
    items.filter(x => !(x.links || []).some(l => l.access === 'local')).forEach(it => {
      const nm = String((it.links[0] || {}).locator || '').split(' · ')[0];
      const cand = locals.filter(fp => path.basename(fp) === nm);
      if (cand.length) console.log('  ! ' + it.id + ' ' + it.title + ' ← 同名文件存在但未挂：' + cand.map(f => path.basename(f)).join(','));
    });
    console.log('\n== 样例条目 ==');
    items.slice(0, 5).concat(items.filter(x => (x.links || []).some(l => l.access === 'local')).slice(0, 3)).forEach(it => {
      console.log('\n' + it.id + ' | ' + it.title);
      console.log('  主体: ' + it.subject + ' · 行业: ' + it.industry + ' · 库: ' + it.sourceLib + ' · ' + it.date + ' · ' + it.author);
      console.log('  产品: ' + it.products.join(' / ') + ' · 场景: ' + it.scenes.join(' / '));
      console.log('  价值: ' + it.value);
      it.facts.forEach(f => console.log('  事实: ' + f.text));
      console.log('  链接: ' + it.links.map(l => '[' + l.access + ']' + l.label).join(' · '));
      if (it.note) console.log('  备注: ' + it.note);
    });
  }

  if (DRY) { console.log('--dry：不写文件。'); return; }
  fs.writeFileSync(SRC, JSON.stringify(doc, null, 2) + '\n');
  fs.mkdirSync(path.dirname(ART), { recursive: true });
  fs.writeFileSync(ART, JSON.stringify(idx, null, 2) + '\n');
  console.log('已写入 tools/case-index.json + data/lingyun.index.json');
}

main();
