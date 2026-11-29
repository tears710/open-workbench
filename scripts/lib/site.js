'use strict';
/*
 * Open Workbench · 站点物化（config → data/_site.js）
 *
 * 把配置中的品牌与个人入口组物化为前端快照 data/_site.js（window.__SA_SITE__）：
 *   brand   {title, subtitle, logo}  全站侧栏品牌（core.js 注入；未配置用默认「个人本体工作台 / Personal Ontology Workbench」，logo 空 = 页面壳默认）
 *   entries [{g, links[]}]     个人入口分组（⌘K 追加 + env.html「个人」组渲染；未配置不渲染）
 *   syshost [{ico,t,use,way,rot}] 凭据托管清单（health.html 渲染；未配置整段隐藏）
 *   rootHash  仓库目录指纹（sha256 前 8 位；前端 bridgePing 与桥 /health 对账，防旧目录桥实例遮蔽）
 *
 * 无个人数据时文件仍生成（默认品牌 + 空 entries），保证 <script> 引用不 404。
 * 触发点：npm run refresh（任意组）、本地桥 PUT /config、scripts/init.js 收尾。
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const config = require('./config');
const identity = require('./identity');

/* 与 bridge.js ROOT_DIR 同款约定：OW_ROOT 允许测试/分发副本把物化落点指到自己的 data/，
 * 否则测试桥 PUT /config 会把默认站点快照写进真实仓库。 */
const ROOT = process.env.OW_ROOT || config.ROOT;

/* 仓库目录指纹：绝对路径 sha256 前 8 位。bridge.js /health 与本函数同算法，
 * 前端据此确认连到的桥属于当前工作台目录（多 checkout 时防旧桥遮蔽）。 */
function rootHash(dir) {
  return crypto.createHash('sha256').update(path.resolve(dir || ROOT)).digest('hex').slice(0, 8);
}

function doc() {
  const c = config.loadFile() || {};
  const b = c.brand || {};
  return {
    generatedAt: new Date().toISOString(),
    rootHash: rootHash(),
    brand: { title: b.title || '个人本体工作台', subtitle: b.subtitle || 'Personal Ontology Workbench', logo: b.logo || '' },
    /* 身份展示最小集：页面头像与「登录入口」文案不再写死阿里域名 */
    identity: identity.publicView(identity.resolve(config.load().login || {})),
    entries: Array.isArray(c.entries) ? c.entries : [],
    /* 环境矩阵（env.html 平台卡）：核心默认空，由 config.envSections / 业务包提供；清洗口径与 save 一致 */
    envSections: config.sanitizeEnvSections(c.envSections),
    syshost: Array.isArray(c.syshost) ? c.syshost : []
  };
}

function materialize() {
  const fp = path.join(ROOT, 'data', '_site.js');
  /* config 文件不可读的环境（如常驻 daemon 的精简 HOME）会物化出纯默认值——
   * 此时已有站点快照则跳过，防止真实品牌 / 个人入口被默认值覆盖倒退。 */
  if (!fs.existsSync(config.paths().config) && fs.existsSync(fp)) return fp;
  /* data/ 目录可能被整目录清理（新装/OW_ROOT 指向空目录），物化自愈而非 ENOENT */
  fs.mkdirSync(path.dirname(fp), { recursive: true });
  const tmp = fp + '.' + process.pid + '.tmp';
  fs.writeFileSync(tmp,
    '// Open Workbench · 站点快照（brand + entries + envSections，由 scripts/lib/site.js 物化，无凭据）\n'
    + 'window.__SA_SITE__=' + JSON.stringify(doc()) + ';\n');
  fs.renameSync(tmp, fp);
  return fp;
}

module.exports = { doc, materialize, rootHash };
