'use strict';
/* 本地视频挂载：扫描口径 / token 反查护栏 / Range 解析 / ISO-BMFF 时长（不依赖 ffmpeg） */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const VM = require('../../scripts/lib/videomount.js');

/* ---------- 最小 mp4 构造：ftyp + [moov(mvhd)] + mdat ---------- */
function box(type, payload) {
  const b = Buffer.alloc(8 + payload.length);
  b.writeUInt32BE(8 + payload.length, 0);
  b.write(type, 4, 4, 'latin1');
  payload.copy(b, 8);
  return b;
}
function bigBox(type, payload) {
  const b = Buffer.alloc(16 + payload.length);
  b.writeUInt32BE(1, 0);
  b.write(type, 4, 4, 'latin1');
  b.writeBigUInt64BE(BigInt(16 + payload.length), 8);
  payload.copy(b, 16);
  return b;
}
function mvhd(version, timescale, duration) {
  const p = Buffer.alloc(version === 1 ? 112 : 100);
  p[0] = version;
  if (version === 1) {
    p.writeUInt32BE(timescale, 20);
    p.writeBigUInt64BE(BigInt(duration), 24);
  } else {
    p.writeUInt32BE(timescale, 12);
    p.writeUInt32BE(duration, 16);
  }
  return box('mvhd', p);
}
function makeMp4(sec, opt) {
  opt = opt || {};
  const version = opt.version || 0, timescale = opt.timescale || 1000;
  const ftyp = box('ftyp', Buffer.from('isomisom', 'latin1'));
  const moov = box('moov', Buffer.concat([(opt.junk ? Buffer.from('xxmvhdzz', 'latin1') : Buffer.alloc(0)), mvhd(version, timescale, sec * timescale)]));
  const mdat = opt.bigMdat ? bigBox('mdat', Buffer.alloc(64, 7)) : box('mdat', Buffer.alloc(64, 7));
  if (opt.zeroSizeMoov) { moov.writeUInt32BE(0, 0); return Buffer.concat([ftyp, moov]); }
  return opt.trailing ? Buffer.concat([ftyp, mdat, moov]) : Buffer.concat([ftyp, moov, mdat]);
}

function tmpMount(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vidmount-'));
  const w = (rel, buf) => {
    const p = path.join(root, rel);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, buf || makeMp4(5));
    return p;
  };
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return { root, w };
}

/* ---------- 扫描 ---------- */
test('scan：一级目录=案例集、根级散文件=未分组、隐藏/非视频/内置排除/配置排除全跳过', t => {
  const { root, w } = tmpMount(t);
  w('cases_a/video_1.mp4', makeMp4(10));
  w('cases_b/sub/video2.MOV', makeMp4(20));           /* 大写扩展名归一 */
  w('cases_b/_draft/skip.mp4');                        /* 配置排除 _* */
  w('assets/template.mp4');                            /* 内置排除 */
  w('.hidden/secret.mp4');                             /* 隐藏段 */
  w('loose.webm', Buffer.from('webm'));
  w('notes.txt', Buffer.from('x'));                    /* 非视频 */
  w('empty.mp4', Buffer.alloc(0));                     /* 零字节跳过 */
  const sc = VM.scan('', { dirs: [root], exclude: ['_*'] });
  assert.equal(sc.status, 'ok');
  assert.equal(sc.items.length, 3);
  const by = Object.fromEntries(sc.items.map(i => [i.file, i]));
  assert.equal(by['cases_a/video_1.mp4'].group, 'cases_a');
  assert.equal(by['cases_a/video_1.mp4'].title, 'video 1');
  assert.equal(by['cases_b/sub/video2.MOV'].group, 'cases_b');
  assert.equal(by['cases_b/sub/video2.MOV'].ext, '.mov');
  assert.equal(by['loose.webm'].group, '未分组');
  assert.equal(by['loose.webm'].dur, undefined, 'scan 不读时长，由 fetch 侧补');
  assert.deepEqual(Object.fromEntries(sc.groups.map(g => [g.name, g.count])), { cases_a: 1, cases_b: 1, 未分组: 1 });
  /* token：12 位 hex、确定性、同目录不同文件不撞 */
  sc.items.forEach(i => assert.match(i.token, /^[0-9a-f]{12}$/));
  assert.equal(VM.tokenOf(by['cases_a/video_1.mp4'].mount, 'cases_a/video_1.mp4'), by['cases_a/video_1.mp4'].token);
  assert.notEqual(by['cases_a/video_1.mp4'].token, by['loose.webm'].token);
  /* 内部字段只在扫描结果里，快照侧会剥 */
  assert.ok(by['loose.webm'].abs && by['loose.webm'].dirReal && by['loose.webm'].mount);
});

