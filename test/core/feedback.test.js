'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

process.env.OW_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-feedback-home-'));

const config = require('../../scripts/lib/config');
const fb = require('../../scripts/lib/feedback');

const TOKEN = 'ghp_feedbacktest1234567890';

function ghCfg(extra) {
  return {
    feedback: Object.assign({ channel: 'github', github: { owner: 'open-workbench', repo: 'open-workbench', token: TOKEN } }, extra || {})
  };
}

function localCfg() {
  return { feedback: { channel: 'local' } };
}

function mockFetch(status, body) {
  const calls = [];
  const fn = async (url, opt) => {
    calls.push({ url, opt });
    return { status, json: async () => body };
  };
  fn.calls = calls;
  return fn;
}

test.beforeEach(() => {
  fb._resetCooldown();
});

test('sanitize: 反馈配置只收白名单字段', () => {
  const clean = config.sanitize({
    feedback: {
      channel: 'github',
      github: { owner: 'my-org', repo: 'my_repo', token: TOKEN },
      a1: { projectId: '2124174', assignee: '张三' }
    }
  });
  assert.strictEqual(clean.feedback.channel, 'github');
  assert.deepStrictEqual(clean.feedback.github, { owner: 'my-org', repo: 'my_repo', token: TOKEN });
  assert.deepStrictEqual(clean.feedback.a1, { projectId: '2124174', assignee: '张三' });

  const bad = config.sanitize({
    feedback: { channel: 'nope', github: { owner: 'a..b', repo: 'has space', token: 'short' }, a1: { projectId: 'has space' } }
  });
  assert.deepStrictEqual(bad, {});
});

test('save: token 留空保持原值，显式 clearToken 才清空', () => {
  config.save({ feedback: { channel: 'github', github: { owner: 'open-workbench', repo: 'open-workbench', token: TOKEN } } });
  assert.strictEqual(config.load().feedback.github.token, TOKEN);

  config.save({ feedback: { github: { owner: 'open-workbench', repo: 'open-workbench', token: '' } } });
  assert.strictEqual(config.load().feedback.github.token, TOKEN);

  config.save({ feedback: { github: { clearToken: true } } });
  assert.strictEqual(config.load().feedback.github.token, '');
});

test('resolved: 反馈配置只暴露 hasToken，不回显 token', () => {
  config.save(ghCfg());
  const view = config.resolved();
  assert.strictEqual(view.feedback.channel, 'github');
  assert.strictEqual(view.feedback.github.owner, 'open-workbench');
  assert.strictEqual(view.feedback.github.hasToken, true);
  assert.strictEqual(view.feedback.github.token, undefined);
  assert.ok(!JSON.stringify(view).includes(TOKEN));
});

test('normalize: 标题与描述长度校验、控制字符清洗', () => {
  assert.strictEqual(fb.normalize({ title: 'a', desc: 'long enough' }).code, 400);
  assert.strictEqual(fb.normalize({ title: 'ab', desc: '1234' }).code, 400);

  const n = fb.normalize({ title: '  打不开页面  ', desc: '点击设置\u0000后白屏', type: 'idea' });
  assert.strictEqual(n.ok, true);
  assert.strictEqual(n.value.type, 'idea');
  assert.strictEqual(n.value.title, '打不开页面');
  assert.strictEqual(n.value.desc, '点击设置后白屏');

  const long = fb.normalize({ title: 'x'.repeat(200), desc: 'y'.repeat(9000) });
  assert.strictEqual(long.value.title.length, fb.LIMITS.title);
  assert.strictEqual(long.value.desc.length, fb.LIMITS.desc);
});

test('issueTitle / prefillUrl: 类型前缀与转义', () => {
  const v = fb.normalize({ title: '导出失败', desc: '点了导出没反应', type: 'idea' }).value;
  assert.strictEqual(fb.issueTitle(v), '[需求建议] 导出失败');
  const url = fb.prefillUrl({ owner: 'o', repo: 'r' }, v);
  assert.ok(url.startsWith('https://github.com/o/r/issues/new?title='));
  assert.ok(url.includes(encodeURIComponent('[需求建议] 导出失败')));
});

test('resolve: 自动通道按 GitHub → 云效 → 本地的顺序选择', () => {
  const def = fb.resolve(config.defaults());
  assert.strictEqual(def.active, 'local');
  assert.strictEqual(def.github.owner, 'open-workbench');
  assert.strictEqual(def.github.hasToken, false);

  const autoLocal = fb.resolve({ feedback: { channel: 'auto' } });
  assert.strictEqual(autoLocal.active, 'local');
  assert.strictEqual(autoLocal.ready, true);

  const autoGh = fb.resolve(ghCfg({ channel: 'auto' }));
  assert.strictEqual(autoGh.active, 'github');
  assert.strictEqual(autoGh.ready, true);
  assert.strictEqual(autoGh.github.hasToken, true);

  const autoA1 = fb.resolve({ feedback: { channel: 'auto', a1: { projectId: '123' } }, bins: { a1: '/bin/echo' } });
  assert.strictEqual(autoA1.active, 'a1');
  assert.strictEqual(autoA1.ready, true);

  const forcedGh = fb.resolve({ feedback: { channel: 'github' } });
  assert.strictEqual(forcedGh.active, 'github');
  assert.strictEqual(forcedGh.ready, false);
  assert.match(forcedGh.note, /GitHub/);
});

