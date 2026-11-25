#!/usr/bin/env node
'use strict';
/*
 * 发布打包与清单生成（维护者用，零依赖）
 *
 *   node scripts/release.js keygen [--out ~/keys/sa-update.pem]
 *       生成 ed25519 私钥，并把公钥 PEM 打印出来（贴进用户的 update.json）
 *
 *   node scripts/release.js build --version 2.1.0 --base-url https://github.com/<org>/<repo>/releases/download/v2.1.0
 *       从 git HEAD 打包 open-workbench-<version>.tar.gz（只含已跟踪文件，个人数据不会被带入），
 *       计算 sha256/size，合并写入 <out>/update-manifest.json；给出 --key 时对其签名。
 *
 * 约定（与 scripts/lib/update 一致）：
 *   包内顶层目录 open-workbench/，package.json.version 必须等于清单版本；
 *   清单版本 key/顺序一旦发布不要改；需要改历史条目请重新 build。
 */
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { spawnSync } = require('child_process');
const updater = require('./lib/update');

const ROOT = path.join(__dirname, '..');

function arg(name, dflt) {
  const i = process.argv.indexOf('--' + name);
  if (i < 0) return dflt;
  const v = process.argv[i + 1];
  return v && !v.startsWith('--') ? v : true;
}
function fail(msg) {
  console.error('[release] ' + msg);
  process.exit(1);
}
function say(msg) { console.log('[release] ' + msg); }

function git(args, opts) {
  const r = spawnSync('git', args, Object.assign({ cwd: ROOT, encoding: 'utf8' }, opts || {}));
  if (r.status !== 0) fail('git ' + args.join(' ') + ' 失败：' + (r.stderr || r.error || '').trim());
  return r.stdout;
}

function keygen() {
  const out = String(arg('out', path.join(ROOT, 'update-ed25519.pem')));
  if (fs.existsSync(out)) fail('私钥已存在，拒绝覆盖：' + out);
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const priv = privateKey.export({ type: 'pkcs8', format: 'pem' });
  const pub = publicKey.export({ type: 'spki', format: 'pem' });
  fs.mkdirSync(path.dirname(out), { recursive: true, mode: 0o700 });
  fs.writeFileSync(out, priv, { mode: 0o600 });
  say('私钥已写入 ' + out + '（0600，切勿入库/同步）');
  say('把下面整段公钥 PEM 写进用户 ~/.open-workbench/update.json 的 "publicKey"（JSON 字符串需转义换行）：');
  console.log(pub.trim());
}

function headPackage() {
  let raw;
  try { raw = git(['show', 'HEAD:package.json']); }
  catch (e) { fail('无法读取 HEAD:package.json'); }
  try { return JSON.parse(raw); } catch (e) { fail('HEAD:package.json 不是合法 JSON'); }
}

function build() {
  const version = String(arg('version', '') || '').trim();
  const channel = String(arg('channel', 'stable')).trim();
  const notes = String(arg('notes', '') || '');
  const baseUrl = String(arg('base-url', '') || '').replace(/\/+$/, '');
  const outDir = path.resolve(String(arg('out', path.join(ROOT, 'dist'))));
  const keyFile = arg('key', process.env.OW_UPDATE_KEY || '');
  const minHost = Number(arg('min-host', updater.HOST_PROTOCOL));

  if (!version) fail('缺少 --version');
  if (!updater.parseVersion(version)) fail('版本号需形如 2.1.0 或 2.1.0-beta.1：' + version);
  if (!baseUrl) fail('缺少 --base-url（发布包所在目录的 https 地址）');

  const pkg = headPackage();
  if (pkg.version !== version) {
    fail('版本不一致：HEAD 的 package.json 为 ' + pkg.version + '，--version 为 ' + version + '（先提交版本号再发版）');
  }

  fs.mkdirSync(outDir, { recursive: true, mode: 0o700 });
  const pkgName = 'open-workbench-' + version + '.tar.gz';
  const pkgPath = path.join(outDir, pkgName);
  const tmp = pkgPath + '.part';
  git(['archive', '--format=tar.gz', '--prefix=open-workbench/', '-o', tmp, 'HEAD']);
  const size = fs.statSync(tmp).size;
  const sha256 = crypto.createHash('sha256').update(fs.readFileSync(tmp)).digest('hex');
  fs.renameSync(tmp, pkgPath);
  say('升级包：' + pkgPath + '（' + size + ' 字节）');
  say('sha256：' + sha256);

  const manifestPath = path.join(outDir, 'update-manifest.json');
  let manifest = { schemaVersion: 1, channel: channel, releasedAt: '', versions: [] };
  if (fs.existsSync(manifestPath)) {
    try { manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')); }
    catch (e) { fail('已有清单不是合法 JSON：' + manifestPath); }
  }
  manifest.schemaVersion = 1;
  manifest.channel = manifest.channel || channel;
  manifest.releasedAt = new Date().toISOString();
  manifest.versions = (Array.isArray(manifest.versions) ? manifest.versions : [])
    .filter(v => v && v.version !== version);

  const entry = {
    version: version,
    url: baseUrl + '/' + pkgName,
    sha256: sha256,
    size: size,
    minHost: Number.isInteger(minHost) && minHost > 0 ? minHost : updater.HOST_PROTOCOL,
    channel: channel
  };
  if (notes) entry.notes = notes;
  manifest.versions.push(entry);
  manifest.versions.sort((a, b) => -updater.compareVersion(a.version, b.version));
  delete manifest.signature;

  if (keyFile) {
    let keyPem;
    try { keyPem = fs.readFileSync(String(keyFile), 'utf8'); }
    catch (e) { fail('读取私钥失败：' + keyFile); }
    const sig = crypto.sign(null, updater.canonicalBytes(manifest), crypto.createPrivateKey(keyPem)).toString('base64');
    manifest.signature = sig;
    say('已签名（ed25519）');
  }

  const checked = updater.parseManifest(manifest);
  if (!checked.ok) fail('清单校验失败：' + checked.errors.join('；'));

  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n');
  say('清单：' + manifestPath + '（' + manifest.versions.length + ' 个版本）');
  say('下一步：把 ' + pkgName + ' 与 update-manifest.json 上传到同一发布目录，' +
    '再把 update-manifest.json 的地址写入用户 update.json 的 manifestUrl');
}

function main() {
  const cmd = process.argv[2];
  if (cmd === 'keygen') return keygen();
  if (cmd === 'build') return build();
  console.log([
    '用法：',
    '  node scripts/release.js keygen [--out <私钥路径>]',
    '  node scripts/release.js build --version <x.y.z> --base-url <https://发布目录>',
    '       [--channel stable|beta] [--notes 文案] [--min-host 2] [--key <私钥>] [--out dist]',
    '',
    '打包取自 git HEAD（只含已跟踪文件）；发版前先提交 package.json 版本号。',
    '产物：<out>/open-workbench-<version>.tar.gz、<out>/update-manifest.json'
  ].join(os.EOL));
}

main();
