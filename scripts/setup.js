#!/usr/bin/env node
'use strict';
/*
 * Open Workbench · 非交互配置 CLI（Agent / 脚本改配置的受控入口，不手写 JSON）
 *
 *   node scripts/setup.js get [key]            key 支持 a.b.c 点路径；缺省输出生效配置全量
 *   node scripts/setup.js set <key> <value>    value 为 JSON 字面量或裸字符串（ bins.python3 /usr/bin/python3 ）
 *   node scripts/setup.js feature <id> <on|off|auto>          features 整段替换语义，此处自动合并现值
 *   node scripts/setup.js probes add <json> | remove <k>      清洗规则与设置页一致（k 不可占用内置健康键）
 *   node scripts/setup.js entries add <json> | remove <g>     {g, links:[{t,url,d,ico,tbd}]}
 *   node scripts/setup.js syshost add <json> | remove <t>     {t, use, ico?, way?, rot?}
 *
 * 全部写入走 config.save() 白名单（sanitize）；成功后自动重跑 doctor 物化 _caps.js / _site.js，
 * 输出始终为单行 JSON：{ok, cmd, ...} / {ok:false, error}。
 */
const { spawnSync } = require('child_process');
const path = require('path');
const config = require('./lib/config');

const MODEL = require(path.join(config.ROOT, 'assets/models/datasource-model'));
const PLUGINS = require(path.join(config.ROOT, 'assets/models/plugins-model')).plugins;

function out(obj) { console.log(JSON.stringify(obj)); }
function fail(error, usage) {
  out(Object.assign({ ok: false, error }, usage ? { usage: USAGE } : {}));
  process.exitCode = 1;
  return null;
}
const USAGE = [
  'node scripts/setup.js get [key]',
  'node scripts/setup.js set <key> <json|string>',
  'node scripts/setup.js feature <id> <on|off|auto>',
  'node scripts/setup.js plugin <id> <on|off|auto>',
  'node scripts/setup.js mcp-register ontology   把本体 MCP（stdio）注册进 Qoder 宿主 settings.json（需 mcp.hostWrite=true）',
  'node scripts/setup.js probes add <json>|remove <k>',
  'node scripts/setup.js entries add <json>|remove <g>',
  'node scripts/setup.js syshost add <json>|remove <t>'
].join(' | ');

/* 解析 value：优先 JSON（对象/数组/数字/布尔），失败则当裸字符串 */
function parseValue(raw) {
  try { return JSON.parse(raw); } catch (e) { return raw; }
}

