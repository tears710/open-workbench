#!/usr/bin/env node
/*
 * 钉钉 AI 表格「拓新客户清单 / 原始数据」→ data/ai-news.js（客户经营 · AI 资讯页）
 *
 * 只读拉取：原始数据由 lead-radar 的外部信源抓取 + LLM 抽取写入，本脚本不回写。
 * 过滤口径：AI 产业宽口径（大模型 / 智能体 / 算力芯片 / AI 基础设施 / 具身智能 / 机器人 /
 *   自动驾驶 / AI 公司融资并购 / AI 政策研究）。表内「商机方向初判」是线索判定，不是 AI 相关性
 *   判定（AIHOT 的 AI 新闻普遍被标成「不相关」），因此不采用，只按标题 + 摘要做关键词判定。
 * 去重：同一新闻多信源转载时按标题归一（去空白 / 标点 / 大小写）合并，保留摘要最完整的一条。
 * 安全：dws 自管钉钉凭据；分页未结束、记录为空或 AI 命中数较上次腰斩时拒绝覆盖
 *   （--allow-empty / --allow-shrink 可放行）。原文链接只保留 http(s)。
 * 用法：node tools/sync/aitable_ainews_sync.js pull [--allow-empty] [--allow-shrink]
 */
'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const ROOT = path.join(__dirname, '..', '..');
const CONFIG_FILE = path.join(__dirname, '..', 'aitable_ainews.json');
const OUT_JSON = path.join(ROOT, 'data', 'ai-news.json');
const OUT_JS = path.join(ROOT, 'data', 'ai-news.js');
const STATUS_JS = path.join(ROOT, 'data', 'ai-news-status.js');
const DWS = process.env.QODERWAKE_DWS_CLI_PATH || process.env.DWS_BIN || [
  path.join(os.homedir(), '.qoderwork', 'bin', 'dws'),
  path.join(os.homedir(), '.qoder', 'bin', 'dws'),
  '/usr/local/bin/dws'
].find(fp => fs.existsSync(fp)) || 'dws';

/* 字段名 → 快照键（字段 ID 随表而变，按名称映射；必需字段缺失即判 schema 漂移） */
const FIELD_MAP = {
  '原始标题': 'title', '原始摘要': 'summary', '信源名称': 'source', '发布时间': 'pubText',
  '抓取时间': 'fetchedAt', '原文链接': 'link', '区域': 'region', '对应企业名': 'company',
  '处理结果': 'handling', '商机方向初判': 'direction'
};
const REQUIRED = ['原始标题', '原始摘要', '信源名称', '发布时间', '原文链接'];
const DEFAULT_MAX_ROWS = 400;

/* AI 产业宽口径：标题或摘要命中任一即视为 AI 相关 */
const AI_PATTERNS = [
  /(^|[^A-Za-z0-9])AI(?![A-Za-z0-9])/i, /AIGC/i, /AGI\b/i, /LLM/i, /大模型/, /语言模型/, /基座模型/, /世界模型/, /基础模型/,
  /模型(发布|开源|训练|推理|微调|能力|参数|架构|服务|压缩|量化)/, /多模态/, /智能体/, /Agent/i, /生成式/, /机器学习/, /深度学习/,
  /神经网络/, /Transformer/i, /扩散模型/, /文生图/, /文生视频/, /提示词/, /Prompt/i, /RAG\b/i, /MCP\b/i, /向量数据库/, /数据标注/,
  /算力/, /智算/, /GPU/i, /NPU/i, /TPU/i, /AI芯片/, /大模型芯片/, /存算一体/, /推理芯片/, /数据中心/, /AIDC/i, /液冷/, /光模块/,
  /具身智能/, /人形机器人/, /机器人/, /自动驾驶/, /智能驾驶/, /无人驾驶/, /无人车/, /无人机/,
  /语音识别/, /语音合成/, /计算机视觉/, /数字人/,
  /OpenAI/i, /Anthropic/i, /DeepSeek/i, /ChatGPT/i, /Claude/i, /Gemini/i, /Llama/i, /Mistral/i, /Midjourney/i, /Sora\b/i,
  /Qwen/i, /通义/, /千问/, /文心/, /混元/, /豆包/, /Kimi/i, /智谱/, /月之暗面/, /MiniMax/i, /阶跃星辰/, /百川/, /零一万物/,
  /商汤/, /科大讯飞/, /旷视/, /依图/, /云从/, /英伟达/, /NVIDIA/i, /昇腾/, /寒武纪/, /摩尔线程/, /壁仞/, /燧原/, /地平线/,
  /黑芝麻智能/, /Groq/i, /Cerebras/i, /Hugging\s*Face/i, /万亿参数/, /MoE\b/i, /推理成本/, /智能计算/, /智算中心/, /人工智能/
];
/* 纯宏观 / 行情 / 财报标题：标题本身没有 AI 信号时不收，避免「摘要里提一句 AI」把非 AI 快讯带进来 */
const NON_AI_TITLE = /(中概股|美股|A股|港股|涨停|跌停|盘前|盘后|收盘|开盘|原油|油价|金价|黄金|楼市|房价|房贷|利率|国债|汇率|美联储|加息|降息|GDP|CPI|PCE|失业|非农|抵押贷款|营收|净利润|归母|三季报|季报|年报|业绩预告|分红|减持|增持|回购|债券|基金|彩票|台风|地震|天气|票房|球队)/;

