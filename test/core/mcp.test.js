'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');

const root = path.join(__dirname, '..', '..');
const mcp = require(path.join(root, 'scripts', 'lib', 'mcp'));
const config = require(path.join(root, 'scripts', 'lib', 'config'));
const MODEL = require(path.join(root, 'assets', 'models', 'datasource-model'));

const FIXTURE = path.join(__dirname, '..', 'fixtures', 'fake-mcp.js');
/* 长得像令牌的串：掩码断言用（32 位 hex 路径段 + query key + env 值） */
const TOKEN_SEG = 'abcdef0123456789abcdef0123456789';
const QS_SECRET = 'qs-secret-value-0123456789';
const ENV_SECRET = 'env-secret-value-0123456789';

/* 每用例独立临时 HOME：mcp.js 的来源路径全部由 ~/.qoder… 与 OW_HOME 展开，
 * 指到临时目录即可完全不碰真实宿主配置。 */
function tmpHome(t, files) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-test-'));
  for (const [rel, content] of Object.entries(files || {})) {
    const fp = path.join(dir, rel);
    fs.mkdirSync(path.dirname(fp), { recursive: true });
    fs.writeFileSync(fp, typeof content === 'string' ? content : JSON.stringify(content, null, 2));
  }
  const prevHome = process.env.HOME, prevSa = process.env.OW_HOME;
  process.env.HOME = dir;
  process.env.OW_HOME = path.join(dir, '.open-workbench');
  t.after(() => {
    if (prevHome == null) delete process.env.HOME; else process.env.HOME = prevHome;
    if (prevSa == null) delete process.env.OW_HOME; else process.env.OW_HOME = prevSa;
    fs.rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}
/* 标准四处来源布局：host 生效（3 项 + 1 禁用）、ide 2 项、qoderwork 1 项、工作台登记 1 项 */
function layout(extraHost) {
  return {
    '.qoder/settings.json': Object.assign({
      mcpServers: {
        'eff-stdio': { command: process.execPath, args: [FIXTURE, '3'] },
        'eff-http': { url: 'https://gw.example/server/' + TOKEN_SEG + '?key=' + QS_SECRET },
        'both-places': { command: 'npx', args: ['-y', 'from-host'] },
        'off-one': { url: 'https://off.example/mcp', disabled: true }
      },
      unrelated: 'preserve-me'
    }, extraHost || {}),
    '.qoder/mcp.json': {
      mcpServers: {
        'only-ide': { command: 'uv', args: ['run', '/p/srv.py'], env: { TOKEN: ENV_SECRET, PLAIN: '1' } },
        'both-places': { command: 'npx', args: ['-y', 'from-ide'] }
      }
    },
    '.qoderwork/mcp.json': { mcpServers: { 'only-work': { url: 'https://w.example/mcp' } } },
    '.open-workbench/config.json': { version: 1, mcpServers: { 'wb-one': { command: 'node', args: ['w.js'] } } }
  };
}
const hostFile = dir => path.join(dir, '.qoder', 'settings.json');
const readHost = dir => JSON.parse(fs.readFileSync(hostFile(dir), 'utf8'));

test('mcp 来源解析：四处配置、生效宿主标注、工作台来源走 config 点路径', t => {
  const dir = tmpHome(t, layout());
  const srcs = mcp.sources(config.load());
  assert.deepEqual(srcs.map(s => s.role), ['host', 'ide', 'qoderwork', 'workbench']);
  assert.deepEqual(srcs.map(s => s.effective), [true, false, false, false]);
  assert.equal(srcs[0].kind, 'file');
  assert.equal(srcs[0].file, hostFile(dir));
  assert.equal(srcs[3].kind, 'config');
  assert.equal(srcs[3].dot, 'mcpServers');
  assert.equal(srcs[3].file, path.join(dir, '.open-workbench', 'config.json'));
  /* 宿主文件默认不可写：改 Qoder 自身配置必须显式开 mcp.hostWrite */
  assert.equal(srcs[0].writable, false);
  assert.equal(srcs[1].writable, true);
  assert.equal(srcs[0].shown, '~/.qoder/settings.json');
});

test('mcp 发现：同名合并、生效来源的定义优先、未加载与禁用计数', t => {
  tmpHome(t, layout());
  const d = mcp.discover(config.load());
  assert.deepEqual(d.sources.map(s => s.count), [4, 2, 1, 1]);
  assert.equal(d.summary.total, 7);
  assert.equal(d.summary.effective, 4);
  assert.equal(d.summary.notLoaded, 3);
  assert.equal(d.summary.disabled, 1);
  const byName = n => d.servers.filter(s => s.name === n)[0];
  const both = byName('both-places');
  assert.deepEqual(both.sources, ['host', 'ide']);
  assert.equal(both.effective, true);
  assert.deepEqual(both.args, ['-y', 'from-host'], '生效宿主的定义应覆盖非生效来源');
  assert.equal(both.variants.length, 2, '多来源应展开掩码后 variants');
  assert.equal(both.conflict, true);
  assert.deepEqual(both.conflictReason, ['args'], '只差 args 时应只报 args');
  const ide = byName('only-ide');
  assert.equal(ide.effective, false);
  assert.deepEqual(ide.sources, ['ide']);
  assert.equal(byName('off-one').disabled, true);
  /* 生效项排在未加载项之前，便于页面直接顺序渲染 */
  assert.equal(d.servers[0].effective, true);
  assert.equal(d.servers[d.servers.length - 1].effective, false);
});

test('mcp 掩码红线：url 路径令牌与 query 值、env 值一律不出站', t => {
  tmpHome(t, layout());
  const d = mcp.discover(config.load());
  const dumped = JSON.stringify(d);
  assert.equal(dumped.includes(TOKEN_SEG), false, 'url 路径里的长令牌必须掩码');
  assert.equal(dumped.includes(QS_SECRET), false, 'url query 值必须掩码');
  assert.equal(dumped.includes(ENV_SECRET), false, 'env 值绝不出站');
  const http = d.servers.filter(s => s.name === 'eff-http')[0];
  assert.equal(http.url, 'https://gw.example/server/***?key=***');
  const ide = d.servers.filter(s => s.name === 'only-ide')[0];
  assert.deepEqual(ide.env, [{ name: 'TOKEN', secret: true }, { name: 'PLAIN', secret: false }]);
  assert.equal(ide.command.includes('/Users/'), false, '命令路径应缩写为 ~');
});

test('mcp 冲突只比结构：同名同结构不同凭据不报冲突', t => {
  tmpHome(t, {
    '.qoder/settings.json': { mcpServers: { same: { url: 'https://gw.example/s?key=' + QS_SECRET } } },
    '.qoder/mcp.json': { mcpServers: { same: { url: 'https://gw.example/s?key=' + TOKEN_SEG } } }
  });
  const s = mcp.discover(config.load()).servers.filter(x => x.name === 'same')[0];
  assert.equal(s.variants.length, 2);
  assert.equal(s.conflict, undefined, '结构相同仅凭据值不同，不算配置冲突');
  assert.equal(JSON.stringify(s).includes(TOKEN_SEG), false, 'variants 同样必须掩码');
});

test('mcp 传输方式推断：command→stdio，url→http，type:sse→sse', () => {
  assert.equal(mcp.transportOf({ command: 'x' }), 'stdio');
  assert.equal(mcp.transportOf({ url: 'https://a/mcp' }), 'http');
  assert.equal(mcp.transportOf({ url: 'https://a/mcp', type: 'sse' }), 'sse');
  assert.equal(mcp.transportOf({}), 'unknown');
});

test('mcp 握手：stdio 起真进程拿工具数，命令缺失/禁用不发请求', async t => {
  const dir = tmpHome(t, layout());
  /* 追加一个命令确实不存在的项：验证 ENOENT 走「命令不存在」而不是笼统的启动失败 */
  const host2 = readHost(dir);
  host2.mcpServers['ghost-cmd'] = { command: path.join(dir, 'no-such-bin') };
  fs.writeFileSync(hostFile(dir), JSON.stringify(host2, null, 2));
  const cfg = config.load();

  const ok = await mcp.handshake('eff-stdio', { cfg, timeoutMs: 20000 });
  assert.equal(ok.status, 'ok');
  assert.equal(ok.toolCount, 3);
  assert.deepEqual(ok.tools, ['fake_tool_0', 'fake_tool_1', 'fake_tool_2']);
  assert.equal(ok.server, 'fake-mcp');
  assert.ok(ok.ms >= 0 && ok.checkedAt);

  const off = await mcp.handshake('off-one', { cfg });
  assert.equal(off.status, 'disabled');
  assert.equal(off.ms, undefined, '禁用项不该产生握手耗时');

  const ghost = await mcp.handshake('ghost-cmd', { cfg, timeoutMs: 5000 });
  assert.equal(ghost.status, 'down');
  assert.match(ghost.note, /命令不存在/);

  /* 命令存在但跑不起来（uv run 一个不存在的脚本）：如实报 down 并带上进程输出尾行 */
  const failed = await mcp.handshake('only-ide', { cfg, timeoutMs: 20000 });
  assert.equal(failed.status, 'down');
  assert.ok(failed.note.length > 0);

  const missing = await mcp.handshake('no-such', { cfg });
  assert.equal(missing.ok, false);
});

test('mcp 批量握手：默认只检生效项与本地已装 stdio，npx/uvx 不自动拉包', async t => {
  const dir = tmpHome(t, layout({
    mcpServers: {
      'eff-stdio': { command: process.execPath, args: [FIXTURE, '1'] },
      'eff-http': { url: 'https://gw.example/server/' + TOKEN_SEG + '?key=' + QS_SECRET },
      'both-places': { command: 'npx', args: ['-y', 'from-host'] },
      'off-one': { url: 'https://off.example/mcp', disabled: true },
      'nl-local': { command: process.execPath, args: [FIXTURE, '2'] },
      'nl-npx': { command: 'npx', args: ['-y', 'remote-pkg'] }
    }
  }));
  /* nl-local / nl-npx 只登记在宿主里才算生效，这里补进 ide 制造「未加载」场景 */
  fs.writeFileSync(path.join(dir, '.qoder', 'mcp.json'), JSON.stringify({
    mcpServers: { 'nl-local': { command: process.execPath, args: [FIXTURE, '2'] }, 'nl-npx': { command: 'npx', args: ['-y', 'remote-pkg'] } }
  }));
  fs.writeFileSync(hostFile(dir), JSON.stringify({
    mcpServers: {
      'eff-stdio': { command: process.execPath, args: [FIXTURE, '1'] },
      'off-one': { url: 'https://off.example/mcp', disabled: true }
    },
    unrelated: 'preserve-me'
  }));
  const cfg = config.load();
  const d = mcp.discover(cfg);
  assert.equal(mcp.cheapLocalStdio(d.servers.filter(s => s.name === 'nl-local')[0]), true);
  assert.equal(mcp.cheapLocalStdio(d.servers.filter(s => s.name === 'nl-npx')[0]), false, 'npx 要联网拉包，不自动握手');
  const r = await mcp.checkAll({ cfg, discover: d, concurrency: 2, timeoutMs: 20000, budgetMs: 60000 });
  const names = r.results.map(x => x.name).sort();
  assert.deepEqual(names, ['eff-stdio', 'nl-local', 'wb-one'], '握生效项 + 本地已装 stdio 项（含工作台自有登记）');
  assert.equal(r.skipped, 0);
  assert.ok(r.ms >= 0);
  assert.equal(names.includes('nl-npx'), false, 'npx 一类需联网拉包的未加载项不进默认批次');
  assert.equal(names.includes('off-one'), false, '禁用项不进批次');
});

test('mcp 按需调用：stdio 起进程拿结果，JSON 解析 / isError / JSON-RPC error / 前置拦截', async t => {
  tmpHome(t, layout());
  const cfg = config.load();

  const ok = await mcp.callTool('eff-stdio', 'fake_tool_0', { q: 'x' }, { cfg, timeoutMs: 20000 });
  assert.equal(ok.status, 'ok');
  assert.equal(ok.data.tool, 'fake_tool_0', 'content.text 是 JSON 时应解析成对象');
  assert.deepEqual(ok.data.echo, { q: 'x' });
  assert.ok(ok.ms >= 0 && ok.checkedAt);

  const raw = await mcp.callTool('eff-stdio', 'raw_tool', null, { cfg, timeoutMs: 20000 });
  assert.equal(raw.status, 'ok');
  assert.equal(raw.data, null, '非 JSON 文本不强行解析');
  assert.match(raw.text, /非 JSON 纯文本结果/);

  const fail = await mcp.callTool('eff-stdio', 'fail_tool', { echo: 'boom' }, { cfg, timeoutMs: 20000 });
  assert.equal(fail.status, 'error', 'isError=true 应记 error');
  assert.match(fail.note, /工具内部失败/);

  const rej = await mcp.callTool('eff-stdio', 'reject_tool', {}, { cfg, timeoutMs: 20000 });
  assert.equal(rej.status, 'error', 'JSON-RPC error 应记 error');
  assert.match(rej.note, /未知工具/);

  const unknown = await mcp.callTool('no-such', 'x', {}, { cfg });
  assert.equal(unknown.ok, false);
  const off = await mcp.callTool('off-one', 'x', {}, { cfg });
  assert.equal(off.status, 'disabled', '禁用项不发请求');
  /* 命令存在但跑不起来（uv run 不存在的脚本）：如实报 down */
  const bad = await mcp.callTool('only-ide', 'x', {}, { cfg, timeoutMs: 20000 });
  assert.equal(bad.status, 'down');
});

test('mcp 按需调用：HTTP initialize 换会话、tools/call 复用 Mcp-Session-Id，401 记 unauthorized', async t => {
  const seen = [];
  const srv = http.createServer((req, res) => {
    let body = '';
    req.on('data', d => { body += d; });
    req.on('end', () => {
      let m = null;
      try { m = JSON.parse(body); } catch (e) { /* 忽略 */ }
      seen.push({ path: req.url, sid: req.headers['mcp-session-id'] || null, method: m && m.method });
      if (req.url === '/auth') {
        res.writeHead(401, { 'content-type': 'application/json' });
        res.end('{"error":"denied"}');
        return;
      }
      if (m && m.method === 'initialize') {
        res.writeHead(200, { 'content-type': 'application/json', 'mcp-session-id': 'sess-1' });
        res.end(JSON.stringify({ jsonrpc: '2.0', id: m.id, result: { protocolVersion: '2024-11-05', capabilities: {}, serverInfo: { name: 'fake-http' } } }));
        return;
      }
      if (m && m.method === 'tools/call') {
        if (!req.headers['mcp-session-id']) { res.writeHead(400); res.end('no session'); return; }
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ jsonrpc: '2.0', id: m.id, result: { content: [{ type: 'text', text: JSON.stringify({ hello: m.params.arguments }) }] } }));
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{}');
    });
  });
  await new Promise(r => srv.listen(0, '127.0.0.1', r));
  t.after(() => srv.close());
  const port = srv.address().port;
  const dir = tmpHome(t, layout());
  const host = readHost(dir);
  host.mcpServers['http-ok'] = { url: 'http://127.0.0.1:' + port + '/ok' };
  host.mcpServers['http-auth'] = { url: 'http://127.0.0.1:' + port + '/auth' };
  fs.writeFileSync(hostFile(dir), JSON.stringify(host, null, 2));
  const cfg = config.load();

  const ok = await mcp.callTool('http-ok', 'echo', { a: 1 }, { cfg, timeoutMs: 10000 });
  assert.equal(ok.status, 'ok');
  assert.deepEqual(ok.data, { hello: { a: 1 } });
  const calls = seen.filter(x => x.path === '/ok');
  assert.deepEqual(calls.map(x => x.method), ['initialize', 'notifications/initialized', 'tools/call'], '同一序列：init → initialized → tools/call');
  assert.equal(calls[2].sid, 'sess-1', 'tools/call 必须带上 initialize 换来的会话头');

  const auth = await mcp.callTool('http-auth', 'echo', {}, { cfg, timeoutMs: 10000 });
  assert.equal(auth.status, 'unauthorized');
  assert.match(auth.note, /HTTP 401/);
});

