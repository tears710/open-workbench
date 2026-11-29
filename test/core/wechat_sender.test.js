'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const senderMod = require('../../scripts/lib/wechat/sender');

function mk(over) {
  const o = over || {};
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ow-sender-'));
  const calls = [];
  const outbox = [];
  const logs = [];
  let at = Date.UTC(2026, 10, 27, 3, 0, 0);
  const execSync = (cmd, args) => {
    calls.push(['sync', cmd, (args || []).join(' ')]);
    if (cmd === 'pgrep') {
      if (o.running === false) throw new Error('not running');
      return Buffer.from('');
    }
    if (cmd === 'osascript') return o.ax === false ? 'false' : 'true';
    return '';
  };
  const exec = (cmd, args, opts, cb) => {
    calls.push(['exec', cmd, (args || []).join(' ')]);
    const bodyPath = args[2];
    outbox.push({
      conv: args[1],
      body: fs.readFileSync(bodyPath, 'utf8'),
      mode: fs.statSync(bodyPath).mode & 0o777
    });
    setImmediate(() => cb(o.execErr || null, '', o.errText || (o.execErr ? 'not allowed to send keystrokes' : '')));
  };
  const convs = o.convs === undefined
    ? [{ convId: 'g1', name: '项目群', kind: 'group' }]
    : o.convs;
  const sender = senderMod.create({
    home: home,
    workDir: path.join(home, '.open-workbench', 'wx'),
    root: o.root,
    platform: 'darwin',
    convs: () => (convs === null ? { available: false, items: [] } : { available: true, items: convs }),
    cfg: () => ({ wechat: { send: { enabled: o.enabled !== false, disclosure: o.disclosure !== false } } }),
    execSync: execSync,
    exec: exec,
    now: () => at,
    log: m => logs.push(m)
  });
  return { sender: sender, calls: calls, outbox: outbox, logs: logs, home: home, tick: ms => { at += ms; } };
}

test('probe：环境探测合并并缓存，fresh 才重新起子进程', () => {
  const s = mk();
  const p1 = s.sender.probe();
  assert.strictEqual(p1.ready, true);
  assert.strictEqual(s.calls.length, 2, 'pgrep + osascript');
  s.sender.probe();
  s.sender.probe();
  assert.strictEqual(s.calls.length, 2, 'TTL 内复用缓存');
  s.sender.probe(true);
  assert.strictEqual(s.calls.length, 4, 'fresh=true 强制重探');
});

test('probe：not ready 时给出可执行的说明', () => {
  const offAx = mk({ ax: false });
  assert.strictEqual(offAx.sender.probe().ready, false);
  assert.ok(/辅助功能/.test(offAx.sender.probe().note));

  const offWx = mk({ running: false });
  assert.strictEqual(offWx.sender.probe().note, '微信未运行');

  const disabled = mk({ enabled: false });
  const p = disabled.sender.probe();
  assert.strictEqual(p.enabled, false);
  assert.strictEqual(p.ready, false);
  assert.ok(/未开启/.test(p.note));
});

test('plan：只补 AI 披露，不改正文，不触达微信', () => {
  const s = mk();
  const r = s.sender.plan({ convName: '项目群', text: '好的，我下午发您。' });
  assert.strictEqual(r.ok, true);
  assert.strictEqual(r.disclosureAdded, true);
  assert.ok(r.text.indexOf('好的，我下午发您。') === 0);
  assert.ok(/AI\s*助手/.test(r.text));
  assert.strictEqual(r.convName, '项目群');
  assert.strictEqual(s.calls.filter(c => c[0] === 'exec').length, 0);
});

test('send：护栏按顺序生效（通道未开 / 微信离线 / 未确认 / 命中报价）', async () => {
  const disabled = mk({ enabled: false });
  const r1 = await disabled.sender.send({ convName: '项目群', text: '你好', confirm: true });
  assert.strictEqual(r1.code, 'send_disabled');

  const offline = mk({ running: false });
  const r2 = await offline.sender.send({ convName: '项目群', text: '你好', confirm: true });
  assert.strictEqual(r2.code, 'wechat_offline');

  const s = mk();
  const r3 = await s.sender.send({ convName: '项目群', text: '你好' });
  assert.strictEqual(r3.code, 'need_confirm');

  const r4 = await s.sender.send({ convName: '项目群', text: '这个价格给您报 9.8 万', confirm: true });
  assert.strictEqual(r4.code, 'policy_intercept');
  assert.ok(r4.tags.indexOf('quote') >= 0);
  assert.strictEqual(s.outbox.length, 0, '拦截后不得调用 osascript');
});

test('send：正文经 0600 临时文件传递，发送后删除，日志只记长度', async () => {
  const s = mk();
  const r = await s.sender.send({ convName: '项目群', text: '好的，我下午发您。', confirm: true });
  assert.strictEqual(r.ok, true);
  assert.strictEqual(s.outbox.length, 1);
  assert.strictEqual(s.outbox[0].mode, 0o600);
  assert.ok(/AI\s*助手/.test(s.outbox[0].body), '默认补披露');
  assert.strictEqual(fs.existsSync(path.join(s.home, '.open-workbench', 'wx')), true);
  const left = fs.readdirSync(path.join(s.home, '.open-workbench', 'wx')).filter(f => /^outbox-/.test(f));
  assert.deepStrictEqual(left, [], '正文临时文件发送后删除');
  assert.ok(s.logs.some(m => /wechat\.send ok len=/.test(m)));
  assert.ok(s.logs.every(m => m.indexOf('我下午发您') < 0), '日志不落正文');
});

