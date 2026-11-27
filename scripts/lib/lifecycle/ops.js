#!/usr/bin/env node
'use strict';
/* ops 扫描：群名 → CID → dws message list → AI 战略机会 → data/ops.js（原始消息不落盘） */
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');
const { execFile } = require('child_process');
const ai = require('../ai.js');
const prompts = require('../prompts.js');
const persona = require('../persona.js');
const OM = require('../../../assets/models/opportunity-model.js');
const ROOT = path.join(__dirname, '../../..');
const STATE_FILE = path.join(ROOT, 'data', 'ops.state.json');
const STATE_VERSION = 2;

function readJson(fp) { try { return JSON.parse(fs.readFileSync(fp, 'utf8')); } catch (e) { return null; } }
function writeJson(fp, data) {
  const tmp = fp + '.tmp-' + process.pid;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
  fs.renameSync(tmp, fp);
}
function config() { return (readJson(path.join(ROOT, 'tools/lifecycle.json')) || {}).ops || {}; }
function clamp(v, min, max, def) { const n = +v; return isFinite(n) ? Math.max(min, Math.min(max, Math.round(n))) : def; }
function noteOf(s) { return String(s || '').replace(/\s+/g, ' ').trim().slice(0, 300); }
/* dws 校验失败时把错误 JSON 打到 stderr，最后一行往往只是 `}`；优先取 cause/message 才能识别
 * 「unknown flag: --page-all」并触发单页回退。 */
function errorNote(stderr, err) {
  const raw = String(stderr || (err && err.message) || '').trim();
  const m = /"(?:cause|message|errorMsg)"\s*:\s*"([^"]+)"/.exec(raw);
  if (m) return noteOf(m[1].replace(/\\n/g, ' '));
  return noteOf(raw.split('\n').slice(-1)[0] || raw);
}
function dwsBin() {
  /* 设置页 bins.dws 经 childEnv 注入 DWS_BIN；OW_DWS_BIN 为旧别名兼容。
   * ~/.qoder/bin/dws 排最后兜底：新版支持 --page-all，老 shim 只有单页（下面自动降级）。 */
  const bins = [process.env.DWS_BIN || process.env.OW_DWS_BIN, path.join(os.homedir(), '.qoder/bin/dws')].filter(Boolean);
  return bins.find(function (p) { try { fs.accessSync(p, fs.constants.X_OK); return true; } catch (e) { return false; } }) || null;
}
function run(bin, args, timeout) {
  return new Promise(function (resolve) {
    execFile(bin, args, { cwd: ROOT, timeout: timeout || 120000, maxBuffer: 32 * 1024 * 1024 }, function (err, stdout, stderr) {
      if (err) return resolve({ ok: false, note: errorNote(stderr, err) });
      try { resolve({ ok: true, data: JSON.parse(stdout) }); } catch (e) { resolve({ ok: false, note: 'DWS 输出不是合法 JSON' }); }
    });
  });
}
/* 两种 CLI 回包形状：新版 messages 在顶层，老 shim 包在 result/ 里；逐层下钻找消息数组 */
function findMessages(value) {
  const queue = [value];
  for (let depth = 0; depth < 4 && queue.length; depth += 1) {
    const v = queue.shift();
    if (!v || typeof v !== 'object') continue;
    for (const key of ['messages', 'items', 'records', 'list']) if (Array.isArray(v[key])) return v[key];
    for (const key of ['data', 'result']) if (v[key] && typeof v[key] === 'object') queue.push(v[key]);
  }
  return [];
}
function field(row, keys) {
  for (const key of keys) if (row && row[key] != null && row[key] !== '') return row[key];
  return '';
}
function messageText(row) {
  const content = field(row, ['text', 'content', 'message', 'msgText', 'body']);
  if (typeof content === 'string') return content;
  if (content && typeof content === 'object') return content.text || content.content || JSON.stringify(content);
  return '';
}
/* 素材脱敏：模型/风险摘要仍需上下文，但凭据、手机号、邮箱不进提示词也不进快照 */
function redact(s) {
  return String(s)
    .replace(/\b(sk|ak|LTAI)[-_A-Za-z0-9]{12,}\b/g, '[凭据已隐去]')
    .replace(/\b[A-Za-z0-9+/_-]{32,}={0,2}\b/g, '[长串已隐去]')
    .replace(/1[3-9]\d{9}/g, '[手机号已隐去]')
    .replace(/[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}/g, '[邮箱已隐去]');
}
/* CLI 返回新消息在前；翻成时间正序再拼素材，并剔除引用上下文里的重复正文 */
function compactMessages(rows) {
  let budget = 48000;
  const out = [], seen = {};
  const list = (rows || []).slice().reverse();
  for (const row of list) {
    const id = String(field(row, ['messageId', 'openMessageId']) || '');
    if (id && seen[id]) continue;
    if (id) seen[id] = 1;
    const text = redact(messageText(row)).replace(/\s+/g, ' ').trim().slice(0, 1200);
    if (!text) continue;
    const sender = String(field(row, ['senderName', 'sender', 'nick', 'creatorName', 'name']) || '成员').slice(0, 80);
    const time = String(field(row, ['sendTime', 'createTime', 'createdAt', 'time', 'timestamp']) || '').slice(0, 40);
    const line = '[' + time + '] ' + sender + ': ' + text;
    if (line.length > budget) break;
    out.push(line); budget -= line.length;
  }
  return out;
}
function lastAt(rows) {
  const values = (rows || []).map(function (r) { return field(r, ['sendTime', 'createTime', 'createdAt', 'time', 'timestamp']); }).filter(Boolean);
  values.sort(function (a, b) { return String(b).localeCompare(String(a)); });
  return values[0] || '';
}
function shTime(d) {
  const p = function (n) { return String(n).padStart(2, '0'); };
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate()) + ' ' + p(d.getHours()) + ':' + p(d.getMinutes()) + ':' + p(d.getSeconds());
}

