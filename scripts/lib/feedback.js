'use strict';
/*
 * Open Workbench · 问题反馈（页面 → 仓库 issue）
 *
 * 通道（config.feedback.channel）：
 *   auto   —— GitHub 配齐 owner/repo/token 优先，其次云效 a1 项目空间，最后本地暂存；
 *   github —— GitHub REST API 写 issue；
 *   a1     —— 本机 a1 CLI 的 project workitem create（云效项目空间缺陷 / 需求）；
 *   local  —— 只写 ~/.open-workbench/feedback.jsonl，另给 GitHub 预填 issue 链接。
 *
 * 红线：
 *   - token 只在提交时从 config 读取，绝不回显 / 不进日志 / 不进错误消息；
 *   - 所有入参经长度与字符清洗，a1 走 execFile 参数数组（不经 shell）；
 *   - 远端写入失败不丢反馈：自动落本地暂存，并在结果里说明失败原因；
 *   - 同一桥进程 15s 冷却 + 单飞，防页面连点刷出重复 issue。
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execFile } = require('child_process');
const config = require('./config');

const CHANNELS = ['auto', 'github', 'a1', 'local'];
const TYPE = {
  bug: { label: '问题', a1: 'bug', prefix: '问题反馈' },
  idea: { label: '建议', a1: 'req', prefix: '需求建议' }
};
const LIMITS = { title: 120, desc: 8000, contact: 200, page: 200, ua: 400, body: 12000, shot: 4 * 1024 * 1024, shots: 3 };
const SHOT_RE = /^data:image\/(png|jpeg);base64,[A-Za-z0-9+/=\s]+$/;
const COOLDOWN_MS = 15000;
const FETCH_TIMEOUT_MS = 15000;
const A1_TIMEOUT_MS = 30000;
const GITHUB_API = 'https://api.github.com';

const STATE = { lastOkAt: 0, inflight: false };

function pkgVersion() {
  try { return String(require('../../package.json').version || ''); } catch (e) { return ''; }
}

function clean(v, max) {
  return String(v == null ? '' : v)
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
    .trim()
    .slice(0, max);
}

function normalizeShots(input) {
  const list = Array.isArray(input) ? input : (typeof input === 'string' ? [input] : []);
  const out = [];
  for (const s of list) {
    if (out.length >= LIMITS.shots) break;
    if (typeof s !== 'string') continue;
    const t = s.trim();
    if (t.length > LIMITS.shot || !SHOT_RE.test(t)) continue;
    out.push(t);
  }
  return out;
}

/* 反馈 ID：FB-YYYYMMDD-XXXX。日期段便于按天归档，随机段用于同日区分；
 * 它同时写进 issue 正文与本机 logs/feedback.jsonl，是「反馈 ↔ 日志」的关联键。 */
function makeRef(now) {
  const d = now ? new Date(now) : new Date();
  const p = n => String(n).padStart(2, '0');
  const ymd = '' + d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate());
  return 'FB-' + ymd + '-' + crypto.randomBytes(2).toString('hex').toUpperCase();
}

function normalize(input) {
  const i = input || {};
  const type = TYPE[i.type] ? i.type : 'bug';
  const title = clean(i.title, LIMITS.title);
  const desc = clean(i.desc, LIMITS.desc);
  if (title.length < 2) return { ok: false, code: 400, note: '标题至少 2 个字符' };
  if (desc.length < 5) return { ok: false, code: 400, note: '问题描述至少 5 个字符' };
  return {
    ok: true,
    value: {
      type,
      title,
      desc,
      contact: clean(i.contact, LIMITS.contact),
      page: clean(i.page, LIMITS.page),
      ua: clean(i.ua, LIMITS.ua),
      at: clean(i.at, 40) || new Date().toISOString(),
      platform: process.platform + ' ' + os.release() + ' ' + process.arch,
      node: process.version,
      version: pkgVersion(),
      shots: normalizeShots(i.shots)
    }
  };
}

function issueTitle(v) {
  return '[' + TYPE[v.type].prefix + '] ' + v.title;
}

