'use strict';

/* 视频封面管线（scripts/lib/videomount.js makeCovers / stampCovers + 桥 /media/cover）：
 * 刷新期 ffmpeg 抽一帧存 data/video-covers/<token>.jpg，快照带 cover 字段，卡面当海报帧。
 * 单测用假 ffmpeg（shell 脚本）跑通「抽帧 / 缓存 / 失败回落」，不依赖本机真 ffmpeg；
 * 桥路由用真桥临时根验证白名单与 404 口径。 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('os');
const path = require('node:path');
const { spawn } = require('node:child_process');

const VM = require('../../scripts/lib/videomount.js');

function tmpRoot() { return fs.mkdtempSync(path.join(os.tmpdir(), 'sa-cov-')); }
function ws(root, rel, data) {
  const p = path.join(root, rel);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, data);
  return p;
}

test('makeCovers：假 ffmpeg 抽帧、按源 mtime 缓存、失败不留半成品', () => {
  const root = tmpRoot();
  const fake = ws(root, 'fake-ffmpeg.sh', '#!/bin/sh\nfor a in "$@"; do last=$a; done\nprintf \'JPEGDATA\' > "$last"\n');
  fs.chmodSync(fake, 0o755);
  const src = ws(root, 'mnt/a/one.mp4', Buffer.alloc(2048, 7));
  const items = [{ token: 'a'.repeat(12), abs: src, dur: 8 }];

  const first = VM.makeCovers(root, items, { bin: fake });
  assert.deepEqual(first, { made: 1, skipped: 0, failed: 0 }, '首轮抽一帧');
  const out = VM.coverFile(root, items[0].token);
  assert.equal(fs.readFileSync(out, 'utf8'), 'JPEGDATA', '封面落在 data/video-covers/<token>.jpg');

  const second = VM.makeCovers(root, items, { bin: fake });
  assert.equal(second.skipped, 1, '源未变不重抽');
  assert.equal(second.made, 0);

  /* 源文件更新（mtime 推后）→ 重抽 */
  const fut = new Date(Date.now() + 60000);
  fs.utimesSync(src, fut, fut);
  const third = VM.makeCovers(root, items, { bin: fake });
  assert.equal(third.made, 1, '源更新后重抽');

  /* ffmpeg 缺失：失败计数、不留半成品、stamp 不出 cover */
  const root2 = tmpRoot();
  const src2 = ws(root2, 'mnt/b/two.mp4', Buffer.alloc(1024, 3));
  const items2 = [{ token: 'b'.repeat(12), abs: src2 }];
  const bad = VM.makeCovers(root2, items2, { bin: path.join(root2, 'no-ffmpeg') });
  assert.equal(bad.failed, 1, '抽帧失败要计数（进刷新 note）');
  assert.equal(fs.existsSync(VM.coverFile(root2, items2[0].token)), false, '失败不留半成品');
  VM.stampCovers(root2, items2);
  assert.equal(items2[0].cover, undefined, '无封面不出 cover 字段（页面回落渐变底）');

  VM.stampCovers(root, items);
  assert.equal(items[0].cover, '/media/cover/' + items[0].token + '.jpg', 'stamp 出桥内相对 URL');
});

test('桥 /media/cover：token 白名单 + 固定后缀，缺失 404', async t => {
  const sroot = tmpRoot();
  const home = tmpRoot();
  t.after(() => [sroot, home].forEach(d => fs.rmSync(d, { recursive: true, force: true })));
  ws(sroot, 'pages/index.html', '<html>home</html>');
  ws(sroot, 'assets/components/core.js', 'window.SA={};');
  ws(sroot, 'data/okr.js', 'window.__OKR__={};');
  ws(sroot, 'data/video-covers/' + 'c'.repeat(12) + '.jpg', 'JPEGDATA');
  const port = 19600 + Math.floor(Math.random() * 150);
  const base = 'http://127.0.0.1:' + port;
  const bridge = spawn(process.execPath, [path.join(__dirname, '..', '..', 'scripts', 'bridge.js')], {
    env: Object.assign({}, process.env, {
      OW_HOME: home, OW_ROOT: sroot, OW_BRIDGE_PORT: String(port),
      OW_EVENTS_HOST: 'off', OW_STALE: 'off', OW_LOGAUDIT: 'off'
    }),
    stdio: 'ignore'
  });
  t.after(() => { try { bridge.kill(); } catch (e) { /* 已退出 */ } });
  let up = false;
  for (let i = 0; i < 80 && !up; i++) {
    try { const r = await fetch(base + '/health'); up = r.ok; } catch (e) { await new Promise(r => setTimeout(r, 100)); }
  }
  assert.ok(up, '临时桥应起来');
  const get = async p => {
    const r = await fetch(base + p);
    return { code: r.status, type: r.headers.get('content-type'), body: r.status < 400 ? await r.text() : '' };
  };
  const ok = await get('/media/cover/' + 'c'.repeat(12) + '.jpg');
  assert.equal(ok.code, 200, '合法 token 出图');
  assert.match(ok.type || '', /image\/jpeg/);
  assert.equal(ok.body, 'JPEGDATA');
  assert.equal((await get('/media/cover/' + 'c'.repeat(12) + '.png')).code, 404, '后缀不在口径内');
  assert.equal((await get('/media/cover/zzzzzzzzzzzz.jpg')).code, 404, '非 hex token 拒');
  assert.equal((await get('/media/cover/' + 'c'.repeat(11) + '.jpg../')).code, 404, '拼不出目录穿越');
  assert.equal((await get('/media/cover/' + 'd'.repeat(12) + '.jpg')).code, 404, '未抽帧的 token 404');
});

test('快照与卡面：cover 进公开视图，卡面渲染海报帧且演示模式不渲染', () => {
  const fetchSrc = fs.readFileSync(path.join(__dirname, '..', '..', 'tools', 'fetch', 'cases_fetch.js'), 'utf8');
  assert.match(fetchSrc, /VM\.makeCovers\(ROOT, raws\);/, '案例库刷新期抽帧');
  assert.match(fetchSrc, /it\.cover \? \{ cover: it\.cover \} : null/, '封面进快照公开视图（无封面不带键）');
  assert.match(fetchSrc, /notes\.push\(cov\.failed \+ ' 个视频封面抽帧失败/, '抽帧失败进刷新 note，不静默');
  const indSrc = fs.readFileSync(path.join(__dirname, '..', '..', 'tools', 'fetch', 'industry_fetch.js'), 'utf8');
  assert.match(indSrc, /VM\.makeCovers\(ROOT, vSnap\.items\)/, '工业软件刷新期抽帧');
  assert.match(indSrc, /cover: item && item\.cover \? item\.cover : ''/, '沙龙视频带封面');
  const casesJs = fs.readFileSync(path.join(__dirname, '..', '..', 'assets', 'pages', 'cases.js'), 'utf8');
  assert.match(casesJs, /<img class="vid-poster" src="/, '案例库视频卡面渲染海报帧');
  const indView = fs.readFileSync(path.join(__dirname, '..', '..', 'assets', 'components', 'industry-view.js'), 'utf8');
  assert.match(indView, /<img class="vid-poster" src="/, '沙龙卡面渲染海报帧');
  const css = fs.readFileSync(path.join(__dirname, '..', '..', 'assets', 'css', 'app.css'), 'utf8');
  assert.match(css, /html\.demo \.vid-poster\{display:none!important\}/, '演示模式不渲染封面（客户现场画面）');
  assert.match(css, /\.vid-facade:has\(\.vid-poster\)::before\{opacity:\.14\}/, '有封面时纹理退成轻纱');
});
