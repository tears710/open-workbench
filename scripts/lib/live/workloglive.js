'use strict';
/*
 * Open Workbench · 本地工作 LIVE 采集宿主管理器（桥内常驻子进程监督者）
 *
 * spawn tools/fetch/worklog_live.js --watch（自动扫描本机 Qoder / QwenWork / Codex 实例 +
 * 白名单人工目录，AI 分类后落 data/worklog-live.js 快照）。
 * 与 lib/live/host.js 的差别：运行状态由脚本自落盘 data/worklog-live-status.json，
 * 管理器只做进程监督与退避重启，state() 合并进程视图与脚本状态文件。
 * mode:'off'（config.json worklogLive.mode）或 OW_WORKLOG_LIVE=off → 不启动。
 */
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const SCRIPT = path.join(__dirname, '..', '..', '..', 'tools', 'fetch', 'worklog_live.js');
const DEF = Object.freeze({ mode: 'auto' });

function create(opts) {
  const o = opts || {};
  const root = o.root || process.cwd();
  const cfg = typeof o.cfg === 'function' ? o.cfg : (() => o.cfg || {});
  const spawnFn = o.spawnFn || spawn;
  const setTimeoutFn = o.setTimeoutFn || setTimeout;
  const clearTimeoutFn = o.clearTimeoutFn || clearTimeout;
  const envFn = o.envFn || (() => undefined);

  const conf = () => Object.assign({}, DEF, cfg().worklogLive || {});
  let child = null;
  let stopping = false;
  let startedAt = null;
  let restartTimer = null;
  let crashes = 0;
  let lastError = '';
  let stableSince = 0;

  function statusFile() { return path.join(root, 'data', 'worklog-live-status.json'); }
  function enabled() {
    if (String(process.env.OW_WORKLOG_LIVE || '').toLowerCase() === 'off') return false;
    return conf().mode !== 'off';
  }
  function readStatus() {
    try { return JSON.parse(fs.readFileSync(statusFile(), 'utf8')); } catch (e) { return null; }
  }

  function launch() {
    child = spawnFn(process.execPath, [SCRIPT, '--watch'], { stdio: ['ignore', 'pipe', 'pipe'], env: envFn() });
    startedAt = new Date().toISOString();
    stableSince = Date.now();
    child.stdout.on('data', () => { /* tick 行无需解析，状态走文件 */ });
    child.stderr.on('data', chunk => {
      const t = String(chunk).trim().split('\n').filter(Boolean).pop();
      if (t && !/ExperimentalWarning/.test(t)) lastError = t.slice(0, 300);
    });
    child.on('error', e => { lastError = String(e && e.message || e); });
    child.on('exit', (code, sig) => {
      child = null;
      if (stopping) return;
      /* 77 = 单例锁被占（另一桥实例的 watcher 持锁）：待命退出，不重启打架 */
      if (code === 77) { lastError = ''; return; }
      if (Date.now() - stableSince > 10 * 60 * 1000) crashes = 0;
      crashes += 1;
      const delay = Math.min(2000 * Math.pow(2, Math.min(crashes - 1, 5)), 60000);
      lastError = '宿主退出 code=' + code + ' signal=' + (sig || '') + (lastError ? ' · ' + lastError : '');
      restartTimer = setTimeoutFn(launch, delay);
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
  /* 配置变更后重载：停当前进程并重启（stopping 复位，不等退避） */
  function restart() {
    if (!enabled()) { stop(); return false; }
    if (restartTimer) { clearTimeoutFn(restartTimer); restartTimer = null; }
    const kid = child;
    stopping = false;
    child = null;
    if (kid) {
      try { kid.kill('SIGTERM'); } catch (e) { /* 已退出 */ }
      setTimeoutFn(launch, 1200); /* 留旧进程状态落盘时间 */
    } else {
      launch();
    }
    return true;
  }
  function state() {
    const snap = readStatus();
    return {
      enabled: enabled(),
      running: !!child,
      restarting: !!restartTimer,
      crashes, lastError: lastError || null, startedAt,
      snapshot: snap ? {
        status: snap.status, lastRunAt: snap.lastRunAt, lastChangeAt: snap.lastChangeAt,
        counts: snap.counts, instances: (snap.instances || []).map(x => ({ instance: x.instance, kind: x.kind, ok: x.ok }))
      } : null
    };
  }
  return { start, stop, restart, state, enabled };
}

module.exports = { create, DEF };
