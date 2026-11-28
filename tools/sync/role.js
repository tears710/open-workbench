'use strict';
/*
 * 两机角色切分：写 config.refresh.groups 与 ~/.open-workbench/sync.json
 *
 *   node tools/sync/role.js --role macbook --peer-root "$(ssh macmini 'echo $HOME')/open-workbench"
 *   node tools/sync/role.js --role macmini --peer-host macbook.local --peer-root "$HOME/open-workbench"
 *
 * 归属原则（见 docs/business/macmini-deploy.md）：
 *   macbook  只跑本地文件相关组（微信 / 本体 / CRS / 案例 / 工业软件 / 千问案例 / 售前），其余联网组交给 MacMini；
 *   macmini  只跑办公网登录态相关组，本地文件组不跑（由 MacBook 推快照）。
 *   data（探针/健康）两机各自跑，主机的 data/health/sysstatus 永不跨机。
 */
const path = require('path');
const os = require('os');
const fs = require('fs');
const config = require('../../scripts/lib/config');

const LOCAL_GROUPS = ['data', 'wechat', 'ontology', 'crs', 'cases', 'industry', 'qwc', 'presales'];
const NETWORK_GROUPS = ['data', 'cust', 'custfiles', 'leads', 'ainews', 'relations', 'ppl', 'okr',
  'ops', 'dingtalk', 'todo', 'team', 'aitable', 'campaign', 'worklog'];

function arg(name, def) {
  const i = process.argv.indexOf('--' + name);
  return i >= 0 ? process.argv[i + 1] : def;
}
function main() {
  const role = arg('role', '');
  if (['macbook', 'macmini'].indexOf(role) < 0) {
    console.error('用法：node tools/sync/role.js --role macbook|macmini [--peer-host <host>] [--peer-root <path>] [--channel auto|lan|oss] [--dry-run]');
    process.exit(1);
  }
  const dry = process.argv.indexOf('--dry-run') >= 0;
  const groups = {};
  const enabled = role === 'macbook' ? LOCAL_GROUPS : NETWORK_GROUPS;
  const all = config.GROUPS;
  all.forEach(g => { groups[g] = enabled.indexOf(g) >= 0; });

  const home = process.env.OW_HOME || path.join(os.homedir(), '.open-workbench');
  const syncFp = path.join(home, 'sync.json');
  let sync = {};
  try { sync = JSON.parse(fs.readFileSync(syncFp, 'utf8')); } catch (e) { sync = {}; }
  /* 换角色时对端信息可能属于旧方向（路径/主机名都不再成立），清空后按参数重建 */
  if (sync.role && sync.role !== role) sync.peer = {};
  sync.role = role;
  sync.peer = sync.peer || {};
  if (arg('peer-host')) sync.peer.host = arg('peer-host');
  if (arg('peer-root')) sync.peer.root = arg('peer-root');
  sync.peer.syncDir = sync.peer.syncDir || '$HOME/.open-workbench/sync';
  if (role === 'macbook') {
    sync.peer.host = sync.peer.host || 'macmini';
    /* peer.root 必须显式给（两台机器的用户目录可能不同）；缺失时只能走 OSS 兜底 */
  }
  sync.oss = Object.assign({ bucket: '', prefix: 'open-workbench/snapshots', profile: '', bin: 'ossutil' }, sync.oss || {});
  if (arg('bucket')) sync.oss.bucket = arg('bucket');
  if (arg('prefix')) sync.oss.prefix = arg('prefix');
  if (arg('profile')) sync.oss.profile = arg('profile');
  sync.channel = arg('channel', sync.channel || 'auto');
  sync.maxFileMb = sync.maxFileMb || 20;

  console.log('角色：' + role);
  console.log('启用刷新组（' + enabled.length + '）：' + enabled.join(', '));
  console.log('关闭刷新组（' + (all.length - enabled.length) + '）：' + all.filter(g => enabled.indexOf(g) < 0).join(', '));
  console.log('同步配置：' + syncFp + ' · peer=' + (sync.peer.host || '（未设，仅 OSS）') + ' · channel=' + sync.channel);
  if (dry) { console.log('dry-run：未写入。'); return; }

  config.save({ refresh: { groups: groups } });
  fs.mkdirSync(home, { recursive: true, mode: 0o700 });
  const tmp = syncFp + '.' + process.pid + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(sync, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, syncFp);
  try { fs.chmodSync(syncFp, 0o600); } catch (e) { /* 忽略 */ }
  console.log('已写入 ' + path.join(home, 'config.json') + ' 与 ' + syncFp);
}

if (require.main === module) main();
module.exports = { LOCAL_GROUPS, NETWORK_GROUPS };
