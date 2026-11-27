'use strict';
/*
 * Open Workbench · 两机快照同步（MacBook ⇄ MacMini）
 *
 * 数据归属（与 tools/sync/role.js 的刷新组切分配套）：
 *   MacBook  LOCAL_FILES   本地文件才能产出的快照（微信 / 本体 / CRS / 案例 / 工业软件 / 千问案例 / 售前 / 本地工作 LIVE / 人工口径）
 *   MacMini  NETWORK_FILES 办公网登录态即可产出的快照（客户 / 拓新 / PPL / OKR / 钉钉 / 待办 / 团队 / 日报 / 战役 / 历史工作）
 *   主机专属（_site/_caps/data/health/sysstatus/demo_alias/logaudit/所有 *.state.json/live 输出）永不跨机。
 *
 * 传输：
 *   - auto：peer 可 SSH → LAN rsync；否则 OSS 私有前缀。任一步失败自动回落另一条。
 *   - 推送先传文件、最后传 manifest；接收端先比 digest，不同才下载到 data/.sync-tmp-*，
 *     逐个校验 sha256 后再 rename 覆盖，半截传输不会污染页面快照。
 *
 * 配置 ~/.open-workbench/sync.json：
 *   { "role": "macbook",
 *     "peer": { "host": "macmini", "root": "/path/to/open-workbench", "syncDir": "$HOME/.open-workbench/sync" },
 *     "oss":  { "bucket": "<私有桶>", "prefix": "open-workbench/snapshots", "profile": "", "bin": "ossutil" },
 *     "channel": "auto" }
 *
 * 用法：node tools/sync/snapshot_sync.js <push|pull|sync|status> [--dry-run] [--force] [--json]
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(process.env.OW_ROOT || path.join(__dirname, '..', '..'));
const HOME = process.env.OW_HOME || path.join(os.homedir(), '.open-workbench');
const CFG_FP = process.env.OW_SYNC_CONFIG || path.join(HOME, 'sync.json');
const SYNC_DIR = path.join(HOME, 'sync');
const STATE_FP = path.join(SYNC_DIR, 'state.json');
const LOCK_FP = path.join(SYNC_DIR, '.lock');
const LOCK_STALE_MS = 10 * 60 * 1000;

const LOCAL_FILES = [
  'data/wechat.js', 'data/wechat.json', 'data/wechat_qr.js',
  'data/ontology.js', 'data/ontology_graph.json', 'data/ontology_effective.js',
  'data/ontology_effective.json', 'data/ontology_edits.json', 'data/ontology_timeline.json',
  'data/entity_alias.js',
  'data/crs_reports.js', 'data/crs_reports.json',
  'data/cases.js', 'data/cases.json',
  'data/industry.js', 'data/industry.json',
  'data/qwc.js', 'data/qwc.json',
  'data/presales.js',
  'data/worklog-live.js', 'data/worklog-live.json', 'data/worklog-live-status.js',
  'data/strategy.js', 'data/cust_org.json'
];

const NETWORK_FILES = [
  'data/cust_profiles.js', 'data/business-status.js',
  'data/cust_files.js', 'data/cust_files.json', 'data/cust_files_status.js',
  'data/leads.js', 'data/leads.json', 'data/leads-status.js',
  'data/ai-news.js', 'data/ai-news.json', 'data/ai-news-status.js',
  'data/relations.js', 'data/relations.json', 'data/relations-status.js',
  'data/ppl.js',
  'data/okr.js', 'data/okr.json',
  'data/ops.js',
  'data/dingtalk.js', 'data/dingtalk.json',
  'data/dingtalk-group-details.js', 'data/dingtalk-group-details.json',
  'data/todo.js', 'data/todo.json', 'data/todo-devata.json',
  'data/team.js', 'data/team.json',
  'data/aitable_daily.js',
  'data/campaign.js',
  'data/worklog.js', 'data/worklog.json', 'data/worklog-status.js'
];

/* 主机专属/运行时文件：只用于护栏与 status 提示，永不进清单 */
const HOST_ONLY = [
  'data/data.js', 'data/data.json', 'data/health.js', 'data/health.json',
  'data/sysstatus.js', 'data/sysstatus.json', 'data/_caps.js', 'data/_site.js',
  'data/demo_alias.js', 'data/logaudit.js',
  /* 数字分身快照由本机桥生成（脱敏元数据），随本机管理面走，不跨机同步 */
  'data/twins.js',
  'data/notifications/', 'data/live-cache/', 'data/dingtalk-events/',
  'data/dingtalk-today.js', 'data/dingtalk-today.json',
  'data/dingtalk-todos.js', 'data/dingtalk-todos.json', 'data/dingtalk-tasks.ai.json',
  'data/reply-candidates.json', 'data/artifacts.index.json',
  'data/okr_suggest.js', 'data/okr_suggest.json',
  'data/cases.state.json', 'data/industry.cache.json', 'data/qwc.index.json',
  'data/ontology.state.json', 'data/wechat.state.json', 'data/ontology_audit.jsonl',
  'data/ledger/',
  'data/*.state.json', 'data/*.sync-state.json'
];