function issueBody(v) {
  const lines = [
    '### 反馈 ID',
    v.ref || '—',
    '',
    '### 反馈类型',
    TYPE[v.type].label + '（' + v.type + '）',
    '',
    '### 问题描述',
    v.desc,
    '',
    '### 运行环境',
    '- 页面：' + (v.page || '—'),
    '- 工作台版本：' + (v.version || '—'),
    '- 平台：' + v.platform,
    '- Node：' + v.node,
    '- 浏览器：' + (v.ua || '—'),
    '- 时间：' + v.at,
    '',
    '### 联系方式',
    v.contact || '未填写'
  ];
  if (v.shotFiles && v.shotFiles.length) {
    lines.push('', '### 截图（已存本机，可在日志审计里检索反馈 ID 找到）');
    v.shotFiles.forEach(function (s, i) { lines.push('- 截图 ' + (i + 1) + '：' + s.display); });
  }
  return lines.join('\n').slice(0, LIMITS.body);
}

function prefillUrl(github, v) {
  if (!github || !github.owner || !github.repo) return '';
  return 'https://github.com/' + github.owner + '/' + github.repo + '/issues/new'
    + '?title=' + encodeURIComponent(issueTitle(v))
    + '&body=' + encodeURIComponent(issueBody(v));
}

function localFile() { return path.join(config.paths().home, 'feedback.jsonl'); }

function localCount() {
  try { return fs.readFileSync(localFile(), 'utf8').split('\n').filter(Boolean).length; }
  catch (e) { return 0; }
}

/* 截图落 ~/.open-workbench/feedback/<ref>-<n>.<ext>（0700 目录 / 0600 文件）。
 * 返回 [{ path, display, bytes }]，display 是给 issue 正文看的 ~ 路径。 */
function saveShots(ref, shots) {
  const list = Array.isArray(shots) ? shots : [];
  if (!list.length) return [];
  const dir = path.join(config.paths().home, 'feedback');
  const out = [];
  try { fs.mkdirSync(dir, { recursive: true, mode: 0o700 }); } catch (e) { return out; }
  list.forEach(function (s, i) {
    const m = /^data:image\/(png|jpeg);base64,([\s\S]+)$/.exec(String(s || '').trim());
    if (!m) return;
    const buf = Buffer.from(m[2].replace(/\s+/g, ''), 'base64');
    if (!buf.length || buf.length > LIMITS.shot) return;
    const fp = path.join(dir, ref + '-' + (i + 1) + '.' + (m[1] === 'png' ? 'png' : 'jpg'));
    try {
      fs.writeFileSync(fp, buf, { mode: 0o600 });
      try { fs.chmodSync(fp, 0o600); } catch (e2) { /* 非本人文件忽略 */ }
    } catch (e) { return; }
    out.push({ path: fp, display: '~/.open-workbench/feedback/' + path.basename(fp), bytes: buf.length });
  });
  return out;
}

/* 反馈轨迹：logs/feedback.jsonl（日志审计会自动发现该源，可按反馈 ID 检索）。
 * 只记关联信息（ID / 通道 / 目标 / 页 / 截图数），不落截图内容。 */
function logFeedback(v, result) {
  try {
    const dir = path.join(config.paths().home, 'logs');
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const fp = path.join(dir, 'feedback.jsonl');
    const r = result || {};
    const target = r.channel === 'local' ? (r.file || 'local') : (r.id ? '#' + r.id : (r.channel || ''));
    const rec = {
      at: new Date().toISOString(),
      tag: 'feedback',
      ok: r.ok !== false,
      code: null,
      ms: 0,
      pid: process.pid,
      ref: v.ref,
      note: '反馈 ' + v.ref + ' · ' + TYPE[v.type].label + ' · ' + (target || '未知通道') + ' · ' + clean(v.title, 80),
      page: v.page || '',
      shots: (v.shotFiles || []).length
    };
    if (r.ok === false) rec.tail = clean(r.note || '', 300);
    fs.appendFileSync(fp, JSON.stringify(rec) + '\n', { encoding: 'utf8', mode: 0o600 });
    try { fs.chmodSync(fp, 0o600); } catch (e) { /* 忽略 */ }
  } catch (e) { /* 日志失败不影响反馈本身 */ }
}

function a1Bin(cfg) {
  const bins = (cfg && cfg.bins) || {};
  return config.resolveBin(config.expand(bins.a1 || 'a1'));
}