test('mcp 接入：宿主默认拒写，开启后写前备份、只动 mcpServers、保留宿主其他键', t => {
  const dir = tmpHome(t, layout());
  const def = { command: 'node', args: ['new.js'], env: { K: 'v' }, junk: 'drop-me' };
  const refused = mcp.writeServer('host', 'brand-new', 'set', def);
  assert.equal(refused.ok, false);
  assert.match(refused.note, /未开放写入/);
  assert.equal(readHost(dir).mcpServers['brand-new'], undefined);

  /* 开启 hostWrite 后允许写；junk 非白名单字段被裁掉 */
  const cfgFp = path.join(dir, '.open-workbench', 'config.json');
  const cfgDoc = JSON.parse(fs.readFileSync(cfgFp, 'utf8'));
  cfgDoc.mcp = { hostWrite: true };
  fs.writeFileSync(cfgFp, JSON.stringify(cfgDoc, null, 2));

  const r = mcp.writeServer('host', 'brand-new', 'set', def);
  assert.equal(r.ok, true, r.note);
  assert.equal(r.existed, false);
  const after = readHost(dir);
  assert.deepEqual(after.mcpServers['brand-new'], { command: 'node', args: ['new.js'], env: { K: 'v' } });
  assert.equal(after.unrelated, 'preserve-me', '宿主其他键必须原样保留');
  assert.equal(after.mcpServers['eff-stdio'] == null, false, '同层其他连接器不能被误删');
  /* 写前备份落在 OW_HOME/backup，0600，内容是改前原文 */
  const baks = fs.readdirSync(path.join(dir, '.open-workbench', 'backup'));
  assert.equal(baks.length, 1);
  assert.match(baks[0], /^settings-host-\d{8}-\d{6}\.json$/);
  const bakFp = path.join(dir, '.open-workbench', 'backup', baks[0]);
  assert.equal(fs.statSync(bakFp).mode & 0o777, 0o600);
  assert.equal(JSON.parse(fs.readFileSync(bakFp, 'utf8')).mcpServers['brand-new'], undefined);

  /* 更新既有项：白名单字段覆盖，宿主自有扩展键保留 */
  readHost(dir);
  const host2 = readHost(dir);
  host2.mcpServers['brand-new'].autoApprove = ['x'];
  fs.writeFileSync(hostFile(dir), JSON.stringify(host2, null, 2));
  const upd = mcp.writeServer('host', 'brand-new', 'set', { command: 'node', args: ['v2.js'] });
  assert.equal(upd.ok, true);
  assert.equal(upd.existed, true);
  const merged = readHost(dir).mcpServers['brand-new'];
  assert.deepEqual(merged.args, ['v2.js']);
  assert.deepEqual(merged.autoApprove, ['x'], '宿主扩展键应保留');
});

