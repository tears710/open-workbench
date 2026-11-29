'use strict';
/*
 * Open Workbench · 能力快照物化（caps 判定结果 → data/_caps.js）
 *
 * 把 evaluate() 结果与页面可见性物化为 data/_caps.js（window.__SA_CAPS__），
 * file:// 页面据此做导航 / 页面 / 区块隐藏。三个写入点共用：doctor / refresh / bridge PUT /config。
 * refresh 写入的 lastRun（各组最近一次运行状态）在后续重写时原样保留。
 * 无能力数据时文件仍生成（空 caps + 全 false pages），保证 <script> 引用不 404。
 */
const fs = require('fs');
const path = require('path');
const config = require('./config');
const capsLib = require('./caps');
const pluginLib = require('./plugins');

/* 与 site.js 同款约定：OW_ROOT 允许测试/分发副本把物化落点指到自己的 data/ */
const ROOT = process.env.OW_ROOT || config.ROOT;

function doc(results, pagesArr) {
  const caps = {}, pages = {};
  for (const id of Object.keys(results || {})) caps[id] = results[id];
  for (const p of pagesArr || []) pages[p.id] = !!p.visible;
  const d = { generatedAt: new Date().toISOString(), caps, pages };
  /* 插件层与首启向导状态：随每次物化重算（读 config.json，失败不阻塞主文档） */
  try {
    const cfg = config.loadFile();
    const plugins = {};
    for (const p of capsLib.pluginsVisible(results || {}, cfg)) plugins[p.id] = p;
    d.plugins = plugins;
    const modules = {};
    for (const m of capsLib.modulesVisible(cfg)) modules[m.id] = m;
    d.modules = modules;
    d.atoms = capsLib.atomsVisible(results || {}, cfg);
    d.setup = { done: !!(cfg.setup && cfg.setup.done === true) };
  } catch (e) { /* 配置不可读时省略：前端按全 auto 兼容旧行为 */ }
  /* 外置插件包：页面/产品域声明与启停后的可见性（未安装 = 空 registry，前端不合并） */
  try {
    const reg = pluginLib.registry({ root: ROOT });
    const vis = pluginLib.visibility(reg, results || {});
    d.registry = reg;
    if (!d.plugins) d.plugins = {};
    for (const id of Object.keys(vis.pages)) {
      /* 页级开关 off 优先于包依赖判定：关掉的页面即使依赖就绪也不出导航 */
      const prev = d.plugins[id];
      d.plugins[id] = Object.assign({}, vis.pages[id], { visible: vis.pages[id].visible && !(prev && prev.mode === 'off') });
    }
  } catch (e) { d.registry = { packs: [], modules: [], pages: [] }; }
  return d;
}

function readJs(fp) {
  try {
    const m = fs.readFileSync(fp, 'utf8').match(/window\.__SA_CAPS__=([\s\S]+);\s*$/);
    return m ? JSON.parse(m[1]) : null;
  } catch (e) { return null; }
}

function materialize(results, pagesArr, extra) {
  const fp = path.join(ROOT, 'data', '_caps.js');
  const d = Object.assign(doc(results, pagesArr), extra || {});
  const prev = readJs(fp);
  if (!d.lastRun && prev && prev.lastRun) d.lastRun = prev.lastRun;
  /* data/ 目录可能被整目录清理（新装/OW_ROOT 指向空目录），物化自愈而非 ENOENT */
  fs.mkdirSync(path.dirname(fp), { recursive: true });
  const tmp = fp + '.' + process.pid + '.tmp';
  fs.writeFileSync(tmp,
    '// Open Workbench · 能力快照（caps 判定 + 受控页可见性，由 scripts/lib/capsdoc.js 物化，无凭据）\n'
    + 'window.__SA_CAPS__=' + JSON.stringify(d) + ';\n');
  fs.renameSync(tmp, fp);
  return fp;
}

module.exports = { doc, readJs, materialize };
