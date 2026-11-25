'use strict';
/* Open Workbench · 微信源前置门禁（wxprecheck）：先扫描、后执行
 *
 * 三项门禁，任一不过则微信源整体跳过（不阻塞钉钉源）：
 *   ① client  端侧存在：微信客户端已安装（/Applications 或 ~/Applications）
 *   ② login   端侧登录：账号数据目录存在且近期活跃（目录 mtime ≤ loginFreshH 小时）
 *   ③ data    数据完备：wxdump 产物目录（config ontology.wechatDir）内 graph_data.json 存在、
 *             节点/边数达阈值、构建时间在 maxAgeDays 天内
 * 结果随物化落 data/ontology.js 的 sourceStatus.wechat，前端据此给修复指引。
 * 全部为只读探测；探针可经 opts 注入（测试用桩）。
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const APP_CANDIDATES = ['/Applications/WeChat.app', path.join(os.homedir(), 'Applications', 'WeChat.app')];
/* 微信 4.x macOS 账号数据目录候选（含 App Store 沙盒变体；实施口径：任一存在即视为有端侧数据） */
const DATA_DIR_CANDIDATES = [
  '~/Library/Containers/com.tencent.xinWeChat/Data/Documents/xwechat_files',
  '~/Library/Containers/com.tencent.xinWeChat/Data/Library/Application Support/com.tencent.xinWeChat',
  '~/Library/Application Support/WeChat',
  '~/Documents/xwechat_files'
];
const MIN_NODES = 50, MIN_EDGES = 50;

function expand(p) { return String(p || '').replace(/^~(?=$|\/)/, os.homedir()); }

function processRunning(name) {
  try {
    execFileSync('pgrep', ['-x', name], { stdio: 'ignore', timeout: 5000 });
    return true;
  } catch (e) { return false; }
}
function dirFresh(dir, hours) {
  try {
    const st = fs.statSync(dir);
    return (Date.now() - st.mtimeMs) <= hours * 3600 * 1000;
  } catch (e) { return false; }
}
function graphStats(fp) {
  let j;
  try { j = JSON.parse(fs.readFileSync(fp, 'utf8')); } catch (e) { return { error: 'graph_data.json 不存在或不是合法 JSON' }; }
  const nodes = Array.isArray(j.nodes) ? j.nodes.length : 0;
  const edges = Array.isArray(j.links) ? j.links.length : (Array.isArray(j.edges) ? j.edges.length : 0);
  const at = j.generatedAt || j.updated || j.updatedAt || j.builtAt || '';
  return { nodes, edges, at, version: j.version || j.v || '' };
}

/* opts: { wechatDir, maxAgeDays, probes: { appExists, running, dataDirs } }（测试注入） */
function check(opts) {
  opts = opts || {};
  const probes = opts.probes || {};
  const maxAgeDays = Number(opts.maxAgeDays) > 0 ? Number(opts.maxAgeDays) : 7;
  const checks = [];

  const appExists = probes.appExists !== undefined ? probes.appExists : APP_CANDIDATES.some(p => fs.existsSync(p));
  checks.push({ k: 'client', ok: !!appExists, note: appExists ? '微信客户端已安装' : '未找到 /Applications/WeChat.app' });

  const running = probes.running !== undefined ? probes.running : processRunning('WeChat');
  const dirs = probes.dataDirs || DATA_DIR_CANDIDATES.map(expand);
  const freshDir = dirs.filter(d => dirFresh(d, 48))[0] || '';
  const loginOk = running || !!freshDir;
  checks.push({
    k: 'login', ok: loginOk,
    note: loginOk
      ? (running ? '微信进程在线（端侧已登录）' : '账号数据目录近期活跃：' + freshDir.replace(os.homedir(), '~'))
      : '微信进程不在线且账号数据目录无近期活动——启动微信并保持登录后重试'
  });

  const dir = String(opts.wechatDir || '').trim();
  if (!dir) {
    checks.push({ k: 'data', ok: false, note: '未配置 ontology.wechatDir（wxdump 产物目录）：node scripts/setup.js set ontology.wechatDir <路径>' });
  } else {
    const abs = expand(dir);
    if (!fs.existsSync(abs)) {
      checks.push({ k: 'data', ok: false, note: 'wxdump 产物目录不存在：' + dir });
    } else {
      const st = graphStats(path.join(abs, 'graph_data.json'));
      if (st.error) checks.push({ k: 'data', ok: false, note: st.error + '——先在 wxdump 侧跑 build_graph.py' });
      else if (st.nodes < MIN_NODES || st.edges < MIN_EDGES)
        checks.push({ k: 'data', ok: false, note: 'graph_data.json 规模不足（节点 ' + st.nodes + ' / 边 ' + st.edges + '，阈值 ' + MIN_NODES + '/' + MIN_EDGES + '），聊天记录可能未解密完备' });
      else {
        const age = st.at ? (Date.now() - new Date(String(st.at).replace(' ', 'T')).getTime()) / 86400000 : NaN;
        if (!isFinite(age)) checks.push({ k: 'data', ok: true, note: 'graph 节点 ' + st.nodes + ' / 边 ' + st.edges + '（无构建时间戳，不判新鲜度）' });
        else if (age > maxAgeDays) checks.push({ k: 'data', ok: false, note: 'graph_data.json 已 ' + Math.round(age) + ' 天未更新（阈值 ' + maxAgeDays + ' 天）——重跑 wxdump watcher / build_graph.py' });
        else checks.push({ k: 'data', ok: true, note: 'graph 节点 ' + st.nodes + ' / 边 ' + st.edges + ' · 构建于 ' + Math.round(age * 10) / 10 + ' 天前' });
      }
    }
  }

  return { ok: checks.every(c => c.ok), checks: checks, checkedAt: new Date().toISOString() };
}

module.exports = { check, APP_CANDIDATES, DATA_DIR_CANDIDATES, MIN_NODES, MIN_EDGES };