test('submit: 本地通道追加 JSONL，文件权限 0600', async () => {
  const before = fb.localCount();
  const r = await fb.submit({ cfg: localCfg(), input: { title: '本地暂存', desc: '没有配置远端通道' } });
  assert.strictEqual(r.code, 200);
  assert.strictEqual(r.obj.channel, 'local');
  assert.strictEqual(fb.localCount(), before + 1);

  const mode = fs.statSync(fb.localFile()).mode & 0o777;
  assert.strictEqual(mode.toString(8), '600');
  const last = JSON.parse(fs.readFileSync(fb.localFile(), 'utf8').trim().split('\n').pop());
  assert.strictEqual(last.title, '本地暂存');
});

test('submit: GitHub 201 成功，结果不泄漏 token', async () => {
  const fetch = mockFetch(201, { number: 7, html_url: 'https://github.com/open-workbench/open-workbench/issues/7' });
  const r = await fb.submit({ cfg: ghCfg(), input: { title: 'GitHub 通道', desc: '走 REST API 建 issue' }, fetch });
  assert.strictEqual(r.code, 200);
  assert.strictEqual(r.obj.channel, 'github');
  assert.strictEqual(r.obj.id, 7);
  assert.strictEqual(r.obj.url, 'https://github.com/open-workbench/open-workbench/issues/7');

  assert.strictEqual(fetch.calls.length, 1);
  assert.strictEqual(fetch.calls[0].url, 'https://api.github.com/repos/open-workbench/open-workbench/issues');
  assert.strictEqual(fetch.calls[0].opt.headers.Authorization, 'Bearer ' + TOKEN);
  assert.ok(!JSON.stringify(r.obj).includes(TOKEN));
});

test('submit: GitHub 401/403 给出可读原因并回退本地', async () => {
  const r401 = await fb.submit({ cfg: ghCfg(), input: { title: '鉴权失败', desc: 'token 过期的情况' }, fetch: mockFetch(401, { message: 'Bad credentials' }) });
  assert.strictEqual(r401.code, 200);
  assert.strictEqual(r401.obj.channel, 'local');
  assert.match(r401.obj.remoteError, /token 无效/);

  fb._resetCooldown();
  const r403 = await fb.submit({ cfg: ghCfg(), input: { title: '限流', desc: '触发 rate limit 的情况' }, fetch: mockFetch(403, { message: 'rate limit' }) });
  assert.strictEqual(r403.obj.channel, 'local');
  assert.match(r403.obj.remoteError, /无 issue 写权限|限流/);
  assert.ok(r403.obj.prefillUrl.startsWith('https://github.com/open-workbench/open-workbench/issues/new'));
  assert.ok(!JSON.stringify(r403.obj).includes(TOKEN));
});

test('submit: 网络异常回退本地并保留失败原因', async () => {
  const fetch = async () => { throw new Error('ECONNRESET'); };
  const r = await fb.submit({ cfg: ghCfg(), input: { title: '断网', desc: '网络不可用时也不丢反馈' }, fetch });
  assert.strictEqual(r.code, 200);
  assert.strictEqual(r.obj.channel, 'local');
  assert.match(r.obj.remoteError, /GitHub 请求失败/);
  assert.match(r.obj.note, /已暂存本地/);
});

test('submit: 云效 a1 走 execFile 参数数组并解析工作项 id', async () => {
  const cfg = { feedback: { channel: 'a1', a1: { projectId: '2124174', assignee: '张三' } }, bins: { a1: '/bin/echo' } };
  let seen = null;
  const execFile = (bin, args, opt, cb) => {
    seen = { bin, args, opt };
    cb(null, JSON.stringify({ workitemId: 99, webUrl: 'https://devops.aliyun.com/proj/workitem/99' }), '');
  };
  const r = await fb.submit({ cfg, input: { title: '云效工作项', desc: '经 CLI 创建缺陷', type: 'bug' }, execFile });
  assert.strictEqual(r.code, 200);
  assert.strictEqual(r.obj.channel, 'a1');
  assert.strictEqual(r.obj.id, '99');
  assert.strictEqual(r.obj.url, 'https://devops.aliyun.com/proj/workitem/99');
  assert.strictEqual(seen.bin, '/bin/echo');
  assert.deepStrictEqual(seen.args.slice(0, 2), ['project', 'workitem']);
  assert.ok(seen.args.includes('--project') && seen.args.includes('2124174'));
  assert.ok(seen.args.includes('--category') && seen.args.includes('bug'));
  assert.ok(seen.args.includes('--assignee') && seen.args.includes('张三'));
  assert.ok(seen.args.includes('--format') && seen.args.includes('json'));
  assert.ok(Array.isArray(seen.args));
});

