'use strict';
/*
 * Open Workbench · 本机接入自动扫描（CLI 市场 / Agent 应用）→ health.js 快照的 scan 段
 *
 * 回答一个问题：本机装了哪些可接入的东西。注册表在 assets/models/datasource-model.js
 * （CLI_CHECKS ＋ CLI_MARKET / AGENT_APPS），此处只做发现——bin 沿 PATH ＋ 工作台补充目录
 * 解析（config.resolveBin，支持 ~/.qoder/bin 的版本目录形态），Agent 另看配置目录特征。
 * 开关持久化在 ~/.open-workbench/config.json 的 integrations 段：显式布尔值优先，
 * 缺省 = 注册表 integrated 标记（当前已接入默认开，扫描发现的其他默认关）。
 * 同名多安装：item.candidates 列出全部命中（current 标生效项），health 页下拉手动切换；
 * 切换写 config.json 的 bins.<k>，动作在 bridge 的 POST /cli/switch（仅收候选内路径）。
 * 红线：只探存在与版本号（--version 类只读参数），不跑登录态子命令、不碰凭据；
 *       未安装的项整项隐藏（不进快照，与 caps「未配置即隐藏」同口径）。
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');
const config = require('./config');
const MODEL = require('../../assets/models/datasource-model');

function nowStamp() {
  const d = new Date(), p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}
function binValue(cfg, name) {
  const b = (cfg && cfg.bins) || {};
  return b[name] || config.defaults().bins[name] || name;
}
/* 版本探测：--version 类只读子命令，取首行非空输出。失败 / 超时返回 null（不影响「已安装」判定）。 */
function probeVersion(resolved, args, timeoutMs) {
  return new Promise(resolve => {
    const t0 = Date.now();
    execFile(resolved, args || ['--version'], { timeout: timeoutMs || 8000, env: config.childEnv(), maxBuffer: 256 * 1024 },
      (err, stdout, stderr) => {
        if (err) return resolve(null);
        const line = String(stdout || stderr || '').split('\n').map(s => s.trim()).filter(Boolean)[0] || '';
        resolve({ v: line.replace(/\s+/g, ' ').slice(0, 80), ms: Date.now() - t0 });
      });
  });
}
/* 显式开关优先，缺省走注册表 integrated 默认（当前已接入＝true，市场＝false） */
function enabledOf(cfg, kind, k, integrated) {
  const map = ((cfg || {}).integrations || {})[kind];
  return typeof map === 'object' && map !== null && typeof map[k] === 'boolean' ? map[k] : !!integrated;
}
function dirExists(p) {
  const fp = config.expand(p);
  try { return fs.statSync(fp).isDirectory() ? fp : null; } catch (e) { return null; }
}
/* bins 候选逐个解析（config.bins 覆盖 ＞ 注册表名），命中即返回 */
function resolveAny(cfg, names) {
  for (const n of (names || [])) {
    const r = config.resolveBin(binValue(cfg, n) || n);
    if (r.exists) return r;
  }
  return null;
}
/* 同名多安装：页面下拉里给「来源目录」而不是整条路径，路径另作 tsub 展示 */
function candLabel(fp) {
  const hd = os.homedir();
  if (fp.indexOf(hd + '/.qoderwork/') === 0) return 'QoderWork';
  if (fp.indexOf(hd + '/.qoder/') === 0) return 'Qoder';
  if (fp.indexOf(hd + '/.local/') === 0) return '~/.local';
  if (fp.indexOf('/opt/homebrew/') === 0) return 'Homebrew';
  if (fp.indexOf('/usr/local/') === 0) return '/usr/local';
  if (fp.indexOf(hd + '/') === 0) {
    const rel = '~' + fp.slice(hd.length);
    return rel.slice(0, rel.length - path.basename(fp).length - 1);
  }
  return path.dirname(fp);
}
/* 同名标签撞车（如 ~/.qoder/bin 与插件缓存 bin 都叫 Qoder）时退回目录短路径，避免下拉无法分辨 */
function shortDir(fp) {
  const hd = os.homedir();
  let dir = path.dirname(fp);
  if (dir.indexOf(hd) === 0) dir = '~' + dir.slice(hd.length);
  return dir.length > 42 ? dir.slice(0, 18) + '…' + dir.slice(-22) : dir;
}
/* 同名 CLI 的全部安装路径：当前生效项（bins 覆盖 ＞ PATH 首选）排第一并标 current，其余按 PATH 顺序。
 * 只做文件解析、不探版本（切换校验与列表渲染都不需要起子进程）。 */
function candidates(spec, cfg) {
  const name = spec.bin || spec.k;
  const cur = config.resolveBin(binValue(cfg, name) || name);
  const real = fp => { try { return fs.realpathSync(fp); } catch (e) { return fp; } };
  const curKey = cur.exists ? real(cur.resolved) : null;
  const out = [], seen = new Set();
  const push = fp => {
    if (!fp) return;
    const key = real(fp);
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ bin: fp, label: candLabel(fp), version: null, current: key === curKey });
  };
  if (cur.exists) push(cur.resolved);
  config.resolveBins(name).forEach(push);
  const hits = {};
  out.forEach(c => { hits[c.label] = (hits[c.label] || 0) + 1; });
  out.forEach(c => { if (hits[c.label] > 1) c.label = shortDir(c.bin); });
  return out;
}
/* bins 里显式写过的值＝手动指定（留空/缺省＝自动，按默认与 PATH 解析） */
function pinnedOf(cfg, name) {
  const v = ((cfg || {}).bins || {})[name];
  return typeof v === 'string' && v.trim() !== '' && v.trim() !== name;
}
/* 忽略 bins 覆盖后的自动首选（页面「自动」项标出它会落到哪条路径，避免盲选回去） */
function autoBinOf(name) {
  const r = config.resolveBin(config.defaults().bins[name] || name);
  if (!r.exists) return '';
  const hd = os.homedir();
  return r.resolved.indexOf(hd + '/') === 0 ? '~' + r.resolved.slice(hd.length) : r.resolved;
}