test('mcp 接入：copy 原样搬运（含 env 真值与扩展键），启停与移除按来源生效', t => {
  const dir = tmpHome(t, layout());
  const cfgFp = path.join(dir, '.open-workbench', 'config.json');
  const cfgDoc = JSON.parse(fs.readFileSync(cfgFp, 'utf8'));
  cfgDoc.mcp = { hostWrite: true };
  fs.writeFileSync(cfgFp, JSON.stringify(cfgDoc, null, 2));

  const r = mcp.writeServer('host', 'only-ide', 'copy', { fromRole: 'ide' });
  assert.equal(r.ok, true, r.note);
  const moved = readHost(dir).mcpServers['only-ide'];
  assert.deepEqual(moved.env, { TOKEN: ENV_SECRET, PLAIN: '1' }, 'copy 必须原样搬运真值，不做白名单裁剪');
  assert.deepEqual(moved.args, ['run', '/p/srv.py']);
  /* 回传页面的视图仍是掩码的 */
  assert.equal(JSON.stringify(r.server).includes(ENV_SECRET), false);
  assert.deepEqual(r.server.env, [{ name: 'TOKEN', secret: true }, { name: 'PLAIN', secret: false }]);

  assert.equal(mcp.writeServer('host', 'only-ide', 'copy', { fromRole: 'host' }).ok, false, '来源与目标相同应拒');
  assert.equal(mcp.writeServer('host', 'ghost', 'copy', { fromRole: 'ide' }).ok, false, '来源里没有该项应拒');

  const dis = mcp.writeServer('host', 'eff-stdio', 'disable', {});
  assert.equal(dis.ok, true);
  assert.equal(readHost(dir).mcpServers['eff-stdio'].disabled, true);
  const en = mcp.writeServer('host', 'eff-stdio', 'enable', {});
  assert.equal(en.ok, true);
  assert.equal(readHost(dir).mcpServers['eff-stdio'].disabled, undefined, 'enable 应删掉 disabled 键而非写 false');

  const rm = mcp.writeServer('host', 'eff-http', 'remove', {});
  assert.equal(rm.ok, true);
  assert.equal(readHost(dir).mcpServers['eff-http'], undefined);
  assert.equal(mcp.writeServer('host', 'eff-http', 'remove', {}).ok, false, '重复移除应拒');
});