/* 方向标签：按优先级取前两个，供页面筛选 */
const TAG_RULES = [
  ['大模型 / Agent', /大模型|基座|语言模型|世界模型|多模态|LLM|Agent|智能体|RAG|提示词|Prompt|AIGC|生成式|扩散模型|文生|开源模型/],
  ['算力 / 芯片', /算力|GPU|芯片|智算|数据中心|AIDC|液冷|光模块|存算|NPU|TPU|服务器/],
  ['具身智能 / 机器人', /具身|机器人|人形|自动驾驶|智驾|无人驾驶|无人车|无人机/],
  ['融资 / 并购', /融资|轮|估值|投资|并购|收购|上市|IPO|招股|S-1/],
  /* 产品 / 应用 命中面过宽（「发布」几乎每条都有），排在海外动态之后，避免挤掉更有区分度的标签 */
  ['海外动态', /OpenAI|Anthropic|Google|谷歌|微软|Meta|NVIDIA|英伟达|亚马逊|苹果|特斯拉|SpaceX|xAI|Mistral/],
  ['产品 / 应用', /发布|上线|推出|开源|落地|应用|产品|办公|编程|客服|营销|教育|医疗|金融|制造|工业/],
  ['政策 / 研究', /政策|监管|治理|标准|规范|研究|论文|报告|白皮书|法案/]
];
const TAGS = TAG_RULES.map(r => r[0]);

function now() { return new Date().toISOString(); }
function readJson(fp, fallback) { try { return JSON.parse(fs.readFileSync(fp, 'utf8')); } catch { return fallback; } }
function atomicWrite(fp, content) {
  fs.mkdirSync(path.dirname(fp), { recursive: true });
  const tmp = fp + '.tmp';
  fs.writeFileSync(tmp, content, 'utf8');
  fs.renameSync(tmp, fp);
}
function clean(value) {
  if (value == null) return '';
  const out = typeof value === 'string' ? value
    : Array.isArray(value) ? value.map(clean).filter(Boolean).join(',')
      : typeof value === 'object' ? (value.name || value.text || value.value || '') : String(value);
  return out.replace(/[\u200b-\u200d\ufeff]/g, '').replace(/\s+/g, ' ').trim();
}
function linkOf(value) {
  const raw = typeof value === 'object' && value ? (value.link || value.text || '') : value;
  const s = clean(raw);
  return /^https?:\/\//i.test(s) ? s : '';
}
function hitAi(text) { return AI_PATTERNS.some(re => re.test(text)); }
function isAiRelated(title, summary) {
  const t = String(title || ''), s = String(summary || '');
  const titleHit = hitAi(t);
  if (!titleHit && !hitAi(s)) return false;
  if (!titleHit && NON_AI_TITLE.test(t)) return false;
  return true;
}
function aiTags(title, summary) {
  const t = String(title || '') + ' ' + String(summary || '');
  return TAG_RULES.filter(r => r[1].test(t)).map(r => r[0]).slice(0, 2);
}
function titleKey(title) {
  return String(title || '').replace(/[\s\p{P}\p{S}]/gu, '').toLowerCase();
}
/* 发布时间文本（2026-10-30 08:18 / 2026-10-30 / ISO）→ 带时区 ISO */
function pubIso(text, fallback) {
  const s = clean(text);
  let m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?$/.exec(s);
  if (m) return `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6] || '00'}+08:00`;
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s + 'T00:00:00+08:00';
  if (/^\d{4}-\d{2}-\d{2}T/.test(s)) return s;
  return fallback || '';
}
function parseJsonOutput(stdout) {
  const s = String(stdout || '').trim(), start = s.indexOf('{'), end = s.lastIndexOf('}');
  if (start < 0 || end < start) throw new Error('DWS 未返回 JSON');
  return JSON.parse(s.slice(start, end + 1));
}
function runDws(args, timeoutMs) {
  const r = spawnSync(DWS, args.concat(['--format', 'json']), {
    cwd: ROOT, env: process.env, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, timeout: timeoutMs || 300000
  });
  if (r.error) throw r.error;
  let payload, last;
  for (const s of [r.stdout, r.stderr]) { try { payload = parseJsonOutput(s); break; } catch (e) { last = e; } }
  if (!payload) throw new Error(`DWS JSON 解析失败：${last && last.message}；${String(r.stderr || '').trim().split('\n').slice(-1)[0] || ''}`);
  if (r.status !== 0 || payload.success === false || (payload.error && Object.keys(payload.error).length)) {
    throw new Error(String(payload.error && (payload.error.message || payload.error.reason) || `DWS 退出码 ${r.status}`));
  }
  return payload;
}
function loadConfig() {
  const cfg = readJson(CONFIG_FILE, null);
  if (!cfg || !cfg.baseId || !cfg.tableId) throw new Error('缺少 tools/aitable_ainews.json 或 baseId/tableId 配置');
  cfg.maxRows = Number(cfg.maxRows) > 0 ? Number(cfg.maxRows) : DEFAULT_MAX_ROWS;
  return cfg;
}

