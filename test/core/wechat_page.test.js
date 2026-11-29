'use strict';
/* 微信办公：页面装配契约 + 个人数据护栏 + 解密器自测
 * 装配：导航/插件/能力/桥路由/刷新组五处登记缺一不可；ACTIONS 两处尾部正则不得被破坏。
 * 护栏：data/wechat.* 与 tools/wechat_groups.json 必须 gitignore；example 形状与空态单一来源一致；
 *       userspace 三张清单（SNAPSHOT/CONFIG/EXTRA）必须登记，切换登录用户时不串数据。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..', '..');
const read = p => fs.readFileSync(path.join(root, p), 'utf8');

test('页面装配：导航 / 插件 / 能力 / 桥路由 / 刷新组 全部登记', () => {
  const core = read('assets/components/core.js');
  assert.match(core, /id: 'wechat', file: 'wechat\.html'/, 'core.js PAGES 缺 wechat 行');
  const plugins = read('assets/models/plugins-model.js');
  assert.match(plugins, /id: 'wechat'/, 'plugins-model 缺 wechat 行（与 PAGES 1:1 有测试约束）');
  const model = read('assets/models/datasource-model.js');
  assert.match(model, /id: 'wechat', t: '微信办公（本机解密）'/, 'datasource-model 缺 wechat 能力');
  assert.match(model, /requires: \['file:data\/wechat\.json#groups'\], pages: \['wechat'\]/, 'wechat 能力未用快照内容判定显隐');
  assert.match(model, /\{ id: 'wechat', d: '本机微信加密库/, 'datasource-model 缺 wechat 刷新组');

  const bridge = read('scripts/bridge.js');
  assert.match(bridge, /case 'GET \/wechat':/, '桥缺 GET /wechat');
  assert.match(bridge, /case 'PUT \/wechat':/, '桥缺 PUT /wechat');
  assert.match(bridge, /'mcp-service', 'wechat', 'guide'/, 'ACTIONS 未收录 wechat（须插在 guide 前，保两处尾部断言）');
  assert.match(bridge, /'live', 'freshness', 'stale', 'events', 'worklog-live', 'pick-dir'\]/, 'ACTIONS 收尾顺序被破坏（live_frontend 断言）');
  assert.match(bridge, /'ontology', 'jobs', 'live'/, 'ACTIONS 中 jobs 须插在 live 前（保 guide/ontology 相邻与尾部断言）');
  assert.match(bridge, /const wxSync = require\('\.\/lib\/live\/wechat'\)\.create/, '桥未挂微信 LIVE worker');
  assert.match(bridge, /wechat: wxSync\.state\(\)/, '/freshness 或 hello 未带微信同步状态');

  const refresh = read('scripts/refresh.js');
  assert.match(refresh, /wechat: refreshWechat/, 'refresh RUNNERS 缺 wechat');
  assert.match(refresh, /g === 'wechat'\)\) await runGroup\(g\);/, 'refresh 编排未把 wechat 排在并行段之前（ontology 消费其 graph_data.json）');

  const html = read('pages/wechat.html');
  assert.match(html, /\.\.\/data\/wechat\.js/, 'wechat.html 未引入快照');
  assert.match(html, /__SA_WECHAT_ERR__/, 'wechat.html 缺加载失败兜底标记');
  assert.match(html, /data-page="wechat"/, 'wechat.html body 缺 data-page');
  for (const id of ['ledger', 'mine', 'todos', 'graph']) {
    assert.match(html, new RegExp('data-tab="' + id + '"'), 'wechat.html 缺视图 ' + id);
  }
  /* 接入与密钥（本机定位 + 六步向导 + QoderWake 引导）与分身接管的挂载点 */
  assert.match(html, /data-tab="setup"/, 'wechat.html 缺「接入与密钥」页签');
  assert.match(html, /data-panel="setup"/, 'wechat.html 缺 setup 面板');
  for (const id of ['wxSetupLocate', 'wxSetupWizard', 'wxSetupWake']) {
    assert.match(html, new RegExp('id="' + id + '"'), 'wechat.html 缺 ' + id);
  }
  assert.match(html, /id="wxTakeover"/, 'wechat.html 缺接管卡片挂载点');
  assert.match(html, /id="tip-wx-runs"/, 'wechat.html 缺回复明细口径说明');
  assert.doesNotMatch(html, /id="wxWakerRuns"/, '执行记录已迁到会话行下方，页底不应再有 wxWakerRuns 挂载点');
  assert.match(bridge, /const wechatSvc = require\('\.\/lib\/wechat'\)\.create/, '桥未挂微信接入服务（locate/wizard/sender）');
  assert.match(bridge, /const wakerAutoSvc = require\('\.\/lib\/waker\/auto'\)\.create/, '桥未挂 Waker 接管 worker');
  assert.match(bridge, /\/wechat\/locate/, '桥缺 /wechat/locate 登记');
  const page = read('assets/pages/wechat.js');
  assert.match(page, /data-wk-runs=/, '页面缺会话行下方的「执行记录」入口');
  assert.match(page, /function wakerPollRuns\(/, '页面缺执行记录轮询（收到消息要马上看到状态）');
  assert.match(page, /received: \['blue', '已收到'\]/, '页面缺「已收到」状态：消息一到就该显示，不等模型返回');
  assert.match(page, /wechat-sync/, '页面未订阅 wechat-sync 实时事件');
  assert.match(page, /tools\/wxkey\/wxmac\.js/, '空态未给取密钥修复指引');
  for (const route of ['/wechat/keys/job', '/waker/send', '/waker/bindings/auto', '/waker/runs/send', '/waker/runs/resend', '/waker/runs/block']) {
    assert.ok(page.indexOf(route) >= 0, '页面缺 ' + route + ' 调用');
  }
  /* 客户触发构建：圈选门禁在桥侧校验，页面只提交 id+窗口；构建后重载生效图（本体管理同源） */
  assert.match(html, /id="wxBuild"/, 'wechat.html 缺按客户构建挂载点');
  assert.match(html, /id="tip-wx-build"/, 'wechat.html 缺构建口径说明');
  assert.match(page, /action: 'build'/, '页面缺 action=build');
  assert.match(page, /action: 'unbuild'/, '页面缺 action=unbuild');
  assert.match(page, /GM\.wxRadialView\(eff, \{[^}]*build: build/, '图谱未把构建范围传给 wxRadialView');
  assert.match(page, /ontology_effective\.js\?t=/, '构建后未重载本体生效图');
  assert.match(bridge, /action === 'build'/, '桥缺 PUT /wechat action=build');
  assert.match(bridge, /action === 'unbuild'/, '桥缺 PUT /wechat action=unbuild');
});