/* ---------------- CLI 扫描：检测规格（CLI_CHECKS）＋ 市场候选（CLI_MARKET） ---------------- */
async function scanClis(cfg) {
  const set = MODEL.cliScanSet();
  const rows = await Promise.all(set.map(async spec => {
    const integrated = !!MODEL.cliCheck(spec.k); /* 在 CLI_CHECKS 里＝当前已接入 */
    const r = resolveAny(cfg, [spec.bin || spec.k]);
    if (!r) return null;
    const cands = candidates(spec, cfg);
    const item = {
      k: spec.k, name: spec.name, ico: spec.ico || '⌨️', group: 'cli',
      integrated, enabled: enabledOf(cfg, 'cli', spec.k, integrated),
      /* 用途分组 / 可提供的数据能力 / 登录修复目标页：均由注册表声明，页面只渲染不推断 */
      cat: spec.cat || 'other', caps: Array.isArray(spec.caps) ? spec.caps : [],
      /* adapter＝有登录态检测规格（CLI_CHECKS）；市场候选只探存在与版本，标「暂不支持接入」 */
      adapter: integrated,
      fix: spec.fix || '', fixCmd: spec.fixCmd || '', fixHref: spec.fixHref || '',
      bin: r.resolved, version: null,
      pinned: pinnedOf(cfg, spec.bin || spec.k),
      autoBin: autoBinOf(spec.bin || spec.k),
      /* 同名多安装：页面据此出下拉手动切换（单安装时只有一项，UI 仍显示路径） */
      candidates: cands
    };
    /* 已接入项的登录态由 checkCli 检测，版本号只补在市场项上（省时；已接入项身份已在检测行里） */
    if (!integrated && cands.length <= 1) {
      const v = await probeVersion(r.resolved, spec.ver).catch(() => null);
      item.version = v ? v.v : null;
    }
    /* 多安装时逐个探版本（并发），帮用户决定切到哪一个；current 项的版本补到 version 列 */
    if (cands.length > 1) {
      await Promise.all(cands.map(async c => {
        const v = await probeVersion(c.bin, spec.ver).catch(() => null);
        c.version = v ? v.v : null;
        c.ver = verShort(c.version);
      }));
      const cur = cands.filter(c => c.current)[0] || cands[0];
      /* 版本列保留完整首行（下游断言与展示都按原样）；下拉标签才用 c.ver 取数字段 */
      item.version = cur ? (cur.version || cur.ver || null) : null;
    }
    return item;
  }));
  return { items: rows.filter(Boolean), checkedAt: nowStamp() };
}

/* ---------------- Agent 应用扫描：bin ＋ 配置目录特征 ---------------- */
async function scanAgents(cfg) {
  const rows = await Promise.all(MODEL.agentApps().map(async spec => {
    const r = resolveAny(cfg, spec.bins || [spec.k]);
    const cfgDir = (spec.cfgDirs || []).map(dirExists).filter(Boolean)[0] || null;
    if (!r && !cfgDir) return null;
    const item = {
      k: spec.k, name: spec.name, ico: spec.ico || '🤖', group: 'agent',
      integrated: spec.integrated === true, enabled: enabledOf(cfg, 'agent', spec.k, spec.integrated === true),
      bin: r ? r.resolved : '', cfgDir, version: null, viaDir: !r
    };
    if (r) {
      const v = await probeVersion(r.resolved, spec.ver).catch(() => null);
      item.version = v ? v.v : null;
    }
    return item;
  }));
  return { items: rows.filter(Boolean), checkedAt: nowStamp() };
}

/* 市场项开启后进 CLI 表的检测行：状态 = 已安装，身份 = 版本号（探测不到只记已安装，不算故障） */
function toCliRow(item) {
  return {
    k: item.k, name: item.name, ico: item.ico || '⌨️', group: 'cli', market: true,
    status: 'ok', ms: 0, via: path.basename(item.bin || item.k) + ' --version',
    identity: item.version ? [{ label: '版本', value: item.version }] : [],
    note: item.version ? '' : '已安装（版本探测失败，不影响接入）',
    fix: '', fixCmd: '', checkedAt: nowStamp()
  };
}

/* 下拉里的版本号只取数字段（完整首行留给版本列） */
function verShort(v) {
  const m = /(\d+\.\d+(?:\.\d+)*)/.exec(String(v || ''));
  return m ? m[1] : '';
}

async function scanAll(cfg) {
  const [cli, agents] = await Promise.all([scanClis(cfg), scanAgents(cfg)]);
  return { cli: cli.items, agents: agents.items, checkedAt: nowStamp() };
}

module.exports = { scanClis, scanAgents, scanAll, enabledOf, probeVersion, toCliRow, candidates, nowStamp };
