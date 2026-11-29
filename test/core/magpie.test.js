'use strict';
/* Agent 调度（magpie 适配层）：CLI 文本解析、配额/用量归一、切模型与 profile 白名单、
 * 派发运行器安全边界（confirm / 白名单 / stdin 而非 argv / 超时取消 / 输出上限）、
 * config 护栏，以及 ai.js 的 magpie 通道（本地 HTTP 桩）。
 * 全部用临时 OW_HOME 与假 CLI，不装 magpie、不碰真实 agent 配置。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');

function tmpHome(t) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-magpie-'));
  const home = path.join(base, 'home');
  fs.mkdirSync(home, { recursive: true });
  const prev = process.env.OW_HOME;
  process.env.OW_HOME = home;
  t.after(() => {
    if (prev == null) delete process.env.OW_HOME; else process.env.OW_HOME = prev;
    fs.rmSync(base, { recursive: true, force: true });
  });
  return { base, home };
}
function writeCfg(home, doc) {
  fs.writeFileSync(path.join(home, 'config.json'), JSON.stringify(doc, null, 2));
}
function fakeBin(base, name, body) {
  const f = path.join(base, name);
  fs.writeFileSync(f, '#!/bin/sh\n' + body + '\n', { mode: 0o755 });
  return f;
}
/* 假 magpie：ls/profiles/models 输出固定文本，其余子命令把参数追加到 log */
function fakeMagpie(base, log) {
  return fakeBin(base, 'magpie-fake', [
    'if [ "$1" = "ls" ]; then',
    'cat <<\'EOF\'',
    '  QoderCLI  anthropic/claude-sonnet-4-5  ·  Sonnet 4.5  ~/.qoder/settings.json',
    '  Claude Code hidden  —  ~/.claude/settings.json',
    '  Qwen Code  qwen/qwen3-coder-plus  ·  running  ~/.qwen/settings.json',
    '  Codex  not detected  ~/.codex/config.toml',
    '  Old Agent  magpie old-agent add to add magpie  —',
    'EOF',
    'exit 0',
    'fi',
    'if [ "$1" = "profiles" ]; then',
    'printf "  ✓  work    QoderCLI=anthropic/claude-sonnet-4-5\\n  home    Qwen=local\\n"',
    'exit 0',
    'fi',
    'if [ "$1" = "models" ]; then',
    'printf "OpenAI\\n  openai/gpt-5  GPT-5\\n  openai/gpt-5-mini  GPT-5 mini\\n\\nAnthropic\\n  anthropic/claude-sonnet-4-5  Sonnet 4.5\\n"',
    'exit 0',
    'fi',
    'printf "%s\\n" "$*" >> ' + JSON.stringify(log),
    'exit 0'
  ].join('\n'));
}

const magpie = require('../../scripts/lib/magpie');
const config = require('../../scripts/lib/config');

/* ---------------- 解析 ---------------- */
test('parseAgents：剥 ANSI、切配置路径、按 · 拆分、hidden / not detected / 可导入', () => {
  const text = [
    '\x1b[2m  QoderCLI\x1b[0m  anthropic/claude-sonnet-4-5  ·  Sonnet 4.5  ~/.qoder/settings.json',
    '  Claude Code hidden  —  ~/.claude/settings.json',
    '  Qwen Code  qwen/qwen3-coder-plus  ·  running  ~/.qwen/settings.json',
    '  Codex  not detected  ~/.codex/config.toml',
    '  Old Agent  magpie old-agent add to add magpie  —',
    '',
    '提示行：不是 agent 行'
  ].join('\n');
  const rows = magpie.parseAgents(text);
  assert.equal(rows.length, 5);
  assert.deepEqual(rows[0], {
    name: 'QoderCLI', id: 'qodercli', model: 'anthropic/claude-sonnet-4-5', fields: ['Sonnet 4.5'],
    file: '~/.qoder/settings.json', hidden: false, detected: true, importable: false
  });
  assert.equal(rows[1].name, 'Claude Code');
  assert.equal(rows[1].hidden, true);
  assert.equal(rows[1].model, '', '空占位不进模型');
  assert.equal(rows[2].fields[0], 'running');
  assert.equal(rows[3].detected, false);
  assert.equal(rows[3].model, '');
  assert.equal(rows[4].importable, true);
  assert.equal(rows[4].file, '', '没有路径时 file 为空');
});