const ROLE_FILES = { macbook: LOCAL_FILES, macmini: NETWORK_FILES };
const PEER_ROLE = { macbook: 'macmini', macmini: 'macbook' };

/* ---------------- 基础工具 ---------------- */
function log() { console.log('[' + new Date().toISOString() + ']', ...Array.prototype.slice.call(arguments)); }
function die(msg, code) { console.error('[snapshot_sync] ' + msg); process.exit(code == null ? 1 : code); }
function sha256Text(s) { return crypto.createHash('sha256').update(String(s)).digest('hex'); }
function sha256File(fp) {
  const h = crypto.createHash('sha256');
  h.update(fs.readFileSync(fp));
  return h.digest('hex');
}
function atomicJson(fp, obj) {
  fs.mkdirSync(path.dirname(fp), { recursive: true, mode: 0o700 });
  const tmp = fp + '.' + process.pid + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, fp);
}
function readJson(fp) { try { return JSON.parse(fs.readFileSync(fp, 'utf8')); } catch (e) { return null; } }
function run(cmd, args, opts) {
  const o = opts || {};
  const r = spawnSync(cmd, args, {
    encoding: 'utf8', input: o.input, timeout: o.timeout || 180000,
    maxBuffer: 16 * 1024 * 1024, env: Object.assign({}, process.env, o.env || {})
  });
  return {
    ok: r.status === 0, code: r.status,
    out: String(r.stdout || ''), err: String(r.stderr || ''),
    note: r.error ? String(r.error.message || r.error) : ''
  };
}
function loadCfg() {
  const cfg = readJson(CFG_FP);
  if (!cfg || !ROLE_FILES[cfg.role]) {
    die('缺少或非法配置 ' + CFG_FP + '\n先执行：node tools/sync/role.js --role macbook|macmini');
  }
  cfg.peer = cfg.peer || {};
  cfg.oss = Object.assign({ bucket: '', prefix: 'open-workbench/snapshots', profile: '', bin: 'ossutil' }, cfg.oss || {});
  cfg.channel = cfg.channel || 'auto';
  cfg.maxFileMb = Number(cfg.maxFileMb) || 20;
  return cfg;
}
function loadState() { return readJson(STATE_FP) || { applied: {}, pushed: {} }; }

/* ---------------- manifest ---------------- */
function buildManifest(role, cfg) {
  const max = cfg.maxFileMb * 1024 * 1024;
  const files = [], hashes = {};
  for (const rel of ROLE_FILES[role]) {
    const abs = path.join(ROOT, rel);
    let st;
    try { st = fs.statSync(abs); } catch (e) { continue; }
    if (!st.isFile() || st.size > max) continue;
    /* init 会把 *.example 铺成正式文件；内容仍与模板一致 = 还没有真实数据，不能同步，
     * 否则空占位会覆盖对端的真实快照。 */
    const ex = abs + '.example';
    try {
      if (fs.existsSync(ex) && fs.readFileSync(abs, 'utf8') === fs.readFileSync(ex, 'utf8')) continue;
    } catch (e) { /* 读失败按真实文件处理 */ }
    files.push(rel);
    hashes[rel] = sha256File(abs);
  }
  const lines = files.map(rel => rel + ':' + hashes[rel]).join('\n');
  return { version: 1, role: role, at: new Date().toISOString(), files: files, hashes: hashes, digest: 'sha256:' + sha256Text(lines) };
}
function verifyManifest(m) {
  if (!m || m.version !== 1 || !ROLE_FILES[m.role]) return false;
  if (!Array.isArray(m.files) || m.files.length !== Object.keys(m.hashes || {}).length) return false;
  for (const rel of m.files) {
    if (!/^data\/[A-Za-z0-9._-]+$/.test(rel)) return false;
    if (!/^[0-9a-f]{64}$/.test(String((m.hashes || {})[rel] || ''))) return false;
  }
  const digest = 'sha256:' + sha256Text(m.files.map(rel => rel + ':' + m.hashes[rel]).join('\n'));
  return digest === m.digest;
}