test('mcp 接入护栏：非法名/未知来源/缺 command 与 url/宿主 JSON 损坏一律拒写', t => {
  const dir = tmpHome(t, layout());
  const cfgFp = path.join(dir, '.open-workbench', 'config.json');
  const cfgDoc = JSON.parse(fs.readFileSync(cfgFp, 'utf8'));
  cfgDoc.mcp = { hostWrite: true };
  fs.writeFileSync(cfgFp, JSON.stringify(cfgDoc, null, 2));
  const before = fs.readFileSync(hostFile(dir), 'utf8');

  assert.equal(mcp.writeServer('nope', 'x', 'set', { command: 'a' }).ok, false);
  assert.equal(mcp.writeServer('host', '', 'set', { command: 'a' }).ok, false);
  assert.equal(mcp.writeServer('host', 'bad"name', 'set', { command: 'a' }).ok, false);
  assert.equal(mcp.writeServer('host', 'x'.repeat(81), 'set', { command: 'a' }).ok, false);
  assert.equal(mcp.writeServer('host', 'ok-name', 'set', { args: ['no-cmd'] }).ok, false);
  assert.equal(mcp.writeServer('host', 'ok-name', 'set', { url: 'ftp://x' }).ok, false);

  /* 宿主配置被写坏成非法 JSON：拒写且不覆盖（这是最危险的场景） */
  fs.writeFileSync(hostFile(dir), '{ "mcpServers": { broken ');
  const r = mcp.writeServer('host', 'ok-name', 'set', { command: 'node' });
  assert.equal(r.ok, false);
  assert.match(r.note, /JSON 非法/);
  assert.equal(fs.readFileSync(hostFile(dir), 'utf8'), '{ "mcpServers": { broken ');

  fs.writeFileSync(hostFile(dir), before);
  assert.equal(mcp.writeServer('host', 'ok-name', 'set', { command: 'node' }).ok, true);
});

