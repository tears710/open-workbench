'use strict';
/*
 * 身份 Provider 解析：把「登录入口 / 身份接口 / 头像模板」收敛成一套纯函数，
 * 供 config 校验、profile 视图、bridge、whoami.py 与静态页面（data/_site.js）共用。
 *
 * provider:
 *   auto     按登录入口域名推断（命中配置的会话域 → oa；否则 → 通用）
 *   oa       组织 OA 流程：请求 <入口>/sso/login/user/info，解析 window.USER_INFO
 *   generic  通用流程：请求 identityUrl（缺省回落到登录入口本身），解析 JSON / USER_INFO
 *
 * 只做字符串与 URL 解析，不联网；凭据与 Cookie 不经过本模块。默认不内置任何组织域名。
 */
const PROVIDERS = ['auto', 'oa', 'generic'];
const MAX_URL = 500;

/* 会话域匹配：只按调用方提供的后缀清单判断（配置驱动），不内置任何组织域 */
function isAliyunHost(url, domains) {
  let host = '';
  try { host = new URL(String(url)).hostname.toLowerCase(); } catch { return false; }
  const list = Array.isArray(domains) ? domains : [];
  return list.some(function (d) {
    const s = String(d || '').toLowerCase().replace(/^\.+/, '');
    return !!s && (host === s || host.endsWith('.' + s));
  });
}

/* 会话 Cookie 生效后缀：host + eTLD+1（常见二级后缀单独处理，避免把公共后缀当域）。
 * config 迁移（login.domains）与 profile / bridge 的 Cookie 域共用这一处口径。 */
const SECOND_LEVEL = ['co.uk', 'org.uk', 'ac.uk', 'com.cn', 'net.cn', 'org.cn', 'gov.cn', 'edu.cn',
  'com.hk', 'com.tw', 'co.jp', 'co.kr', 'com.sg', 'com.au', 'com.br'];
function domainsForUrl(url) {
  let host = '';
  try { host = new URL(String(url)).hostname.toLowerCase(); } catch (e) { return []; }
  if (!host || host === 'localhost' || /^\d+(\.\d+){3}$/.test(host)) return host && host !== 'localhost' ? [host] : [];
  const labels = host.split('.');
  const out = [host];
  if (labels.length >= 3) {
    const last2 = labels.slice(-2).join('.');
    const reg = SECOND_LEVEL.includes(last2) ? labels.slice(-3).join('.') : last2;
    if (reg !== host) out.push(reg);
  }
  return Array.from(new Set(out));
}

function httpUrl(v) {
  const s = typeof v === 'string' ? v.trim() : '';
  if (!s || s.length > MAX_URL || /[\0\n\r\s]/.test(s)) return '';
  try {
    const u = new URL(s);
    return /^https?:$/.test(u.protocol) && u.hostname && !u.username && !u.password ? u.href : '';
  } catch { return ''; }
}

/* 头像模板必须含 {id}；空串表示未配置（不渲染头像），非法模板返回 null 由调用方拒绝 */
function avatarTemplate(v) {
  const s = typeof v === 'string' ? v.trim() : '';
  if (!s) return '';
  if (s.length > MAX_URL || !/\{id\}/.test(s)) return null;
  return httpUrl(s.replace(/\{id\}/g, '0')) ? s : null;
}

function providerOf(v, fallback) {
  const s = typeof v === 'string' ? v.trim().toLowerCase() : '';
  return PROVIDERS.indexOf(s) >= 0 ? s : (fallback || 'auto');
}

function resolve(login) {
  const l = login || {};
  const configured = providerOf(l.provider, 'auto');
  const raw = typeof l.oaUrl === 'string' ? l.oaUrl.trim() : '';
  const ali = isAliyunHost(raw, l.domains);
  const preset = configured === 'oa' || (configured === 'auto' && ali);
  const provider = configured === 'auto' ? (preset ? 'oa' : 'generic') : configured;
  const tpl = avatarTemplate(l.avatarTemplate);
  return {
    configured,
    provider,
    loginUrl: raw,
    displayName: typeof l.oaName === 'string' ? l.oaName.trim().slice(0, 60) : '',
    identityUrl: httpUrl(l.identityUrl),
    avatarTemplate: tpl || ''
  };
}

function avatarFor(empId, r) {
  if (!empId) return '';
  const tpl = typeof r === 'string' ? r : (r && r.avatarTemplate);
  return tpl ? String(tpl).replace(/\{id\}/g, encodeURIComponent(String(empId))) : '';
}

/* 出站到静态页面的最小视图：不含登录入口与身份接口，页面只需要展示名与头像模板 */
function publicView(r) {
  return { provider: r.provider, displayName: r.displayName, avatarTemplate: r.avatarTemplate };
}

module.exports = {
  PROVIDERS, SECOND_LEVEL, domainsForUrl, httpUrl, avatarTemplate, isAliyunHost,
  providerOf, resolve, avatarFor, publicView
};