function normalizeRow(cells, nameOf) {
  const r = { title: '', summary: '', source: '', pubText: '', pubAt: '', fetchedAt: '', link: '', region: '', company: '', handling: '', direction: '' };
  Object.keys(FIELD_MAP).forEach(name => {
    const id = nameOf[name];
    if (!id) return;
    const key = FIELD_MAP[name];
    const v = cells[id];
    if (key === 'link') r.link = linkOf(v);
    else if (key === 'fetchedAt') r.fetchedAt = clean(v);
    else r[key] = clean(v);
  });
  r.title = r.title.replace(/^[\s|｜]+/, '').slice(0, 160);
  r.summary = r.summary.slice(0, 500);
  r.pubAt = pubIso(r.pubText, r.fetchedAt);
  r.tags = aiTags(r.title, r.summary);
  return r;
}
/* 标题归一去重：保留摘要最完整的一条，合并信源 */
function dedupe(rows) {
  const map = new Map();
  rows.forEach(r => {
    const k = titleKey(r.title);
    const cur = map.get(k);
    if (!cur) { map.set(k, Object.assign({}, r, { srcs: [r.source].filter(Boolean) })); return; }
    if (String(r.summary || '').length > String(cur.summary || '').length) {
      const srcs = Array.from(new Set(cur.srcs.concat(r.source).filter(Boolean)));
      map.set(k, Object.assign({}, r, { srcs: srcs }));
    } else {
      cur.srcs = Array.from(new Set(cur.srcs.concat(r.source).filter(Boolean)));
    }
  });
  return Array.from(map.values());
}
function sortRows(rows) {
  return rows.sort((a, b) => {
    const ta = Date.parse(a.pubAt) || 0, tb = Date.parse(b.pubAt) || 0;
    if (tb !== ta) return tb - ta;
    return String(b.fetchedAt).localeCompare(String(a.fetchedAt));
  });
}
function filterRows(rows) {
  return sortRows(dedupe(rows.filter(r => r.title && isAiRelated(r.title, r.summary))));
}

function queryRemote(cfg) {
  const table = runDws(['aitable', 'table', 'get', '--base-id', cfg.baseId, '--table-ids', cfg.tableId], 120000).data;
  const t = table && table.tables && table.tables[0];
  if (!t) throw new Error('未取到数据表信息，请检查 baseId / tableId');
  const nameOf = {};
  (t.fields || []).forEach(f => { nameOf[f.fieldName] = f.fieldId; });
  const missing = REQUIRED.filter(n => !nameOf[n]);
  if (missing.length) throw new Error('字段漂移：缺少 ' + missing.join('、'));
  const records = [];
  let cursor = null, pages = 0;
  for (;;) {
    const args = ['aitable', 'record', 'query', '--base-id', cfg.baseId, '--table-id', cfg.tableId, '--page-size', '100'];
    if (cursor) args.push('--cursor', cursor);
    const data = runDws(args, 180000).data || {};
    records.push(...(data.records || []));
    cursor = data.nextCursor || null;
    if (!cursor) break;
    if (++pages > 60) throw new Error('AI 表格分页超过 60 页，拒绝覆盖快照');
  }
  return { tableName: t.tableName, nameOf, records };
}