/* ---------------- 战略轨道 ---------------- */
function loadStrategy() {
  try {
    const fp = path.join(ROOT, 'data', 'strategy.js');
    const src = fs.readFileSync(fp, 'utf8');
    const sandbox = { window: {} };
    vm.runInNewContext(src, sandbox, { timeout: 2000, filename: fp });
    const s = sandbox.window.__STRATEGY__;
    return s && s.status !== 'unconfigured' ? s : null;
  } catch (e) { return null; }
}
function strategyMeta(s) {
  const tracks = OM.TRACKS.map(function (t) { return { id: t.id, label: t.label, short: t.short, desc: t.desc, pillar: t.pillar }; });
  if (!s) return { status: 'missing', updatedAt: '', headline: '', paths: [], tracks: tracks };
  return {
    status: 'ok',
    updatedAt: String(s.updatedAt || ''),
    headline: String(s.headline || ''),
    paths: Array.isArray(s.paths) ? s.paths.slice(0, 8).map(String) : [],
    tracks: tracks
  };
}
function strategyBrief(s) {
  if (!s) return '（未配置战略快照，按 S2 通用主线判断：Agent 入口、数据上云、拓新与腰部、Physical AI、席位规模化）';
  const out = [];
  if (s.headline) out.push('主线：' + s.headline);
  if (Array.isArray(s.paths) && s.paths.length) out.push('路径：' + s.paths.join(' / '));
  (s.pillars || []).forEach(function (p) { if (p && p.t) out.push('- [' + (p.tag || '') + '] ' + p.t + '：' + String(p.d || '')); });
  if (Array.isArray(s.plans) && s.plans.length) out.push('计划：' + s.plans.map(function (p) { return (p.t || '') + '=' + (p.d || ''); }).join('；'));
  return out.join('\n').slice(0, 2400);
}
function trackGuide() {
  return OM.TRACKS.map(function (t) { return '- ' + t.id + '（' + t.pillar + '，' + t.short + '）：' + t.desc; }).join('\n');
}

