'use strict';
/*
 * 方案工坊 · Multica 小队适配（唯一执行通道）
 *
 * 只做三件确定的事：建 issue（指派解决方案构建小队 + 挂项目）、读 issue 状态、列项目 issue。
 * 命令经 execFile 直传参数，绝不拼 shell；需求卡正文只走 stdin（--description-stdin），不进 argv。
 * 本机网络对 Multica 的 TLS 大握手会被拦，子进程环境固定带 GODEBUG=tlsmlkem=0。
 */
const { execFile } = require('child_process');
const config = require('../config');

const DEFAULT_BIN = 'multica';
const MAX_OUT = 4 * 1024 * 1024;

function mcCfg() {
  const cfg = config.load();
  return (cfg.presales && cfg.presales.multica) || {};
}
function resolveBin() {
  const c = mcCfg();
  const r = config.resolveBin(c.bin || DEFAULT_BIN);
  return { bin: r.exists ? r.resolved : '', configured: r.exists, raw: c.bin || DEFAULT_BIN };
}
function statusNames() {
  const c = mcCfg();
  return {
    squadId: c.squadId || '',
    squadName: c.squadName || '解决方案构建小队',
    projectId: c.projectId || '',
    projectTitle: c.projectTitle || '解决方案构建',
    appUrl: String(c.appUrl || 'https://multica.ai').replace(/\/+$/, '')
  };
}

function execMultica(args, opts) {
  const o = opts || {};
  const b = resolveBin();
  if (!b.configured) return Promise.resolve({ ok: false, code: 'no_bin', note: '未找到 multica CLI（which multica）' });
  const env = config.childEnv({ GODEBUG: 'tlsmlkem=0' });
  return new Promise(resolve => {
    const child = execFile(b.bin, args, {
      cwd: config.ROOT,
      env: env,
      timeout: Number(o.timeoutMs) || Number(mcCfg().timeoutMs) || 120000,
      maxBuffer: MAX_OUT
    }, (err, stdout, stderr) => {
      const out = String(stdout || '').trim();
      const errText = String(stderr || '').trim();
      if (err) {
        const msg = errText || err.message || String(err);
        return resolve({
          ok: false,
          code: err.killed ? 'timeout' : 'exec',
          note: msg.split('\n').filter(Boolean).slice(-3).join(' ').slice(0, 400),
          stdout: out.slice(0, 2000)
        });
      }
      resolve({ ok: true, stdout: out, stderr: errText });
    });
    if (child.stdin) {
      if (o.stdin != null) child.stdin.write(String(o.stdin));
      child.stdin.end();
    }
  });
}

function parseJson(text) {
  const raw = String(text || '').trim();
  if (!raw) return null;
  try { return JSON.parse(raw); } catch (e) { /* 末尾可能混有提示行 */ }
  const lines = raw.split('\n').map(l => l.trim()).filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i--) {
    try { return JSON.parse(lines[i]); } catch (e) { /* 继续 */ }
  }
  const a = raw.indexOf('{'), z = raw.lastIndexOf('}');
  if (a >= 0 && z > a) { try { return JSON.parse(raw.slice(a, z + 1)); } catch (e) { /* 放弃 */ } }
  return null;
}
function unwrap(doc) {
  if (!doc || typeof doc !== 'object') return null;
  if (doc.issue && typeof doc.issue === 'object') return doc.issue;
  if (doc.data && doc.data.issue && typeof doc.data.issue === 'object') return doc.data.issue;
  if (doc.id) return doc;
  return null;
}
function normalizeIssue(raw) {
  const x = unwrap(raw);
  if (!x) return null;
  return {
    id: String(x.id || '').slice(0, 80),
    identifier: String(x.identifier || '').slice(0, 40),
    title: String(x.title || '').slice(0, 240),
    status: String(x.status || '').slice(0, 40),
    statusCategory: String(x.status_category || x.statusCategory || '').slice(0, 40),
    statusName: String(x.status_name || '').slice(0, 40),
    projectId: String(x.project_id || '').slice(0, 80),
    assigneeType: String(x.assignee_type || '').slice(0, 20),
    assigneeId: String(x.assignee_id || '').slice(0, 80),
    createdAt: String(x.created_at || '').slice(0, 40),
    updatedAt: String(x.updated_at || '').slice(0, 40),
    htmlUrl: /^https:\/\//.test(String(x.html_url || x.htmlUrl || '')) ? String(x.html_url || x.htmlUrl) : ''
  };
}

/* 建单参数：指派小队 + 挂项目；正文由 --description-stdin 传入 */
function createArgs(input) {
  const i = input || {};
  const s = statusNames();
  const args = ['issue', 'create', '--title', String(i.title || '售前方案需求'), '--description-stdin', '--output', 'json'];
  const assignee = i.assigneeId || s.squadId;
  const project = i.projectId || s.projectId;
  if (assignee) args.push('--assignee-id', assignee);
  if (project) args.push('--project', project);
  if (i.priority && ['urgent', 'high', 'medium', 'low'].indexOf(i.priority) >= 0) args.push('--priority', i.priority);
  return args;
}

async function createIssue(input) {
  const i = input || {};
  const args = createArgs(i);
  const r = await execMultica(args, { stdin: String(i.description || '') });
  if (!r.ok) return r;
  const issue = normalizeIssue(parseJson(r.stdout));
  if (!issue || !issue.id) return { ok: false, code: 'bad_output', note: 'multica issue create 返回无法解析：' + r.stdout.slice(0, 200) };
  return { ok: true, issue: issue };
}

async function getIssue(id) {
  const key = String(id || '');
  if (!/^[\w-]{4,80}$/.test(key)) return { ok: false, code: 'bad_id', note: 'issue id 非法' };
  const r = await execMultica(['issue', 'get', key, '--output', 'json'], { timeoutMs: 60000 });
  if (!r.ok) return r;
  const issue = normalizeIssue(parseJson(r.stdout));
  if (!issue) return { ok: false, code: 'bad_output', note: 'multica issue get 返回无法解析' };
  return { ok: true, issue: issue };
}

async function listProjectIssues(opts) {
  const o = opts || {};
  const s = statusNames();
  const project = o.projectId || s.projectId;
  if (!project) return { ok: false, code: 'no_project', note: '未配置 Multica 项目 id' };
  const args = ['issue', 'list', '--project', project, '--limit', String(Math.max(1, Math.min(100, Number(o.limit) || 20))), '--output', 'json'];
  if (o.assigneeId || s.squadId) args.push('--assignee-id', o.assigneeId || s.squadId);
  const r = await execMultica(args, { timeoutMs: 60000 });
  if (!r.ok) return r;
  const doc = parseJson(r.stdout);
  const rows = Array.isArray(doc) ? doc : (doc && Array.isArray(doc.issues) ? doc.issues : []);
  return { ok: true, issues: rows.map(normalizeIssue).filter(Boolean) };
}

function issueUrl(issue) {
  if (issue && issue.htmlUrl) return issue.htmlUrl;
  const s = statusNames();
  const tpl = String(mcCfg().issueUrlTemplate || '');
  if (tpl && issue && issue.identifier) {
    return tpl.replace(/\{identifier\}/g, encodeURIComponent(issue.identifier)).replace(/\{id\}/g, encodeURIComponent(issue.id || ''));
  }
  return s.appUrl;
}

module.exports = {
  DEFAULT_BIN, mcCfg, resolveBin, statusNames, execMultica, parseJson, normalizeIssue,
  createArgs, createIssue, getIssue, listProjectIssues, issueUrl
};
