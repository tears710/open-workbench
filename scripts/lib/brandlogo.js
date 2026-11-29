'use strict';
/*
 * Open Workbench · 品牌 Logo 上传（系统设置「公众号与品牌 → Logo」）
 *
 * 页面把图片原始字节 POST 到桥 /brand/logo?name=xxx，本模块负责：
 *   1. 体积与图片魔数校验（只收位图 PNG / JPEG / WEBP / GIF；SVG 可带脚本一律不收）；
 *   2. 按内容 sha256 命名对象（内容寻址：同图重复上传只覆盖同一对象，URL 稳定可缓存）；
 *   3. ossutil cp 到用户配置的 OSS 桶（env OW_LOGO_BUCKET 或 tools/cases.json 的 oss 段，前缀 open-workbench/brand），
 *      对象 ACL public-read、长缓存，返回可直接写进 brand.logo 的公网地址。
 *      未配置桶时不做任何默认回退：上传入口禁用并提示配置。
 *
 * 凭据纪律不变：只走本机 ~/.ossutilconfig（脚本不读 AK），工作台配置里只落 URL。
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execFile } = require('child_process');

const MAX_BYTES = 2 * 1024 * 1024;
const PREFIX = 'open-workbench/brand';
/* 未配置时不存在任何默认桶：用户须显式提供 OW_LOGO_BUCKET 或 tools/cases.json 的 oss.bucket。
 * 配置桶后基址可由 OW_LOGO_OSS_BASE / oss.altBase 指定，否则按 OW_LOGO_OSS_REGION（默认 cn-beijing）推导。 */
const DEFAULT_OSS_REGION = 'cn-beijing';
const BUCKET_RE = /^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/;
/* ossutil 超时：2MB 内网/公网都应在秒级；超时按失败回报，不重试（用户可再点一次） */
const UPLOAD_TIMEOUT_MS = 60000;

/* 图片魔数识别：扩展名只由内容决定，忽略客户端文件名后缀（防 .html/.svg 冒充图片） */
function sniff(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 12) return null;
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47
    && buf[4] === 0x0d && buf[5] === 0x0a && buf[6] === 0x1a && buf[7] === 0x0a) {
    return { ext: 'png', mime: 'image/png' };
  }
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return { ext: 'jpg', mime: 'image/jpeg' };
  if (buf.toString('ascii', 0, 6) === 'GIF87a' || buf.toString('ascii', 0, 6) === 'GIF89a') {
    return { ext: 'gif', mime: 'image/gif' };
  }
  if (buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') {
    return { ext: 'webp', mime: 'image/webp' };
  }
  return null;
}

/* 桶 / 前缀 / 公网基址：env OW_LOGO_BUCKET > tools/cases.json 的 oss.bucket；未配置即 configured=false（不静默回退）。
 * 配置了桶但没给基址时，用 OW_LOGO_OSS_REGION（默认 cn-beijing）推导 `https://<bucket>.oss-<region>.aliyuncs.com`，可被 env / cases.json 覆盖。 */