/* ---------------- 群台账：群名 → CID ---------------- */
function groupIndex() {
  const by = {};
  const ledger = readJson(path.join(ROOT, 'data', 'dingtalk.json')) || {};
  (ledger.groups || []).forEach(function (g) { if (g && g.id && g.name) by[String(g.name).trim()] = g.id; });
  (ledger.conversations || []).forEach(function (c) { if (c && c.id && c.name && !by[String(c.name).trim()]) by[String(c.name).trim()] = c.id; });
  return by;
}
/* 新版支持 --page-all；老 shim 会报 unknown flag，退化为单页 --limit（仍能拿到最近一批消息） */
async function fetchMessages(bin, cid, startText, max) {
  const base = ['chat', 'message', 'list', '--conversation-id', cid, '--time', startText, '--direction', 'newer', '-f', 'json'];
  const full = await run(bin, base.concat(['--page-all', '--max-items', String(max)]), 180000);
  if (full.ok) return full;
  if (!/page-all|unknown flag|unknown shorthand/i.test(full.note || '')) return full;
  const one = await run(bin, base.concat(['--limit', String(max)]), 120000);
  if (one.ok) return one;
  return { ok: false, note: full.note + ' / 单页回退：' + one.note };
}

function cleanResult(v, ctx) {
  const lines = ctx.lines || [];
  const list = function (x) { return Array.isArray(x) ? x.slice(0, 12).map(function (i) { return String(i).slice(0, 500); }) : []; };
  const todos = Array.isArray(v.todos) ? v.todos.slice(0, 12).map(function (x) {
    return typeof x === 'string' ? { text: x.slice(0, 500), owner: '', due: '' } : {
      text: String((x || {}).text || '').slice(0, 500), owner: String((x || {}).owner || '').slice(0, 80), due: String((x || {}).due || '').slice(0, 80)
    };
  }).filter(function (x) { return x.text; }) : [];
  /* 大模型资源诉求：白名单三字段，与报备单按客户 + 模型名对齐（页面 join 用），不落消息原文 */
  const maasDemands = Array.isArray(v.maasDemands) ? v.maasDemands.slice(0, 8).map(function (x) {
    const o = x && typeof x === 'object' ? x : { text: x };
    return {
      text: String(o.text || '').slice(0, 300),
      model: String(o.model || '').slice(0, 64),
      quota: String(o.quota || '').slice(0, 120)
    };
  }).filter(function (x) { return x.text; }) : [];
  /* 机会必须是结构化对象：字符串无法对应战略轨道，直接丢弃，不硬塞 Track */
  const opportunities = Array.isArray(v.opportunities) ? v.opportunities.slice(0, 8).map(function (raw) {
    if (!raw || typeof raw !== 'object') return null;
    const it = OM.normalize(Object.assign({}, raw, { source: 'group' }), { cust: ctx.cust, group: ctx.group, lastAt: ctx.lastAt });
    if (!it) return null;
    const ev = OM.verifyEvidence(lines, it.evidence);
    it.evidenceVerified = ev.verified;
    it.evidenceAt = ev.verified ? (ev.at || it.evidenceAt || '') : '';
    it.evidenceSender = ev.verified ? (ev.sender || '') : '';
    return it;
  }).filter(Boolean) : [];
  return { summary: String(v.summary || '').slice(0, 1600), opportunities: opportunities, risks: list(v.risks), todos: todos, maasDemands: maasDemands };
}
/* 群消息 → AI 概要：QoderCLI 优先、DashScope Key 兜底（scripts/lib/ai.js），消息只驻内存 */
async function summarize(group, customer, lines, strategy, last) {
  if (!ai.engines().any) return { ok: false, note: '未配置 AI 通道：需要 QoderCLI（bins.qodercli）或 llm-api-key（credctl / OW_LLM_API_KEY）' };
  if (!lines.length) return { ok: false, note: '时间窗内无可摘要文本消息' };
  const prompt = prompts.get('ops.digest').render({
    group: group,
    customer: customer || '（未标注客户）',
    strategy: strategyBrief(strategy),
    tracks: trackGuide()
  }, lines.join('\n'));
  const pctx = persona.contextSync(group + ' 客户群消息运营', {});
  const r = await ai.askJson(prompt, { temperature: 0.1, timeoutMs: 180000, context: pctx });
  if (!r.ok) return { ok: false, note: r.note };
  try { return { ok: true, data: cleanResult(r.data, { group: group, cust: customer, lines: lines, lastAt: last }) }; }
  catch (e) { return { ok: false, note: 'AI 概要整理失败：' + String(e.message || e).split('\n')[0] }; }
}

