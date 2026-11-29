'use strict';
/* 内网域名守卫（测试共用）：公开仓库不写具体组织域名，只按通用形态匹配，
 * 避免守卫本身把真实域名带进发行物。
 * 覆盖：*.xxx-inc.com / *.xxx-inc.net、codeup.<host>.com 这类内部代码平台入口。 */
const INTERNAL_DOMAIN = /(?:^|[^a-z0-9-])[a-z0-9-]+-inc\.(?:com|net)\b|codeup\.[a-z0-9-]+\.com\b/i;

function hasInternalDomain(text) {
  return INTERNAL_DOMAIN.test(String(text == null ? '' : text));
}

module.exports = { INTERNAL_DOMAIN, hasInternalDomain };