test('submit: a1 失败同样回退本地', async () => {
  const cfg = { feedback: { channel: 'a1', a1: { projectId: '2124174' } }, bins: { a1: '/bin/echo' } };
  const execFile = (bin, args, opt, cb) => cb(new Error('boom'), '', '');
  const r = await fb.submit({ cfg, input: { title: 'a1 失败', desc: '命令报错也保留反馈' }, execFile });
  assert.strictEqual(r.obj.channel, 'local');
  assert.match(r.obj.remoteError, /a1 创建失败/);
});

test('submit: 15s 冷却与重置', async () => {
  const first = await fb.submit({ cfg: localCfg(), input: { title: '第一次', desc: '正常提交一次反馈' } });
  assert.strictEqual(first.code, 200);
  const second = await fb.submit({ cfg: localCfg(), input: { title: '第二次', desc: '立即再提交会被拦下' } });
  assert.strictEqual(second.code, 429);
  assert.match(second.obj.note, /秒后再试/);

  fb._resetCooldown();
  const third = await fb.submit({ cfg: localCfg(), input: { title: '第三次', desc: '冷却重置后可以提交' } });
  assert.strictEqual(third.code, 200);
});

/* ---------------- 截图 / 反馈 ID / 日志追溯 ---------------- */

const readSrc = rel => fs.readFileSync(path.join(__dirname, '..', '..', rel), 'utf8');

test('弹窗入场：布局居中的 .fbk 不套 glass-pop，改用只位移的 panel-pop', () => {
  const glass = readSrc('assets/css/glass.css');
  assert.match(glass, /\.fbk-mask\.on \.fbk,\.tw-modal \.tw-modal-in\{animation:panel-pop/, 'feedback 用 panel-pop 入场');
  assert.ok(!/\.fbk-mask\.on \.fbk[^{]*\{animation:glass-pop/.test(glass), '不能再套 translate(-50%,-50%) 的 glass-pop');
  assert.match(glass, /@keyframes panel-pop\{[^}]*\}[\s\S]*?to\{opacity:1;transform:none;/, 'panel-pop 终态不位移');
  const app = readSrc('assets/css/app.css');
  assert.match(app, /\.fbk-mask\{position:fixed;inset:0;z-index:240/, '遮罩层级保持');
});

test('反馈 ID：FB-YYYYMMDD-XXXX，写进 issue 正文与本机日志', () => {
  const ref = fb.makeRef();
  assert.match(ref, /^FB-\d{8}-[0-9A-F]{4}$/);
  const v = fb.normalize({ title: '打不开', desc: '点到导出没反应' }).value;
  v.ref = ref;
  v.shotFiles = [{ display: '~/.open-workbench/feedback/' + ref + '-1.jpg' }];
  const body = fb.issueBody(v);
  assert.ok(body.includes(ref), 'issue 正文带反馈 ID');
  assert.ok(body.includes('-1.jpg'), 'issue 正文列出截图落盘位置');
});

test('normalize: 截图只收 jpeg/png data URL，最多 3 张', () => {
  const png = 'data:image/png;base64,' + 'A'.repeat(64);
  const jpg = 'data:image/jpeg;base64,' + 'B'.repeat(64);
  const bad = 'data:text/html;base64,AAAA';
  const n = fb.normalize({ title: '标题', desc: '描述足够长', shots: [png, bad, jpg, png, jpg] });
  assert.strictEqual(n.value.shots.length, 3);
  assert.ok(n.value.shots.every(s => /^data:image\/(png|jpeg);base64,/.test(s)));
  assert.strictEqual(fb.normalize({ title: '标题', desc: '描述足够长', shots: 'nope' }).value.shots.length, 0);
});

test('submit: 截图落盘 0600、回传 ref/shots，并写 logs/feedback.jsonl 供追溯', async () => {
  const png = 'data:image/png;base64,' + Buffer.from('fake-png-bytes').toString('base64');
  const r = await fb.submit({ cfg: localCfg(), input: { title: '带截图', desc: '反馈附带一张截图', shots: [png] } });
  assert.strictEqual(r.code, 200);
  assert.match(r.obj.ref, /^FB-\d{8}-[0-9A-F]{4}$/);
  assert.strictEqual(r.obj.shots.length, 1);
  assert.match(r.obj.shots[0], /^~\/\.open-workbench\/feedback\//);

  const fp = path.join(process.env.OW_HOME, 'feedback', path.basename(r.obj.shots[0]));
  assert.ok(fs.existsSync(fp), '截图已落盘');
  assert.strictEqual(fs.statSync(fp).mode & 0o777, 0o600);

  const logFp = path.join(process.env.OW_HOME, 'logs', 'feedback.jsonl');
  const rec = JSON.parse(fs.readFileSync(logFp, 'utf8').trim().split('\n').pop());
  assert.strictEqual(rec.tag, 'feedback');
  assert.strictEqual(rec.ref, r.obj.ref);
  assert.strictEqual(rec.ok, true);
  assert.strictEqual(rec.shots, 1);
});