function fingerprint(parts) { return OM.hash([STATE_VERSION].concat(parts).join('\u0001')); }

(async function () {
  const cfg = config(), strategy = loadStrategy(), strategyHash = OM.hash(JSON.stringify(strategyMeta(strategy)) + strategyBrief(strategy));
  const promptHash = OM.hash(prompts.get('ops.digest').text);
  const days = clamp(cfg.days, 1, 90, 7), max = clamp(cfg.maxMsgs, 1, 3000, 300);
  const budget = clamp(process.env.OW_OPS_MAX_AI != null ? process.env.OW_OPS_MAX_AI : cfg.maxAiPerRun, 0, 50, 12);
  const specs = (Array.isArray(cfg.groups) ? cfg.groups : []).map(function (s) {
    return { group: String((s && s.group) || '').trim(), cust: String((s && s.cust) || '').trim() };
  }).filter(function (s) { return s.group; });
  const start = new Date(Date.now() - days * 86400000);
  const result = {
    fetchedAt: new Date().toISOString(),
    window: { days: days, start: start.toISOString(), startText: shTime(start), maxMsgs: max, maxAiPerRun: budget },
    status: 'ok', strategy: strategyMeta(strategy), groups: [], opportunities: [],
    stats: { groups: specs.length, ok: 0, error: 0, empty: 0, cached: 0, aiCalls: 0, deferred: 0, messages: 0, withMessages: 0, opportunities: 0, customers: 0 }
  };
  const bin = dwsBin();
  if (!bin) { result.status = 'unconfigured'; result.note = '未找到 DWS CLI'; process.stdout.write(JSON.stringify(result)); return; }
  if (!specs.length) { result.status = 'unconfigured'; result.note = '未配置运营钉群；原始消息不会落盘'; process.stdout.write(JSON.stringify(result)); return; }

  const cids = groupIndex();
  const prevState = readJson(STATE_FILE);
  const cached = prevState && prevState.version === STATE_VERSION && prevState.groups ? prevState.groups : {};
  const nextGroups = {};
  const pending = [];

  /* 拉取失败也要保住上次的 AI 概要：整个群拉不到不应等于「机会消失」，
   * 页面会按 degraded 标注「沿用上次」，下一轮成功再覆盖。 */
  function errorGroup(spec, note) {
    const hit = cached[spec.group];
    result.groups.push({
      group: spec.group, cust: spec.cust, status: 'error',
      note: hit && hit.ai ? noteOf(note) + '（沿用上次概要）' : noteOf(note),
      msgCount: 0, lastAt: (hit && hit.lastAt) || '', ai: (hit && hit.ai) || null
    });
    if (hit && hit.ai) nextGroups[spec.group] = hit;
  }

  /* 1) 拉消息：群名 → CID → 时间窗消息（只驻内存） */
  for (const spec of specs) {
    const cid = cids[spec.group];
    if (!cid) { errorGroup(spec, '未在钉钉群台账中找到该群 CID；先刷新 dingtalk 数据'); continue; }
    const got = await fetchMessages(bin, cid, result.window.startText, max);
    if (!got.ok) { errorGroup(spec, got.note); continue; }
    const rows = findMessages(got.data), lines = compactMessages(rows), at = lastAt(rows);
    const g = { group: spec.group, cust: spec.cust, status: 'empty', note: '', msgCount: rows.length, lastAt: at, ai: null };
    result.stats.messages += rows.length;
    if (rows.length) result.stats.withMessages += 1;
    if (!lines.length) { g.note = '时间窗内无文本消息'; result.groups.push(g); continue; }
    const fp = fingerprint([strategyHash, promptHash, String(days), String(max), lines.join('\n')]);
    const hit = cached[spec.group];
    if (hit && hit.fp === fp && hit.ai) {
      g.ai = hit.ai; g.status = 'ok'; g.note = '消息未变，沿用上次概要';
      nextGroups[spec.group] = hit;
      result.stats.cached += 1;
    } else {
      pending.push({ g: g, lines: lines, fp: fp, hit: hit });
    }
    result.groups.push(g);
  }

  /* 2) AI 提炼：消息有变才跑；按消息量从多到少排，预算用完下一轮补跑 */
  const canAi = ai.engines().any;
  pending.sort(function (a, b) { return b.g.msgCount - a.g.msgCount; });
  for (const job of pending) {
    const g = job.g;
    if (!canAi || result.stats.aiCalls >= budget) {
      if (job.hit && job.hit.ai) {
        g.ai = job.hit.ai; g.status = 'degraded'; g.note = canAi ? '本轮 AI 预算已用尽，沿用上次概要；下一轮补跑' : '未配置 AI 通道，沿用上次概要';
        nextGroups[g.group] = job.hit;
      } else {
        g.status = 'deferred'; g.note = canAi ? '本轮 AI 预算已用尽，下一轮补跑' : '未配置 AI 通道，无法提炼机会';
      }
      result.stats.deferred += 1;
      continue;
    }
    result.stats.aiCalls += 1;
    process.stderr.write('[ops] AI ' + result.stats.aiCalls + '/' + budget + ' ' + g.group + ' (' + g.msgCount + ' 条)\n');
    const sum = await summarize(g.group, g.cust, job.lines, strategy, g.lastAt);
    if (sum.ok) {
      g.ai = sum.data; g.status = 'ok'; g.note = '';
      nextGroups[g.group] = { fp: job.fp, at: new Date().toISOString(), msgCount: g.msgCount, lastAt: g.lastAt, ai: sum.data };
    } else {
      g.status = 'degraded'; g.note = noteOf(sum.note);
      if (job.hit && job.hit.ai) { g.ai = job.hit.ai; nextGroups[g.group] = job.hit; }
    }
  }

  /* 3) 跨群聚合：同客户 + 同轨道 + 同标题合并，证据/来源群取并 */
  result.opportunities = OM.aggregate(result.groups).slice(0, 40);
  const counts = { ok: 0, error: 0, empty: 0, deferred: 0 };
  result.groups.forEach(function (g) { if (counts[g.status] != null) counts[g.status] += 1; });
  result.stats.ok = counts.ok; result.stats.error = counts.error; result.stats.empty = counts.empty; result.stats.deferred = counts.deferred;
  result.stats.opportunities = result.opportunities.length;
  result.stats.customers = result.opportunities.map(function (o) { return o.customer; }).filter(function (v, i, a) { return a.indexOf(v) === i; }).length;
  if (!canAi) { result.status = 'degraded'; result.note = '未配置 AI 通道：已拉取消息，但无法提炼机会'; }
  else if (result.stats.error) { result.status = 'degraded'; result.note = result.stats.error + ' 个群拉取失败'; }

  /* 全群失败（dws 掉线/换版本等）不能把缓存写成空壳，否则下次恢复时要重新烧一遍 AI 预算 */
  if (specs.length && result.stats.error === specs.length) {
    result.note = noteOf(result.note + '；本轮未更新概要缓存');
  } else {
    try { writeJson(STATE_FILE, { version: STATE_VERSION, updatedAt: new Date().toISOString(), groups: nextGroups }); } catch (e) { /* 缓存写失败不影响本轮结果 */ }
  }
  process.stdout.write(JSON.stringify(result));
})().catch(function (e) { console.error(e.stack || e); process.exit(1); });
