'use strict';
/*
 * Open Workbench · 钉钉事件消费者监督者（T2.2，桥内常驻子进程的监督者之二）
 *
 * spawn tools/fetch/dingtalk_realtime_todo.js watch：监听 data/dingtalk-events/ 落盘事件 →
 * 打分 / 去重 / 事务归档 → data/dingtalk-todos.{json,js} 快照（钉钉页「实时客户待办候选」数据源）。
 * 生命周期与 host.js 同款：意外退出指数退避重启（2s 起、封顶 60s、稳定 10 分钟清零）；
 * stop() 走 SIGTERM（消费者内部有事务回滚与锁清理，禁 kill -9）。
 * config dingtalkEvents.mode:'off' 或 OW_EVENTS_HOST=off → 不启动（消费者不需要 dws 二进制）。
 */
const path = require('path');
const { spawn } = require('child_process');

const SCRIPT = path.join(__dirname, '..', '..', '..', 'tools', 'fetch', 'dingtalk_realtime_todo.js');

function create(opts) {
  const o = opts || {};
  const root = o.root || process.cwd();
  const cfg = typeof o.cfg === 'function' ? o.cfg : (() => o.cfg || {});
  const spawnFn = o.spawnFn || spawn;
  const setTimeoutFn = o.setTimeoutFn || setTimeout;
  const clearTimeoutFn = o.clearTimeoutFn || clearTimeout;
  const envFn = o.envFn || (() => undefined);

  const conf = () => (cfg().dingtalkEvents || {});
  let child = null;
  let stopping = false;
  let startedAt = null;
  let restartTimer = null;
  let crashes = 0;
  let lastError = '';
  let stableSince = 0;
  let processedEvents = 0;

  function enabled() {
    if (String(process.env.OW_EVENTS_HOST || '').toLowerCase() === 'off') return false;
    return conf().mode !== 'off';
  }
  function paths() {
    const dataDir = path.join(root, 'data');
    return {
      eventsDir: path.join(dataDir, 'dingtalk-events'),
      outputDir: dataDir,
      stateFile: path.join(dataDir, 'dingtalk-realtime.state.json')
    };
  }

  function launch() {
    const p = paths();
    child = spawnFn(process.execPath, [SCRIPT, 'watch',
      '--events-dir', p.eventsDir, '--output-dir', p.outputDir, '--state-file', p.stateFile], {
      stdio: ['ignore', 'pipe', 'pipe'], env: envFn()
    });
    startedAt = new Date().toISOString();
    stableSince = Date.now();
    let errBuf = '';
    child.stdout.on('data', chunk => {
      /* watch 模式 stdout 仅退出摘要行；数一下即可，不转发（候选经快照文件到页面） */
      const n = String(chunk).split('\n').filter(l => l.trim().startsWith('{')).length;
      if (n) processedEvents += n;
    });
    child.stderr.on('data', chunk => {
      errBuf = (errBuf + String(chunk)).split('\n').filter(Boolean).pop() || '';
      lastError = errBuf.slice(0, 300);
    });
    child.on('error', e => { lastError = String(e && e.message || e); });
    child.on('exit', (code, sig) => {
      child = null;
      if (stopping) return;
      if (Date.now() - stableSince > 10 * 60 * 1000) crashes = 0;
      crashes += 1;
      const delay = Math.min(2000 * Math.pow(2, Math.min(crashes - 1, 5)), 60000);
      lastError = ('消费者退出 code=' + code + ' signal=' + (sig || '') + (lastError ? ' · ' + lastError : '')).slice(0, 300);
      restartTimer = setTimeoutFn(start, delay);
    });
  }

  function start() {
    if (stopping || child) return false;
    if (restartTimer) { clearTimeoutFn(restartTimer); restartTimer = null; }
    if (!enabled()) return false;
    launch();
    return true;
  }

  function stop() {
    stopping = true;
    if (restartTimer) { clearTimeoutFn(restartTimer); restartTimer = null; }
    const kid = child;
    child = null;
    if (kid) { try { kid.kill('SIGTERM'); } catch (e) { /* 已退出 */ } }
  }

  function state() {
    return {
      enabled: enabled(), running: !!child,
      crashes, lastError: lastError || null,
      processedEvents, startedAt
    };
  }

  return { start, stop, state, enabled };
}

module.exports = { create };
