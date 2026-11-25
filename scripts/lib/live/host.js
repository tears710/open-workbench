'use strict';
/*
 * Open Workbench · 钉钉事件宿主管理器（T2.1，桥内常驻子进程的监督者）
 *
 * spawn tools/fetch/dingtalk_event_host.js（它再托管 dws event +listen-im），
 * 解析其 stdout NDJSON：status 行 → 进程内状态（/events 与 /freshness 出口）；
 * im-event 行 → onEvent 回调（T2.2 接 bus 扇出 SSE）。
 * 宿主意外退出按退避重启（2s 起、封顶 60s、稳定 10 分钟清零）；stop() 走 SIGTERM。
 * mode:'off'（config.json dingtalkEvents.mode）或 dws 二进制不存在 → 不启动。
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const HOST_SCRIPT = path.join(__dirname, '..', '..', '..', 'tools', 'fetch', 'dingtalk_event_host.js');
const DEF = Object.freeze({ mode: 'auto', kind: 'at-me', events: 'message' });

function create(opts) {
  const o = opts || {};
  const root = o.root || process.cwd();
  const cfg = typeof o.cfg === 'function' ? o.cfg : (() => o.cfg || {});
  const spawnFn = o.spawnFn || spawn;
  const setTimeoutFn = o.setTimeoutFn || setTimeout;
  const clearTimeoutFn = o.clearTimeoutFn || clearTimeout;
  const onEvent = typeof o.onEvent === 'function' ? o.onEvent : () => {};
  const onStatus = typeof o.onStatus === 'function' ? o.onStatus : () => {};
  const envFn = o.envFn || (() => undefined);

  const conf = () => Object.assign({}, DEF, cfg().dingtalkEvents || {});
  let child = null;
  let stopping = false;
  let startedAt = null;
  let restartTimer = null;
  let crashes = 0;
  let lastError = '';
  let hostStatus = { status: 'stopped' };
  let lastEventAt = null;
  let eventCount = 0;
  let stableSince = 0;
  let buf = '';

  function dwsBin() {
    const bins = (cfg().bins || {});
    return String(bins.dws || '').trim().replace(/^~(?=$|\/)/, os.homedir());
  }
  function enabled() {
    /* 测试/脚本可整体关停宿主，避免单测拉起真实 dws 订阅 */
    if (String(process.env.OW_EVENTS_HOST || '').toLowerCase() === 'off') return false;
    const c = conf();
    if (c.mode === 'off') return false;
    const bin = dwsBin();
    if (!bin) return false;
    /* 绝对路径判存在；裸命令名交给宿主的退避（PATH 在子进程里同样生效） */
    if (bin.includes('/') && !fs.existsSync(bin)) return false;
    return true;
  }
  function paths() {
    const dataDir = path.join(root, 'data');
    return {
      eventsDir: path.join(dataDir, 'dingtalk-events'),
      statusFile: path.join(dataDir, 'dingtalk-event-host.json')
    };
  }

  function onLine(line) {
    if (!line) return;
    let j;
    try { j = JSON.parse(line); } catch (e) { return; }
    if (!j || typeof j !== 'object') return;
    if (j.type === 'im-event') {
      lastEventAt = j.at || new Date().toISOString();
      eventCount += 1;
      onEvent(j.event, { at: j.at, file: j.file });
    } else if (j.type === 'status') {
      hostStatus = j;
      if (j.lastError) lastError = String(j.lastError).slice(0, 300);
      else if (j.status === 'ready') lastError = '';
      onStatus(hostStatus);
    }
  }

  function launch() {
    const { eventsDir, statusFile } = paths();
    const c = conf();
    child = spawnFn(process.execPath, [HOST_SCRIPT,
      '--events-dir', eventsDir, '--status-file', statusFile,
      '--kind', c.kind, '--events', c.events], {
      stdio: ['ignore', 'pipe', 'pipe'], env: envFn()
    });
    startedAt = new Date().toISOString();
    stableSince = Date.now();
    buf = '';
    child.stdout.on('data', chunk => {
      buf += String(chunk);
      let idx;
      while ((idx = buf.indexOf('\n')) >= 0) {
        onLine(buf.slice(0, idx).trim());
        buf = buf.slice(idx + 1);
      }
      if (buf.length > 1024 * 1024) buf = '';
    });
    child.stderr.on('data', chunk => {
      const t = String(chunk).trim().split('\n').filter(Boolean).pop();
      if (t) lastError = t.slice(0, 300);
    });
    child.on('error', e => { lastError = String(e && e.message || e); });
    child.on('exit', (code, sig) => {
      child = null;
      if (stopping) return;
      /* 宿主自身崩溃：监督重启（宿主内部已有 dws 级退避，这里防脚本级崩溃） */
      if (Date.now() - stableSince > 10 * 60 * 1000) crashes = 0;
      crashes += 1;
      const delay = Math.min(2000 * Math.pow(2, Math.min(crashes - 1, 5)), 60000);
      lastError = '宿主退出 code=' + code + ' signal=' + (sig || '') + (lastError ? ' · ' + lastError : '');
      hostStatus = { status: 'backoff', updatedAt: new Date().toISOString(), note: '宿主将在 ' + Math.round(delay / 1000) + 's 后重启' };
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
    hostStatus = Object.assign({}, hostStatus, { status: 'stopped', updatedAt: new Date().toISOString() });
  }

  function state() {
    return {
      enabled: enabled(),
      running: !!child,
      mode: conf().mode, kind: conf().kind,
      hostStatus: hostStatus.status, host: hostStatus,
      crashes, lastError: lastError || null,
      lastEventAt, eventCount, startedAt
    };
  }

  return { start, stop, state, enabled };
}

module.exports = { create, DEF };
