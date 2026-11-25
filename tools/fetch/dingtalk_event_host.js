#!/usr/bin/env node
'use strict';
/*
 * Open Workbench · 钉钉事件宿主（T2.1，桥的常驻子进程）
 *
 * 职责：托管 `dws event +listen-im` 长连接，把 IM 事件变成两路输出——
 *   1) 落盘 <events-dir>/<id>.json（单事件单文件，消费者 tools/fetch/dingtalk_realtime_todo.js
 *      watch 该目录：打分 → data/dingtalk-todos.json → processed/ 归档）
 *   2) 本进程 stdout 逐行 NDJSON：{type:'im-event',at,file,event} 与
 *      {type:'status',status:starting|ready|backoff|stopped,...}（桥解析后扇出 SSE）
 *
 * dws 契约（skills/dingtalk-event）：stdout 只出事件 NDJSON（--flatten -f ndjson），
 * stderr 出生命周期；必须等到 stderr 的 `[event] ready` 才算就绪；退出用 SIGTERM
 * 让订阅自动取消，禁止 kill -9。断线按指数退避重连（1s 起、封顶 --max-backoff-ms），
 * 错误文本里的 retry_after_seconds=N / next_retry_at=<ISO> 取更大者。
 *
 * 手动运行：node tools/fetch/dingtalk_event_host.js --kind at-me
 */
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..', '..');
const DEFAULTS = Object.freeze({
  eventsDir: path.join(ROOT, 'data', 'dingtalk-events'),
  statusFile: path.join(ROOT, 'data', 'dingtalk-event-host.json'),
  dwsBin: process.env.DWS_BIN || path.join(process.env.HOME || '', '.qoder', 'bin', 'dws'),
  kind: 'at-me',
  events: 'message',
  maxBackoffMs: 60000,
  baseBackoffMs: 1000
});

function nowIso() { return new Date().toISOString(); }
function emitLine(obj) { process.stdout.write(JSON.stringify(obj) + '\n'); }

