'use strict';
/*
 * Open Workbench · 微信发送通道（macOS UI 自动化，默认关闭）
 *
 * 用 AppleScript + System Events 驱动本机微信窗口：搜索会话名 → 回车打开 → 粘贴 → 回车发送。
 * 这是「接管个人微信」的唯一真实发送通道，因此护栏放在最前面：
 *   · 仅 darwin；需微信在跑、需给终端/工作台授予「辅助功能」与「自动化」权限；
 *   · 每次按键前都确认微信有主窗口且 frontmost 是 WeChat：激活失败/窗口被关/被别的应用抢占时
 *     直接中止（OW_WECHAT_NOT_FRONTMOST 等），绝不把群名或正文敲进当前的前台应用（曾把正文
 *     打进别的应用的搜索框）；
 *   · config.wechat.send.enabled 默认 false，页面上打开要二次确认；
 *   · 每次发送仍需调用方传 confirm:true（自动回复场景由「开启接管」这一步一次性确认）；
 *   · 会话名与正文都走剪贴板粘贴：keystroke 敲中文会被输入法/键盘布局改字（搜错群或搜不到），
 *     粘贴与输入法无关；正文先写 0600 临时文件，避免 shell/AppleScript 注入，发送后恢复原剪贴板；
 *   · 发送前先按微信会话数据做「精确且唯一」校验（有 convId 时以 id 为准）：微信搜索框
 *     取第一条结果，名字打错/重名会发错群，所以未匹配、重名、数据不可用一律不发；
 *   · 发送前由调用方做限频、去重与报价/承诺拦截——本模块只负责最后一步。
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync, execFile } = require('child_process');
const policy = require('../twin/policy');

const DEF = Object.freeze({
  searchDelayMs: 1000,
  sendDelayMs: 600,
  timeoutMs: 45000
});

const APPLESCRIPT = `on run argv
  set convName to item 1 of argv
  set bodyPath to item 2 of argv
  set prevClip to ""
  try
    set prevClip to the clipboard as text
  end try
  set bodyText to (read (POSIX file bodyPath) as «class utf8»)
  try
    tell application "WeChat" to activate
    delay 0.5
    tell application "System Events"
      set wxProc to application process "WeChat"
      if not (exists wxProc) then error "OW_WECHAT_GONE"
      if (count of windows of wxProc) is 0 then error "OW_WECHAT_NO_WINDOW"
      set tries to 0
      repeat while (not (frontmost of wxProc)) and (tries < 25)
        try
          set frontmost of wxProc to true
        end try
        delay 0.2
        set tries to tries + 1
      end repeat
      if not (frontmost of wxProc) then error "OW_WECHAT_NOT_FRONTMOST"
      try
        perform action "AXRaise" of window 1 of wxProc
      end try
      delay 0.2
      if not (frontmost of wxProc) then error "OW_WECHAT_NOT_FRONTMOST"
      keystroke "f" using command down
      delay 0.5
      if not (frontmost of wxProc) then error "OW_WECHAT_NOT_FRONTMOST"
      set the clipboard to convName
      keystroke "v" using command down
      delay 1.0
      if not (frontmost of wxProc) then error "OW_WECHAT_NOT_FRONTMOST"
      key code 36
      delay 1.0
      if not (frontmost of wxProc) then error "OW_WECHAT_NOT_FRONTMOST"
      set the clipboard to bodyText
      keystroke "v" using command down
      delay 0.5
      if not (frontmost of wxProc) then error "OW_WECHAT_NOT_FRONTMOST"
      key code 36
    end tell
  on error errMsg number errNum
    try
      set the clipboard to prevClip
    end try
    error errMsg number errNum
  end try
  delay 0.6
  try
    set the clipboard to prevClip
  end try
end run
`;

function clip(s, n) {
  const t = String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
  return t.length > n ? t.slice(0, n - 1) + '…' : t;
}
function sha(s) { return require('crypto').createHash('sha256').update(String(s || ''), 'utf8').digest('hex').slice(0, 16); }
/* 会话名归一：去零宽字符与全部空白、忽略大小写——只用于比对，不用于输入微信搜索框。
 * 宁可把「A B」与「AB」判成重名拦下，也不让搜索框去猜。 */
function normName(s) {
  return String(s == null ? '' : s).replace(/[\u200b-\u200f\ufeff]/g, '').replace(/\s+/g, '').toLowerCase();
}

