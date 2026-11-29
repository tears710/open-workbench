'use strict';
/* 桥端到端：会话产物只读预览（token → 真身，Range / HEAD / 416 / 跨站 / sandbox / 下载 / 热读） */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const BODY = Buffer.alloc(8192);
for (let i = 0; i < BODY.length; i++) BODY[i] = (i * 7) % 256;
const HTML = '<!doctype html><title>产物页</title><script>parent.document.title="pwn"</script><p>hi</p>';

function ws(root, rel, data) {
  const p = path.join(root, rel);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, data);
  return p;
}
function token(n) { return String(n).padStart(12, '0'); }

test('真桥 /artifact/<token>：200/Range/HEAD/416/404、跨站口径、sandbox、下载与索引热读', async t => {
  const sroot = fs.mkdtempSync(path.join(os.tmpdir(), 'art-bridge-root-'));
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'art-bridge-home-'));
  const files = fs.mkdtempSync(path.join(os.tmpdir(), 'art-bridge-files-'));
  t.after(() => {
    [sroot, home, files].forEach(d => fs.rmSync(d, { recursive: true, force: true }));
  });

  const mdPath = ws(files, '调研笔记.md', BODY);
  const htmlPath = ws(files, 'deck.html', HTML);
  const jsPath = ws(files, 'tool.js', 'console.log(1);');
  const gonePath = ws(files, 'gone.md', '# 待删除');

  const idx = { version: 1, items: {} };
  idx.items[token(1)] = { path: mdPath, name: '调研笔记.md', size: BODY.length };
  idx.items[token(2)] = { path: htmlPath, name: 'deck.html', size: HTML.length };
  idx.items[token(3)] = { path: jsPath, name: 'tool.js', size: 16 };
  idx.items[token(4)] = { path: gonePath, name: 'gone.md', size: 10 };
  ws(sroot, 'data/artifacts.index.json', JSON.stringify(idx));

  /* 千问办公素材：独立索引（qwc_fetch 整份重写，不能和会话产物索引互相覆盖） */
  const mp4Path = ws(files, '操作视频.mp4', BODY);
  const pngPath = ws(files, '案例卡.png', BODY);
  ws(sroot, 'data/qwc.index.json', JSON.stringify({
    version: 1,
    items: {
      [token(5)]: { path: mp4Path, name: '操作视频.mp4', size: BODY.length },
      [token(6)]: { path: pngPath, name: '案例卡.png', size: BODY.length }
    }
  }));

  const PORT = 20100 + Math.floor(Math.random() * 150);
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

  /* 全量 + 只读 CORS（file:// 页面 fetch 正文要用） */
  const full = await g('/artifact/' + token(1));
  assert.equal(full.status, 200);
  assert.equal(full.headers.get('content-type'), 'text/markdown; charset=utf-8');
  assert.equal(full.headers.get('accept-ranges'), 'bytes');
  assert.equal(full.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(full.headers.get('access-control-allow-origin'), '*');
  assert.equal(+full.headers.get('content-length'), BODY.length);
  assert.deepEqual(Buffer.from(await full.arrayBuffer()), BODY);

  /* 区间 / 后缀 / HEAD / 越界 */
  const mid = await g('/artifact/' + token(1), { Range: 'bytes=100-199' });
  assert.equal(mid.status, 206);
  assert.equal(mid.headers.get('content-range'), 'bytes 100-199/' + BODY.length);
  assert.equal(+(await mid.arrayBuffer()).byteLength, 100);
  const suffix = await g('/artifact/' + token(1), { Range: 'bytes=-64' });
  assert.equal(suffix.status, 206);
  assert.deepEqual(Buffer.from(await suffix.arrayBuffer()), BODY.slice(-64));
  const head = await g('/artifact/' + token(1), {}, 'HEAD');
  assert.equal(head.status, 200);
  assert.equal(+head.headers.get('content-length'), BODY.length);
  assert.equal((await head.arrayBuffer()).byteLength, 0);
  const bad = await g('/artifact/' + token(1), { Range: 'bytes=99999-' });
  assert.equal(bad.status, 416);
  assert.equal(bad.headers.get('content-range'), 'bytes */' + BODY.length);

  /* HTML 必须带 CSP sandbox（沙箱页拿不到桥 API） */
  const html = await g('/artifact/' + token(2));
  assert.equal(html.status, 200);
  assert.match(html.headers.get('content-security-policy') || '', /sandbox/);
  assert.match(await html.text(), /产物页/);

  /* 不在扩展名白名单 / 未知 token / 畸形 token / 文件已删除 / 索引外路径 */
  assert.equal((await g('/artifact/' + token(3))).status, 404);
  assert.equal((await g('/artifact/' + token(9))).status, 404);
  assert.equal((await g('/artifact/deadbeefcafe')).status, 404);
  assert.equal((await g('/artifact/%2e%2e%2f..%2fetc%2fpasswd')).status, 404);
  fs.rmSync(gonePath);
  assert.equal((await g('/artifact/' + token(4))).status, 404);

  /* 下载：Content-Disposition 附件，文件名按 UTF-8 编码 */
  const dl = await g('/artifact/' + token(1) + '?dl=1');
  assert.equal(dl.status, 200);
  assert.match(dl.headers.get('content-disposition') || '', /^attachment; filename\*=UTF-8''.+/);
  assert.match(decodeURIComponent(dl.headers.get('content-disposition')), /调研笔记\.md/);

  /* 跨站：带外站 Origin 的拒绝；file:// 形态（cross-site 且不带 Origin）放行 */
  const evil = await g('/artifact/' + token(1), { Origin: 'https://evil.example.com', 'Sec-Fetch-Site': 'cross-site' });
  assert.equal(evil.status, 403);
  const fromFile = await g('/artifact/' + token(1), { 'Sec-Fetch-Site': 'cross-site', 'Sec-Fetch-Dest': 'iframe' });
  assert.equal(fromFile.status, 200, 'file:// 页面的 iframe 请求不带 Origin，必须可预览');

  /* 千问办公素材：mp4 走同一通道（<video> 可 Range 拖进度），png 直接 <img>，两份索引互不影响 */
  const mp4 = await g('/artifact/' + token(5));
  assert.equal(mp4.status, 200);
  assert.equal(mp4.headers.get('content-type'), 'video/mp4');
  assert.equal(+mp4.headers.get('content-length'), BODY.length);
  const mp4mid = await g('/artifact/' + token(5), { Range: 'bytes=0-1023' });
  assert.equal(mp4mid.status, 206);
  assert.equal(mp4mid.headers.get('content-range'), 'bytes 0-1023/' + BODY.length);
  const png = await g('/artifact/' + token(6));
  assert.equal(png.status, 200);
  assert.equal(png.headers.get('content-type'), 'image/png');

  /* 索引热读：刷新后同一 token 立即 404（不重启桥）；两份索引各自独立 */
  ws(sroot, 'data/artifacts.index.json', JSON.stringify({ version: 1, items: {} }));
  assert.equal((await g('/artifact/' + token(1))).status, 404);
  assert.equal((await g('/artifact/' + token(5))).status, 200, '清空会话产物索引不影响千问办公素材');
  ws(sroot, 'data/qwc.index.json', JSON.stringify({ version: 1, items: {} }));
  assert.equal((await g('/artifact/' + token(5))).status, 404);
});
