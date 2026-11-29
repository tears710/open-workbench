'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { hasInternalDomain } = require('../helpers/_internal_domains');
const http = require('node:http');

const root = path.join(__dirname, '..', '..');
const health = require(path.join(root, 'scripts', 'lib', 'health'));
const config = require(path.join(root, 'scripts', 'lib', 'config'));
const MODEL = require(path.join(root, 'assets', 'models', 'datasource-model'));

/* 临时 HOME/OW_HOME：凭据门与 lifecycle 读取都走本机路径，测试必须与真实凭据库隔离 */
function tmpHome(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'health-test-'));
  fs.mkdirSync(path.join(dir, '.open-workbench'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'data'), { recursive: true });
  const prev = { HOME: process.env.HOME, OW_HOME: process.env.OW_HOME, LLM: process.env.OW_LLM_API_KEY, DS: process.env.DASHSCOPE_API_KEY };
  process.env.HOME = dir;
  process.env.OW_HOME = path.join(dir, '.open-workbench');
  delete process.env.OW_LLM_API_KEY;
  delete process.env.DASHSCOPE_API_KEY;
  t.after(() => {
    for (const [k, v] of Object.entries(prev)) { if (v == null) delete process.env[k === 'LLM' ? 'OW_LLM_API_KEY' : k === 'DS' ? 'DASHSCOPE_API_KEY' : k]; else process.env[k === 'LLM' ? 'OW_LLM_API_KEY' : k === 'DS' ? 'DASHSCOPE_API_KEY' : k] = v; }
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}
/* 假 CLI：可执行脚本，输出/退出码由参数决定 */
function fakeBin(dir, name, body) {
  const fp = path.join(dir, 'bin-' + name);
  fs.writeFileSync(fp, '#!/bin/sh\n' + body + '\n', { mode: 0o755 });
  return fp;
}
function ctxWith(bins) { return { cfg: { bins }, capState: () => 'ok' }; }

test('lastJson：跳过 JSON 前的告警行，从后往前取可解析块', () => {
  assert.deepEqual(health.lastJson('⚠️  检测到旧升级器留下的嵌套 Skill\n{"a":1}'), { a: 1 });
  assert.deepEqual(health.lastJson('noise\n{"first":1}\n{"second":2}'), { second: 2 });
  assert.deepEqual(health.lastJson('{\n  "multi": true,\n  "lines": 2\n}'), { multi: true, lines: 2 });
  assert.equal(health.lastJson('完全没有 JSON'), null);
  assert.equal(health.lastJson(''), null);
  assert.equal(health.lastJson('{"broken": '), null);
});

test('parseExpiry：ISO / epoch 秒 / epoch 毫秒 / 垃圾值', () => {
  const iso = '2026-10-11T08:47:08.135375+08:00';
  assert.equal(health.parseExpiry(iso), Date.parse(iso));
  assert.equal(health.parseExpiry(1800000000), 1800000000000, 'epoch 秒应换算成毫秒');
  assert.equal(health.parseExpiry(1800000000000), 1800000000000);
  assert.equal(health.parseExpiry('不是时间'), null);
  assert.equal(health.parseExpiry(''), null);
  assert.equal(health.parseExpiry(null), null);
});

test('redact：抹掉长 token 型 k=v 与输出尾行', () => {
  const out = health.redact('多行\n第一行\nAuthorization=sk-abcdefgh1234567890abcdefgh\n');
  assert.equal(out.includes('sk-abcdefgh1234567890abcdefgh'), false);
  assert.match(out, /Authorization=\*\*\*/);
  assert.equal(out.split('\n').length, 1, '只留尾行');
  assert.equal(health.redact('短值 a=b'), '短值 a=b');
});

test('checkCli：未装 / 凭据门未过 / 能力被关闭 → 整项隐藏（返回 null）', async t => {
  const dir = tmpHome(t);
  const spec = { k: 'x', name: 'X', bin: 'nope', kind: 'exec', cmd: ['status'], out: 'json', ok: 'a' };
  assert.equal(await health.checkCli(spec, ctxWith({})), null, 'bin 解析不到应隐藏');

  const gated = Object.assign({}, spec, { k: 'bl', bin: 'dashscope', cred: 'llm-api-key', kind: 'http', url: 'https://x.example/models', auth: 'cred' });
  const bin = fakeBin(dir, 'dashscope', 'echo {}');
  assert.equal(await health.checkCli(gated, ctxWith({ dashscope: bin })), null, '无 API Key 应隐藏（用户口径：没有就不显示）');
  process.env.OW_LLM_API_KEY = '';
  delete process.env.OW_LLM_API_KEY;

  const capped = Object.assign({}, spec, { bin: 'a1', cap: 'aone' });
  const a1 = fakeBin(dir, 'a1', 'echo {"account":"u"}');
  assert.equal(await health.checkCli(capped, { cfg: { bins: { a1: a1 } }, capState: () => 'unconfigured' }), null, '关联能力未就绪应隐藏');
  assert.ok(await health.checkCli(capped, ctxWith({ a1: a1 })), '能力就绪则照常检测');
  assert.ok(dir);
});

test('checkCli：JSON 输出解析身份、判活字段、到期时间与失效', async t => {
  const dir = tmpHome(t);
  const pick = [['account', '账号'], ['nickname', '花名']];
  const okBin = fakeBin(dir, 'ok', 'echo "⚠️ 告警行"; echo \'{"account":"u1","nickname":"n1","source":"ncs"}\'');
  const r = await health.checkCli({ k: 'ok', name: 'OK CLI', bin: 'ok', kind: 'exec', cmd: ['whoami'], out: 'json', ok: 'account', pick, fix: '重登', fixCmd: 'ok login' }, ctxWith({ ok: okBin }));
  assert.equal(r.status, 'ok');
  assert.deepEqual(r.identity, [{ label: '账号', value: 'u1' }, { label: '花名', value: 'n1' }]);
  assert.equal(r.note, '', '身份已单独展示，note 不该重复一遍');
  assert.equal(r.via, 'ok whoami');
  assert.equal(r.fix, '重登');
  assert.equal(r.fixCmd, 'ok login');
  assert.ok(r.ms >= 0 && r.checkedAt);

  const notLogged = fakeBin(dir, 'nl', 'echo \'{"authenticated":false}\'');
  const r2 = await health.checkCli({ k: 'nl', name: 'NL', bin: 'nl', kind: 'exec', cmd: ['auth'], out: 'json', ok: 'authenticated' }, ctxWith({ nl: notLogged }));
  assert.equal(r2.status, 'expired');
  assert.match(r2.note, /未登录或登录态失效/);

  const past = new Date(Date.now() - 3600 * 1000).toISOString();
  const expBin = fakeBin(dir, 'exp', 'echo \'{"authenticated":true,"expires_at":"' + past + '"}\'');
  const r3 = await health.checkCli({ k: 'exp', name: 'EXP', bin: 'exp', kind: 'exec', cmd: ['s'], out: 'json', ok: 'authenticated', expires: 'expires_at', pick: [['corp', '组织']] }, ctxWith({ exp: expBin }));
  assert.equal(r3.status, 'expired', '到期时间已过应判 expired 而非 ok');
  assert.equal(r3.expiresAt, past);
  assert.match(r3.note, /已过期/);

  const future = new Date(Date.now() + 3600 * 1000).toISOString();
  const futBin = fakeBin(dir, 'fut', 'echo \'{"authenticated":true,"corp":"阿里巴巴","expires_at":"' + future + '"}\'');
  const r4 = await health.checkCli({ k: 'fut', name: 'FUT', bin: 'fut', kind: 'exec', cmd: ['s'], out: 'json', ok: 'authenticated', expires: 'expires_at', pick: [['corp', '组织']] }, ctxWith({ fut: futBin }));
  assert.equal(r4.status, 'ok');
  assert.match(r4.note, /^有效至 /);

  const badJson = fakeBin(dir, 'bj', 'echo "这不是 JSON"');
  const r5 = await health.checkCli({ k: 'bj', name: 'BJ', bin: 'bj', kind: 'exec', cmd: ['s'], out: 'json', ok: 'a' }, ctxWith({ bj: badJson }));
  assert.equal(r5.status, 'degraded');
  assert.match(r5.note, /输出非 JSON/);

  const failBin = fakeBin(dir, 'fail', 'echo "boom: token=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" >&2; exit 3');
  const r6 = await health.checkCli({ k: 'fail', name: 'FAIL', bin: 'fail', kind: 'exec', cmd: ['s'], out: 'json', ok: 'a' }, ctxWith({ fail: failBin }));
  assert.equal(r6.status, 'down');
  assert.equal(r6.note.includes('aaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'), false, '失败输出也要脱敏');
});

test('checkCli：文本输出按正则取计数，格式漂移判 degraded', async t => {
  const dir = tmpHome(t);
  const spec = { k: 'oss', name: 'OSS', bin: 'oss', kind: 'exec', cmd: ['ls'], out: 'text', match: ['Bucket Number is:\\s*(\\d+)', 'Bucket', ' 个'] };
  const good = fakeBin(dir, 'oss', 'echo "Bucket Number is: 7"');
  const r = await health.checkCli(spec, ctxWith({ oss: good }));
  assert.equal(r.status, 'ok');
  assert.deepEqual(r.identity, [{ label: 'Bucket', value: '7 个' }]);
  assert.equal(r.note, '');

  const drift = fakeBin(dir, 'oss2', 'echo "Totally different output"');
  const r2 = await health.checkCli(Object.assign({}, spec, { bin: 'oss2' }), ctxWith({ oss2: drift }));
  assert.equal(r2.status, 'degraded');
  assert.match(r2.note, /输出格式变化/);
});

test('checkCli：http 检测按状态码判活，Key 只进请求头不入快照', async t => {
  const dir = tmpHome(t);
  let seenAuth = null;
  const srv = http.createServer((req, res) => {
    seenAuth = req.headers.authorization || '';
    const code = req.url === '/401' ? 401 : req.url === '/500' ? 500 : 200;
    res.writeHead(code, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ data: [{ id: 'm1' }, { id: 'm2' }] }));
  });
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  const port = srv.address().port;
  t.after(() => srv.close());
  process.env.OW_LLM_API_KEY = 'sk-test-key-value-1234567890';

  const base = { k: 'bl', name: '百炼', bin: 'dashscope', cred: 'llm-api-key', kind: 'http', auth: 'cred' };
  const bin = fakeBin(dir, 'dashscope', 'echo {}');
  const ctx = ctxWith({ dashscope: bin });
  const ok = await health.checkCli(Object.assign({}, base, { url: 'http://127.0.0.1:' + port + '/models' }), ctx);
  assert.equal(ok.status, 'ok');
  assert.match(ok.note, /API Key 有效 · 2 个模型可用/);
  assert.equal(seenAuth, 'Bearer sk-test-key-value-1234567890');
  assert.equal(JSON.stringify(ok).includes('sk-test-key-value'), false, 'Key 绝不可入快照');

  const bad = await health.checkCli(Object.assign({}, base, { url: 'http://127.0.0.1:' + port + '/401' }), ctx);
  assert.equal(bad.status, 'expired');
  assert.match(bad.note, /API Key 无效或已过期/);

  const down = await health.checkCli(Object.assign({}, base, { url: 'http://127.0.0.1:' + port + '/500' }), ctx);
  assert.equal(down.status, 'down');

  delete process.env.OW_LLM_API_KEY;
});