test('mcp 配置片段：凭据位替换为占位符，非敏感值与 url 掩码保留', t => {
  tmpHome(t, layout());
  const cfg = config.load();
  const s = mcp.snippet('only-ide', cfg);
  assert.equal(s.includes(ENV_SECRET), false);
  assert.match(s, /<YOUR_TOKEN>/);
  assert.match(s, /"PLAIN": "1"/);
  assert.match(s, /"mcpServers"/);
  assert.equal(JSON.parse(s).mcpServers['only-ide'].command, 'uv');
  const httpSnip = mcp.snippet('eff-http', cfg);
  assert.equal(httpSnip.includes(QS_SECRET), false);
  assert.equal(mcp.snippet('ghost', cfg), null);
});

test('mcp 定义清洗：只收白名单字段，长度与类型越界即丢', () => {
  const c = mcp.cleanDef({
    command: '  node  ', args: ['a', 42, 'b'], url: 'https://x/mcp', type: 'streamableHttp',
    env: { A: '1', B: 2 }, headers: { H: 'v' }, disabled: true,
    junk: 'x', __proto__: { polluted: true }
  });
  assert.deepEqual(c.command, 'node');
  assert.deepEqual(c.args, ['a', 'b'], '非字符串 arg 应被丢掉');
  assert.equal(c.url, 'https://x/mcp');
  assert.equal(c.type, 'streamableHttp');
  assert.deepEqual(c.env, { A: '1' });
  assert.deepEqual(c.headers, { H: 'v' });
  assert.equal(c.disabled, true);
  assert.equal(c.junk, undefined);
  assert.equal(mcp.cleanDef({ type: 'bogus' }).type, undefined);
  assert.equal(mcp.cleanDef({ url: 'javascript:alert(1)' }).url, undefined);
  assert.equal(mcp.cleanDef(null).command, undefined);
});

