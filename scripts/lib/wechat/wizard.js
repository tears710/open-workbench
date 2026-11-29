'use strict';
/*
 * Open Workbench · 微信密钥向导（页面驱动的六步 job 执行器）
 *
 * 只做「起进程 + 记录进度 + 回传日志尾」，取密钥的全部逻辑在本机构建附带的 wxmac.js：
 *   doctor → prepare → capture → verify → decrypt → restore
 * prepare / restore 会退出微信、搬动容器目录，必须显式 confirm；
 * 同一时刻只允许一个步骤在跑，job 状态落 OW_HOME/wx/wizard.json（0600），
 * 完整输出追加到 OW_HOME/wx/wizard.log（0600），页面只拿到脱敏后的尾部。
 *
 * 公共核心快照不含本机微信工具：此时向导整体置为不可用（available:false），
 * start 返回 code:'unavailable'，页面据此显示说明，而不是假装能取密钥。
 *
 * 桥只监听 127.0.0.1 且要求 X-Open-Workbench 头，页面是唯一调用方。
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const config = require('../config');
const WXKEY = require('../wxkey-safe');
const locate = WXKEY.locate;

const STEPS = [
  {
    k: 'doctor', label: '① 环境体检', desc: '只读检查：微信版本、签名标志、容器、加密库、lldb', timeoutMs: 120000
  },
  {
    k: 'prepare', label: '② 备份容器并重签副本', desc: '退出微信 → 原容器整份搬到 *.sabak → APFS 克隆回原位 → 重签微信副本（get-task-allow）',
    risky: true, timeoutMs: 300000,
    risk: '会退出正在运行的微信，并临时把容器目录换成克隆体；原始数据停在 *.sabak，随时可用「还原」找回。'
  },
  {
    k: 'capture', label: '③ 采集密钥候选', desc: 'LLDB 断点 CCKeyDerivationPBKDF 采集候选；副本若停在扫码页需手机扫码登录；新版 macOS 沙盒死锁会自动切兼容签名',
    timeoutMs: 420000
  },
  {
    k: 'verify', label: '④ 逐库校验', desc: '用候选逐库试解首页，得到每个库的 AES key 与主口令',
    timeoutMs: 420000
  },
  {
    k: 'decrypt', label: '⑤ 解密数据库', desc: '按密钥表解密到 ~/.open-workbench/wx/decrypted（仅本机）', timeoutMs: 900000
  },
  {
    k: 'restore', label: '⑥ 还原原容器', desc: '结束副本、丢弃克隆容器、把 *.sabak 搬回原位并重启官方微信',
    risky: true, timeoutMs: 180000,
    risk: '会结束重签副本并替换容器目录回原始备份；若官方微信正在运行也会被退出。'
  }
];
const ORDER = STEPS.map(s => s.k);
const LABEL = {};
for (const s of STEPS) LABEL[s.k] = s.label;
const LOG_MAX = 4000;
const LOG_ROTATE = 2 * 1024 * 1024;

function clamp(n, lo, hi) { return Math.min(Math.max(Math.round(Number(n) || 0), lo), hi); }
function iso(ms) { return new Date(ms).toISOString(); }
function readJson(fp) { try { return JSON.parse(fs.readFileSync(fp, 'utf8')); } catch (e) { return null; } }
function ensureDir(d) { fs.mkdirSync(d, { recursive: true, mode: 0o700 }); }
/* 日志脱敏：64 位 hex（密钥/主口令）与 key=<hex> 只留前 6 位 */
function redact(s) {
  return String(s == null ? '' : s)
    .replace(/\b[0-9a-fA-F]{64}\b/g, m => m.slice(0, 6) + '…')
    .replace(/(key=)([0-9a-fA-F]{8,})/g, (m, p, h) => p + h.slice(0, 6) + '…');
}