test('护栏：gitignore 覆盖、example 形状与空态一致、userspace 三张清单登记', () => {
  const ignore = read('.gitignore');
  /* data/ 白名单模式：wechat 三产物与 tmp 通配由 /data/* 覆盖；tools 配置由 /tools/*.json 覆盖 */
  assert.match(ignore, /^\/data\/\*$/m, '.gitignore 缺 data/ 白名单');
  assert.match(ignore, /^!\/data\/\*\.example$/m, '.gitignore 缺模板放行');
  assert.match(ignore, /^\/tools\/\*\.json$/m, '.gitignore 缺 tools 配置忽略');
  const build = require('../../tools/wxkey/build.js');
  const ex = JSON.parse(read('data/wechat.json.example'));
  const shape = o => Object.keys(o).sort().join(',');
  const em = build.emptySnapshot();
  for (const k of ['me', 'source', 'stats']) assert.equal(shape(ex[k]), shape(em[k]), 'example.' + k + ' 形状漂移');
  assert.equal(Object.keys(ex).filter(k => k !== '_comment').sort().join(','), shape(em), 'example 顶层形状漂移');

  const userspace = read('scripts/lib/userspace.js');
  assert.match(userspace, /'data', 'wechat\.js'/, 'userspace SNAPSHOT_FILES 缺 wechat.js');
  assert.match(userspace, /'data', 'wechat\.json'/, 'userspace SNAPSHOT_FILES 缺 wechat.json');
  assert.match(userspace, /'tools', 'wechat_groups\.json'/, 'userspace CONFIG_TEMPLATES 缺 wechat_groups.json');
  assert.match(userspace, /'data', 'wechat\.state\.json'/, 'userspace EXTRA_FILES 缺 wechat.state.json');
});