test('scan：未配置 / 目录不可读 / 部分缺失的降级口径', t => {
  const { root } = tmpMount(t);
  assert.equal(VM.scan(root, null).status, 'unconfigured', '无 videos 段即未配置');
  assert.equal(VM.scan(root, { dirs: [] }).status, 'unconfigured');
  const none = VM.scan(root, { dirs: [path.join(root, 'nope')] });
  assert.equal(none.status, 'error');
  assert.match(none.note, /不可读/);
  const { root: r2, w } = tmpMount(t);
  w('a/x.mp4');
  const part = VM.scan('', { dirs: [path.join(r2, 'a'), path.join(r2, 'missing')] });
  assert.equal(part.status, 'degraded');
  assert.equal(part.items.length, 1, '可用目录仍然出数据');
  assert.match(part.note, /missing/);
});

test('normalizeCfg / globMatch：~ 展开、空目录判未配置、通配大小写不敏感', () => {
  const c = VM.normalizeCfg({ dirs: [' ~/videos ', ''], exclude: ['_*', '素材*'], ossPrefix: '/video_case/' });
  assert.equal(c.dirs[0], path.join(os.homedir(), 'videos'));
  assert.deepEqual(c.exclude, ['_*', '素材*']);
  assert.equal(c.ossPrefix, 'video_case');
  assert.equal(VM.normalizeCfg(null), null);
  assert.equal(VM.normalizeCfg({ dirs: ['  '] }), null);
  assert.equal(VM.globMatch('hh-demo', ['hh-*']), true);
  assert.equal(VM.globMatch('HH-DEMO', ['hh-*']), true);
  assert.equal(VM.globMatch('_draft', ['_*']), true);
  assert.equal(VM.globMatch('draft', ['_*']), false);
  assert.equal(VM.globMatch('a+b', ['a+b']), true, '正则元字符按字面匹配');
});

/* ---------- token 反查护栏 ---------- */
test('resolve：合法 token 出真身；坏 token / 已删除 / 扫描后换成外指软链 / 换成非白名单扩展名全拒', t => {
  const { root, w } = tmpMount(t);
  const abs = w('g/a.mp4', makeMp4(3));
  const sc = VM.scan('', { dirs: [root] });
  const it = sc.items[0];
  const ok = VM.resolve('', it.token, { dirs: [root] }, sc);
  assert.equal(ok.ok, true);
  assert.equal(ok.type, 'video/mp4');
  assert.equal(ok.size, fs.statSync(abs).size);

  assert.equal(VM.resolve('', 'deadbeefcafe', { dirs: [root] }, sc).code, 404, '未知 token');
  assert.equal(VM.resolve('', '../etc/passwd', { dirs: [root] }, sc).code, 404);
  assert.equal(VM.resolve('', '', { dirs: [root] }, sc).code, 404);
  assert.equal(VM.resolve(root, it.token).code, 404, '该根没有 tools/cases.json → 未配置挂载');

  /* 扫描后被换成指向外部的软链：realpath 双层越界守卫 */
  const outside = path.join(os.tmpdir(), 'outside-' + process.pid + '.mp4');
  fs.writeFileSync(outside, makeMp4(1));
  t.after(() => fs.rmSync(outside, { force: true }));
  fs.unlinkSync(abs);
  fs.symlinkSync(outside, abs);
  assert.equal(VM.resolve('', it.token, { dirs: [root] }, sc).code, 403, '软链逃逸 403');

  /* 扫描后被换成挂载目录内的「非白名单扩展名」：扩展名二次校验 */
  fs.unlinkSync(abs);
  const txt = path.join(root, 'g', 'a.txt');
  fs.writeFileSync(txt, 'x');
  fs.symlinkSync(txt, abs);
  assert.equal(VM.resolve('', it.token, { dirs: [root] }, sc).code, 403, '扩展名二次校验');

  fs.unlinkSync(abs);
  assert.equal(VM.resolve('', it.token, { dirs: [root] }, sc).code, 404, '文件删除后 404');
});