test('parseAgents：真实 ls 口径——`provider —` / `effort —` 是未生效值，不冒充模型', () => {
  const rows = magpie.parseAgents([
    '  Claude Code       —  ·  effort —                       ~/.claude/settings.json',
    '  Claude Desktop    provider —                           ~/Library/Application Support/Claude/claude_desktop_config.json',
    '  Qwen Code         qwen3.6-plus                         ~/.qwen/settings.json',
    '  DeepSeek Harness  qwen3.8-flash  ·  thinking —         ~/.dsh/profiles/web/cordis.patch.yml',
    '  VS Code           —                                    ~/Library/Application Support/Code/User/settings.json'
  ].join('\n'));
  assert.equal(rows.length, 5);
  assert.equal(rows[0].model, '');
  assert.deepEqual(rows[0].fields, ['effort 默认']);
  assert.equal(rows[1].model, '', 'provider — 是未选的 provider，不是模型名');
  assert.deepEqual(rows[1].fields, ['provider 默认']);
  assert.equal(rows[1].file, '~/Library/Application Support/Claude/claude_desktop_config.json');
  assert.equal(rows[2].model, 'qwen3.6-plus');
  assert.equal(rows[3].model, 'qwen3.8-flash');
  assert.deepEqual(rows[3].fields, ['thinking 默认']);
  assert.equal(rows[4].model, '');
  assert.deepEqual(rows[4].fields, []);
});

test('parseProfiles：✓ 标当前，名字与摘要分开', () => {
  const rows = magpie.parseProfiles('  ✓  work    QoderCLI=anthropic/claude-sonnet-4-5\n  home    Qwen=local\n');
  assert.deepEqual(rows[0], { name: 'work', current: true, summary: 'QoderCLI=anthropic/claude-sonnet-4-5' });
  assert.deepEqual(rows[1], { name: 'home', current: false, summary: 'Qwen=local' });
});

test('parseModels：只收 provider/model 行，跳过头，去重由 models() 负责', () => {
  const rows = magpie.parseModels([
    'OpenAI',
    '  openai/gpt-5  GPT-5',
    '  openai/gpt-5-mini  GPT-5 mini',
    '',
    'Anthropic',
    '  anthropic/claude-sonnet-4-5  Sonnet 4.5  high'
  ].join('\n'));
  assert.deepEqual(rows.map(r => r.id), ['openai/gpt-5', 'openai/gpt-5-mini', 'anthropic/claude-sonnet-4-5']);
  assert.equal(rows[0].name, 'GPT-5');
  assert.equal(rows[2].name, 'Sonnet 4.5', '第三段（推理档位）不混进展示名');
});

test('normQuota / normUsage：缺字段给安全默认，数值转 number', () => {
  const q = magpie.normQuota({
    provider: 'anthropic', plan: 'max',
    windows: [{ name: '5h', used: '3', limit: '10', unit: 'calls', resetsAt: '2026-10-27T10:00:00Z', resetSecs: 600 },
      { name: 'week', display: '82%', unlimited: false }]
  });
  assert.equal(q.provider, 'anthropic');
  assert.equal(q.name, 'anthropic');
  assert.equal(q.windows[0].used, 3);
  assert.equal(q.windows[0].limit, 10);
  assert.equal(q.windows[0].unit, 'calls');
  assert.equal(q.windows[1].display, '82%');
  assert.equal(q.windows[1].limit, null);

  const u = magpie.normUsage({ period: '7d', calls: '12', input: '100', output: '50', cache_read: '7', cost: '0.5', models: [{ id: 'a/b', calls: 2 }] });
  assert.equal(u.period, '7d');
  assert.equal(u.calls, 12);
  assert.equal(u.cacheRead, 7);
  assert.equal(u.cost, 0.5);
  assert.equal(u.models[0].id, 'a/b');
  assert.deepEqual(magpie.normQuota({}).windows, []);
  assert.equal(magpie.normUsage({}).calls, 0);
});

