'use strict';
/*
 * 身份 Provider 解析：把「登录入口 / 身份接口 / 头像模板」收敛成一套纯函数，
 * 供 config 校验、profile 视图、bridge、whoami.py 与静态页面（data/_site.js）共用。
 *
 * provider:
 *   auto     按登录入口域名推断（留空或阿里域 → 阿里 OA 预设；其它 → 通用）
 *   oa       阿里 OA 流程：请求 <入口>/sso/login/user/info，解析 window.USER_INFO
 *   generic  通用流程：请求 identityUrl（缺省回落到登录入口本身），解析 JSON / USER_INFO
 *
 * 只做字符串与 URL 解析，不联网；凭据与 Cookie 不经过本模块。
 */
const PROVIDERS = ['auto', 'oa', 'generic'];
const DEFAULT_LOGIN = 'https://crd.example.com';
const ALI_PHOTO = 'https://work.example.com/photo/{id}.220x220.jpg';
const MAX_URL = 500;

function isAliyunHost(url) {
  let host = '';
  try { host = new URL(String(url)).hostname.toLowerCase(); } catch { return false; }
  return host === 'example.com' || host === 'example.com' ||
    host.endsWith('.example.com') || host.endsWith('.example.com');
}

function httpUrl(v) {
  const s = typeof v === 'string' ? v.trim() : '';
  if (!s || s.length > MAX_URL || /[\0\n\r\s]/.test(s)) return '';
  try {
    const u = new URL(s);
    return /^https?:$/.test(u.protocol) && u.hostname && !u.username && !u.password ? u.href : '';
  } catch { return ''; }
}

/* 头像模板必须含 {id}；空串表示未单独配置（按身份来源回落预设） */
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
  const ali = isAliyunHost(raw);
  const preset = configured === 'oa' || (configured === 'auto' && (ali || !raw));
  const provider = configured === 'auto' ? (preset ? 'oa' : 'generic') : configured;
  const loginUrl = raw || (provider === 'oa' ? DEFAULT_LOGIN : '');
  const tpl = avatarTemplate(l.avatarTemplate);
  const fallbackTpl = ali || (provider === 'oa' && !raw) ? ALI_PHOTO : '';
  return {
    configured,
    provider,
    loginUrl,
    displayName: typeof l.oaName === 'string' ? l.oaName.trim().slice(0, 60) : '',
    identityUrl: httpUrl(l.identityUrl),
    avatarTemplate: tpl || fallbackTpl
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
  PROVIDERS, DEFAULT_LOGIN, ALI_PHOTO, isAliyunHost, httpUrl, avatarTemplate,
  providerOf, resolve, avatarFor, publicView
};
