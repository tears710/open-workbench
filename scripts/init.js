#!/usr/bin/env node
/**
 * init — 新环境一键初始化（npm run init）
 * 1) 初始化加密凭据库（~/.open-workbench/credentials.enc，已有则校验不覆盖）
 * 2) 从 *.example 生成缺失的 data/ 快照占位（防 <script> 404）；tools/ 配置模板不铺，
 *    缺失 = 未配置 = 对应页面隐藏，仅提示复制 .example 填写
 *    --reset：先备份既有个人快照到 .backup/init-<ts>/ 再重置为占位（用于接手他人 clone 的仓库）
 * 3) 提示刷新路径（纯静态站：npm run refresh 生成真实数据）
 */
'use strict';
const fs = require('fs');
const path = require('path');
const credctl = require('../tools/credctl');

const ROOT = path.join(__dirname, '..');
const RESET = process.argv.includes('--reset');

// [目标文件, 模板文件]（均为仓库根相对路径）
// 清单与 scripts/lib/userspace.js（切换用户归档 / 恢复）共用一份
const { SNAPSHOT_FILES, CONFIG_TEMPLATES } = require('./lib/userspace');
const config = require('./lib/config');

function ensureSnapshots() {
  const backupDir = RESET ? path.join(ROOT, '.backup', `init-${Date.now()}`) : null;
  let backedUp = 0, created = 0;

  for (const [target, example] of SNAPSHOT_FILES) {
    const tp = path.join(ROOT, target);
    const ep = path.join(ROOT, example);
    if (!fs.existsSync(ep)) continue;

    if (RESET && fs.existsSync(tp)) {
      fs.mkdirSync(backupDir, { recursive: true });
      const dest = path.join(backupDir, target);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.copyFileSync(tp, dest);
      fs.copyFileSync(ep, tp);
      backedUp++;
      continue;
    }
    if (!fs.existsSync(tp)) {
      fs.mkdirSync(path.dirname(tp), { recursive: true });
      fs.copyFileSync(ep, tp);
      created++;
    }
  }
  if (backedUp) console.log(`[init] --reset：${backedUp} 个个人快照已备份至 ${backupDir} 并重置为占位`);
  if (created) console.log(`[init] 已从模板生成 ${created} 个缺失的快照占位文件（真实数据由 npm run refresh 生成）`);
  if (!backedUp && !created) console.log('[init] 个人快照文件均已存在，未改动');
}

/* tools/ 配置模板不自动铺设：缺失 = 未配置 = 对应页面隐藏，这里只提示 */
function hintConfigTemplates() {
  const missing = CONFIG_TEMPLATES.filter(([target, example]) =>
    !fs.existsSync(path.join(ROOT, target)) && fs.existsSync(path.join(ROOT, example)));
  if (!missing.length) return;
  console.log(`[init] 未配置数据源 ${missing.length} 个（对应页面保持隐藏）：`);
  for (const [target, example] of missing) {
    console.log(`  复制 ${example} → ${target} 填写后，npm run refresh 生成数据`);
  }
}

function main() {
  console.log('[init] Open Workbench · 本地环境初始化（纯静态快照站）');
  console.log('========================================================');

  // 1) 加密凭据库（值不入仓库、不入页面；页面只展示托管状态）
  try {
    const r = credctl.init();
    console.log(`[init] 加密凭据库${r.created ? '已创建' : '已存在且校验通过'}: ${r.credFile}`);
  } catch (e) {
    console.error(`[init] 凭据库初始化失败: ${e.message}`);
    process.exit(1);
  }

  // 2) 快照占位 + 配置缺失提示
  ensureSnapshots();
  hintConfigTemplates();

  // 3) 站点快照（brand + entries → data/_site.js，页面品牌注入与个人入口渲染依赖）
  try {
    require('./lib/site').materialize();
    console.log('[init] 站点快照已物化: data/_site.js');
  } catch (e) {
    console.error(`[init] 站点快照物化失败: ${e.message}`);
  }

  // 4) 能力快照（新装机全未配置 → data/_caps.js，页面据此隐藏未开通区块；npm run doctor 可重估）
  try {
    require('./lib/capsdoc').materialize({}, []);
    console.log('[init] 能力快照已物化: data/_caps.js');
  } catch (e) {
    console.error(`[init] 能力快照物化失败: ${e.message}`);
  }

  const pages = fs.readdirSync(path.join(ROOT, 'pages')).filter(f => f.endsWith('.html'));
  console.log('--------------------------------------------------------');
  console.log('下一步：');
  console.log('  npm run refresh          # 拉取真实数据生成 data/ 快照（各源独立降级，未配置源隐藏）');
  console.log(`  双击 pages/index.html    # file:// 直开 ${pages.length} 页`);
  console.log('  npm run refresh -- --only ppl   # 可选：' + config.GROUPS.join(' | '));
}

main();