/* ---------------- 配置护栏 ---------------- */
test('config.sanitize：magpie 网关只收回环、并发/超时夹取、运行器白名单字段', () => {
  const clean = config.sanitize({
    ai: { engine: 'magpie', model: 'anthropic/claude-sonnet-4-5' },
    magpie: {
      gateway: 'https://evil.example.com:1234',
      dispatch: {
        timeoutMs: 999999999, maxConcurrent: 99,
        runtimes: [
          { id: 'ok-run', label: 'OK', bin: '/usr/bin/true', args: ['-p'] },
          { id: 'Bad Id', bin: '/usr/bin/true' },
          { id: 'nl', bin: '/usr/bin/true', args: ['a\nb'] },
          { id: 'x'.repeat(40), bin: '/usr/bin/true' }
        ]
      }
    }
  });
  assert.equal(clean.ai.engine, 'magpie');
  assert.equal(clean.ai.model, 'anthropic/claude-sonnet-4-5');
  assert.equal(clean.magpie.gateway, undefined, '非回环网关不落盘');
  assert.equal(clean.magpie.dispatch.timeoutMs, 3600000);
  assert.equal(clean.magpie.dispatch.maxConcurrent, 4);
  assert.deepEqual(clean.magpie.dispatch.runtimes.map(r => r.id), ['ok-run']);
  assert.equal(clean.magpie.dispatch.runtimes[0].args[0], '-p');

  const loop = config.sanitize({ magpie: { gateway: 'http://127.0.0.1:3425/' } });
  assert.equal(loop.magpie.gateway, 'http://127.0.0.1:3425');
  assert.equal(config.sanitize({ ai: { engine: 'openai' } }).ai, undefined, '未知通道不落盘');
  assert.equal(config.sanitize({ ai: { model: 'rm -rf /' } }).ai, undefined, '模型名不接受空格/元字符');
});

/* ---------------- 读（假 CLI） ---------------- */
test('state/agents/profiles/models：假 magpie CLI 全链路；网关离线不抛错', async (t) => {
  const { base, home } = tmpHome(t);
  const log = path.join(base, 'calls.log');
  const bin = fakeMagpie(base, log);
  writeCfg(home, { bins: { magpie: bin }, magpie: { gateway: 'http://127.0.0.1:1' } });
  const st = await magpie.state();
  assert.equal(st.magpie.installed, true);
  assert.equal(st.magpie.online, false);
  assert.equal(st.agents.length, 5);
  assert.equal(st.profiles[0].name, 'work');
  assert.equal(st.profiles[0].current, true);
  assert.equal(st.ai.engine, 'auto');
  assert.ok(st.dispatch.runtimes.some(r => r.id === 'qodercli'));
  const m = await magpie.models(true);
  assert.equal(m.ok, true);
  assert.equal(m.source, 'cli');
  assert.deepEqual(m.rows.map(r => r.id), ['anthropic/claude-sonnet-4-5', 'openai/gpt-5', 'openai/gpt-5-mini']);
});

/* ---------------- 写（假 CLI） ---------------- */
test('switchModel/profileAction：命中已解析 agent 才执行，模型名过白名单', async (t) => {
  const { base, home } = tmpHome(t);
  const log = path.join(base, 'calls.log');
  const bin = fakeMagpie(base, log);
  writeCfg(home, { bins: { magpie: bin }, magpie: { gateway: 'http://127.0.0.1:1' } });

  const bad = await magpie.switchModel('QoderCLI', 'rm -rf /tmp/x');
  assert.equal(bad.code, 'bad_model');
  const unk = await magpie.switchModel('Nope', 'openai/gpt-5');
  assert.equal(unk.code, 'unknown_agent');
  const ok = await magpie.switchModel('qodercli', 'openai/gpt-5');
  assert.equal(ok.ok, true);
  const calls = fs.readFileSync(log, 'utf8').trim().split('\n');
  assert.ok(calls.includes('QoderCLI openai/gpt-5'), '用 magpie 里的原名而非用户输入的大小写');

  const badProf = await magpie.profileAction('use', 'a;rm');
  assert.equal(badProf.code, 'bad_name');
  const badAct = await magpie.profileAction('drop', 'work');
  assert.equal(badAct.code, 'bad_action');
  const use = await magpie.profileAction('use', 'work');
  assert.equal(use.ok, true);
  assert.ok(fs.readFileSync(log, 'utf8').includes('use work'));
});

/* ---------------- 派发 ---------------- */
function waitJob(id, ms) {
  const until = Date.now() + (ms || 8000);
  return new Promise(function (resolve, reject) {
    (function tick() {
      const row = magpie.jobs().filter(j => j.id === id)[0];
      if (row && row.status !== 'running') return resolve(row);
      if (Date.now() > until) return reject(new Error('作业未在期限内结束'));
      setTimeout(tick, 60);
    })();
  });
}

