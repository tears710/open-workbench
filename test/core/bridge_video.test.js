'use strict';
/* 桥端到端：视频案例流式播放（token → 真身，Range / HEAD / 416 / 跨站口径 / 配置热读） */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const VM = require('../../scripts/lib/videomount.js');

const BODY = Buffer.alloc(4096);
for (let i = 0; i < BODY.length; i++) BODY[i] = i % 251;

function ws(root, rel, data) {
  const p = path.join(root, rel);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, data);
  return p;
}

test('真桥 /media/video：200 全量、206 区间/后缀、HEAD、416、404、跨站口径与配置热读', async t => {
  const sroot = fs.mkdtempSync(path.join(os.tmpdir(), 'vid-bridge-root-'));
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'vid-bridge-home-'));
  const vroot = fs.mkdtempSync(path.join(os.tmpdir(), 'vid-bridge-media-'));
  const vroot2 = fs.mkdtempSync(path.join(os.tmpdir(), 'vid-bridge-salon-'));
  t.after(() => {
    [sroot, home, vroot, vroot2].forEach(d => fs.rmSync(d, { recursive: true, force: true }));
  });
  ws(vroot, '案例集甲/演示 视频.mp4', BODY);
  ws(sroot, 'tools/cases.json', JSON.stringify({ videos: { dirs: [vroot] } }));
  const sc = VM.scan(sroot);
  assert.equal(sc.status, 'ok');
  assert.equal(sc.items.length, 1);
  const token = sc.items[0].token;
  assert.equal(sc.items[0].title, '演示 视频');

  /* 第二处挂载：AI×工业软件的沙龙视频独立配置 */
  const SALON = Buffer.from('salon-video-body');
  ws(vroot2, 'case1-reverse.mp4', SALON);
  const indCfg = { videos: { dirs: [vroot2] } };
  ws(sroot, 'tools/industry.json', JSON.stringify(indCfg));
  const sc2 = VM.scan(sroot, indCfg.videos);
  assert.equal(sc2.items.length, 1);
  const stoken = sc2.items[0].token;
  assert.notEqual(stoken, token);

  const PORT = 19900 + Math.floor(Math.random() * 150);
  const BASE = 'http://127.0.0.1:' + PORT;
  const child = spawn(process.execPath, [path.join(__dirname, '..', '..', 'scripts', 'bridge.js')], {
    env: Object.assign({}, process.env, {
      OW_HOME: home, OW_ROOT: sroot, OW_BRIDGE_PORT: String(PORT),
      OW_EVENTS_HOST: 'off', OW_STALE: 'off', OW_LOGAUDIT: 'off'
    }),
    stdio: 'ignore'
  });
  t.after(() => { try { child.kill(); } catch (e) { /* 已退出 */ } });
  let up = false;
  for (let i = 0; i < 80 && !up; i++) {
    try { const r = await fetch(BASE + '/health'); up = r.ok; } catch (e) { await new Promise(r => setTimeout(r, 100)); }
  }
  assert.ok(up, '桥应启动');

  const g = (p, headers, method) => fetch(BASE + p, { method: method || 'GET', headers: headers || {} });

  /* 全量 */
  const full = await g('/media/video/' + token);
  assert.equal(full.status, 200);
  assert.equal(full.headers.get('content-type'), 'video/mp4');
  assert.equal(full.headers.get('accept-ranges'), 'bytes');
  assert.equal(full.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(+full.headers.get('content-length'), BODY.length);
  const fullBuf = Buffer.from(await full.arrayBuffer());
  assert.deepEqual(fullBuf, BODY);

  /* 闭区间 / 开区间 / 后缀 */
  const mid = await g('/media/video/' + token, { Range: 'bytes=100-199' });
  assert.equal(mid.status, 206);
  assert.equal(mid.headers.get('content-range'), 'bytes 100-199/' + BODY.length);
  assert.equal(+(await mid.arrayBuffer()).byteLength, 100);
  const open = await g('/media/video/' + token, { Range: 'bytes=4000-' });
  assert.equal(open.status, 206);
  assert.equal(open.headers.get('content-range'), 'bytes 4000-4095/' + BODY.length);
  const suffix = await g('/media/video/' + token, { Range: 'bytes=-64' });
  assert.equal(suffix.status, 206);
  assert.equal(suffix.headers.get('content-range'), 'bytes 4032-4095/' + BODY.length);
  assert.deepEqual(Buffer.from(await suffix.arrayBuffer()), BODY.slice(4032));

  /* HEAD 不给 body，但长度/类型与 GET 一致 */
  const head = await g('/media/video/' + token, {}, 'HEAD');
  assert.equal(head.status, 200);
  assert.equal(+head.headers.get('content-length'), BODY.length);
  assert.equal((await head.arrayBuffer()).byteLength, 0);

  /* 越界 Range 416，带总长 */
  const bad = await g('/media/video/' + token, { Range: 'bytes=4096-' });
  assert.equal(bad.status, 416);
  assert.equal(bad.headers.get('content-range'), 'bytes */' + BODY.length);

  /* 未知 token / 编码路径穿越：404，不泄露任何目录信息 */
  assert.equal((await g('/media/video/deadbeefcafe')).status, 404);
  assert.equal((await g('/media/video/%2e%2e%2f..%2fetc%2fpasswd')).status, 404);

  /* 跨站：带外站 Origin 的拒绝；file:// 形态（cross-site 且不带 Origin）放行 */
  const evil = await g('/media/video/' + token, { Origin: 'https://evil.example.com', 'Sec-Fetch-Site': 'cross-site' });
  assert.equal(evil.status, 403);
  const fromFile = await g('/media/video/' + token, { 'Sec-Fetch-Site': 'cross-site', 'Sec-Fetch-Dest': 'video' });
  assert.equal(fromFile.status, 200, 'file:// 页面的媒体请求不带 Origin，必须可播');

  /* 沙龙挂载：cases 未命中时按 industry.json 反查，正文来自第二处挂载 */
  const salon = await g('/media/video/' + stoken);
  assert.equal(salon.status, 200);
  assert.deepEqual(Buffer.from(await salon.arrayBuffer()), SALON);

  /* 配置热读：两处配置各自清空后 token 立即 404（不重启） */
  ws(sroot, 'tools/cases.json', JSON.stringify({ videos: { dirs: [] } }));
  const gone = await g('/media/video/' + token);
  assert.equal(gone.status, 404);
  assert.match((await gone.json()).note || '', /视频不存在|未配置/);
  const salonGone = await g('/media/video/' + stoken);
  assert.equal(salonGone.status, 200, 'cases 清空不影响 industry 挂载');
  ws(sroot, 'tools/industry.json', JSON.stringify({ videos: { dirs: [] } }));
  assert.equal((await g('/media/video/' + stoken)).status, 404);
});