test('send：osascript 权限失败翻译成 permission_denied', async () => {
  const s = mk({ execErr: new Error('execution error') });
  const r = await s.sender.send({ convName: '项目群', text: '好的', confirm: true });
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.code, 'permission_denied');
});

test('send：微信没被切到前台就中止，绝不把群名/正文敲进别的窗口', async () => {
  const cases = [
    ['OW_WECHAT_NOT_FRONTMOST', 'wechat_not_frontmost'],
    ['OW_WECHAT_NO_WINDOW', 'wechat_no_window'],
    ['OW_WECHAT_GONE', 'wechat_offline']
  ];
  for (const [marker, code] of cases) {
    const s = mk({ execErr: new Error('script error'), errText: marker });
    const r = await s.sender.send({ convName: '项目群', text: '好的', confirm: true });
    assert.strictEqual(r.ok, false);
    assert.strictEqual(r.code, code, marker);
    assert.ok(r.note.length > 0, '每种失败都要有可执行的说明');
  }
});

test('AppleScript：先确认微信 frontmost 再敲键，且会话名与正文都走剪贴板粘贴', () => {
  assert.match(senderMod.APPLESCRIPT, /set the clipboard to convName/);
  assert.match(senderMod.APPLESCRIPT, /set the clipboard to bodyText/);
  assert.doesNotMatch(senderMod.APPLESCRIPT, /keystroke convName/, '不能逐键敲中文（输入法会改字）');
  assert.match(senderMod.APPLESCRIPT, /application process "WeChat"/);
  assert.match(senderMod.APPLESCRIPT, /frontmost of wxProc/, '必须校验微信是否在前台');
  assert.match(senderMod.APPLESCRIPT, /AXRaise/, '必须把微信主窗口抬起');
  const activate = senderMod.APPLESCRIPT.indexOf('tell application "WeChat" to activate');
  const raise = senderMod.APPLESCRIPT.indexOf('AXRaise');
  const namePaste = senderMod.APPLESCRIPT.indexOf('set the clipboard to convName');
  assert.ok(activate >= 0 && activate < namePaste, '先激活微信');
  assert.ok(raise >= 0 && raise < namePaste, '先拉起微信主窗口，再复制群名到搜索框');
  const guard = senderMod.APPLESCRIPT.indexOf('OW_WECHAT_NOT_FRONTMOST');
  const firstKey = senderMod.APPLESCRIPT.indexOf('keystroke "f"');
  assert.ok(guard >= 0 && firstKey > guard, '首次按键必须晚于前台校验');
  const checks = senderMod.APPLESCRIPT.match(/if not \(frontmost of wxProc\)/g) || [];
  assert.ok(checks.length >= 5, '每次粘贴/回车前都要复查前台（实际 ' + checks.length + ' 次）');
  if (process.platform !== 'darwin') return;
  const { execFileSync } = require('child_process');
  const out = path.join(os.tmpdir(), 'ow-send-' + process.pid + '.scpt');
  execFileSync('osacompile', ['-o', out, '-e', senderMod.APPLESCRIPT], { timeout: 30000 });
  fs.unlinkSync(out);
});

test('send：群名打错绝不交给微信搜索去猜（未匹配 / 重名 / 数据不可用）', async () => {
  const typo = mk();
  const r1 = await typo.sender.send({ convName: '项目群聊', text: '你好', confirm: true });
  assert.strictEqual(r1.ok, false);
  assert.strictEqual(r1.code, 'conv_not_found');
  assert.ok(r1.candidates.some(c => c.name === '项目群'), '给出相近会话供纠正');
  assert.strictEqual(typo.outbox.length, 0, '不调用 osascript');

  const dup = mk({ convs: [
    { convId: 'g1', name: '项目群', kind: 'group' },
    { convId: 'g2', name: '项目 群', kind: 'group' }
  ] });
  const r2 = await dup.sender.send({ convName: '项目群', text: '你好', confirm: true });
  assert.strictEqual(r2.code, 'ambiguous_conv');
  assert.strictEqual(r2.candidates.length, 2);
  assert.strictEqual(dup.outbox.length, 0);

  const noData = mk({ convs: null });
  const r3 = await noData.sender.send({ convName: '项目群', text: '你好', confirm: true });
  assert.strictEqual(r3.code, 'conv_unverified');
  assert.strictEqual(noData.outbox.length, 0);
});

test('send：有 convId 时以 id 为准，敲的是快照里的最新会话名', async () => {
  const s = mk();
  const r = await s.sender.send({ convId: 'g1', convName: '改名前的老群名', text: '好的，我下午发您。', confirm: true });
  assert.strictEqual(r.ok, true);
  assert.strictEqual(s.outbox[0].conv, '项目群', '搜索词取快照名而非过期绑定名');
  assert.strictEqual(r.convId, 'g1');
  assert.strictEqual(r.convName, '项目群');

  const gone = await s.sender.send({ convId: 'g_missing', convName: '项目群', text: '你好', confirm: true });
  assert.strictEqual(gone.code, 'conv_unknown');
  assert.strictEqual(s.outbox.length, 1);
});
