'use strict';
/*
 * Open Workbench · 微信接入服务（页面 /wechat/locate + /wechat/keys/* + 发送通道探测）
 *
 * 三件事收敛在一个服务里：
 *   ① 本机扫描定位：本机工具存在时复用 locate.js（与 CLI 同口径）；公共构建不含该工具，
 *      此时返回只读占位并标记 available:false，页面显示「本机构建不含密钥工具」；
 *   ② 密钥向导：scripts/lib/wechat/wizard.js 起 wxmac 子进程跑六步；工具缺失时不可用；
 *   ③ 发送通道：scripts/lib/wechat/sender.js 的探测与计划（真发送入口在 /waker/send）。
 *
 * 只读优先：扫描不写文件；向导与发送的写动作都落在 OW_HOME/wx/（0600），不进仓库。
 */
const os = require('os');
const path = require('path');
const config = require('../config');
const WXKEY = require('../wxkey-safe');
const locate = WXKEY.locate;
const wizardMod = require('./wizard');
const senderMod = require('./sender');

function bodyOf(ctx) { return ctx && ctx.body && typeof ctx.body === 'object' ? ctx.body : {}; }
function pathOf(ctx) {
  if (ctx && ctx.u && typeof ctx.u.pathname === 'string') return ctx.u.pathname;
  return String((ctx && ctx.url) || '').split('?')[0];
}
function qp(ctx, k) {
  if (ctx && ctx.u && ctx.u.searchParams) return String(ctx.u.searchParams.get(k) || '');
  return '';
}