function create(opts) {
  const o = opts || {};
  const home = o.home || os.homedir();
  const workDir = o.workDir || path.join(home, '.open-workbench', 'wx');
  const cfgFn = typeof o.cfg === 'function' ? o.cfg : (() => o.cfg || {});
  const log = typeof o.log === 'function' ? o.log : null;
  const nowFn = o.now || (() => Date.now());
  const execFn = o.exec || execFile;
  const execSyncFn = o.execSync || execFileSync;
  const platform = o.platform || process.platform;

  const sendCfg = () => Object.assign({ enabled: false, disclosure: true }, ((cfgFn() || {}).wechat || {}).send || {});

  /* 会话清单：默认读 data/wechat.json（解密快照，groups + singles）；桥侧可注入 conversations()
   * 复用同一份内存视图。null = 数据不可读，此时拒绝发送而不是让微信搜索去猜。 */
  const rootDir = o.root || path.join(__dirname, '..', '..', '..');
  const convsFn = typeof o.convs === 'function' ? o.convs : null;
  let convCache = { at: 0, list: null };
  const CONV_TTL_MS = 10000;
  function conversationList() {
    const t = nowFn();
    if (convCache.list && t - convCache.at < CONV_TTL_MS) return convCache.list;
    let list = null;
    if (convsFn) {
      const r = convsFn();
      if (r && Array.isArray(r.items)) list = r.items;
      else if (r && r.available === false) list = [];
    } else {
      try {
        const doc = JSON.parse(fs.readFileSync(path.join(rootDir, 'data', 'wechat.json'), 'utf8'));
        list = [].concat(doc.groups || [], doc.singles || []);
      } catch (e) { list = null; }
    }
    convCache = {
      at: t,
      list: list === null ? null : list
        .map(x => ({ id: String((x && (x.convId || x.id)) || ''), name: String((x && x.name) || ''), kind: String((x && x.kind) || '') }))
        .filter(x => x.id && x.name)
    };
    return convCache.list;
  }
  /* 发送目标裁决：convId 为准（顺带修正改名/过期绑定名）；只有名字时要求精确命中且唯一 */
  function resolveConv(q, convName) {
    const list = conversationList();
    if (!list) return { ok: false, code: 'conv_unverified', note: '读不到微信会话数据：先完成微信同步/解密再发送（不做无校验发送，避免发错群）' };
    if (!list.length) return { ok: false, code: 'conv_unverified', note: '微信会话数据为空：先同步微信数据再发送' };
    const convId = String(q.convId || '').trim();
    if (convId) {
      const hit = list.filter(x => x.id === convId)[0];
      if (!hit) return { ok: false, code: 'conv_unknown', note: '该会话不在当前微信数据里（数据可能过期）：先同步微信数据' };
      return { ok: true, name: hit.name, convId: hit.id };
    }
    const n = normName(convName);
    if (!n) return { ok: false, code: 'no_conv', note: '缺会话名' };
    const exact = list.filter(x => normName(x.name) === n);
    if (exact.length === 1) return { ok: true, name: exact[0].name, convId: exact[0].id };
    if (exact.length > 1) {
      return {
        ok: false, code: 'ambiguous_conv',
        note: '有 ' + exact.length + ' 个会话都叫「' + exact[0].name + '」，微信搜索无法区分：已拦下，请从会话列表里选一个再发',
        candidates: exact.slice(0, 5)
      };
    }
    const near = [];
    for (const x of list) {
      const nx = normName(x.name);
      if (!nx || (nx.indexOf(n) < 0 && n.indexOf(nx) < 0)) continue;
      near.push(x);
      if (near.length >= 5) break;
    }
    return {
      ok: false, code: 'conv_not_found',
      note: '没有和「' + convName + '」完全匹配的会话' + (near.length ? '；相近的有：' + near.map(x => x.name).join(' / ') : ''),
      candidates: near
    };
  }

  /* 环境探测要起 osascript 问 System Events，单次可达数秒且是同步调用会卡住整个桥；
   * 页面每次刷新状态都会问一遍，所以按 TTL 缓存环境结果（enabled 等配置仍实时读）。 */
  const PROBE_TTL_MS = 15000;
  let envCache = null;
  let envAt = 0;

  function wechatRunning() {
    try {
      execSyncFn('pgrep', ['-x', 'WeChat'], { stdio: 'ignore', timeout: 5000 });
      return true;
    } catch (e) { return false; }
  }
  function accessibility() {
    try {
      const out = execSyncFn('osascript', ['-e', 'tell application "System Events" to get UI elements enabled'],
        { encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'] });
      return String(out).trim() === 'true';
    } catch (e) { return false; }
  }
  function env(fresh) {
    if (!fresh && envCache && nowFn() - envAt < PROBE_TTL_MS) return envCache;
    const supported = platform === 'darwin';
    envCache = {
      supported: supported,
      running: supported ? wechatRunning() : false,
      ax: supported ? accessibility() : false
    };
    envAt = nowFn();
    return envCache;
  }

  function probe(fresh) {
    const c = sendCfg();
    const e = env(fresh === true);
    return {
      platform: platform, supported: e.supported,
      wechatRunning: e.running, accessibility: e.ax,
      enabled: !!c.enabled,
      ready: e.supported && e.running && e.ax && !!c.enabled,
      mode: 'applescript',
      note: !e.supported ? '当前系统不支持：发送通道仅实现 macOS'
        : !e.running ? '微信未运行'
          : !e.ax ? '缺少「辅助功能」权限：系统设置 → 隐私与安全性 → 辅助功能，勾选运行工作台的终端'
            : !c.enabled ? '发送通道未开启（设置页或本页开关）' : ''
    };
  }

  function applyDisclosure(text) {
    if (sendCfg().disclosure === false) return { text: String(text || ''), added: false };
    const before = String(text || '').trim();
    const after = policy.ensureDisclosure(before);
    return { text: after, added: after !== before };
  }

  /* 发送计划（不触达微信）：页面「先看一遍」与自动回复拦截都用它 */
  function plan(d) {
    const q = d || {};
    const body = applyDisclosure(q.text);
    return {
      ok: true, convName: clip(q.convName, 120), chars: body.text.length,
      disclosureAdded: body.added, text: body.text
    };
  }

  function scriptPath() {
    const fp = path.join(workDir, 'send.applescript');
    try {
      fs.mkdirSync(workDir, { recursive: true, mode: 0o700 });
      fs.writeFileSync(fp, APPLESCRIPT);
      fs.chmodSync(fp, 0o600);
    } catch (e) { /* 写不出就报错，不静默 */ }
    return fp;
  }

  /* 真发送：调用方已做限频/去重/拦截；这里只做环境护栏与 osascript 执行 */
  function send(d) {
    const q = d || {};
    const startedAt = nowFn();
    const p = probe(true);
    if (!p.supported) return Promise.resolve({ ok: false, code: 'unsupported', note: p.note, ms: 0 });
    if (!p.wechatRunning) return Promise.resolve({ ok: false, code: 'wechat_offline', note: '微信未运行', ms: 0 });
    if (!p.accessibility) return Promise.resolve({ ok: false, code: 'no_accessibility', note: p.note, ms: 0 });
    if (!p.enabled) return Promise.resolve({ ok: false, code: 'send_disabled', note: '发送通道未开启', ms: 0 });
    if (q.confirm !== true) return Promise.resolve({ ok: false, code: 'need_confirm', note: '真实发送需要 confirm:true', ms: 0 });
    const convName = clip(q.convName, 120);
    const body = applyDisclosure(q.text);
    if (!convName) return Promise.resolve({ ok: false, code: 'no_conv', note: '缺会话名', ms: 0 });
    if (!body.text.trim()) return Promise.resolve({ ok: false, code: 'empty', note: '正文为空', ms: 0 });

    const target = resolveConv(q, convName);
    if (!target.ok) {
      if (log) log('wechat.send blocked code=' + target.code);
      return Promise.resolve({ ok: false, code: target.code, note: target.note, candidates: target.candidates, ms: 0 });
    }

    const hit = policy.checkIntercept(body.text);
    if (hit.hit) return Promise.resolve({ ok: false, code: 'policy_intercept', tags: hit.tags, note: hit.note, ms: 0 });

    fs.mkdirSync(workDir, { recursive: true, mode: 0o700 });
    const bodyFile = path.join(workDir, 'outbox-' + sha(target.convId + '|' + target.name + '|' + body.text + '|' + startedAt) + '.txt');
    fs.writeFileSync(bodyFile, body.text, { mode: 0o600 });
    return new Promise(resolve => {
      execFn('osascript', [scriptPath(), target.name, bodyFile],
        { timeout: DEF.timeoutMs, maxBuffer: 1024 * 1024 },
        (err, stdout, stderr) => {
          const ms = Math.max(0, nowFn() - startedAt);
          try { fs.unlinkSync(bodyFile); } catch (e) { /* 已在 finally 删过 */ }
          if (err) {
            const detail = clip(stderr || stdout || err.message, 200);
            let code = 'osascript_error';
            let note = detail;
            if (/OW_WECHAT_NOT_FRONTMOST/.test(detail)) {
              code = 'wechat_not_frontmost';
              note = '无法把微信切到前台（可能被全屏窗口或别的应用抢占）：已中止，没有敲入任何内容';
            } else if (/OW_WECHAT_NO_WINDOW/.test(detail)) {
              code = 'wechat_no_window';
              note = '微信没有打开主窗口：先在微信里打开聊天窗口再发';
            } else if (/OW_WECHAT_GONE/.test(detail)) {
              code = 'wechat_offline';
              note = '微信未运行';
            } else if (/not allowed to send keystrokes|辅助功能|assistive|1002|1743/i.test(detail)) {
              code = 'permission_denied';
            }
            const e = { ok: false, code: code, note: note, ms: ms };
            if (log) log('wechat.send fail code=' + e.code + ' ms=' + ms);
            return resolve(e);
          }
          if (log) log('wechat.send ok len=' + body.text.length + ' ms=' + ms);
          resolve({ ok: true, ms: ms, chars: body.text.length, disclosureAdded: body.added, convId: target.convId, convName: target.name });
        });
    });
  }

  return { probe, plan, send, applyDisclosure, DEF };
}

module.exports = { create, DEF, APPLESCRIPT };