function resolve(cfg) {
  const f = (cfg && cfg.feedback) || {};
  const github = f.github || {};
  const a1 = f.a1 || {};
  const channel = CHANNELS.indexOf(f.channel) >= 0 ? f.channel : 'auto';
  const ghReady = !!(github.owner && github.repo && github.token);
  const bin = a1Bin(cfg);
  const a1Ready = !!(a1.projectId && bin.exists);
  const active = channel === 'auto' ? (ghReady ? 'github' : a1Ready ? 'a1' : 'local') : channel;
  const ready = active === 'github' ? ghReady : active === 'a1' ? a1Ready : true;
  let note = '';
  if (active === 'github' && !ghReady) note = 'GitHub 未配置完整（owner / repo / token）';
  else if (active === 'a1' && !a1.projectId) note = '云效项目空间 ID 未配置';
  else if (active === 'a1' && !bin.exists) note = '未找到 a1 CLI：' + (bin.resolved || 'a1');
  else if (active === 'github') note = '写入 GitHub ' + github.owner + '/' + github.repo;
  else if (active === 'a1') note = '写入云效工作项 · 项目 ' + a1.projectId;
  else note = '远端通道未配置，反馈暂存本地';
  return {
    channel, active, ready, note,
    github: { owner: github.owner || '', repo: github.repo || '', hasToken: !!github.token, ready: ghReady },
    a1: {
      projectId: a1.projectId || '', assignee: a1.assignee || '',
      bin: bin.resolved || '', exists: bin.exists, ready: a1Ready
    },
    local: { file: localFile(), count: localCount() }
  };
}

function status(cfg) {
  return Object.assign({ ok: true, version: pkgVersion() }, resolve(cfg || config.load()));
}

function localSave(v, st, note) {
  const file = localFile();
  const rec = {
    at: new Date().toISOString(), ref: v.ref || '', type: v.type, title: v.title, desc: v.desc,
    contact: v.contact, page: v.page, ua: v.ua, platform: v.platform,
    node: v.node, version: v.version,
    shots: (v.shotFiles || []).map(function (s) { return s.display; })
  };
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    fs.appendFileSync(file, JSON.stringify(rec) + '\n', { encoding: 'utf8', mode: 0o600 });
    try { fs.chmodSync(file, 0o600); } catch (e) { /* 非本人文件忽略 */ }
  } catch (e) {
    return { code: 500, obj: { ok: false, note: '本地暂存失败：' + clean(e.message, 200) } };
  }
  const obj = {
    ok: true, channel: 'local', id: null,
    ref: v.ref || '',
    file,
    note: note || '已暂存本地（远端通道未配置）：' + file
  };
  if (v.shotFiles && v.shotFiles.length) obj.shots = v.shotFiles.map(function (s) { return s.display; });
  const url = prefillUrl(st.github, v);
  if (url) obj.prefillUrl = url;
  return { code: 200, obj };
}

function ghError(statusCode, j, repo) {
  const msg = clean(j && j.message, 160);
  if (statusCode === 401) return 'GitHub token 无效或已过期';
  if (statusCode === 403) return 'GitHub token 无 issue 写权限或触发限流' + (msg ? '：' + msg : '');
  if (statusCode === 404) return 'GitHub 仓库不存在或无权限：' + repo;
  if (statusCode === 410) return '目标仓库已关闭 Issues';
  if (statusCode === 422) return 'GitHub 拒绝创建：' + (msg || '标题 / 正文不合法');
  return 'GitHub 写入失败（HTTP ' + statusCode + '）' + (msg ? '：' + msg : '');
}

async function githubCreate(cfg, st, v, opts) {
  const fetchImpl = opts.fetch || fetch;
  const repo = st.github.owner + '/' + st.github.repo;
  const body = JSON.stringify({ title: issueTitle(v), body: issueBody(v) });
  let res;
  try {
    res = await fetchImpl(GITHUB_API + '/repos/' + repo + '/issues', {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + ((cfg.feedback.github || {}).token || ''),
        Accept: 'application/vnd.github+json',
        'Content-Type': 'application/json',
        'User-Agent': 'open-workbench-feedback',
        'X-GitHub-Api-Version': '2022-11-28'
      },
      body,
      signal: AbortSignal.timeout(opts.timeoutMs || FETCH_TIMEOUT_MS)
    });
  } catch (e) {
    return { ok: false, note: 'GitHub 请求失败：' + clean(e && e.message || e, 200) };
  }
  let j = null;
  try { j = await res.json(); } catch (e) { /* 非 JSON 响应 */ }
  if (res.status === 201 && j && j.html_url) {
    return { ok: true, channel: 'github', id: j.number, url: j.html_url, ref: v.ref || '', note: '已写入 GitHub issue #' + j.number };
  }
  return { ok: false, note: ghError(res.status, j, repo) };
}