test('解密器自测：SQLCipher4 页格式往返 + 候选形状还原', () => {
  const sc4 = require('../../tools/wxkey/sqlcipher4.js');
  assert.equal(sc4.selftest(), 0, 'sqlcipher4 自测失败（页格式/密钥校验/候选还原）');
});

test('LIVE worker：未就绪不空转、单飞与退避、状态只出计数', async () => {
  const live = require('../../scripts/lib/live/wechat.js');
  let now = 1000;
  const timers = [];
  const emitted = [];
  let busy = null;
  const w = live.create({
    root: path.join(__dirname, '..', '..'),
    now: () => now,
    watch: false,
    setTimeoutFn: (fn, ms) => { const t = { fn, ms, at: now + ms }; timers.push(t); return t; },
    clearTimeoutFn: t => { if (t) t.dead = true; },
    busyFn: () => busy,
    bus: { emit: (name, meta) => emitted.push([name, meta]) },
    runner: async () => ({ ok: true, status: 'ok', changed: 2, decrypted: 2, messages: 9, groups: 3, todos: 1, atMe30: 2 })
  });
  assert.equal(w.start(), true);
  const first = timers[timers.length - 1];
  assert.equal(first.ms, live.DEF.startDelayMs, '首拍应为 startDelayMs');
  await first.fn();   /* tick 是异步的：runner 完成前状态不落 */
  let st = w.state();
  assert.equal(st.status, 'ok');
  assert.equal(st.runs, 1);
  assert.equal(st.skippedBusy, 0);
  assert.equal(emitted.length, 1, '成功一轮应推一次 wechat-sync');
  assert.equal(emitted[0][0], 'wechat-sync');
  assert.deepEqual(Object.keys(emitted[0][1]).sort(), ['at', 'atMe30', 'changed', 'decrypted', 'messages', 'todos'], '事件只带计数与时间，不带群名/正文');

  /* BUSY 期间让路：不跑 runner、不推事件，只计数并按常规节奏重排 */
  busy = 'refresh';
  const second = timers[timers.length - 1];
  assert.equal(second.ms, live.DEF.intervalMs, '成功后应按 intervalMs 重排');
  await second.fn();
  st = w.state();
  assert.equal(st.runs, 1, 'BUSY 期间不应多跑一轮');
  assert.equal(st.skippedBusy, 1, 'BUSY 让路应计数');
  assert.equal(emitted.length, 1, 'BUSY 让路不应推事件');
  w.stop();
  assert.equal(w.state().nextAt, null, 'stop 后不应再排下一轮');
});

test('LIVE worker：库文件一变就补一轮（fs.watch 防抖触发，轮询只是兜底）', async () => {
  const live = require('../../scripts/lib/live/wechat.js');
  const timers = [];
  const watched = [];
  const closed = [];
  let runs = 0;
  const w = live.create({
    root: path.join(__dirname, '..', '..'),
    now: () => 10000,
    watchDirs: ['/tmp/ow-wx-db_storage'],
    watch: (dir, opts, cb) => { watched.push({ dir: dir, opts: opts, cb: cb }); return { close: () => closed.push(dir) }; },
    setTimeoutFn: (fn, ms) => { const t = { fn, ms, dead: false }; timers.push(t); return t; },
    clearTimeoutFn: t => { if (t) t.dead = true; },
    runner: async () => { runs += 1; return { ok: true, status: 'ok', changed: 1, decrypted: 1, messages: 1 }; }
  });
  assert.equal(w.start(), true);
  assert.equal(watched.length, 1, '启动时就开始盯 db_storage');
  assert.equal(watched[0].dir, '/tmp/ow-wx-db_storage');
  assert.equal(watched[0].opts.recursive, true, '账号库目录要递归盯（消息库在子目录）');
  assert.equal(w.state().watch.on, true);

  watched[0].cb({ eventType: 'change', filename: 'message/message_0.db-wal' });
  const deb = timers[timers.length - 1];
  assert.equal(deb.ms, live.DEF.watchDebounceMs, '变化先防抖，避免写入风暴');
  await deb.fn();
  await new Promise(r => setImmediate(r));
  assert.equal(runs, 1, 'watch 触发应立刻补一轮，不等 intervalMs');
  assert.equal(w.state().watch.events, 1);

  w.stop();
  assert.deepEqual(closed, ['/tmp/ow-wx-db_storage'], 'stop 后关掉 watcher');
});
