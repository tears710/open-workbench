'use strict';
/*
 * Open Workbench · 用户 profile（身份 + Cookie 来源 + 手工凭据），仅 bridge / refresh 进程读写
 *
 * ~/.open-workbench/active.json                 当前登录用户 {empId, at}
 * ~/.open-workbench/users/<empId>/profile.json  {version,user,source,session,prefs}（0600，目录 0700）
 *
 * 内网平台共用一份 OA 登录态 Cookie：只存一份 session {value, domains, updatedAt, lastCheck}，
 * domains 为白名单后缀（个人中心按 OA 系统链接推导或手工填写），取数时对其下所有平台生效；只校验一次（OA 身份）。
 * 红线：publicView() 是唯一出站视图——cookie 值只给掩码（前 4 位…共 N 字符），绝不回显明文。
 */
const fs = require('fs');
const path = require('path');
const config = require('./config');
const identity = require('./identity');

const EMP_RE = /^[A-Za-z0-9_-]{1,32}$/;
const DOMAIN_RE = /^[a-z0-9.-]+$/;
const MAX_COOKIE = 16 * 1024;
/* cdp = 工作台专用浏览器（scripts/lib/cdp.js）：经调试端口取会话，免系统权限 */
const MODES = ['chrome', 'manual', 'auto', 'cdp'];
const BROWSERS = ['chrome', 'chromium', 'edge', 'brave', 'vivaldi'];
const OA_DEFAULT = identity.DEFAULT_LOGIN;
const USER_KEYS = ['empId', 'nick', 'realName', 'avatar', 'avatarAlt', 'dept', 'deptShort', 'deptNo', 'bu', 'email', 'job',
  'isManager', 'crdUserId', 'loginAt', 'verifiedAt'];

function validEmp(id) { return typeof id === 'string' && EMP_RE.test(id); }
function userDir(empId) {
  if (!validEmp(empId)) throw new Error('工号不合法');
  return path.join(config.paths().users, empId);
}
function profileFile(empId) { return path.join(userDir(empId), 'profile.json'); }

/* ---------- 当前用户 ---------- */
function activeGet() {
  const a = config.readJson(config.paths().active);
  return a && validEmp(a.empId) ? a : null;
}
function activeSet(empId) {
  if (!validEmp(empId)) throw new Error('工号不合法');
  config.secureWrite(config.paths().active, JSON.stringify({ empId, at: new Date().toISOString() }, null, 2));
}
function activeClear() { try { fs.unlinkSync(config.paths().active); } catch (e) { /* 已无 */ } }

/* ---------- profile 读写 ---------- */
function blank(empId) {
  const cfg = config.load();
  return {
    version: 1,
    user: { empId },
    login: { oaUrl: cfg.login.oaUrl || '', oaName: cfg.login.oaName || '', domains: cfg.login.domains || [] },
    source: { mode: 'chrome', browser: cfg.browser.browser || 'chrome', chromeProfile: cfg.browser.chromeProfile || 'Default' },
    session: null, prefs: {}
  };
}
/* 旧版按域存的 cookies：内网 Cookie 共享，取 CRD 那份（缺失取任一份）并入 session，旧键丢弃 */
function migrate(p) {
  if (p.cookies && typeof p.cookies === 'object') {
    if (!p.session) {
      const doms = Object.keys(p.cookies).filter(d => p.cookies[d] && p.cookies[d].value);
      const d = doms.includes('crd.example.com') ? 'crd.example.com' : doms[0];
      if (d) p.session = { value: p.cookies[d].value, domains: cookieDomains(), updatedAt: p.cookies[d].updatedAt || null, lastCheck: p.cookies[d].lastCheck || null };
    }
    delete p.cookies;
  }
  return p;
}
function load(empId) {
  const p = config.readJson(profileFile(empId));
  if (!p || typeof p !== 'object') return null;
  p.user = p.user || { empId }; p.source = p.source || { mode: 'chrome', chromeProfile: 'Default' };
  if (!p.source.browser) p.source.browser = config.load().browser.browser || 'chrome';
  p.prefs = p.prefs || {};
  migrate(p);
  p.session = p.session && typeof p.session === 'object' ? p.session : null;
  return p;
}
function loadOrBlank(empId) { return load(empId) || blank(empId); }
function save(empId, prof) {
  const dir = userDir(empId);
  config.ensureDir(config.paths().users);
  config.ensureDir(dir);
  prof.version = 1;
  config.secureWrite(path.join(dir, 'profile.json'), JSON.stringify(prof, null, 2));
}
function activeProfile() {
  const a = activeGet();
  if (!a) return null;
  const p = load(a.empId);
  return p ? { empId: a.empId, profile: p } : null;
}

