#!/usr/bin/env node
/**
 * credctl — Open Workbench 加密凭据管理（零依赖，Node 内置 crypto）
 *
 * 存储：~/.open-workbench/credentials.enc  AES-256-GCM + scrypt 派生密钥，chmod 600
 * 密钥：~/.open-workbench/.credkey         32 字节随机主密钥（hex），chmod 600
 *
 * 两者均刻意放在站点 ROOT 之外：server.js 会静态服务站点目录内任意文件，
 * 凭据文件一旦放进站点目录即可被 http://127.0.0.1:8790/<file> 下载。
 *
 * 用法：
 *   node tools/credctl.js init            初始化密钥与空库（已有数据时不覆盖）
 *   node tools/credctl.js set <name>      从 stdin 导入/覆盖一条，JSON：{url,user,password,note}
 *   node tools/credctl.js get <name>      解密输出一条（JSON 明文，谨慎用于管道）
 *   node tools/credctl.js list            列出条目（仅名称/URL/账号，绝不输出密码）
 *   node tools/credctl.js rm <name>       删除一条
 *   node tools/credctl.js verify          加解密 roundtrip 自检（不输出明文）
 *
 * 模块用法（供 server.js 等本机进程解密读取使用）：
 *   const cred = require('./credctl.js');
 *   const item = cred.get('newapi');      // -> {url,user,password,note} | null
 */

'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

/* 凭据库跟随 HOME（os.homedir() 读 HOME env）；OW_HOME 仅管 config 用户空间，两者语义不同 */
const DIR = path.join(os.homedir(), '.open-workbench');
const CRED_FILE = path.join(DIR, 'credentials.enc');
const KEY_FILE = path.join(DIR, '.credkey');

function ensureDir() {
  fs.mkdirSync(DIR, { recursive: true, mode: 0o700 });
  try { fs.chmodSync(DIR, 0o700); } catch (_) {}
}

function loadOrCreateKey() {
  ensureDir();
  if (fs.existsSync(KEY_FILE)) {
    const hex = fs.readFileSync(KEY_FILE, 'utf8').trim();
    if (/^[0-9a-f]{64}$/i.test(hex)) return Buffer.from(hex, 'hex');
    throw new Error('密钥文件损坏（应为 64 位 hex）: ' + KEY_FILE);
  }
  const key = crypto.randomBytes(32);
  fs.writeFileSync(KEY_FILE, key.toString('hex') + '\n', { mode: 0o600 });
  try { fs.chmodSync(KEY_FILE, 0o600); } catch (_) {}
  return key;
}

function encryptJson(masterKey, obj) {
  const salt = crypto.randomBytes(16);
  const key = crypto.scryptSync(masterKey, salt, 32);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const pt = Buffer.from(JSON.stringify(obj, null, 2), 'utf8');
  const ct = Buffer.concat([cipher.update(pt), cipher.final()]);
  return {
    v: 1,
    alg: 'AES-256-GCM',
    kdf: 'scrypt',
    salt: salt.toString('hex'),
    iv: iv.toString('hex'),
    tag: cipher.getAuthTag().toString('hex'),
    data: ct.toString('base64'),
    sealedAt: new Date().toISOString()
  };
}

function decryptJson(masterKey, blob) {
  if (!blob || blob.alg !== 'AES-256-GCM') throw new Error('凭据库格式不支持');
  const key = crypto.scryptSync(masterKey, Buffer.from(blob.salt, 'hex'), 32);
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(blob.iv, 'hex'));
  decipher.setAuthTag(Buffer.from(blob.tag, 'hex'));
  const pt = Buffer.concat([decipher.update(Buffer.from(blob.data, 'base64')), decipher.final()]);
  return JSON.parse(pt.toString('utf8'));
}

function readVault(masterKey) {
  if (!fs.existsSync(CRED_FILE)) return {};
  return decryptJson(masterKey, JSON.parse(fs.readFileSync(CRED_FILE, 'utf8')));
}

function writeVault(masterKey, obj) {
  ensureDir();
  const blob = encryptJson(masterKey, obj);
  const tmp = CRED_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(blob, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, CRED_FILE);
  try { fs.chmodSync(CRED_FILE, 0o600); } catch (_) {}
}

function mask(s) { return s ? String(s).slice(0, 2) + '****' : '(空)'; }

/* ---------- 模块 API（供本机进程 require 解密读取） ---------- */
function get(name) {
  const item = readVault(loadOrCreateKey())[name];
  return item ? Object.assign({ name }, item) : null;
}
function names() { return Object.keys(readVault(loadOrCreateKey())).sort(); }