/* set 允许的键 → patch 构造器（数组段不走 set，用专门子命令保证增量语义） */
function buildSetPatch(key, val) {
  const m = /^(bins|browser|refresh|security|brand|devata|agentloop|ontology)\.(.+)$/.exec(key);
  if (!m) return { err: 'set 仅支持 bins.* / browser.* / refresh.* / security.* / brand.* / devata.* / agentloop.* / ontology.*（数组段请用 probes/entries/syshost 子命令）' };
  const seg = m[1], sub = m[2];
  if (seg === 'bins') {
    if (!(sub in config.defaults().bins)) return { err: '未知 bins 键：' + sub + '（可选：' + Object.keys(config.defaults().bins).join(' / ') + '）' };
    if (typeof val !== 'string') return { err: 'bins.' + sub + ' 需要字符串' };
    return { patch: { bins: { [sub]: val } } };
  }
  if (seg === 'browser') {
    if (!['cdp', 'chromeProfile'].includes(sub)) return { err: 'browser 仅支持 cdp / chromeProfile' };
    return { patch: { browser: { [sub]: val } } };
  }
  if (seg === 'refresh') {
    const gm = /^(groups|timeoutSec)\.(\w+)$/.exec(sub);
    if (!gm) return { err: 'refresh 需 groups.<组名> 或 timeoutSec.<组名>（组：' + config.GROUPS.join(' / ') + '）' };
    if (!config.GROUPS.includes(gm[2])) return { err: '未知刷新组：' + gm[2] };
    if (gm[1] === 'groups') {
      if (typeof val !== 'boolean') return { err: 'refresh.groups.' + gm[2] + ' 需要 boolean' };
      return { patch: { refresh: { groups: { [gm[2]]: val } } } };
    }
    const n = Number(val);
    if (!isFinite(n) || n < 10 || n > 7200) return { err: 'refresh.timeoutSec.' + gm[2] + ' 需在 10–7200 之间' };
    return { patch: { refresh: { timeoutSec: { [gm[2]]: Math.round(n) } } } };
  }
  if (seg === 'security') {
    if (sub !== 'cookieDomains' || !Array.isArray(val)) return { err: 'security 仅支持 cookieDomains（JSON 字符串数组）' };
    return { patch: { security: { cookieDomains: val } } };
  }
  if (seg === 'brand') {
    if (!['title', 'subtitle'].includes(sub)) return { err: 'brand 仅支持 title / subtitle' };
    if (typeof val !== 'string') return { err: 'brand.' + sub + ' 需要字符串' };
    return { patch: { brand: { [sub]: val } } };
  }
  /* devata / agentloop / ontology */
  if (seg === 'ontology') {
    if (!['wechatDir', 'maxAgeDays'].includes(sub)) return { err: 'ontology 仅支持 wechatDir / maxAgeDays' };
    return { patch: { ontology: { [sub]: val } } };
  }
  const okSubs = seg === 'devata' ? ['groupId', 'poolId', 'viewId'] : ['pilotConfig', 'views'];
  if (!okSubs.includes(sub)) return { err: seg + ' 仅支持 ' + okSubs.join(' / ') };
  if (sub === 'views' && !Array.isArray(val)) return { err: 'agentloop.views 需要 JSON 数组' };
  return { patch: { [seg]: { [sub]: val } } };
}

/* 文件现值（非合并默认）：数组段以用户文件为基底，避免把内置默认重复写回 */
function fileNow() { return config.readJson(config.paths().config) || {}; }

/* 特性 id 对照能力注册表校验，写错 id 直接报错（不静默丢） */
const KNOWN_FEATURE_IDS = MODEL.caps.map(c => c.id);
/* 插件 id 对照插件注册表；core 插件（驾驶舱/个人中心/系统设置）不可关闭 */
const KNOWN_PLUGIN_IDS = PLUGINS.map(p => p.id);

function runDoctorSummary() {
  const r = spawnSync(process.execPath, [path.join(config.ROOT, 'scripts', 'doctor.js'), '--json'], {
    encoding: 'utf8', timeout: 60000, maxBuffer: 8 * 1024 * 1024
  });
  try {
    const j = JSON.parse(r.stdout);
    const n = s => j.caps.filter(c => c.state === s).length;
    return { ok: true, capsReady: n('ok'), unconfigured: n('unconfigured'), disabled: n('disabled'), pagesVisible: (j.pages || []).filter(p => p.visible).map(p => p.id) };
  } catch (e) {
    return { ok: false, note: 'doctor 物化未产出 JSON（配置已保存）：' + String((r.stderr || e.message || '')).split('\n')[0].slice(0, 120) };
  }
}