/* ---------- 输入校验与解析 ---------- */
/* 共享会话的生效范围：白名单后缀（系统设置 · 安全），只收 [a-z0-9.-] */
function cookieDomains() {
  const list = (config.load().security || {}).cookieDomains || ['example.com', 'example.com'];
  return cleanDomains(list);
}
function cleanDomains(list) {
  const arr = typeof list === 'string' ? list.split(/[\s,]+/) : list;
  return Array.from(new Set((Array.isArray(arr) ? arr : []).map(d => String(d || '').trim().toLowerCase().replace(/^\.+/, ''))
    .filter(d => d && d.length <= 120 && DOMAIN_RE.test(d) && !d.includes('..'))));
}
/* 会话 Cookie 生效后缀：显式配置优先；否则由 OA 链接推导（host + eTLD+1，常见二级后缀单独处理） */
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
    out.push(SECOND_LEVEL.includes(last2) && labels.length >= 4 ? labels.slice(-3).join('.') : last2);
  }
  return Array.from(new Set(out));
}
function isAliyunHost(url) { return identity.isAliyunHost(url); }
function loginView(prof) {
  const cfg = config.load();
  const l = prof.login || {};
  const c = cfg.login || {};
  const r = identity.resolve({
    provider: l.provider || c.provider,
    oaUrl: l.oaUrl || c.oaUrl || '',
    oaName: l.oaName || c.oaName,
    identityUrl: l.identityUrl != null ? l.identityUrl : c.identityUrl,
    avatarTemplate: l.avatarTemplate != null ? l.avatarTemplate : c.avatarTemplate
  });
  return {
    oaUrl: r.loginUrl,
    oaName: r.displayName,
    domains: l.domains && l.domains.length ? l.domains : (c.domains || []),
    checkUrl: l.checkUrl || c.checkUrl || '',
    provider: r.configured,
    identityUrl: r.identityUrl,
    avatarTemplate: l.avatarTemplate != null ? l.avatarTemplate : (c.avatarTemplate || '')
  };
}
/* 三种粘贴格式：「Cookie: a=b; c=d」请求头 / 「a=b; c=d」/ DevTools 导出 JSON 数组 [{name,value,domain}] */
function parseCookieInput(text) {
  let s = String(text || '').trim();
  if (!s) return { pairs: [], header: '' };
  let pairs = [];
  if (s[0] === '[' || s[0] === '{') {
    let arr;
    try { arr = JSON.parse(s); } catch (e) { throw new Error('JSON 解析失败'); }
    if (!Array.isArray(arr)) arr = Array.isArray(arr.cookies) ? arr.cookies : [arr];
    pairs = arr.filter(c => c && typeof c.name === 'string' && c.value != null)
      .map(c => [c.name.trim(), String(c.value)]);
  } else {
    s = s.replace(/^cookie\s*:\s*/i, '').replace(/[\r\n]+/g, '; ');
    pairs = s.split(';').map(x => x.trim()).filter(Boolean).map(x => {
      const i = x.indexOf('=');
      return i > 0 ? [x.slice(0, i).trim(), x.slice(i + 1).trim()] : null;
    }).filter(Boolean);
  }
  const seen = new Set(), out = [];
  for (const [n, v] of pairs) {
    if (!n || !/^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/.test(n) || /[;\r\n\0]/.test(v)) continue;
    if (seen.has(n)) continue;
    seen.add(n); out.push([n, v]);
  }
  return { pairs: out, header: out.map(([n, v]) => n + '=' + v).join('; ') };
}
function mask(v) {
  const s = String(v || '');
  if (!s) return '';
  return s.slice(0, 4) + '…共 ' + s.length + ' 字符';
}
function cookieNames(v) { return parseCookieInput(v).pairs.map(p => p[0]); }