/* ---------- 模块 API（写入侧：init 供 scripts/init.js，set/remove 供 server 进程） ---------- */
function init() {
  const masterKey = loadOrCreateKey();
  if (fs.existsSync(CRED_FILE)) {
    readVault(masterKey); // 库损坏时显式失败，不静默覆盖
    return { created: false, credFile: CRED_FILE };
  }
  writeVault(masterKey, {});
  return { created: true, credFile: CRED_FILE };
}

// item 为任意 JSON 对象（如 aliyun-ak / model-providers 条目），写入时统一追加 updatedAt
function set(name, item) {
  if (!name) throw new Error('set: name is required');
  const masterKey = loadOrCreateKey();
  const vault = readVault(masterKey);
  vault[name] = Object.assign({}, item, { updatedAt: new Date().toISOString() });
  writeVault(masterKey, vault);
  return vault[name];
}

function remove(name) {
  const masterKey = loadOrCreateKey();
  const vault = readVault(masterKey);
  const existed = name in vault;
  delete vault[name];
  writeVault(masterKey, vault);
  return existed;
}

/* ---------- CLI ---------- */
function main() {
  const argv = process.argv.slice(2);
  const cmd = argv[0];

  if (cmd === 'init') {
    const masterKey = loadOrCreateKey();
    if (fs.existsSync(CRED_FILE)) {
      readVault(masterKey); // 可解密则库完好
      console.log('凭据库已存在且可解密: ' + CRED_FILE);
    } else {
      writeVault(masterKey, {});
      console.log('已初始化: ' + CRED_FILE);
    }
    console.log('密钥: ' + KEY_FILE + '（chmod 600，勿提交勿外发）');
    return;
  }

  if (cmd === 'set') {
    const name = argv[1];
    if (!name) { console.error('用法: credctl set <name>  < stdin.json'); process.exit(1); }
    let item;
    try { item = JSON.parse(fs.readFileSync(0, 'utf8')); }
    catch (e) { console.error('stdin 不是合法 JSON: ' + e.message); process.exit(1); }
    const masterKey = loadOrCreateKey();
    const vault = readVault(masterKey);
    vault[name] = {
      url: item.url || '',
      user: item.user !== undefined ? item.user : null,
      password: String(item.password !== undefined ? item.password : ''),
      note: item.note || '',
      updatedAt: new Date().toISOString()
    };
    writeVault(masterKey, vault);
    console.log('已写入并加密: ' + name + '（' + CRED_FILE + '）');
    return;
  }

  if (cmd === 'get') {
    const name = argv[1];
    if (!name) { console.error('用法: credctl get <name>'); process.exit(1); }
    const item = get(name);
    if (!item) { console.error('未找到: ' + name); process.exit(2); }
    console.log(JSON.stringify(item, null, 2));
    return;
  }

  if (cmd === 'list') {
    const masterKey = loadOrCreateKey();
    const vault = readVault(masterKey);
    const keys = Object.keys(vault).sort();
    if (!keys.length) { console.log('(空)'); return; }
    for (const k of keys) {
      const it = vault[k];
      console.log(k + '  ' + (it.url || '(无 url)') + '  user=' + (it.user === null || it.user === '' ? '-' : it.user) + '  password=' + mask(it.password) + '  ' + (it.updatedAt || ''));
    }
    return;
  }

  if (cmd === 'rm') {
    const name = argv[1];
    if (!name) { console.error('用法: credctl rm <name>'); process.exit(1); }
    const masterKey = loadOrCreateKey();
    const vault = readVault(masterKey);
    if (!(name in vault)) { console.error('未找到: ' + name); process.exit(2); }
    delete vault[name];
    writeVault(masterKey, vault);
    console.log('已删除: ' + name);
    return;
  }

  if (cmd === 'verify') {
    const masterKey = loadOrCreateKey();
    const vault = readVault(masterKey); // 解密即验证 GCM tag
    const probe = { __probe: crypto.randomBytes(16).toString('hex'), ts: Date.now() };
    const back = decryptJson(masterKey, encryptJson(masterKey, probe));
    const ok = back.__probe === probe.__probe;
    console.log('roundtrip: ' + (ok ? 'OK' : 'FAIL') + '  条目数: ' + Object.keys(vault).length);
    process.exit(ok ? 0 : 3);
    return;
  }

  console.error('未知命令: ' + cmd);
  console.error('用法: credctl init|set|get|list|rm|verify');
  process.exit(1);
}

if (require.main === module) main();
module.exports = { get, names, readVault, init, set, remove, CRED_FILE, KEY_FILE };