function create(opts) {
  const o = opts || {};
  const root = o.root || path.join(__dirname, '..', '..', '..');
  const home = o.home || os.homedir();
  const workDir = o.workDir || path.join(home, '.open-workbench', 'wx');
  const log = typeof o.log === 'function' ? o.log : null;
  const bus = o.bus && typeof o.bus.emit === 'function' ? o.bus : null;
  const cfgFn = typeof o.cfg === 'function' ? o.cfg : (() => Object.assign({}, config.load() || {}));
  const nowFn = o.now || (() => Date.now());

  const wiz = wizardMod.create({ root: root, home: home, workDir: workDir, log: log, cfg: cfgFn });
  const sender = o.sender || senderMod.create({ home: home, workDir: workDir, cfg: cfgFn, log: log });

  function resolveLoc() {
    const c = cfgFn() || {};
    if (!locate) return WXKEY.fallbackLocate({ home: home, workDir: workDir });
    return locate.resolve({ root: root, home: home, workDir: workDir, cfg: c.wechat || {} });
  }
  function locPublic(loc) {
    return {
      available: loc.available !== false,
      platform: loc.platform,
      app: loc.app,
      container: loc.container,
      accounts: loc.accounts,
      work: {
        dir: loc.work.dir,
        state: loc.work.state,
        keys: loc.work.keys,
        decrypted: loc.work.decrypted,
        candidatesAt: loc.work.candidatesAt,
        clone: loc.work.clone
      },
      snapshot: loc.snapshot
    };
  }

  /* 环境变化探测：低频签名比对（客户端/容器/账号集合），变了才推 SSE，聊天写入不会触发 */
  let scan = { at: null, sig: '', changes: 0 };
  let timer = null;
  function envSig(loc) {
    return [
      loc.app.path, loc.app.exists ? (loc.app.version || 'app') : 'noapp',
      loc.container.path, loc.container.exists ? 'c' : 'noc',
      loc.accounts.map(a => a.id).join(',')
    ].join('|');
  }
  function scanOnce(announce) {
    let loc;
    try { loc = resolveLoc(); } catch (e) { return null; }
    const sig = envSig(loc);
    const changed = !!scan.sig && sig !== scan.sig;
    if (changed) {
      scan.changes += 1;
      if (bus) bus.emit('wechat-env', {
        at: new Date(nowFn()).toISOString(),
        app: { exists: loc.app.exists, version: loc.app.version },
        container: { exists: loc.container.exists, backup: loc.container.backup },
        accounts: loc.accounts.map(a => ({ id: a.id, dbCount: a.dbCount }))
      });
      if (log && announce !== false) log('wechat.env changed app=' + (loc.app.exists ? 'y' : 'n') + ' container=' + (loc.container.exists ? 'y' : 'n') + ' accounts=' + loc.accounts.length);
    }
    scan.at = new Date(nowFn()).toISOString();
    scan.sig = sig;
    return loc;
  }
  function startWatch() {
    scanOnce(false);
    if (timer) return;
    const conf = () => ((cfgFn() || {}).wechat || {});
    const every = Math.max(15000, Number(conf().scanIntervalMs) || 30000);
    timer = setInterval(() => scanOnce(true), every);
    if (typeof timer.unref === 'function') timer.unref();
  }
  function stopWatch() { if (timer) { clearInterval(timer); timer = null; } }

  function status() { return wiz.status(); }

  async function handle(ctx) {
    const send = ctx.send;
    const m = String(ctx.m || 'GET').toUpperCase();
    const p = pathOf(ctx);
    if (!/^\/wechat\/locate(\/|$)/.test(p) && !/^\/wechat\/keys(\/|$)/.test(p) && !/^\/wechat\/send(\/|$)/.test(p)) return false;
    const B = bodyOf(ctx);
    const ok = (obj) => { send(200, Object.assign({ ok: true }, obj || {})); return true; };
    const err = (code, obj) => { send(code, Object.assign({ ok: false }, obj || {})); return true; };

    try {
      if (m === 'GET' && p === '/wechat/locate') {
        const loc = scanOnce(qp(ctx, 'quiet') !== '1');
        if (!loc) return err(500, { code: 'scan_failed', note: '本机扫描失败' });
        return ok({
          locate: locPublic(loc),
          watcher: { at: scan.at, changes: scan.changes, active: !!timer },
          send: sender.probe()
        });
      }
      if (m === 'GET' && p === '/wechat/keys/job') {
        return ok({ wizard: status() });
      }
      if (m === 'POST' && p === '/wechat/keys/job') {
        const step = String(B.step || '').trim();
        const r = wiz.start(step, B);
        if (!r.ok) return err(r.code === 'busy' ? 409 : r.code === 'bad_step' ? 400 : r.code === 'need_confirm' ? 428 : r.code === 'unavailable' ? 503 : 409, r);
        return ok({ job: r.job, wizard: status() });
      }
      if (m === 'POST' && p === '/wechat/keys/job/cancel') {
        const r = wiz.cancel();
        if (!r.ok) return err(r.code === 'not_running' ? 409 : 409, r);
        return ok({ wizard: status() });
      }
      if (m === 'GET' && p === '/wechat/send/probe') {
        return ok({ send: sender.probe() });
      }
      if (m === 'POST' && p === '/wechat/send/plan') {
        return ok({ plan: sender.plan({ convName: B.convName, text: String(B.text || '') }) });
      }
      return err(404, { code: 'not_found', note: '未知 /wechat 接入路由' });
    } catch (e) {
      if (log) log('wechat.route fail ' + String((e && e.message) || e).slice(0, 120));
      return err(500, { code: 'internal', note: String((e && e.message) || e).slice(0, 160) });
    }
  }

  function state() {
    const w = wiz.status();
    const loc = w.locate;
    return {
      wizard: { running: w.running, step: w.step, job: w.job ? { step: w.job.step, status: w.job.status, startedAt: w.job.startedAt } : null },
      locate: {
        app: loc.app.exists ? (loc.app.version || loc.app.path) : '',
        container: loc.container.exists, backup: loc.container.backup,
        accounts: loc.accounts.length,
        keys: loc.work.keys.exists, decrypted: loc.work.decrypted.exists
      },
      scan: { at: scan.at, changes: scan.changes, active: !!timer },
      send: (function () { const p = sender.probe(); return { ready: p.ready, enabled: p.enabled, note: p.note }; })()
    };
  }

  return {
    handle, state, status, locate: () => scanOnce(true), wizard: wiz, sender: sender,
    startWatch, stopWatch, rescan: () => scanOnce(true), resolveLoc,
    close: () => { stopWatch(); wiz.close(); }
  };
}

module.exports = { create };
