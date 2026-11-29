'use strict';
/* 公共核心快照不含 tools/wxkey（本机微信密钥提取 / 解密工具）。
 * 各处统一从这里做可选加载：工具缺失时返回 null，由调用方降级，
 * 避免在 require 阶段直接抛 MODULE_NOT_FOUND 把整个桥/页面服务拖垮。
 * 有工具时行为与直接 require 完全一致。 */
const path = require('path');

function optional(rel) {
  try { return require(rel); } catch (e) {
    if (e && (e.code === 'MODULE_NOT_FOUND' || e.code === 'ERR_MODULE_NOT_FOUND')) return null;
    throw e;
  }
}

const build = optional('../../tools/wxkey/build.js');
const locate = optional('../../tools/wxkey/locate');

/* 工具缺失时的只读占位：字段形状与 tools/wxkey/locate.resolve() 对齐，
 * exists 全为 false，页面据此显示「本机构建不含密钥工具」，而不是报扫描失败。 */
function fallbackLocate(opts) {
  const o = opts || {};
  const workDir = o.workDir || path.join(o.home || require('os').homedir(), '.open-workbench', 'wx');
  const noAt = { path: '', exists: false };
  return {
    platform: process.platform,
    available: false,
    app: { path: '', exists: false, version: '' },
    container: { path: '', exists: false, backup: false },
    accounts: [],
    work: {
      dir: workDir,
      state: null,
      keys: Object.assign({ matched: 0, total: 0 }, noAt),
      decrypted: Object.assign({ files: 0 }, noAt),
      candidatesAt: Object.assign({}, noAt),
      clone: Object.assign({}, noAt)
    },
    snapshot: null
  };
}

module.exports = {
  build: build,
  locate: locate,
  available: !!(build || locate),
  fallbackLocate: fallbackLocate,
  optional: optional
};