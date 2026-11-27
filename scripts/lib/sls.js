'use strict';
/*
 * SLS OpenAPI 零依赖客户端（AgentLoop 免登嵌入专用）
 *
 * 经典签名（HMAC-SHA1，x-log-apiversion 0.6.0），只实现工作台用到的三个调用：
 *   listLogstores(project, region, creds)   只读探活 / 校验 AK 对项目的读权限
 *   createTicket(creds, ttlSec)             POST {上海}/tickets —— 免登票据（票可跨地域使用）
 *   embedLogsearchPath(view, ticket)        lognext 检索页免登 URL 路径（hideTopbar/hideSidebar/isShare）
 *
 * creds = { ak, sk } 由调用方从 credctl 解密传入；本模块不落盘、不打印任何凭据。
 * 出票 endpoint 官方限定上海 / 新加坡（SLS 控制台内嵌及分享文档），此处固定上海。
 */
const crypto = require('crypto');

const TICKET_HOST = 'cn-shanghai.log.aliyuncs.com';
const CONSOLE_BASE = 'https://sls.console.aliyun.com';

function errFrom(status, body) {
  let j = null;
  try { j = JSON.parse(body); } catch (e) { /* 非 JSON 错误体 */ }
  const e = new Error((j && (j.errorMessage || j.errorCode)) || ('HTTP ' + status));
  e.status = status;
  e.code = status === 401 || status === 403 ? 'auth' : (status === 404 ? 'notfound' : 'error');
  return e;
}

function slsFetch({ host, method, path, query = {}, body = '', contentType = '', creds, timeoutMs = 15000 }) {
  const date = new Date().toGMTString();
  const qs = Object.keys(query).sort().map(k => encodeURIComponent(k) + '=' + encodeURIComponent(query[k])).join('&');
  const resource = path + (Object.keys(query).length ? '?' + qs : '');
  const md5 = body ? crypto.createHash('md5').update(body).digest('hex') : '';
  const canon = { 'x-log-apiversion': '0.6.0', 'x-log-signaturemethod': 'hmac-sha1' };
  const canonHeaders = Object.keys(canon).sort().map(k => k + ':' + canon[k] + '\n').join('');
  const stringToSign = method + '\n' + md5 + '\n' + contentType + '\n' + date + '\n' + canonHeaders + resource;
  const sig = crypto.createHmac('sha1', creds.sk).update(stringToSign).digest('base64');
  const headers = Object.assign({ Authorization: 'SLS ' + creds.ak + ':' + sig, Date: date, Host: host }, canon);
  if (md5) headers['Content-MD5'] = md5;
  if (contentType) headers['Content-Type'] = contentType;
  return fetch('https://' + host + resource, { method, headers, body: body || undefined, signal: AbortSignal.timeout(timeoutMs) })
    .then(async r => ({ status: r.status, body: await r.text() }))
    .catch(e => { const x = new Error('SLS 请求失败：' + (e.name === 'TimeoutError' ? '超时' : (e.message || e))); x.code = 'network'; throw x; });
}

async function listLogstores(project, region, creds) {
  const r = await slsFetch({ host: project + '.' + region + '.log.aliyuncs.com', method: 'GET', path: '/logstores', creds });
  if (r.status !== 200) throw errFrom(r.status, r.body);
  let j = null;
  try { j = JSON.parse(r.body); } catch (e) { /* 空体 */ }
  return (j && j.logstores) || [];
}

async function createTicket(creds, ttlSec) {
  const ttl = Math.max(60, Math.min(2592000, Math.round(+ttlSec || 86400)));
  const r = await slsFetch({ host: TICKET_HOST, method: 'POST', path: '/tickets', query: { expirationTime: ttl }, creds });
  if (r.status !== 200) throw errFrom(r.status, r.body);
  let j = null;
  try { j = JSON.parse(r.body); } catch (e) { /* 空体 */ }
  if (!j || !j.ticket) { const e = new Error('出票响应缺少 ticket'); e.code = 'error'; e.status = r.status; throw e; }
  return { ticket: j.ticket, ttl: ttl };
}

/* lognext 检索页免登路径；path 与 CONSOLE_BASE 拼接即完整 URL */
function embedLogsearchPath(view, ticket) {
  return '/lognext/project/' + encodeURIComponent(view.project) + '/logsearch/' + encodeURIComponent(view.logstore)
    + '?slsRegion=' + encodeURIComponent(view.region)
    + '&hideTopbar=true&hideSidebar=true&ignoreTabLocalStorage=true&isShare=true'
    + '&sls_ticket=' + encodeURIComponent(ticket);
}

module.exports = { listLogstores, createTicket, embedLogsearchPath, CONSOLE_BASE };