function writeStatus(status) {
  atomicWrite(STATUS_JS, `// Open Workbench · AI 资讯（拓新原始数据）同步状态\nwindow.__AI_NEWS_STATUS__ = ${JSON.stringify(status)};\n`);
}

function pull(cfg, options) {
  const { tableName, nameOf, records } = queryRemote(cfg);
  const previous = readJson(OUT_JSON, null);
  const prevTotal = (previous && previous.total) || 0;
  if (!options.allowEmpty && prevTotal > 0 && records.length === 0) throw new Error('AI 表格意外为空，拒绝覆盖旧快照');
  const rows = filterRows(records.map(r => normalizeRow(r.cells || {}, nameOf)).filter(r => r.title));
  if (!options.allowEmpty && prevTotal > 0 && rows.length === 0) throw new Error('AI 相关过滤后为空，拒绝覆盖旧快照');
  if (!options.allowShrink && prevTotal >= 20 && rows.length < prevTotal * 0.5) {
    throw new Error(`AI 资讯由 ${prevTotal} 条降至 ${rows.length} 条，拒绝覆盖旧快照`);
  }
  const kept = rows.slice(0, cfg.maxRows);
  const sources = Array.from(new Set(kept.map(r => r.source).filter(Boolean))).sort();
  const latestAt = kept.reduce((m, r) => (r.pubAt && r.pubAt > m ? r.pubAt : m), '');
  const snapshot = {
    _fetchedAt: now(), status: 'ok', source: 'dingtalk-aitable', tableName: tableName,
    url: `https://alidocs.dingtalk.com/i/nodes/${cfg.baseId}?entrance=data&sheetId=${cfg.tableId}`,
    latestAt: latestAt, rawTotal: records.length, total: kept.length,
    tags: TAGS, sources: sources,
    rows: kept.map(r => ({
      id: titleKey(r.title).slice(0, 40), title: r.title, summary: r.summary, source: r.source, srcs: r.srcs,
      pubAt: r.pubAt, pubText: r.pubText, fetchedAt: r.fetchedAt, link: r.link, region: r.region,
      company: r.company, handling: r.handling, direction: r.direction, tags: r.tags
    }))
  };
  atomicWrite(OUT_JSON, JSON.stringify(snapshot, null, 2) + '\n');
  atomicWrite(OUT_JS, '// Open Workbench · AI 资讯快照（钉钉 AI 表格「拓新客户清单 / 原始数据」只读拉取，AI 宽口径过滤 + 标题去重）\n'
    + `window.__AI_NEWS__ = ${JSON.stringify(snapshot)};\n`);
  writeStatus({
    status: 'ok', checkedAt: snapshot._fetchedAt, lastSuccessAt: snapshot._fetchedAt,
    note: `原始数据同步完成：原始 ${records.length} 条 → AI 相关去重 ${kept.length} 条 / ${sources.length} 个信源`
  });
  return { total: kept.length, rawTotal: records.length, sources: sources.length, latestAt: latestAt };
}

function main() {
  const command = process.argv[2] || 'pull';
  const options = { allowEmpty: process.argv.includes('--allow-empty'), allowShrink: process.argv.includes('--allow-shrink') };
  try {
    if (command !== 'pull') throw new Error('用法：aitable_ainews_sync.js pull [--allow-empty] [--allow-shrink]');
    const result = pull(loadConfig(), options);
    console.log(JSON.stringify({ command: command, status: 'ok', ...result }));
  } catch (e) {
    const previous = readJson(OUT_JSON, null);
    writeStatus({ status: 'degraded', checkedAt: now(), lastSuccessAt: (previous && previous._fetchedAt) || '', note: String(e.message || e) });
    console.error(JSON.stringify({ command: command, status: 'error', error: String(e.message || e) }));
    process.exitCode = 1;
  }
}
if (require.main === module) main();
module.exports = {
  isAiRelated, aiTags, titleKey, pubIso, normalizeRow, dedupe, filterRows, TAGS, FIELD_MAP, REQUIRED
};