test('模型层：五类分组与 CLI 检测规格自洽，旧检测键全部退出健康页', () => {
  assert.deepEqual(MODEL.healthGroups().map(g => g.id), ['cli', 'mcp', 'cookie', 'agents', 'skills']);
  /* 技能来源注册表：role 唯一、kind 合法，scripts/lib/skills.js 据此扫描 */
  const ss = MODEL.skillSources([]);
  assert.deepEqual(ss.map(x => x.role), ['user', 'plugin', 'qoderwork', 'suppressed', 'workbench']);
  for (const x of ss) {
    assert.ok(x.label && x.dir, x.role + ' 缺 label/dir');
    assert.ok(['flat', 'walk', 'single'].includes(x.kind), x.role + ' kind 非法');
  }
  const cli = MODEL.cliChecks();
  assert.deepEqual(cli.map(c => c.k), ['a1', 'aliyun', 'ossutil', 'dws', 'qodercli', 'bl', 'dashscope']);
  for (const c of cli) {
    assert.ok(c.name && c.bin && c.fix, c.k + ' 缺名称/bin/修复指引');
    assert.ok(['exec', 'http'].includes(c.kind), c.k + ' kind 非法');
    if (c.kind === 'exec') {
      assert.ok(Array.isArray(c.cmd) && c.cmd.length, c.k + ' 缺检测命令');
      assert.ok(['json', 'text'].includes(c.out), c.k + ' out 非法');
      if (c.out === 'json') assert.ok(c.ok, c.k + ' 缺判活字段 ok');
      if (c.out === 'text') assert.equal(c.match.length, 3, c.k + ' match 应为 [正则, 标签, 单位]');
    }
    if (c.kind === 'http') {
      assert.match(c.url, /^https:\/\//);
      assert.equal(c.auth, 'cred');
      assert.ok(c.cred, c.k + ' http 检测必须挂凭据门');
    }
  }
  /* 三类之外的旧键只保留通用本地项（Chrome CDP / daemon / 案例库等），必须 hidden，
   * 否则会重新计入顶栏徽标与 health 页明细；组织业务平台键默认不登记 */
  const legacy = ['chrome', 'qoderwake', 'cases'];
  for (const k of legacy) {
    const h = MODEL.healthKeys().filter(x => x.k === k)[0];
    assert.ok(h, '旧键 ' + k + ' 仍需保留供 env / datasource 解析名称');
    assert.equal(h.hidden, true, '旧键 ' + k + ' 必须 hidden');
  }
  for (const k of ['kunpeng', 'devata', 'crd', 'opportunity']) {
    assert.equal(MODEL.healthKeys().some(x => x.k === k), false, '组织业务键 ' + k + ' 不应默认登记');
  }
  for (const c of cli) {
    const h = MODEL.healthKeys().filter(x => x.k === c.k)[0];
    assert.equal(h.hidden, undefined, 'CLI 项 ' + c.k + ' 不该被 hidden');
    assert.equal(h.group, 'cli');
  }
  /* env 页平台卡的 hkey 必须都能解析到名称 */
  for (const sec of MODEL.envSections) {
    for (const p of sec.platforms || []) {
      if (!p.hkey) continue;
      assert.ok(MODEL.healthKeys().some(x => x.k === p.hkey), 'env hkey 未登记：' + p.hkey);
    }
  }
});

test('模型层：MCP 来源可被 config 覆盖，非法项被丢掉', () => {
  const def = MODEL.mcpSources();
  assert.deepEqual(def.map(s => s.role), ['host', 'ide', 'qoderwork', 'workbench']);
  assert.equal(def.filter(s => s.effective).length, 1, '只能有一处生效宿主');
  const custom = MODEL.mcpSources([
    { role: 'host', label: 'H', file: '~/.qoder/settings.json', effective: true },
    { role: 'bad', file: '' },
    { role: 'evil', file: '/etc/passwd', effective: true },
    null
  ]);
  assert.deepEqual(custom.map(s => s.role), ['host', 'evil'], '空 file 与非法项应被丢掉');
  assert.equal(custom.filter(s => s.effective).length, 2, 'mcpSources 只做形状清洗，生效位由调用方配置负责');
  assert.deepEqual(MODEL.mcpSources([]), def, '空数组回退默认');
  assert.deepEqual(MODEL.mcpSources(null), def);
});

test('config：mcp 段白名单清洗与默认值', () => {
  const d = config.defaults().mcp;
  assert.deepEqual(d, { live: 'effective', hostWrite: false, concurrency: 4, timeoutMs: 25000, liveBudgetMs: 90000, sources: [], import: { scopes: ['live', 'snapshot', 'kb', 'report', 'meta'], target: 'snippet' }, service: { enabled: 'auto' } });
  assert.deepEqual(config.defaults().mcpServers, {});
  const c = config.sanitize({
    mcp: {
      live: 'all', hostWrite: true, concurrency: 99, timeoutMs: 1, liveBudgetMs: 'x',
      sources: [{ role: 'host', label: 'H', file: '~/.qoder/settings.json', effective: true },
        { role: 'bad', file: '/etc/passwd' }, { role: 'x', file: 'config:mcpServers' }],
      junk: 1
    }
  });
  assert.equal(c.mcp.live, 'all');
  assert.equal(c.mcp.hostWrite, true);
  assert.equal(c.mcp.concurrency, 8, '并发应被夹到上限 8');
  assert.equal(c.mcp.timeoutMs, 3000, '超时应被夹到下限 3000');
  assert.equal(c.mcp.liveBudgetMs, undefined);
  assert.equal(c.mcp.junk, undefined);
  assert.deepEqual(c.mcp.sources.map(s => s.role), ['host', 'x'], '只收 ~ 或 config: 前缀的来源');
  assert.equal(config.sanitize({ mcp: { live: 'bogus' } }).mcp, undefined);
  /* import 段：scopes 只收已知枚举（默认不含 task），target 二选一 */
  const ci = config.sanitize({ mcp: { import: { scopes: ['meta', 'task', 'bogus'], target: 'workbench' } } });
  assert.deepEqual(ci.mcp.import, { scopes: ['meta', 'task'], target: 'workbench' });
  assert.equal(config.sanitize({ mcp: { import: { scopes: [] } } }).mcp, undefined, '空 scopes 不落盘');
  /* MCP 服务段：enabled 三态白名单；bind 形状校验；port 夹到 1024-65535 */
  const cs = config.sanitize({ mcp: { service: { enabled: 'auto', bind: '0.0.0.0; rm', port: 80, junk: 1 } } });
  assert.deepEqual(cs.mcp.service, { enabled: 'auto', port: 1024 }, 'bind 非法值丢弃；port 夹到下限');
  assert.equal(config.sanitize({ mcp: { service: { enabled: 'bogus' } } }).mcp, undefined);
  /* 探针 k 不得占用三类检测键，否则自定义探针会覆盖内置结果 */
  for (const k of ['a1', 'aliyun', 'ossutil', 'dws', 'qodercli', 'bl', 'dashscope', 'kunpeng', 'crd']) {
    assert.ok(config.PROBE_BUILTIN.includes(k), 'PROBE_BUILTIN 缺 ' + k);
    assert.deepEqual(config.sanitize({ probes: [{ k, url: 'https://x.example/' }] }).probes, []);
  }
});