/* ---------- Range ---------- */
test('parseRange：全量 / 闭区间 / 开区间 / 后缀 / 越界 / 多区间回落', () => {
  assert.equal(VM.parseRange(undefined, 1000), null);
  assert.equal(VM.parseRange('bytes=', 1000), null);
  assert.equal(VM.parseRange('items=0-1', 1000), null);
  assert.equal(VM.parseRange('bytes=0-1,4-5', 1000), null, '多区间忽略，回落 200');
  assert.deepEqual(VM.parseRange('bytes=0-99', 1000), { start: 0, end: 99 });
  assert.deepEqual(VM.parseRange('bytes=100-', 1000), { start: 100, end: 999 });
  assert.deepEqual(VM.parseRange('bytes=-100', 1000), { start: 900, end: 999 });
  assert.deepEqual(VM.parseRange('bytes=0-99999', 1000), { start: 0, end: 999 });
  assert.deepEqual(VM.parseRange('bytes=999-999', 1000), { start: 999, end: 999 });
  assert.equal(VM.parseRange('bytes=1000-', 1000), 'unsat');
  assert.equal(VM.parseRange('bytes=5-3', 1000), 'unsat');
  assert.equal(VM.parseRange('bytes=-0', 1000), 'unsat');
  assert.equal(VM.parseRange('bytes=0-1', 0), 'unsat');
});

/* ---------- ISO-BMFF 时长 ---------- */
test('mp4Duration：v0 / v1 / moov 在尾 / size=0 的 moov / 64 位 mdat / 假 mvhd 字样', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mp4d-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const put = (name, buf) => { const p = path.join(dir, name); fs.writeFileSync(p, buf); return p; };
  assert.equal(VM.mp4Duration(put('v0.mp4', makeMp4(65))), 65);
  assert.equal(VM.mp4Duration(put('v1.mp4', makeMp4(90, { version: 1, timescale: 90000 }))), 90);
  assert.equal(VM.mp4Duration(put('tail.mov', makeMp4(12, { trailing: true }))), 12);
  assert.equal(VM.mp4Duration(put('tail64.mov', makeMp4(7, { trailing: true, bigMdat: true }))), 7);
  assert.equal(VM.mp4Duration(put('zero.mp4', makeMp4(33, { zeroSizeMoov: true }))), 33);
  assert.equal(VM.mp4Duration(put('junk.mp4', makeMp4(5, { junk: true }))), 5, '撞上 mvhd 字样时继续找下一个候选');
  assert.equal(VM.mp4Duration(put('bad.mp4', box('ftyp', Buffer.from('isomisom', 'latin1')))), null);
  assert.equal(VM.mp4Duration(put('ts0.mp4', Buffer.concat([box('ftyp', Buffer.alloc(0)), box('moov', mvhd(0, 0, 1000))]))), null, 'timescale=0 视为不可解析');
  assert.equal(VM.mp4Duration(put('huge.mp4', makeMp4(864001))), null, '超出合理域不认');
  assert.equal(VM.mp4Duration(path.join(dir, 'nope.mp4')), null);
});

test('isoLocal 与 refresh 时间戳同形（本地时区带偏移）', () => {
  const s = VM.isoLocal(new Date(2026, 9, 25, 8, 5, 3));
  assert.match(s, /^2026-10-25T08:05:03[+-]\d{2}:\d{2}$/);
});
