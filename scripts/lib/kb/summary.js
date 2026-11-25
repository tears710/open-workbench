'use strict';
const os = require('os');
const config = require('../config');
const prompts = require('../prompts');
const persona = require('../persona');
const { run, bin, trunc } = require('./util');

const MODEL_RE = /^[\w .()-]{1,80}$/;
let RUNNING = false, MODELS = null;

/* 从 Qoder 桌面端/Agent 会话里启动桥时会继承 SDK 入口变量，qodercli 会误入 SDK 模式 */
function cliEnv() {
  const env = config.childEnv();
  for (const k of Object.keys(env)) if (/^(QODER|QODERCN|QODERCLI|QW_QODER|__QODER)/.test(k) || k === '__CFBundleIdentifier') delete env[k];
  return env;
}
function cli() {
  const b = bin('qodercli');
  if (!b) throw new Error('未找到 qodercli');
  return b;
}

function prompt(q, hits, typeLine) {
  const blocks = hits.map((h, i) => '[' + (i + 1) + '] 《' + trunc(h.title, 80) + '》（' + trunc(h.source, 40) + '）\n' + trunc(h.snippet, 800)).join('\n\n');
  /* 人设 + Qoder 记忆前置（kb 层关掉：本页素材本身就是知识库检索结果） */
  const ctx = persona.contextSync(q, { kb: false });
  return (ctx ? ctx + '\n\n' : '') + prompts.get('kb.qa').render({ q: q, typeLine: String(typeLine || '') }, blocks);
}

async function summarize(q, hits, model, typeLine) {
  if (RUNNING) throw new Error('上一个总结还在生成');
  const args = ['-p', '--tools', '', '-o', 'json'];
  if (model && model !== 'Auto' && MODEL_RE.test(model)) args.push('-m', model);
  RUNNING = true;
  try {
    const r = await run(cli(), args, { timeout: 180000, cwd: os.tmpdir(), env: cliEnv(), stdin: prompt(q, hits, typeLine) });
    const d = r.data || {};
    if (!r.ok || d.is_error || typeof d.result !== 'string') throw new Error(d.result || r.note || 'qodercli 无结果');
    return { answer: d.result, ms: d.duration_ms || null, credits: d.total_credits || null };
  } finally { RUNNING = false; }
}

function models() {
  if (MODELS) return Promise.resolve(MODELS);
  return new Promise(resolve => {
    require('child_process').execFile(cli(), ['--list-models'], { timeout: 30000, cwd: os.tmpdir(), env: cliEnv() }, (err, out) => {
      const list = String(out || '').split('\n').map(s => s.trim()).filter(s => s && s !== 'MODEL' && !s.includes('(') && MODEL_RE.test(s));
      if (!err && list.length) MODELS = list;
      resolve(list.length ? list : ['Auto']);
    });
  });
}

module.exports = { summarize, models, prompt, MODEL_RE };