/* ---------------- 传输：LAN ---------------- */
function peerSsh(host) { return ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=5', host]; }
function peerSyncDir(cfg) {
  const d = (cfg.peer && cfg.peer.syncDir) || '$HOME/.open-workbench/sync';
  return d;
}
function lanReachable(cfg) {
  const host = cfg.peer && cfg.peer.host;
  if (!host) return false;
  return run('ssh', ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=3', host, 'true'], { timeout: 6000 }).ok;
}
function writeList(list) {
  const fp = path.join(os.tmpdir(), 'sa-sync-list-' + process.pid + '.txt');
  fs.writeFileSync(fp, list.join('\n') + '\n');
  return fp;
}
function rsync(fromRoot, toRoot, files, host, toRemote) {
  const list = writeList(files);
  try {
    const src = fromRoot.replace(/\/+$/, '') + '/';
    const dst = toRemote ? host + ':' + toRoot.replace(/\/+$/, '') + '/' : toRoot.replace(/\/+$/, '') + '/';
    const args = ['-a', '--files-from=' + list, '-e', 'ssh -o BatchMode=yes -o ConnectTimeout=5', src, dst];
    return run('rsync', args);
  } finally { try { fs.unlinkSync(list); } catch (e) { /* 忽略 */ } }
}
/* 拉取必须把 host 放在源端（rsync 的远端源语法），否则会在本机找对端路径 */
function rsyncPull(host, remoteRoot, localRoot, files) {
  const list = writeList(files);
  try {
    const src = host + ':' + remoteRoot.replace(/\/+$/, '') + '/';
    const dst = localRoot.replace(/\/+$/, '') + '/';
    const args = ['-a', '--files-from=' + list, '-e', 'ssh -o BatchMode=yes -o ConnectTimeout=5', src, dst];
    return run('rsync', args);
  } finally { try { fs.unlinkSync(list); } catch (e) { /* 忽略 */ } }
}
function parseJsonOut(s) {
  const text = String(s || '');
  const a = text.indexOf('{'), b = text.lastIndexOf('}');
  if (a < 0 || b <= a) return null;
  try { return JSON.parse(text.slice(a, b + 1)); } catch (e) { return null; }
}
function lanPush(cfg, man, dry) {
  const host = cfg.peer.host;
  log('LAN push → ' + host + ':' + cfg.peer.root + '（' + man.files.length + ' 个文件）');
  if (dry) return { ok: true, via: 'lan', dry: true };
  const r = rsync(ROOT, cfg.peer.root, man.files, host, true);
  if (!r.ok) return { ok: false, via: 'lan', note: 'rsync 失败：' + (r.note || r.err || r.code) };
  const dir = peerSyncDir(cfg);
  const cmd = 'mkdir -p ' + dir + ' && cat > ' + dir + '/' + man.role + '.json';
  const w = run('ssh', peerSsh(host).concat([cmd]), { input: JSON.stringify(man) });
  if (!w.ok) return { ok: false, via: 'lan', note: '写 manifest 失败：' + (w.note || w.err) };
  return { ok: true, via: 'lan' };
}
function lanPull(cfg, peerRole, dry, knownDigest) {
  const host = cfg.peer.host;
  const dir = peerSyncDir(cfg);
  const r = run('ssh', peerSsh(host).concat(['cat ' + dir + '/' + peerRole + '.json']), { timeout: 15000 });
  if (!r.ok || !r.out.trim()) return { ok: false, via: 'lan', note: '读取对端 manifest 失败' };
  let man;
  try { man = parseJsonOut(r.out); } catch (e) { man = null; }
  if (!man) return { ok: false, via: 'lan', note: '对端 manifest 解析失败' };
  if (!verifyManifest(man) || man.role !== peerRole) return { ok: false, via: 'lan', note: '对端 manifest 校验失败' };
  if (knownDigest && man.digest === knownDigest && !dry) return { ok: true, via: 'lan', skipped: true, manifest: man };
  log('LAN pull ← ' + host + '（' + man.files.length + ' 个文件，at=' + man.at + '）');
  if (dry) return { ok: true, via: 'lan', dry: true, manifest: man };
  const tmp = tempDir();
  try {
    const rr = rsyncPull(host, cfg.peer.root, tmp, man.files);
    if (!rr.ok) return { ok: false, via: 'lan', note: 'rsync 拉取失败：' + (rr.note || rr.err || rr.code) };
    const bad = verifyTree(tmp, man);
    if (bad) return { ok: false, via: 'lan', note: '校验失败：' + bad };
    applyTree(tmp, man);
    return { ok: true, via: 'lan', manifest: man };
  } finally { rmTree(tmp); }
}

/* ---------------- 传输：OSS ---------------- */
function ossBase(cfg) {
  if (!cfg.oss.bucket) return '';
  return 'oss://' + cfg.oss.bucket + '/' + String(cfg.oss.prefix || '').replace(/^\/+|\/+$/g, '');
}
function ossArgs(cfg, extra) {
  const a = Array.isArray(extra) ? extra.slice() : [];
  if (cfg.oss.profile) a.push('--profile', cfg.oss.profile);
  return a;
}
function ossBin(cfg) { return cfg.oss.bin || process.env.OW_OSSUTIL || 'ossutil'; }
function ossPush(cfg, man, dry) {
  const base = ossBase(cfg);
  log('OSS push → ' + base + '/' + man.role + '（' + man.files.length + ' 个文件）');
  if (dry) return { ok: true, via: 'oss', dry: true };
  const tmp = tempDir();
  try {
    const tgz = path.join(tmp, 'snapshot.tgz');
    const tar = run('tar', ['-czf', tgz, '-C', ROOT].concat(man.files));
    if (!tar.ok) return { ok: false, via: 'oss', note: '打包失败：' + (tar.note || tar.err) };
    const mfp = path.join(tmp, 'manifest.json');
    fs.writeFileSync(mfp, JSON.stringify(man, null, 2));
    const up1 = run(ossBin(cfg), ossArgs(cfg, ['cp', '-f', tgz, base + '/' + man.role + '/snapshot.tgz']));
    if (!up1.ok) return { ok: false, via: 'oss', note: '上传快照失败：' + (up1.note || up1.err || up1.code) };
    const up2 = run(ossBin(cfg), ossArgs(cfg, ['cp', '-f', mfp, base + '/' + man.role + '/manifest.json']));
    if (!up2.ok) return { ok: false, via: 'oss', note: '上传 manifest 失败：' + (up2.note || up2.err || up2.code) };
    return { ok: true, via: 'oss' };
  } finally { rmTree(tmp); }
}
function ossPull(cfg, peerRole, dry, knownDigest) {
  const base = ossBase(cfg);
  const cat = run(ossBin(cfg), ossArgs(cfg, ['cat', base + '/' + peerRole + '/manifest.json']), { timeout: 60000 });
  if (!cat.ok || !cat.out.trim()) return { ok: false, via: 'oss', note: 'OSS 尚无对端 manifest（对端未推送过）' };
  let man;
  try { man = parseJsonOut(cat.out); } catch (e) { man = null; }
  if (!man) return { ok: false, via: 'oss', note: 'OSS manifest 解析失败' };
  if (!verifyManifest(man) || man.role !== peerRole) return { ok: false, via: 'oss', note: 'OSS manifest 校验失败' };
  if (knownDigest && man.digest === knownDigest && !dry) return { ok: true, via: 'oss', skipped: true, manifest: man };
  log('OSS pull ← ' + base + '/' + peerRole + '（' + man.files.length + ' 个文件，at=' + man.at + '）');
  if (dry) return { ok: true, via: 'oss', dry: true, manifest: man };
  const tmp = tempDir();
  try {
    const tgz = path.join(tmp, 'snapshot.tgz');
    const dl = run(ossBin(cfg), ossArgs(cfg, ['cp', '-f', base + '/' + peerRole + '/snapshot.tgz', tgz]), { timeout: 180000 });
    if (!dl.ok) return { ok: false, via: 'oss', note: '下载快照失败：' + (dl.note || dl.err || dl.code) };
    const ex = run('tar', ['-xzf', tgz, '-C', tmp]);
    if (!ex.ok) return { ok: false, via: 'oss', note: '解包失败：' + (ex.note || ex.err) };
    const bad = verifyTree(tmp, man);
    if (bad) return { ok: false, via: 'oss', note: '校验失败：' + bad };
    applyTree(tmp, man);
    return { ok: true, via: 'oss', manifest: man };
  } finally { rmTree(tmp); }
}

/* ---------------- 接收端暂存与原子替换 ---------------- */
function tempDir() {
  const base = path.join(ROOT, 'data');
  fs.mkdirSync(base, { recursive: true });
  return fs.mkdtempSync(path.join(base, '.sync-tmp-'));
}
function rmTree(d) { try { fs.rmSync(d, { recursive: true, force: true }); } catch (e) { /* 忽略 */ } }
function verifyTree(tmp, man) {
  for (const rel of man.files) {
    const fp = path.join(tmp, rel);
    let st;
    try { st = fs.statSync(fp); } catch (e) { return rel + ' 缺失'; }
    if (!st.isFile()) return rel + ' 不是文件';
    if (sha256File(fp) !== man.hashes[rel]) return rel + ' 摘要不一致';
  }
  return '';
}
function applyTree(tmp, man) {
  for (const rel of man.files) {
    const src = path.join(tmp, rel);
    const dst = path.join(ROOT, rel);
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.renameSync(src, dst);
  }
}

/* ---------------- 编排 ---------------- */
function decideChannel(cfg) {
  if (cfg.channel === 'lan') return 'lan';
  if (cfg.channel === 'oss') return 'oss';
  return lanReachable(cfg) ? 'lan' : 'oss';
}
function anyOss(cfg) { return !!(cfg.oss && cfg.oss.bucket); }
function push(cfg, state, opts) {
  const role = cfg.role, man = buildManifest(role, cfg);
  const prev = (state.pushed || {})[role];
  if (prev && prev.digest === man.digest && !opts.force) {
    /* LAN 推送成功不等于 OSS 镜像也是新的：内容未变但镜像缺失时补推一次 */
    if (anyOss(cfg) && prev.ossDigest !== man.digest) {
      log('内容未变，补推 OSS 镜像（' + man.files.length + ' 个文件）');
      const m = ossPush(cfg, man, opts.dry);
      if (!m.ok) return m;
      if (!opts.dry) {
        state.pushed[role] = Object.assign({}, prev, { ossDigest: man.digest, ossAt: new Date().toISOString() });
        atomicJson(STATE_FP, state);
      }
      log('OSS 镜像完成');
      if (!opts.dry) atomicJson(path.join(SYNC_DIR, role + '.json'), man);
      return { ok: true, via: 'oss', man: man };
    }
    log('push 跳过：内容未变（' + man.files.length + ' 个文件）');
    if (!opts.dry) atomicJson(path.join(SYNC_DIR, role + '.json'), man);
    return { ok: true, skipped: true, man: man };
  }
  if (!man.files.length) { log('push 跳过：本机没有可同步文件'); return { ok: true, skipped: true, man: man }; }
  log('待推送：' + man.files.length + ' 个文件 · digest=' + man.digest.slice(7, 19));
  const ch = decideChannel(cfg);
  let r = ch === 'lan' ? lanPush(cfg, man, opts.dry) : { ok: false, via: ch, note: '未选择 LAN' };
  if (!r.ok && ch === 'lan' && anyOss(cfg)) { log('LAN 失败，回落 OSS：' + (r.note || '')); r = ossPush(cfg, man, opts.dry); }
  if (!r.ok && ch === 'oss' && anyOss(cfg)) r = ossPush(cfg, man, opts.dry);
  if (!r.ok) return r;
  /* 本机 manifest 无论走 LAN 还是 OSS 都落一份：对端在办公网内可直接 ssh cat，不必等 OSS。 */
  if (!opts.dry) atomicJson(path.join(SYNC_DIR, role + '.json'), man);
  /* LAN 成功后再镜像一份 OSS：否则笔记本离开办公网时只能拉到旧镜像。镜像失败不回滚 LAN。 */
  let ossDigest = prev && prev.ossDigest;
  if (r.via === 'lan' && anyOss(cfg)) {
    const m = ossPush(cfg, man, opts.dry);
    if (m.ok) ossDigest = man.digest;
    else log('OSS 镜像失败（LAN 已成功，下轮补推）：' + (m.note || ''));
  } else if (r.via === 'oss') {
    ossDigest = man.digest;
  }
  if (!opts.dry) {
    state.pushed = state.pushed || {};
    state.pushed[role] = { digest: man.digest, at: man.at, via: r.via, ossDigest: ossDigest, ossAt: ossDigest === man.digest ? new Date().toISOString() : null };
    atomicJson(STATE_FP, state);
  }
  log('push 完成 · ' + r.via + (opts.dry ? '（dry-run）' : ''));
  return Object.assign({ man: man }, r);
}
function pull(cfg, state, opts) {
  const peerRole = PEER_ROLE[cfg.role];
  const prev = (state.applied || {})[peerRole];
  const known = prev && !opts.force ? prev.digest : '';
  const ch = decideChannel(cfg);
  let r = ch === 'lan' ? lanPull(cfg, peerRole, opts.dry, known) : { ok: false, via: ch, note: '未选择 LAN' };
  if (!r.ok && ch === 'lan' && anyOss(cfg)) { log('LAN 失败，回落 OSS：' + (r.note || '')); r = ossPull(cfg, peerRole, opts.dry, known); }
  if (!r.ok && ch === 'oss' && anyOss(cfg)) r = ossPull(cfg, peerRole, opts.dry, known);
  if (!r.ok) { log('pull 跳过：' + (r.note || '无对端数据')); return r; }
  if (r.skipped) { log('pull 跳过：对端内容未变（digest=' + String(r.manifest.digest).slice(7, 19) + '）'); return r; }
  if (opts.dry) { log('pull dry-run · ' + r.via); return r; }
  const man = r.manifest;
  state.applied = state.applied || {};
  state.applied[peerRole] = { digest: man.digest, at: man.at, via: r.via, pulledAt: new Date().toISOString() };
  atomicJson(STATE_FP, state);
  log('pull 完成 · ' + r.via + ' · ' + man.files.length + ' 个文件');
  return { ok: true, via: r.via, manifest: man };
}
function status(cfg) {
  const own = buildManifest(cfg.role, cfg);
  const state = loadState();
  const peerRole = PEER_ROLE[cfg.role];
  const peerState = (state.applied || {})[peerRole];
  const pushState = (state.pushed || {})[cfg.role];
  console.log(JSON.stringify({
    role: cfg.role,
    root: ROOT,
    peer: cfg.peer,
    channel: cfg.channel,
    lanReachable: lanReachable(cfg),
    ossConfigured: anyOss(cfg),
    own: { files: own.files.length, digest: own.digest, at: own.at, missing: ROLE_FILES[cfg.role].filter(f => own.files.indexOf(f) < 0) },
    pushed: pushState || null,
    applied: peerState || null
  }, null, 2));
}
function withLock(fn) {
  fs.mkdirSync(SYNC_DIR, { recursive: true, mode: 0o700 });
  try {
    const st = fs.statSync(LOCK_FP);
    if (Date.now() - st.mtimeMs < LOCK_STALE_MS) { log('已有同步在跑，跳过'); process.exit(0); }
  } catch (e) { /* 无锁 */ }
  fs.writeFileSync(LOCK_FP, String(process.pid));
  try { return fn(); } finally { try { fs.unlinkSync(LOCK_FP); } catch (e) { /* 忽略 */ } }
}

function main() {
  const argv = process.argv.slice(2);
  const cmd = argv[0] || 'status';
  const opts = { dry: argv.indexOf('--dry-run') >= 0, force: argv.indexOf('--force') >= 0, json: argv.indexOf('--json') >= 0 };
  const cfg = loadCfg();
  if (cmd === 'status') return status(cfg);
  if (['push', 'pull', 'sync'].indexOf(cmd) < 0) die('未知命令：' + cmd + '（push|pull|sync|status）');
  withLock(function () {
    const state = loadState();
    let result = { ok: true };
    if (cmd === 'push' || cmd === 'sync') result.push = push(cfg, state, opts);
    if (cmd === 'pull' || cmd === 'sync') result.pull = pull(cfg, state, opts);
    if (opts.json) console.log(JSON.stringify(result, null, 2));
    if ((result.push && result.push.ok === false) || (result.pull && result.pull.ok === false)) process.exitCode = 1;
  });
}

if (require.main === module) main();
module.exports = { LOCAL_FILES, NETWORK_FILES, HOST_ONLY, buildManifest, verifyManifest, verifyTree, applyTree, tempDir, parseJsonOut, ROLE_FILES, PEER_ROLE };
