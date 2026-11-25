#!/usr/bin/env node
'use strict';
/*
 * Open Workbench · 钉钉任务候选标题的 LLM 提炼（边车 data/dingtalk-tasks.ai.json）
 *
 * 输入＝data/dingtalk-today.json（当日扫描快照）里尚未提炼的 tasks[]：规则标题（分句截取）先立即可用，
 * 本脚本用一轮批量 LLM 调用生成更可读的标题，写边车 { day, titles: { <taskId>: {title, at} } }；
 * 扫描器下一轮 persist（≤90s）把 aiTitle 合并进发布视图，跨日边车整体作废（loadAiTitles 按 day 校验）。
 *
 * 送模型的内容边界：只有规则标题 + 脱敏摘要（≤200 字，扫描器已过 realtime_todo.cleanScalar，
 * 去 token/cookie/PEM/Bearer/URL）、会话名与发起人展示名——与 data/dingtalk-today.json 发布字段同源同级；
 * prompt 组装前这些字段还会再过一遍 cleanScalar（文本离机前的最后保险）。
 * --dry-run 打印将发送的完整 prompt 供人工审计（不调模型、不写盘）。
 *
 * 用法：
 *   node tools/fetch/dingtalk_task_ai.js [--max 20] [--day YYYY-MM-DD] [--dry-run] [--engine auto|qodercli|dashscope]
 * 桥内 worker：scripts/lib/live/taskai.js（默认 5 分钟一轮，无未提炼任务时不调模型）。
 *
 * 幂等：按 taskId 去重（已有条目不重提）；失败不写盘，下一轮重试。并发写（桥 worker 与手动同时跑）
 * 以「写前重读合并」缓解，最坏结果＝个别条目下一轮重提，不丢已有条目。
 */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const ai = require('../../scripts/lib/ai.js');
const prompts = require('../../scripts/lib/prompts.js');
const persona = require('../../scripts/lib/persona.js');
const rt = require('./dingtalk_realtime_todo.js');

const ROOT = path.resolve(__dirname, '..', '..');
const DEFAULTS = Object.freeze({
  dataDir: path.join(ROOT, 'data'),
  maxTasks: 20,      /* 单轮最多提炼的任务数（超出留到下一轮，控 prompt 长度与成本） */
  timeoutMs: 120000,
  titleMax: 40       /* 采纳标题长度上限（提示词要求 ≤20 字，模型越界时此处兜底截断） */
});
const PRIORITY_ORDER = { high: 3, medium: 2, low: 1 };