/* ---------- 平台清单（只读展示：共享会话覆盖哪些平台、续期入口） ---------- */
function platforms() {
  const j = config.readJson(path.join(config.ROOT, 'config', 'platforms.json'));
  return (j && Array.isArray(j.platforms)) ? j.platforms : [];
}
/* 当前用户 OA 的会话覆盖平台：阿里系沿用 platforms.json，其它公司只展示自填 OA */
function platformsFor(prof) {
  const l = loginView(prof || {});
  if (isAliyunHost(l.oaUrl) || !l.oaUrl) return platforms();
  let host = '';
  try { host = new URL(l.oaUrl).hostname; } catch (e) { host = ''; }
  return [{ key: 'oa', name: l.oaName || host || 'OA', domain: host, renew: l.oaUrl, usedBy: [] }];
}
/* 共享会话状态：手工值看最近校验；未配置手工值时按来源判定“取自 Chrome / 未配置” */
function sessionState(prof) {
  const s = prof && prof.session;
  const lc = s && s.lastCheck;
  if (s && s.value) {
    if (lc && lc.ok === false) return 'bad';
    if (lc && lc.ok === true) return 'ok';
    return 'set';
  }
  if (['manual', 'cdp'].includes(((prof && prof.source) || {}).mode)) return 'unset';
  if (lc && lc.ok === false) return 'bad';
  if (lc && lc.ok === true) return 'chrome-ok';
  return 'chrome';
}
function sessionBad(prof) { const st = prof ? sessionState(prof) : ''; return st === 'bad' || st === 'unset'; }
function pickUser(u) {
  const out = {};
  USER_KEYS.forEach(k => { if (u && u[k] != null && u[k] !== '') out[k] = u[k]; });
  return out;
}
/* 唯一出站视图：不含任何 cookie 明文 */
function publicView(prof) {
  const s = prof.session || {};
  const login = loginView(prof);
  const doms = (s.domains && s.domains.length) ? s.domains : (login.domains && login.domains.length ? login.domains : cookieDomains());
  return {
    user: pickUser(prof.user),
    source: { mode: prof.source.mode, browser: prof.source.browser || 'chrome', chromeProfile: prof.source.chromeProfile || 'Default' },
    login: {
      oaUrl: login.oaUrl, oaName: login.oaName, domains: doms, checkUrl: login.checkUrl,
      provider: login.provider, identityUrl: login.identityUrl, avatarTemplate: login.avatarTemplate
    },
    session: {
      set: !!s.value, masked: s.value ? mask(s.value) : '', count: s.value ? cookieNames(s.value).length : 0,
      domains: doms,
      updatedAt: s.updatedAt || null, lastCheck: s.lastCheck || null, state: sessionState(prof)
    },
    platforms: platformsFor(prof).map(p => ({ key: p.key, name: p.name, domain: p.domain, renew: p.renew, usedBy: p.usedBy || [] })),
    prefs: prof.prefs || {},
    sessionBad: sessionBad(prof)
  };
}

/* ---------- 子进程注入 ---------- */
function userEnv() {
  const a = activeGet();
  if (!a) return {};
  const p = load(a.empId);
  if (!p) return {};
  const src = p.source || {};
  const idn = identity.resolve(Object.assign({}, config.load().login || {}, p.login || {}));
  return {
    OW_PROFILE_FILE: profileFile(a.empId),
    OW_USER_ID: a.empId,
    OW_BROWSER: src.browser || config.load().browser.browser || 'chrome',
    CHROME_PROFILE: src.chromeProfile || config.load().browser.chromeProfile || 'Default',
    OW_IDENTITY_PROVIDER: idn.provider,
    OW_IDENTITY_URL: idn.identityUrl,
    OW_AVATAR_TEMPLATE: idn.avatarTemplate
  };
}

module.exports = {
  EMP_RE, MAX_COOKIE, MODES, BROWSERS, OA_DEFAULT, USER_KEYS, validEmp, userDir, profileFile,
  activeGet, activeSet, activeClear, blank, load, loadOrBlank, save, activeProfile,
  cookieDomains, cleanDomains, domainsForUrl, isAliyunHost, loginView, parseCookieInput, mask, cookieNames,
  platforms, platformsFor, sessionState, sessionBad, pickUser, publicView, userEnv
};