function atomicWrite(fp, content) {
  fs.mkdirSync(path.dirname(fp), { recursive: true, mode: 0o700 });
  const tmp = fp + '.' + process.pid + '.tmp';
  fs.writeFileSync(tmp, content, { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tmp, fp);
}

/* 从错误文本提取上游要求的等待时间（秒或绝对时刻）；无则 0 */
function retryAfterMs(text, now) {
  const s = String(text || '');
  const sec = /retry_after_seconds[=:]\s*(\d{1,6})/i.exec(s);
  if (sec) return Number(sec[1]) * 1000;
  const at = /next_retry_at[=:]\s*(\d{4}-\d{2}-\d{2}[T ][\d:.]+Z?)/i.exec(s);
  if (at) {
    const t = Date.parse(at[1]);
    if (Number.isFinite(t)) return Math.max(0, t - now);
  }
  return 0;
}

/* dws 命令面不匹配（二进制过旧或走错 shim，如 v1.0.52 无 event +listen-im；QoderWork shim 自 v1.0.68 起已具备）：重试不可能成功 */
const FATAL_CLI_RE = /unknown flag|unknown shorthand flag|unknown command|flag needs an argument/i;
function isFatalCliError(text) { return FATAL_CLI_RE.test(String(text || '')); }

function createHost(opts) {
  const o = Object.assign({}, DEFAULTS, opts || {});
  const spawnFn = o.spawnFn || spawn;
  const setTimeoutFn = o.setTimeoutFn || setTimeout;
  const clearTimeoutFn = o.clearTimeoutFn || clearTimeout;
  const writeLine = o.writeLine || emitLine;
  const writeFileFn = o.writeFileFn || atomicWrite;
  const maxBackoff = Math.max(1000, Number(o.maxBackoffMs) || DEFAULTS.maxBackoffMs);
  const baseBackoff = Math.max(100, Number(o.baseBackoffMs) || DEFAULTS.baseBackoffMs);

  let child = null;
  let stopping = false;
  let attempt = 0;
  let status = 'stopped';
  let lastError = '';
  let readyAt = null;
  let lastEventAt = null;
  let eventCount = 0;
  let retryTimer = null;
  let buf = '';
  /* 本轮 stderr 里出现过命令面不匹配（unknown flag/command）：永久性失败，不再退避重试 */
  let fatalCli = false;

  function setStatus(next, extra) {
    status = next;
    const view = Object.assign({
      ok: true, type: 'status', status, attempt,
      lastError: lastError || null, readyAt, lastEventAt, eventCount,
      kind: o.kind, events: o.events, pid: child ? child.pid : null,
      updatedAt: nowIso()
    }, extra || {});
    writeLine(view);
    try { writeFileFn(o.statusFile, JSON.stringify(view, null, 2) + '\n'); }
    catch (e) { /* 状态落盘失败不阻塞监听 */ }
  }

  function scheduleRetry(why) {
    if (stopping) return;
    /* 永久性失败：dws 命令面不匹配（二进制过旧或走错 shim，如 v1.0.52 无 +listen-im/--kind；
     * QoderWork shim 自 v1.0.68 起已支持，剩余触发面主要是未登录或旧备份二进制）。重试不可能成功，只会每 60s 空转刷状态文件——
     * 如实标 fatal 停机，等换二进制（config bins.dws）或给新版 dws 登录后重启桥。
     * 判据取整段 stderr（fatalCli）而不只是末行：dws 的用法提示会把关键行挤到前面。 */
    if (fatalCli || isFatalCliError(why) || isFatalCliError(lastError)) {
      lastError = String(why || lastError || '').slice(0, 300);
      setStatus('fatal', { fatal: true, error: lastError });
      return;
    }
    const now = Date.now();
    const backoff = Math.min(baseBackoff * Math.pow(2, Math.min(attempt, 16)), maxBackoff);
    const after = Math.max(backoff, retryAfterMs(why, now), 0);
    attempt += 1;
    lastError = String(why || '').slice(0, 300);
    setStatus('backoff', { nextRetryMs: Math.round(after), error: lastError });
    retryTimer = setTimeoutFn(start, after);
  }

  function handleEvent(ev) {
    if (!ev || typeof ev !== 'object' || Array.isArray(ev)) return;
    const at = nowIso();
    lastEventAt = at;
    eventCount += 1;
    const id = 'ev-' + Date.now() + '-' + process.pid + '-' + crypto.randomBytes(4).toString('hex');
    const file = path.join(o.eventsDir, id + '.json');
    try { writeFileFn(file, JSON.stringify(ev) + '\n'); }
    catch (e) {
      lastError = 'event_write_failed: ' + String(e && e.message || e).slice(0, 160);
      return;
    }
    writeLine({ ok: true, type: 'im-event', at, file, event: ev });
  }

  function start() {
    if (stopping) return;
    if (retryTimer) { clearTimeoutFn(retryTimer); retryTimer = null; }
    lastError = ''; /* 新一轮尝试清掉上一轮诊断，retry_after 提示只作用于本次失败 */
    fatalCli = false;
    setStatus('starting');
    /* +listen-im：输出格式走全局 -f ndjson（--flatten 是 event consume 的旗标） */
    let args = ['event', '+listen-im', '--kind', o.kind, '-f', 'ndjson'];
    if (o.events && o.events !== 'message') args = args.concat(['--events', o.events]);
    try {
      child = spawnFn(o.dwsBin, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (e) {
      lastError = 'spawn_failed: ' + String(e && e.message || e);
      scheduleRetry(lastError);
      return;
    }
    setStatus('starting', { pid: child.pid });
    child.on('error', e => { lastError = String(e && e.message || e); });
    child.stderr.on('data', chunk => {
      const text = String(chunk);
      if (isFatalCliError(text)) fatalCli = true;
      if (/\[event\] ready/.test(text)) {
        if (status !== 'ready') { attempt = 0; readyAt = nowIso(); setStatus('ready'); }
        return;
      }
      /* dws 错误多为 pretty JSON：能解析就取 error.message，否则取末两行 */
      let msg = '';
      const t = text.trim();
      if (t.startsWith('{')) {
        try {
          const j = JSON.parse(t);
          const e = j && j.error;
          msg = (e && (e.message || e.code)) || (j && j.message) || '';
        } catch (e) { /* 非整段 JSON 按行取 */ }
      }
      if (!msg) msg = t.split('\n').filter(Boolean).slice(-2).join(' | ');
      if (msg) lastError = msg.slice(0, 300);
    });
    child.stdout.on('data', chunk => {
      buf += String(chunk);
      let idx;
      while ((idx = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, idx).trim();
        buf = buf.slice(idx + 1);
        if (!line) continue;
        try { handleEvent(JSON.parse(line)); }
        catch (e) { /* 单行坏数据不吞后续事件 */ }
      }
      if (buf.length > 1024 * 1024) buf = ''; /* 防无换行垃圾撑爆内存 */
    });
    child.on('exit', (code, sig) => {
      child = null;
      if (stopping) { setStatus('stopped', { exitCode: code }); return; }
      scheduleRetry('dws exited code=' + code + ' signal=' + (sig || '') + (lastError ? ' ' + lastError : ''));
    });
  }

  function stop() {
    if (stopping) return;
    stopping = true;
    if (retryTimer) { clearTimeoutFn(retryTimer); retryTimer = null; }
    const kid = child;
    if (kid) {
      /* SIGTERM 让 dws 自动取消本次订阅（契约禁止 kill -9）；进程随子流关闭自然退出 */
      setStatus('stopped', { pid: kid.pid });
      try { kid.kill('SIGTERM'); } catch (e) { /* 已退出 */ }
    } else {
      setStatus('stopped');
    }
  }

  return {
    start,
    stop,
    get status() { return { status, attempt, lastError, readyAt, lastEventAt, eventCount }; }
  };
}

function parseArgs(argv) {
  const o = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i], next = argv[i + 1];
    if ((a === '--events-dir' || a === '--kind' || a === '--events' || a === '--dws' || a === '--status-file') && next) {
      o[a.slice(2).replace(/-([a-z])/g, (m, c) => c.toUpperCase())] = next;
      i++;
    } else if (a === '--max-backoff-ms' && next) { o.maxBackoffMs = Number(next); i++; }
    else if (a === '--help' || a === '-h') o.help = true;
  }
  return o;
}

module.exports = { createHost, parseArgs, retryAfterMs, isFatalCliError, FATAL_CLI_RE, DEFAULTS };

if (require.main === module) {
  const argv = process.argv.slice(2);
  if (argv.includes('--help') || argv.includes('-h')) {
    console.log('Usage: node tools/fetch/dingtalk_event_host.js [--events-dir <dir>] [--kind at-me] [--events message,reaction,read,recall] [--dws <bin>] [--status-file <file>] [--max-backoff-ms N]');
    process.exit(0);
  }
  const o = parseArgs(argv);
  const host = createHost(o);
  let stopping = false;
  const shutdown = () => {
    if (stopping) return;
    stopping = true;
    host.stop();
    setTimeout(() => process.exit(0), 9000).unref();
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
  host.start();
}