function main() {
  const argv = process.argv.slice(2);
  const cmd = argv[0];

  if (cmd === 'get') {
    const eff = config.loadFile();
    if (argv[1]) {
      const v = argv[1].split('.').reduce((o, k) => (o && typeof o === 'object' ? o[k] : undefined), eff);
      if (v === undefined) return fail('未找到配置键：' + argv[1]);
      return out({ ok: true, cmd: 'get', key: argv[1], value: v });
    }
    return out({ ok: true, cmd: 'get', config: eff });
  }

  if (cmd === 'set') {
    if (argv.length < 3) return fail('用法：set <key> <value>', true);
    const built = buildSetPatch(argv[1], parseValue(argv.slice(2).join(' ')));
    if (built.err) return fail(built.err);
    const next = config.save(built.patch);
    return out({ ok: true, cmd: 'set', key: argv[1], doctor: runDoctorSummary(), updatedAt: next.updatedAt });
  }

  if (cmd === 'feature') {
    const id = argv[1], mode = argv[2];
    if (!id || !mode) return fail('用法：feature <id> <on|off|auto>', true);
    if (!['on', 'off', 'auto'].includes(mode)) return fail('feature 模式只支持 on / off / auto');
    if (!KNOWN_FEATURE_IDS.includes(id)) return fail('未知能力 id：' + id + '（可选：' + KNOWN_FEATURE_IDS.join(' / ') + '）');
    const features = Object.assign({}, fileNow().features);
    features[id] = mode;
    const next = config.save({ features });
    return out({ ok: true, cmd: 'feature', id, mode, doctor: runDoctorSummary(), updatedAt: next.updatedAt });
  }

  if (cmd === 'plugin') {
    const id = argv[1], mode = argv[2];
    if (!id || !mode) return fail('用法：plugin <id> <on|off|auto>', true);
    if (!['on', 'off', 'auto'].includes(mode)) return fail('plugin 模式只支持 on / off / auto');
    const pl = PLUGINS.filter(p => p.id === id)[0];
    if (!pl) return fail('未知插件 id：' + id + '（可选：' + KNOWN_PLUGIN_IDS.join(' / ') + '）');
    if (pl.core && mode === 'off') return fail('插件「' + id + '」为核心页，不可关闭');
    const plugins = Object.assign({}, fileNow().plugins);
    plugins[id] = mode;
    const next = config.save({ plugins });
    return out({ ok: true, cmd: 'plugin', id, mode, doctor: runDoctorSummary(), updatedAt: next.updatedAt });
  }

  if (cmd === 'mcp-register') {
    if (argv[1] !== 'ontology') return fail('mcp-register 仅支持 ontology（本体 MCP stdio 服务）', true);
    const entry = path.join(config.ROOT, 'scripts', 'lib', 'ontology-mcp', 'index.js');
    const MCP = require('./lib/mcp');
    const r = MCP.writeServer('host', 'sa-ontology', 'set', { command: process.execPath, args: [entry], type: 'stdio' });
    return out(Object.assign({ ok: !!r.ok, cmd: 'mcp-register', name: 'sa-ontology' }, r));
  }

  if (cmd === 'probes' || cmd === 'entries' || cmd === 'syshost') {
    const sub = argv[1];
    const now = fileNow();
    if (sub === 'add') {
      const item = parseValue(argv.slice(2).join(' '));
      const list = now[cmd] || [];
      const patch = { [cmd]: list.concat([item]) };
      const next = config.save(patch);
      const kept = next[cmd] || [];
      if (kept.length === list.length) return fail('添加被清洗规则拒绝（字段不合法或超出上限 20/30 条），现值未变');
      return out({ ok: true, cmd: cmd + ' add', count: kept.length, doctor: runDoctorSummary(), updatedAt: next.updatedAt });
    }
    if (sub === 'remove') {
      const key = argv[2];
      if (!key) return fail('用法：' + cmd + ' remove <' + (cmd === 'probes' ? 'k' : cmd === 'entries' ? 'g' : 't') + '>', true);
      const list = now[cmd] || [];
      const field = cmd === 'probes' ? 'k' : cmd === 'entries' ? 'g' : 't';
      const nextList = list.filter(it => it && it[field] !== key);
      if (nextList.length === list.length) return fail('未找到 ' + field + '=' + key);
      const next = config.save({ [cmd]: nextList });
      return out({ ok: true, cmd: cmd + ' remove', removed: key, count: (next[cmd] || []).length, doctor: runDoctorSummary(), updatedAt: next.updatedAt });
    }
    return fail('用法：' + cmd + ' add <json> | remove <key>', true);
  }

  return fail('未知命令：' + (cmd || '(空)'), true);
}

try {
  main();
} catch (e) {
  console.log(JSON.stringify({ ok: false, error: String((e && e.message) || e).slice(0, 200) }));
  process.exitCode = 1;
}