function create(opts) {
  const o = opts || {};
  const home = o.home || os.homedir();
  const root = o.root || path.join(__dirname, '..', '..', '..');
  const workDir = o.workDir || path.join(home, '.open-workbench', 'wx');
  const stateFile = path.join(workDir, 'wizard.json');
  const logFile = path.join(workDir, 'wizard.log');
  const log = typeof o.log === 'function' ? o.log : null;
  const nowFn = o.now || (() => Date.now());
  const spawnFn = o.spawn || spawn;
  const cfgFn = typeof o.cfg === 'function' ? o.cfg : (() => Object.assign({}, config.load() || {}));

  const wxmac = path.join(root, 'tools', 'wxkey', 'wxmac.js');
  const available = !!locate && fs.existsSync(wxmac);
  const UNAVAILABLE_NOTE = '当前构建不含本机微信密钥工具，密钥向导不可用';

  let current = null;   /* { step, child, startedAt, timer } */

  function writeState(s) {
    ensureDir(workDir);
    fs.writeFileSync(stateFile, JSON.stringify(s, null, 2));
    try { fs.chmodSync(stateFile, 0o600); } catch (e) { /* 文件系统不支持时忽略 */ }
  }
  function appendLog(text) {
    try {
      ensureDir(workDir);
      try {
        const st = fs.statSync(logFile);
        if (st.size > LOG_ROTATE) fs.renameSync(logFile, logFile + '.1');
      } catch (e) { /* 首次写 */ }
      fs.appendFileSync(logFile, redact(text));
      try { fs.chmodSync(logFile, 0o600); } catch (e2) { /* 忽略 */ }
    } catch (e) { /* 日志是旁路 */ }
  }

  function resolveLoc() {
    const cfg = cfgFn() || {};
    if (!locate) return WXKEY.fallbackLocate({ home: home, workDir: workDir });
    return locate.resolve({ root: root, home: home, workDir: workDir, cfg: cfg.wechat || {} });
  }

  /* 桥重启后遗留的 running 视为中断：子进程已不在，不能一直显示「执行中」 */
  function reconcile(s) {
    if (!s || s.status !== 'running') return s;
    if (current && current.step === s.step) return s;
    const step = STEPS.filter(x => x.k === s.step)[0];
    const limit = (step ? step.timeoutMs : 600000) + 60000;
    const started = Date.parse(s.startedAt || '') || 0;
    if (started && nowFn() - started < limit) return s;
    const next = Object.assign({}, s, {
      status: 'interrupted', endedAt: iso(nowFn()), exitCode: null,
      note: '执行被中断（本地服务重启或步骤超时），可重新执行本步骤'
    });
    writeState(next);
    return next;
  }
  function readState() { return reconcile(readJson(stateFile)); }

  function precheck(step, loc) {
    if (step === 'prepare') {
      if (!loc.app.exists) return '未找到微信客户端（' + loc.app.path + '）';
      if (!loc.container.exists) return '未找到微信数据容器（' + loc.container.path + '）';
    }
    if (step === 'capture' && !loc.work.clone.exists) return '工作副本不存在：先完成「备份容器并重签副本」';
    if (step === 'verify' && !loc.work.candidatesAt.exists) return '无密钥候选：先完成「采集密钥候选」';
    if (step === 'decrypt' && !loc.work.keys.exists) return '无密钥表：先完成「逐库校验」';
    if (step === 'restore' && !loc.container.backup && !loc.work.clone.exists) return '没有可还原的备份：未执行过「备份容器并重签副本」';
    return '';
  }

  function argsFor(step, q) {
    if (step === 'prepare') {
      return ['prepare', '--yes']
        .concat(q.kill === true ? ['--kill'] : [])
        .concat(q.noSandbox === true ? ['--no-sandbox'] : []);
    }
    if (step === 'capture') {
      const a = ['capture', '--seconds', String(clamp(q.seconds || 200, 30, 900))];
      if (q.mode === 'attach') a.push('--mode', 'attach');
      return a;
    }
    if (step === 'decrypt') {
      const only = (Array.isArray(q.only) ? q.only : [])
        .map(x => String(x || '').trim().toLowerCase()).filter(x => /^[a-z_]{1,20}$/.test(x)).slice(0, 8);
      return only.length ? ['decrypt', '--only', only.join(',')] : ['decrypt'];
    }
    if (step === 'restore') return q.relaunch === false ? ['restore', '--no-relaunch'] : ['restore'];
    return [step];
  }

  function start(step, q) {
    if (!available) return { ok: false, code: 'unavailable', note: UNAVAILABLE_NOTE };
    const s = STEPS.filter(x => x.k === step)[0];
    if (!s) return { ok: false, code: 'bad_step', note: '未知步骤：' + String(step || '').slice(0, 20) };
    if (current) return { ok: false, code: 'busy', note: '已有步骤在执行：' + current.step };
    const prev = readState();
    if (prev && prev.status === 'running') return { ok: false, code: 'busy', note: '已有步骤在执行：' + prev.step };
    if (s.risky && q.confirm !== true) {
      return { ok: false, code: 'need_confirm', note: '该步骤有风险，需页面二次确认', risk: s.risk };
    }
    const loc = resolveLoc();
    const miss = precheck(step, loc);
    if (miss) return { ok: false, code: 'not_ready', note: miss };

    const args = argsFor(step, q);
    const startedAt = iso(nowFn());
    const child = spawnFn(process.execPath, [wxmac].concat(args), {
      cwd: root, env: typeof config.childEnv === 'function' ? config.childEnv() : process.env, stdio: ['ignore', 'pipe', 'pipe']
    });
    const state = {
      step: s.k, label: s.label, args: args, status: 'running',
      startedAt: startedAt, endedAt: null, exitCode: null, tail: '', note: ''
    };
    writeState(state);
    appendLog('\n===== ' + startedAt + ' · wxmac ' + args.join(' ') + ' =====\n');

    let tail = '';
    let flushAt = 0;
    const onData = (buf) => {
      const text = redact(String(buf));
      appendLog(text);
      tail = (tail + text).slice(-LOG_MAX);
      const t = nowFn();
      if (t - flushAt > 700) {
        flushAt = t;
        state.tail = tail;
        writeState(state);
      }
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);

    const timer = setTimeout(() => {
      try { child.kill('SIGINT'); } catch (e) { /* 已退出 */ }
      appendLog('\n!! 步骤超时，已发送 SIGINT\n');
    }, s.timeoutMs);
    if (typeof timer.unref === 'function') timer.unref();

    current = { step: s.k, child: child, startedAt: nowFn(), timer: timer };
    const finish = (code, err) => {
      if (current && current.child === child) { clearTimeout(current.timer); current = null; }
      state.status = code === 0 ? 'done' : 'failed';
      state.exitCode = code == null ? null : Number(code);
      state.endedAt = iso(nowFn());
      state.tail = tail;
      if (code !== 0) state.note = (err && String(err.message || err).slice(0, 160)) || '步骤退出码 ' + code;
      writeState(state);
      appendLog('\n===== ' + state.endedAt + ' · ' + s.k + ' ' + state.status + '（exit ' + state.exitCode + '） =====\n');
      if (log) log('wechat.wizard ' + s.k + ' ' + state.status + ' exit=' + state.exitCode);
    };
    child.on('error', (err) => finish(null, err));
    child.on('close', (code) => finish(code, null));

    if (log) log('wechat.wizard start ' + s.k + ' args=' + args.join(' '));
    return { ok: true, job: Object.assign({}, state, { tail: tail.slice(-1200) }) };
  }

  /* 只允许中断可安全中断的步骤：prepare 搬移容器/restore 替换容器做一半风险更大 */
  function cancel() {
    if (!current) return { ok: false, code: 'not_running', note: '没有执行中的步骤' };
    if (current.step === 'prepare' || current.step === 'restore') {
      return { ok: false, code: 'not_cancellable', note: current.step + ' 不支持中断：中途打断可能留下半搬移状态' };
    }
    try { current.child.kill('SIGINT'); } catch (e) { /* 已退出 */ }
    appendLog('\n· 用户请求中断 ' + current.step + '\n');
    return { ok: true };
  }

  /* 页面主视图：步骤清单 + 每条的就绪/完成判定 + 当前 job 与日志尾 */
  function status() {
    const loc = resolveLoc();
    const st = readState();
    const stage = (loc.work.state && loc.work.state.stage) || 'none';
    const job = st ? Object.assign({}, st, { tail: String(st.tail || '').slice(-LOG_MAX) }) : null;
    const steps = STEPS.map(s => {
      let done = false, ready = true, note = '';
      if (s.k === 'doctor') done = stage !== 'none' || loc.work.keys.exists || loc.work.decrypted.exists;
      if (s.k === 'prepare') { done = stage !== 'none' && stage !== 'restored'; ready = loc.app.exists && loc.container.exists; }
      if (s.k === 'capture') { done = stage === 'captured' || stage === 'verified' || stage === 'restored' || loc.work.keys.exists; ready = loc.work.clone.exists; }
      if (s.k === 'verify') { done = loc.work.keys.exists; ready = loc.work.candidatesAt.exists; }
      if (s.k === 'decrypt') { done = loc.work.decrypted.exists && loc.work.decrypted.files > 0; ready = loc.work.keys.exists; }
      if (s.k === 'restore') { done = stage === 'restored'; ready = loc.container.backup || loc.work.clone.exists; }
      if (!ready) note = precheck(s.k, loc);
      if (!available) { done = false; ready = false; note = UNAVAILABLE_NOTE; }
      const running = !!(current && current.step === s.k);
      return {
        k: s.k, label: s.label, desc: s.desc, risky: !!s.risky, risk: s.risk || '',
        done: done, ready: ready, running: running, note: note
      };
    });
    return {
      available: available,
      reason: available ? '' : UNAVAILABLE_NOTE,
      running: !!current,
      step: current ? current.step : (job && job.status === 'running' ? job.step : ''),
      job: job,
      steps: steps,
      locate: loc,
      logFile: logFile,
      logTail: job && job.tail ? job.tail : ''
    };
  }

  function close() {
    if (current) { try { current.child.kill('SIGTERM'); } catch (e) { /* 已退出 */ } clearTimeout(current.timer); current = null; }
  }

  return { start, cancel, status, close, STEPS, ORDER, LABEL, readState };
}

module.exports = { create, STEPS, ORDER, LABEL, redact };