test('mergeMcp：握手结果并入服务器列表，排序按生效→状态，汇总计数正确', () => {
  const disc = {
    sources: [{ role: 'host', effective: true }],
    summary: { total: 4, effective: 2, notLoaded: 2, disabled: 1, broken: 0 },
    servers: [
      { name: 'a-ok', transport: 'stdio', effective: true, valid: true, disabled: false },
      { name: 'b-down', transport: 'stdio', effective: true, valid: true, disabled: false },
      { name: 'c-off', transport: 'http', effective: true, valid: true, disabled: true },
      { name: 'd-nl', transport: 'stdio', effective: false, valid: true, disabled: false }
    ]
  };
  const snap = health.mergeMcp(Object.assign({}, disc, {
    results: [
      { name: 'a-ok', status: 'ok', note: '3 个工具', toolCount: 3, tools: ['x', 'y', 'z'], ms: 12, checkedAt: '2026-10-11 09:00:00' },
      { name: 'b-down', status: 'down', note: '命令不存在', ms: 3 },
      { name: 'd-nl', status: 'unauthorized', note: 'HTTP 401' }
    ]
  }));
  const byName = n => snap.servers.filter(s => s.name === n)[0];
  assert.equal(byName('a-ok').toolCount, 3);
  assert.equal(byName('c-off').status, 'disabled', '未握手的禁用项应显式标 disabled');
  assert.equal(byName('a-ok').checkedAt, '2026-10-11 09:00:00');
  /* 生效项在前；同生效性内按状态严重度排序（ok 先，down 后） */
  assert.deepEqual(snap.servers.map(s => s.name), ['a-ok', 'b-down', 'c-off', 'd-nl']);
  assert.equal(snap.summary.ok, 1);
  assert.equal(snap.summary.failed, 1, '只有 down 算故障');
  assert.equal(snap.summary.hostAuth, 1, 'unauthorized 记入 hostAuth（需宿主授权，命令行不可验证），不算异常');
  assert.equal(snap.summary.tools, 3);
  assert.equal(snap.summary.notLoaded, 2, '原有汇总字段应保留');
});