test('dispatch：必须 confirm、运行器白名单、prompt 只走 stdin、输出与超时取消', async (t) => {
  const { base, home } = tmpHome(t);
  const echo = fakeBin(base, 'echo-agent', 'printf "ARGS:%s\\n" "$*"\ncat');
  const sleepy = fakeBin(base, 'sleep-agent', 'sleep 30\ncat');
  writeCfg(home, {
    magpie: {
      gateway: 'http://127.0.0.1:1',
      dispatch: {
        maxConcurrent: 2, timeoutMs: 30000,
        runtimes: [
          { id: 'echo', label: 'Echo', bin: echo, args: [] },
          { id: 'sleepy', label: 'Sleepy', bin: sleepy, args: [] }
        ]
      }
    }
  });

  assert.equal(magpie.dispatch({ runtime: 'echo', prompt: 'hi' }).code, 'need_confirm');
  assert.equal(magpie.dispatch({ runtime: 'nope', prompt: 'hi', confirm: true }).code, 'bad_runtime');
  assert.equal(magpie.dispatch({ runtime: 'echo', prompt: '   ', confirm: true }).code, 'empty_prompt');
  assert.equal(magpie.dispatch({ runtime: 'echo', prompt: 'x'.repeat(20001), confirm: true }).code, 'too_long');

  const res = magpie.dispatch({ runtime: 'echo', prompt: '第一行\n第二行', confirm: true });
  assert.equal(res.ok, true);
  const done = await waitJob(res.job.id);
  assert.equal(done.status, 'ok');
  const full = magpie.job(res.job.id).job;
  assert.match(full.output, /ARGS:/);
  assert.doesNotMatch(full.output.split('\n')[0], /第一行/, 'args 里不应出现 prompt 正文');
  assert.match(full.output, /第一行\n第二行/, 'prompt 从 stdin 进入');

  const s = magpie.dispatch({ runtime: 'sleepy', prompt: 'wait', confirm: true });
  assert.equal(s.ok, true);
  const cancel = magpie.cancelJob(s.job.id);
  assert.equal(cancel.ok, true);
  const c = await waitJob(s.job.id, 3000);
  assert.equal(c.status, 'cancelled');

  assert.equal(magpie.clearJobs().ok, true);
  assert.equal(magpie.jobs().length, 0);
  assert.equal(magpie.job('missing').code, 'not_found');
});

/* ---------------- AI 通道（本地 HTTP 桩） ---------------- */
test('ai.runMagpie / ask：OpenAI 兼容网关、缺模型拒绝、localOnly 直接拒绝', async (t) => {
  const { home } = tmpHome(t);
  let seen = null;
  const srv = http.createServer(function (req, res) {
    let body = '';
    req.on('data', c => { body += c; });
    req.on('end', function () {
      seen = { url: req.url, auth: req.headers.authorization, body: JSON.parse(body || '{}') };
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { content: '来自网关的回答' } }] }));
    });
  });
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  t.after(() => srv.close());
  writeCfg(home, {
    ai: { engine: 'magpie', model: 'openai/gpt-5' },
    magpie: { gateway: 'http://127.0.0.1:' + srv.address().port }
  });
  const ai = require('../../scripts/lib/ai');
  const r = await ai.ask('你好', { context: '系统提示' });
  assert.equal(r.ok, true);
  assert.equal(r.engine, 'magpie');
  assert.equal(r.model, 'openai/gpt-5');
  assert.equal(r.text, '来自网关的回答');
  assert.equal(seen.url, '/v1/chat/completions');
  assert.equal(seen.auth, 'Bearer magpie');
  assert.deepEqual(seen.body.messages.map(m => m.role), ['system', 'user']);

  const engineOff = await ai.ask('x', { engine: 'magpie', localOnly: true });
  assert.equal(engineOff.code, 'no_local_engine', '网关可能转发到云端，localOnly 必须拒绝');

  writeCfg(home, { ai: { engine: 'magpie', model: '' }, magpie: { gateway: 'http://127.0.0.1:' + srv.address().port } });
  const noModel = await ai.ask('x', {});
  assert.equal(noModel.ok, false);
  assert.match(noModel.note, /未指定模型/);
});