function collectIds(o, out, depth) {
  if (!o || typeof o !== 'object' || depth > 4) return out;
  for (const k of Object.keys(o)) {
    const val = o[k];
    if ((k === 'id' || k === 'workitemId' || k === 'workItemId') && (typeof val === 'number' || /^\d+$/.test(String(val)))) {
      out.id = out.id || String(val);
    }
    if ((k === 'webUrl' || k === 'url' || k === 'link') && typeof val === 'string' && /^https?:\/\//.test(val)) {
      out.url = out.url || val;
    }
    collectIds(val, out, depth + 1);
  }
  return out;
}

function a1Create(cfg, st, v, opts) {
  const exec = opts.execFile || execFile;
  const bin = a1Bin(cfg);
  if (!bin.exists) return Promise.resolve({ ok: false, note: '未找到 a1 CLI：' + (bin.resolved || 'a1') });
  const args = [
    'project', 'workitem', 'create',
    '--project', st.a1.projectId,
    '--category', TYPE[v.type].a1,
    '--title', issueTitle(v),
    '--body', issueBody(v),
    '--format', 'json'
  ];
  if (st.a1.assignee) args.push('--assignee', st.a1.assignee);
  return new Promise(resolvePromise => {
    exec(bin.resolved, args, {
      timeout: opts.timeoutMs || A1_TIMEOUT_MS,
      cwd: config.ROOT,
      env: config.childEnv(),
      maxBuffer: 4 * 1024 * 1024
    }, (err, stdout, stderr) => {
      const out = String(stdout || '');
      const tail = clean((out + '\n' + String(stderr || '')).slice(-800), 400);
      if (err) {
        const why = err.killed ? 'a1 超时' : clean((err && err.message) || stderr || out, 200);
        resolvePromise({ ok: false, note: 'a1 创建失败：' + (why || '未知错误') });
        return;
      }
      let parsed = null;
      try { parsed = JSON.parse(out); } catch (e) { /* 兼容非 JSON 输出 */ }
      const ids = collectIds(parsed, {}, 0);
      if (ids.id) {
        resolvePromise({
          ok: true, channel: 'a1', id: ids.id, url: ids.url || '', ref: v.ref || '',
          note: '已创建云效工作项 #' + ids.id + (ids.url ? '' : '（未解析到链接）')
        });
        return;
      }
      resolvePromise({ ok: false, note: 'a1 无有效返回：' + (tail || '空输出') });
    });
  });
}

async function submit(opts) {
  const o = opts || {};
  const cfg = o.cfg || config.load();
  const n = normalize(o.input);
  if (!n.ok) return { code: n.code, obj: { ok: false, note: n.note } };
  const v = n.value;
  const st = resolve(cfg);

  if (STATE.inflight) return { code: 429, obj: { ok: false, note: '上一条反馈还在提交中' } };
  const wait = COOLDOWN_MS - (Date.now() - STATE.lastOkAt);
  if (wait > 0) {
    return { code: 429, obj: { ok: false, note: '提交太频繁，请 ' + Math.ceil(wait / 1000) + ' 秒后再试' } };
  }

  STATE.inflight = true;
  let result;
  v.ref = makeRef();
  v.shotFiles = saveShots(v.ref, v.shots);
  try {
    if (st.active === 'github' && st.github.ready) {
      result = await githubCreate(cfg, st, v, o);
    } else if (st.active === 'a1' && st.a1.ready) {
      result = await a1Create(cfg, st, v, o);
    } else {
      result = localSave(v, st).obj;
    }
  } finally {
    STATE.inflight = false;
  }

  if (result && result.ok) {
    STATE.lastOkAt = Date.now();
    result.ref = v.ref;
    if (v.shotFiles.length) result.shots = v.shotFiles.map(function (s) { return s.display; });
    logFeedback(v, result);
    return { code: 200, obj: result };
  }
  /* 远端失败不丢反馈：落本地暂存，结果里带上失败原因，页面可直接复制再提交 */
  const why = (result && result.note) || '远端写入失败';
  const fallback = localSave(v, st, '远端写入失败（' + why + '），已暂存本地');
  if (fallback.obj && fallback.obj.ok) {
    fallback.obj.remoteError = why;
    fallback.obj.ref = v.ref;
    if (v.shotFiles.length) fallback.obj.shots = v.shotFiles.map(function (s) { return s.display; });
    logFeedback(v, Object.assign({ ok: false }, fallback.obj));
  }
  return fallback;
}

module.exports = {
  CHANNELS, TYPE, LIMITS, COOLDOWN_MS,
  clean, normalize, normalizeShots, makeRef, issueTitle, issueBody, prefillUrl,
  resolve, status, submit, localFile, localCount, saveShots, logFeedback,
  _resetCooldown: function () { STATE.lastOkAt = 0; STATE.inflight = false; }
};