test('collectCookie：读 sysstatus.json 的 cookie 分组；缺失与旧格式各有降级', t => {
  const dir = tmpHome(t);
  const dataDir = path.join(dir, 'data');
  const empty = health.collectCookie(dataDir);
  assert.equal(empty.status, 'unknown');
  assert.deepEqual(empty.platforms, []);
  assert.match(empty.note, /无登录态快照/);

  const doc = {
    generatedAt: '2026-10-11 09:00:00',
    cookie: {
      source: { mode: 'chrome', status: 'ok', cookieCount: 58, domainCount: 13, note: 'Chrome cookie 读取正常', browser: 'chrome', profile: 'Default' },
      platforms: [
        { key: 'crd', name: 'CRD', domain: 'crd.example.com', status: 'expired', cookieCount: 11, note: 'NOT_LOGIN', renew: 'https://crd.example.com/okr/my/owner', usedBy: ['okr'], checkedAt: '2026-10-11 09:00:00', source: 'chrome·Default' },
        { key: 'devata', name: 'devata', domain: 'devata.example.com', status: 'ok', cookieCount: 25, note: 'records JSON', renew: 'https://devata.example.com/', usedBy: ['cust'], checkedAt: '2026-10-11 09:00:00', source: 'chrome·Default' }
      ],
      scan: {
        cap: 50, totalHosts: 3, truncated: false, checkedAt: '2026-10-11 09:00:00',
        sources: [{ browser: 'chrome', profile: 'Default', kind: 'chromium', status: 'ok', cookieCount: 58, hostCount: 13, note: '' }],
        domains: [{ host: 'cand.example.com', cookieCount: 4, registered: false, enabled: false, platform: '', hits: [], ambiguous: false, caps: [], source: 'chrome·Default', liveness: 'candidate', livenessNote: '30x → 登录页，可桥接' }]
      }
    }
  };
  fs.writeFileSync(path.join(dataDir, 'sysstatus.json'), JSON.stringify(doc));
  const c = health.collectCookie(dataDir);
  assert.equal(c.status, 'ok');
  assert.equal(c.source.cookieCount, 58);
  assert.equal(c.platforms.length, 2);
  assert.equal(c.generatedAt, '2026-10-11 09:00:00');
  /* 扫描段与来源字段透传（只含 host→条数口径，无任何 cookie 值） */
  assert.deepEqual(c.scan, doc.cookie.scan);
  assert.equal(c.platforms[0].source, 'chrome·Default');
  assert.equal(c.source.browser, 'chrome');
  assert.equal(JSON.stringify(c).includes('cookie='), false);

  /* 旧快照（只有扁平键）：平台清单为可选登记，未登记时不补任何组织平台行 */
  fs.writeFileSync(path.join(dataDir, 'sysstatus.json'), JSON.stringify({
    generatedAt: '2026-10-11 08:00:00',
    kunpeng: { status: 'ok', cookieCount: 58, domainCount: 13, note: 'Chrome cookie 读取正常' },
    crd: { status: 'degraded', note: '会话失效（NOT_LOGIN）', checkedAt: '2026-10-11 08:00:00' },
    devata: { status: 'expired', note: '会话失效', checkedAt: '2026-10-11 08:00:00' }
  }));
  const legacy = health.collectCookie(dataDir);
  assert.equal(legacy.status, 'ok');
  assert.equal(legacy.source.cookieCount, 58);
  assert.equal(legacy.platforms.length, 0, '未登记平台时不生成任何平台行');
  assert.equal(hasInternalDomain(JSON.stringify(legacy)), false);
});