function ossTarget(root) {
  let bucket = '', base = '';
  try {
    const c = JSON.parse(fs.readFileSync(path.join(root, 'tools', 'cases.json'), 'utf8'));
    const o = (c && c.oss) || {};
    if (typeof o.bucket === 'string') bucket = o.bucket.trim();
    if (typeof o.altBase === 'string') base = o.altBase.trim();
    else if (typeof o.publicBase === 'string') base = o.publicBase.trim();
  } catch (e) { /* 无 cases.json 或不可读：视为未配置 */ }
  const rawBucket = (process.env.OW_LOGO_BUCKET || bucket || '').replace(/^oss:\/\//, '').replace(/\/+$/, '');
  /* 桶名按 OSS 规则收敛（3–63 位小写字母 / 数字 / 连字符）；不合法即视为未配置，不回退任何默认桶 */
  const configured = BUCKET_RE.test(rawBucket);
  const safeBucket = configured ? rawBucket : '';
  const prefix = ((process.env.OW_LOGO_PREFIX || PREFIX).replace(/[^A-Za-z0-9._/-]/g, '').replace(/\/+/g, '/').replace(/^\/+|\/+$/g, '')) || PREFIX;
  let resolvedBase = '';
  if (configured) {
    const region = String(process.env.OW_LOGO_OSS_REGION || DEFAULT_OSS_REGION).replace(/[^a-z0-9-]/gi, '') || DEFAULT_OSS_REGION;
    resolvedBase = (process.env.OW_LOGO_OSS_BASE || base || ('https://' + safeBucket + '.oss-' + region + '.aliyuncs.com')).replace(/\/+$/, '');
    if (!/^https:\/\/[\w.-]+(?::\d+)?$/.test(resolvedBase)) resolvedBase = 'https://' + safeBucket + '.oss-' + region + '.aliyuncs.com';
  }
  return { configured, bucket: safeBucket, prefix, base: resolvedBase };
}

function readRaw(req, limit) {
  return new Promise(function (resolve, reject) {
    let size = 0, done = false;
    const chunks = [];
    function fail(e) { if (done) return; done = true; reject(e); try { req.destroy(); } catch (x) { /* 已断 */ } }
    req.on('data', function (c) {
      if (done) return;
      size += c.length;
      if (size > limit) return fail(Object.assign(new Error('Logo 图片超过 ' + Math.round(limit / 1024 / 1024) + 'MB'), { status: 413 }));
      chunks.push(c);
    });
    req.on('end', function () { if (!done) { done = true; resolve(Buffer.concat(chunks)); } });
    req.on('error', fail);
  });
}

/* ossutil 上传：临时文件带真实扩展名（ossutil 依扩展名写 Content-Type），ACL public-read。
 * 成功后只回 URL 与对象信息，不含任何凭据；失败原样回 ossutil 末行提示（已截断）。 */
function putToOss(buffer, ext, target, bin) {
  return new Promise(function (resolve) {
    const tmp = path.join(os.tmpdir(), 'sa-logo-' + process.pid + '-' + crypto.randomBytes(6).toString('hex') + '.' + ext);
    const key = target.prefix + '/logo-' + crypto.createHash('sha256').update(buffer).digest('hex').slice(0, 16) + '.' + ext;
    const uri = 'oss://' + target.bucket + '/' + key;
    const cleanup = function () { try { fs.unlinkSync(tmp); } catch (e) { /* 已删 */ } };
    try { fs.writeFileSync(tmp, buffer, { mode: 0o600 }); }
    catch (e) { return resolve({ ok: false, code: 'io', note: '临时文件写入失败：' + (e && e.message || e) }); }
    execFile(bin || 'ossutil', [
      'cp', tmp, uri, '--force', '--acl', 'public-read',
      '--cache-control', 'public, max-age=31536000, immutable'
    ], { timeout: UPLOAD_TIMEOUT_MS, maxBuffer: 1024 * 1024, env: process.env }, function (err, stdout, stderr) {
      cleanup();
      if (err) {
        if (err.code === 'ENOENT') {
          return resolve({ ok: false, code: 'no_ossutil', note: '未找到 ossutil：先安装并执行 ossutil config 配置 ~/.ossutilconfig' });
        }
        const tail = String(stderr || stdout || err.message || '').trim().split('\n').pop().slice(0, 300);
        return resolve({ ok: false, code: err.killed ? 'timeout' : 'oss_failed', note: 'ossutil 上传失败：' + tail });
      }
      resolve({
        ok: true, bucket: target.bucket, key: key, uri: uri,
        url: target.base + '/' + key, size: buffer.length,
        note: '已上传到 oss://' + target.bucket + '/' + key
      });
    });
  });
}

/* 桥入口：原始字节流 → 校验 → 上传；不会写 config.json，URL 由页面回填后显式保存 */
async function upload(req, res, ctx) {
  const send = ctx.send;
  const declared = Number(req.headers['content-length'] || 0);
  if (declared > MAX_BYTES) {
    send(413, { ok: false, note: 'Logo 图片超过 ' + Math.round(MAX_BYTES / 1024 / 1024) + 'MB' });
    return true;
  }
  let buf;
  try { buf = await readRaw(req, MAX_BYTES); }
  catch (e) { send((e && e.status) || 400, { ok: false, note: (e && e.message) || '上传读取失败' }); return true; }
  if (!buf || !buf.length) { send(400, { ok: false, note: '图片为空' }); return true; }
  const kind = sniff(buf);
  if (!kind) { send(400, { ok: false, note: '只支持 PNG / JPEG / WEBP / GIF 位图（SVG 不收）' }); return true; }
  const target = ossTarget(ctx.root || process.cwd());
  if (!target.configured) {
    send(503, {
      ok: false, code: 'not_configured',
      note: '未配置 Logo 上传桶：设置环境变量 OW_LOGO_BUCKET（或在 tools/cases.json 的 oss.bucket 指定）后重试；也可直接手填图片地址或 ≤8 字符文本 / emoji。'
    });
    return true;
  }
  const out = await putToOss(buf, kind.ext, target, ctx.bin);
  send(out.ok ? 200 : (out.code === 'no_ossutil' ? 503 : 502), out);
  return true;
}

module.exports = { upload, sniff, ossTarget, putToOss, MAX_BYTES, PREFIX };