function paths(dataDir) {
  return {
    view: path.join(dataDir, 'dingtalk-today.json'),
    aiTitles: path.join(dataDir, 'dingtalk-tasks.ai.json')
  };
}
function readJson(file) { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { return null; } }
/* 原子写 0600；tmp 命名匹配 .gitignore 的 /data/dingtalk-*.tmp-* */
function atomicWrite(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.tmp-${process.pid}-${crypto.randomBytes(6).toString('hex')}`;
  try {
    fs.writeFileSync(tmp, text, { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmp, file);
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch (e2) { /* 已清 */ }
    throw e;
  }
}

/* 待提炼清单：已有边车条目的跳过；高优先 → 分高 → 新消息在前，截断到 max */
function candidates(view, sidecar, max) {
  const have = (sidecar && sidecar.day === view.day && sidecar.titles) || {};
  const out = [];
  for (const c of view.conversations || []) {
    for (const t of c.tasks || []) {
      if (!t.id || have[t.id]) continue;
      out.push({
        id: t.id, conv: c.name || '', single: !!c.single, sender: t.sender || '',
        title: t.title || '', summary: t.summary || '', category: t.category || '',
        priority: t.priority || 'low', score: t.score || 0, atMs: t.atMs || 0
      });
    }
  }
  out.sort((a, b) => (PRIORITY_ORDER[b.priority] || 0) - (PRIORITY_ORDER[a.priority] || 0)
    || b.score - a.score || b.atMs - a.atMs);
  return { pending: out.length, batch: out.slice(0, Math.max(1, max)) };
}
function buildPrompt(items) {
  /* 字段再过一遍 cleanScalar：发布视图已脱敏，这里是「文本离开本机」前的最后一道保险 */
  const clean = v => rt.cleanScalar(v, 200);
  const lines = items.map(it => JSON.stringify({
    id: it.id, 会话: clean(it.conv), 发起人: clean(it.sender),
    规则标题: clean(it.title), 摘要: clean(it.summary), 类别: it.category
  }));
  return prompts.get('dttask.title').render({}, lines.join('\n'));
}
function sanitizeTitle(v) {
  if (typeof v !== 'string') return '';
  const t = v.replace(/[\r\n\t]+/g, ' ').replace(/\s{2,}/g, ' ').trim()
    .replace(/^[「“"']+/, '').replace(/[」”"']+$/, '').trim();
  return t.slice(0, DEFAULTS.titleMax);
}
/* 容忍 {"titles":{...}} 与平铺 {id:title} 两种形态；只收 id 在批次内的条目 */
function pickTitles(data, batch) {
  const src = data && typeof data === 'object' ? (data.titles && typeof data.titles === 'object' ? data.titles : data) : null;
  const valid = new Set(batch.map(x => x.id));
  const out = {};
  for (const [id, v] of Object.entries(src || {})) {
    if (!valid.has(id)) continue;
    const title = sanitizeTitle(typeof v === 'string' ? v : v && v.title);
    if (title) out[id] = title;
  }
  return out;
}

async function refine(options) {
  const o = Object.assign({}, DEFAULTS, options || {});
  const p = paths(o.dataDir);
  const view = readJson(p.view);
  if (!view || !view.day || !Array.isArray(view.conversations)) {
    return { ok: false, skipped: true, note: '缺少 data/dingtalk-today.json（先跑一轮当日扫描）' };
  }
  const day = o.day || view.day;
  if (day !== view.day) return { ok: false, skipped: true, note: `快照日期 ${view.day} ≠ 目标日期 ${day}` };
  const sidecar = readJson(p.aiTitles);
  const { pending, batch } = candidates(view, sidecar, o.maxTasks);
  if (!batch.length) return { ok: true, skipped: true, day, pending: 0, refined: 0, note: '无未提炼任务' };
  const prompt = buildPrompt(batch);
  if (o.dryRun) return { ok: true, dryRun: true, day, pending, refined: 0, prompt, note: 'dry-run：未调模型、未写盘' };

  const askFn = o.ask || ai.askJson;
  const pctx = persona.contextSync(batch.slice(0, 12).map(it => [it.conv, it.sender, it.category].filter(Boolean).join(' ')).join(' '), {});
  const t0 = Date.now();
  let r;
  try {
    r = await askFn(prompt, { timeoutMs: o.timeoutMs, engine: o.engine, json: true, context: pctx });
  } catch (e) {
    r = { ok: false, note: String((e && e.message) || e) };
  }
  const ms = Date.now() - t0;
  if (!r || !r.ok) return { ok: false, day, pending, refined: 0, ms, note: String((r && r.note) || '模型调用失败').slice(0, 200) };
  const titles = pickTitles(r.data, batch);
  const ids = Object.keys(titles);
  if (!ids.length) return { ok: false, day, pending, refined: 0, engine: r.engine, model: r.model, ms, note: '模型输出没有可用标题' };

  /* 写前重读合并：并发运行互相保留已有条目 */
  const before = readJson(p.aiTitles);
  const base = before && before.day === day && before.titles ? before.titles : {};
  const merged = Object.assign({}, base);
  const at = new Date(typeof o.now === 'function' ? o.now() : Date.now()).toISOString();
  for (const id of ids) merged[id] = { title: titles[id], at, src: 'llm' };
  atomicWrite(p.aiTitles, JSON.stringify({
    day, updatedAt: at, engine: r.engine || '', model: r.model || '', titles: merged
  }, null, 2) + '\n');
  return {
    ok: true, day, pending, refined: ids.length, missed: batch.length - ids.length,
    engine: r.engine, model: r.model, ms
  };
}

/* ---------------- CLI ---------------- */
function argOf(name, fallback) {
  const i = process.argv.indexOf('--' + name);
  return i > 0 && process.argv[i + 1] && !process.argv[i + 1].startsWith('--') ? process.argv[i + 1] : fallback;
}
async function main() {
  const r = await refine({
    dataDir: path.resolve(argOf('data-dir', DEFAULTS.dataDir)),
    day: argOf('day', undefined),
    maxTasks: Number(argOf('max', DEFAULTS.maxTasks)) || DEFAULTS.maxTasks,
    engine: argOf('engine', undefined),
    dryRun: process.argv.includes('--dry-run')
  });
  process.stdout.write(JSON.stringify(r) + '\n');
  if (!r.ok && !r.skipped) process.exitCode = 1;
}
if (require.main === module) main().catch(e => {
  process.stdout.write(JSON.stringify({ ok: false, note: String((e && e.message) || e).slice(0, 200) }) + '\n');
  process.exitCode = 1;
});

module.exports = { DEFAULTS, paths, candidates, buildPrompt, sanitizeTitle, pickTitles, refine };