test('可选平台示例（platforms.example.json）结构与判活规格自洽', () => {
  const doc = JSON.parse(fs.readFileSync(path.join(root, 'config', 'platforms.example.json'), 'utf8'));
  const plats = doc.platforms;
  assert.ok(plats.length >= 5);
  for (const p of plats) {
    /* 示例只作复制模板：每项必须有名称 / 域名 / https 续期与合法判活规格 */
    assert.ok(p.name && p.domain && p.renew, p.key + ' 缺 name/domain/renew');
    assert.match(p.renew, /^https:\/\//, p.key + ' 续期入口必须是绝对 https 地址');
    /* 判活规格：三种 kind 各自的必填字段 */
    const c = p.check;
    assert.ok(c && ['api', 'redirect', 'devata-records'].includes(c.kind), p.key + ' 缺合法 check.kind');
    if (c.kind === 'api') {
      assert.match(c.path, /^\//);
      assert.ok(Array.isArray(c.notLogin) && c.notLogin.length, 'api 类需要 notLogin 判据');
    }
    if (c.kind === 'redirect') assert.match(c.path, /^\//);
    /* 平台域名不得写死个人参数；凭据一律不进这份可入库文件 */
    assert.equal(/LTAI[0-9A-Za-z]{12,}/.test(JSON.stringify(p)), false);
  }
  /* crd 是身份校验源：共享会话只此一处解析身份 */
  assert.equal(plats.filter(p => p.identity).length, 1);
  assert.equal(plats.filter(p => p.identity)[0].key, 'crd');
});

test('说明模板：data-tip-html 登记的页内 div 必须带合法 hidden 属性', () => {
  /* hidden 拼错（如 hidden"）时属性名失效，整段说明会以默认字体漏进页面流 */
  for (const f of fs.readdirSync(path.join(root, 'pages')).filter(x => x.endsWith('.html'))) {
    const src = fs.readFileSync(path.join(root, 'pages', f), 'utf8');
    const ids = [...new Set([...src.matchAll(/data-tip-html="#([A-Za-z0-9_-]+)"/g)].map(m => m[1]))];
    for (const id of ids) {
      const tag = src.match(new RegExp('<div id="' + id + '"[^>]*>'));
      if (!tag) continue; /* 运行时注入的模板（如 #sa-fresh-tip）不在页面源码里 */
      assert.match(tag[0], /[\s"]hidden[\s>]/, f + ' 的 #' + id + ' 模板 div 缺合法 hidden 属性');
    }
  }
});

test('write：落 health.js（window.__SA_HEALTH__）与 health.json，原子写无 tmp 残留', t => {
  const dir = tmpHome(t);
  const dataDir = path.join(dir, 'data');
  const snap = { generatedAt: '2026-10-11 09:00:00', cli: [], mcp: { servers: [] }, cookie: { platforms: [] }, skills: { sources: [], skills: [], summary: {} }, counts: {} };
  health.write(snap, dataDir);
  const js = fs.readFileSync(path.join(dataDir, 'health.js'), 'utf8');
  assert.match(js, /^\/\/ Open Workbench · 五类健康快照/m);
  assert.match(js, /window\.__SA_HEALTH__ = \{/);
  assert.deepEqual(JSON.parse(js.split('window.__SA_HEALTH__ = ')[1].replace(/;\s*$/, '')), snap);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dataDir, 'health.json'), 'utf8')), snap);
  assert.deepEqual(fs.readdirSync(dataDir).filter(f => f.endsWith('.tmp')), []);
});

test('快照契约：五类齐备、CLI 项字段完整、无任何凭据值', async t => {
  const dir = tmpHome(t);
  /* 真跑一轮（本机 CLI 有什么算什么），只断言结构不断言具体状态 */
  const snap = await health.collect({ skipMcpLive: true });
  assert.deepEqual(Object.keys(snap).filter(k => ['generatedAt', 'generatedBy', 'groups', 'cli', 'mcp', 'cookie', 'skills', 'scan', 'counts'].includes(k)).sort(),
    ['cli', 'cookie', 'counts', 'generatedAt', 'generatedBy', 'groups', 'mcp', 'scan', 'skills']);
  assert.deepEqual(snap.groups.map(g => g.id), ['cli', 'mcp', 'cookie', 'agents', 'skills']);
  for (const c of snap.cli) {
    for (const f of ['k', 'name', 'status', 'checkedAt', 'fix']) assert.ok(c[f] != null, 'CLI 项缺字段 ' + f + '：' + c.k);
    assert.ok(['ok', 'expired', 'degraded', 'down', 'unconfigured'].includes(c.status), '未知状态 ' + c.status);
    assert.match(c.via || '', /^\S+/, 'via 应说明检测方式');
  }
  assert.deepEqual(Object.keys(snap.counts).sort(),
    ['agents', 'agentsOn', 'cli', 'cliBad', 'cliFound', 'cliOk', 'cookie', 'cookieBad', 'cookieOk', 'mcp', 'mcpBad',
      'mcpNotLoaded', 'mcpOk', 'skills', 'skillsBroken', 'skillsEffective', 'skillsNotLoaded', 'skillsOk', 'skillsReusable']);
  /* 技能段：来源 / 明细 / 汇总三件套齐备，计数与明细自洽 */
  assert.ok(Array.isArray(snap.skills.sources) && snap.skills.sources.length, 'skills.sources 应列出扫描来源');
  assert.ok(Array.isArray(snap.skills.skills), 'skills.skills 应为数组');
  assert.equal(snap.counts.skills, snap.skills.summary.total);
  assert.equal(snap.counts.skills, snap.skills.skills.length);
  assert.equal(snap.counts.skillsEffective + snap.counts.skillsNotLoaded, snap.counts.skills);
  assert.equal(snap.counts.skillsOk, snap.skills.skills.filter(x => x.status === 'ok').length);
  assert.equal(snap.counts.skillsReusable, snap.skills.skills.filter(x => x.reusable).length);
  for (const k of snap.skills.skills) {
    for (const f of ['name', 'status', 'effective', 'sources', 'reusable', 'reusability'])
      assert.ok(k[f] != null, '技能项缺字段 ' + f + '：' + k.name);
    assert.ok(['ok', 'degraded', 'error', 'disabled', 'broken-link'].includes(k.status), '未知技能状态 ' + k.status);
    assert.ok(['prompt-only', 'tool-using', 'unknown'].includes(k.reusability), '未知可复用性 ' + k.reusability);
    /* 可复用 ⟺ 生效 ＋ 纯提示词 ＋ 状态正常（少了 effective 会把别的宿主技能误标成可用） */
    assert.equal(k.reusable, k.effective && k.reusability === 'prompt-only' && k.status === 'ok', k.name + ' reusable 判定不自洽');
  }
  assert.equal(snap.counts.cli, snap.cli.length);
  assert.equal(snap.counts.cookie, snap.cookie.platforms.length);
  assert.equal(snap.counts.mcp, snap.mcp.servers.length);
  /* 扫描段：cli / agents 只含已装项（未装即隐藏），开关与版本字段齐备 */
  for (const i of snap.scan.cli)
    for (const f of ['k', 'name', 'integrated', 'enabled', 'bin', 'cat', 'caps', 'adapter'])
      assert.ok(i[f] != null, 'scan.cli 项缺字段 ' + f + '：' + i.k);
  for (const a of snap.scan.agents)
    for (const f of ['k', 'name', 'integrated', 'enabled']) assert.ok(a[f] != null, 'scan.agents 项缺字段 ' + f + '：' + a.k);
  assert.equal(snap.counts.agents, snap.scan.agents.length);
  assert.equal(snap.counts.agentsOn, snap.scan.agents.filter(a => a.enabled).length);
  /* 市场项（非已接入）只有显式开启才进检测表 */
  for (const c of snap.cli.filter(x => x.market))
    assert.ok(snap.scan.cli.some(i => i.k === c.k && !i.integrated && i.enabled === true), '未开启的市场项进了检测表：' + c.k);
  /* 凭据红线：整份快照不得出现 Cookie 值 / AK / 长 token 型 k=v */
  const dumped = JSON.stringify(snap);
  assert.equal(/LTAI[0-9A-Za-z]{12,}/.test(dumped), false, '快照里出现阿里云 AK');
  assert.equal(/(?:key|token|secret|password)=[A-Za-z0-9%+/_.:-]{16,}/i.test(dumped), false, '快照里出现凭据赋值');
  assert.equal(/"value"\s*:\s*"[A-Za-z0-9+/]{32,}"/.test(dumped), false, '快照里出现长密文值');
  assert.ok(dir);
});

test('接入开关：已接入默认开、市场默认关；显式布尔覆盖缺省，双向生效', async t => {
  const dir = tmpHome(t);
  const scan = require(path.join(root, 'scripts', 'lib', 'scan'));
  /* 缺省规则：注册表 integrated 标记即默认值，显式布尔优先 */
  assert.equal(scan.enabledOf({}, 'cli', 'x', true), true);
  assert.equal(scan.enabledOf({}, 'cli', 'x', false), false);
  assert.equal(scan.enabledOf({ integrations: { cli: { x: false } } }, 'cli', 'x', true), false);
  assert.equal(scan.enabledOf({ integrations: { agent: { x: true } } }, 'agent', 'x', false), true);

  const kubectl = fakeBin(dir, 'kubectl', 'echo "kubectl v1.31.0"');
  const a1 = fakeBin(dir, 'a1', 'echo \'{"account":"u"}\'');
  const mk = ints => ({ bins: { kubectl: kubectl, a1: a1 }, integrations: ints || {} });
  const run = async cfg => {
    const ctx = { cfg, capState: () => 'ok', scan: await scan.scanAll(cfg) };
    return { ctx, cli: await health.collectCli(ctx) };
  };

  /* 缺省：市场项 kubectl 已装未开 → 不进检测表，但扫描段要记到 */
  const d0 = await run(mk());
  assert.equal(d0.cli.some(c => c.k === 'kubectl'), false, '市场项默认关闭不该出检测行');
  const ki = d0.ctx.scan.cli.filter(i => i.k === 'kubectl')[0];
  assert.ok(ki && ki.integrated === false && ki.enabled === false, '扫描段应记 kubectl 已装未开');
  assert.equal(d0.cli.some(c => c.k === 'a1'), true, '已接入项默认开启');

  /* 显式开启：kubectl 以市场行进表，状态 ok、身份为版本号 */
  const d1 = await run(mk({ cli: { kubectl: true } }));
  const row = d1.cli.filter(c => c.k === 'kubectl')[0];
  assert.ok(row, '显式开启的市场项应出检测行');
  assert.equal(row.market, true);
  assert.equal(row.status, 'ok');
  assert.match(row.identity[0].value, /kubectl v1\.31\.0/);

  /* 已接入项显式关闭：a1 整项不再检测 */
  const d2 = await run(mk({ cli: { a1: false } }));
  assert.equal(d2.cli.some(c => c.k === 'a1'), false, '显式关闭的已接入项不该出检测行');
  assert.ok(d2.ctx.scan.cli.some(i => i.k === 'a1' && i.enabled === false), '扫描段仍应记 a1 已装已关');
});

test('recount：prev 段并回后按最终内容重算 counts（不与 servers 脱节）', async t => {
  const dir = tmpHome(t);
  const a1 = fakeBin(dir, 'a1', 'echo \'{"account":"u"}\'');
  const snap = await health.collect({ cfg: { bins: { a1 } }, capState: () => 'ok', skipMcpLive: true });
  /* 模拟桥分组重检：mcp / cookie 换成 prev 的已握手结果，counts 必须跟着变 */
  snap.mcp = { servers: [{ name: 'x', status: 'ok' }, { name: 'y', status: 'down' }, { name: 'z', status: 'unauthorized' }], summary: { notLoaded: 1 } };
  snap.cookie = { platforms: [{ key: 'p1', status: 'ok' }, { key: 'p2', status: 'expired' }, { key: 'p3', status: 'ok' }] };
  health.recount(snap);
  assert.equal(snap.counts.mcp, 3);
  assert.equal(snap.counts.mcpOk, 1);
  assert.equal(snap.counts.mcpBad, 1, 'unauthorized 不算坏');
  assert.equal(snap.counts.mcpNotLoaded, 1);
  assert.equal(snap.counts.cookieOk, 2);
  assert.equal(snap.counts.cookieBad, 1);
  assert.equal(snap.counts.agents, snap.scan.agents.length);
  assert.equal(snap.counts.agentsOn, snap.scan.agents.filter(a => a.enabled).length);
  assert.equal(snap.counts.cli, snap.cli.length, 'cli 段没被替换，计数保持一致');
  assert.ok(dir);
});
