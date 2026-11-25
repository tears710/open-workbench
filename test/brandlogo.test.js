'use strict';
/* 品牌 Logo 上传：魔数校验 / 复用桶解析 / ossutil 调用形状（假 ossutil，不连真 OSS） */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { PassThrough } = require('node:stream');
const logo = require('../scripts/lib/brandlogo');

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
const JPG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0]);
const GIF = Buffer.from('GIF89a' + 'x'.repeat(10));
const WEBP = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBP'), Buffer.alloc(4)]);

test('sniff 只认位图魔数，SVG / HTML 一律拒', () => {
  assert.equal(logo.sniff(PNG).ext, 'png');
  assert.equal(logo.sniff(JPG).ext, 'jpg');
  assert.equal(logo.sniff(GIF).ext, 'gif');
  assert.equal(logo.sniff(WEBP).ext, 'webp');
  assert.equal(logo.sniff(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>')), null);
  assert.equal(logo.sniff(Buffer.from('<html><script>alert(1)</script></html>')), null);
  assert.equal(logo.sniff(Buffer.alloc(0)), null);
});

test('ossTarget：优先复用 tools/cases.json 的 oss 段，env 可覆盖', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'logo-target-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, 'tools'), { recursive: true });
  fs.writeFileSync(path.join(root, 'tools', 'cases.json'), JSON.stringify({
    oss: { bucket: 'example-owner', altBase: 'https://example-owner.oss-cn-beijing.aliyuncs.com' }
  }));
  const a = logo.ossTarget(root);
  assert.equal(a.bucket, 'example-owner');
  assert.equal(a.prefix, 'open-workbench/brand');
  assert.equal(a.base, 'https://example-owner.oss-cn-beijing.aliyuncs.com');

  const old = { b: process.env.OW_LOGO_BUCKET, p: process.env.OW_LOGO_PREFIX, u: process.env.OW_LOGO_OSS_BASE };
  process.env.OW_LOGO_BUCKET = 'other-bucket';
  process.env.OW_LOGO_PREFIX = '/custom/logo/';
  process.env.OW_LOGO_OSS_BASE = 'https://cdn.example.com/';
  t.after(() => {
    if (old.b == null) delete process.env.OW_LOGO_BUCKET; else process.env.OW_LOGO_BUCKET = old.b;
    if (old.p == null) delete process.env.OW_LOGO_PREFIX; else process.env.OW_LOGO_PREFIX = old.p;
    if (old.u == null) delete process.env.OW_LOGO_OSS_BASE; else process.env.OW_LOGO_OSS_BASE = old.u;
  });
  const b = logo.ossTarget(root);
  assert.equal(b.bucket, 'other-bucket');
  assert.equal(b.prefix, 'custom/logo');
  assert.equal(b.base, 'https://cdn.example.com');
});

test('putToOss：内容寻址 key + public-read + 一年缓存，失败回末行提示', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'logo-oss-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const log = path.join(dir, 'args.json');
  const bin = path.join(dir, 'fake-ossutil.js');
  fs.writeFileSync(bin, [
    '#!/usr/bin/env node',
    "const fs=require('fs');const a=process.argv.slice(2);",
    "fs.writeFileSync(" + JSON.stringify(log) + ",JSON.stringify({a,exists:fs.existsSync(a[1]),size:fs.existsSync(a[1])?fs.statSync(a[1]).size:0}));",
    "if(process.env.FAKE_OSS_FAIL)process.exit(3);"
  ].join('\n'), { mode: 0o755 });

  const out = await logo.putToOss(PNG, 'png', { bucket: 'example-owner', prefix: 'open-workbench/brand', base: 'https://example-owner.oss-cn-beijing.aliyuncs.com' }, bin);
  assert.equal(out.ok, true);
  assert.match(out.key, /^open-workbench\/brand\/logo-[0-9a-f]{16}\.png$/);
  assert.equal(out.url, 'https://example-owner.oss-cn-beijing.aliyuncs.com/' + out.key);
  assert.equal(out.size, PNG.length);

  const seen = JSON.parse(fs.readFileSync(log, 'utf8'));
  assert.deepEqual(seen.a.slice(0, 3), ['cp', seen.a[1], 'oss://example-owner/' + out.key]);
  assert.ok(seen.a.includes('--acl') && seen.a.includes('public-read'));
  assert.ok(seen.a.includes('--cache-control'));
  assert.equal(seen.exists, true);
  assert.equal(seen.size, PNG.length);

  process.env.FAKE_OSS_FAIL = '1';
  t.after(() => { delete process.env.FAKE_OSS_FAIL; });
  const bad = await logo.putToOss(PNG, 'png', { bucket: 'example-owner', prefix: 'p', base: 'https://x' }, bin);
  assert.equal(bad.ok, false);
  assert.equal(bad.code, 'oss_failed');
});

test('upload：原始字节按魔数定扩展名；非图片 400；超限 413', async () => {
  const mkReq = buf => {
    const req = new PassThrough();
    req.headers = { 'content-length': String(buf.length) };
    setImmediate(() => { req.end(buf); });
    return req;
  };
  const calls = [];
  const send = (code, obj) => calls.push({ code, obj });
  const bin = path.join(os.tmpdir(), 'no-such-ossutil-' + process.pid);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'logo-root-'));
  try {
    await logo.upload(mkReq(PNG), null, { root, bin, send });
    assert.equal(calls[0].code, 503);
    assert.equal(calls[0].obj.code, 'no_ossutil');

    await logo.upload(mkReq(Buffer.from('<svg/>')), null, { root, bin, send });
    assert.equal(calls[1].code, 400);

    await logo.upload(mkReq(Buffer.alloc(logo.MAX_BYTES + 1, 0x89)), null, { root, bin, send });
    assert.equal(calls[2].code, 413);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
