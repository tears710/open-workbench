#!/usr/bin/env node
/*
 * 解决方案案例库聚合 → data/cases.js（window.__CASES__）+ data/cases.json
 *
 * 源（只读，各源独立降级）：
 *   code  Code 平台（code.example.com）：a1 CLI 自管 NCS 登录态 · pages view / repo file list RECURSIVE / file view 头部
 *   oss   OSS 发布桶：ossutil 自管 ~/.ossutilconfig · ls -r / cat --head
 *   videos 本地视频案例挂载（scripts/lib/videomount.js）：扫描 videos.dirs → 一级目录=案例集；
 *          与 OSS videos.ossPrefix 前缀交叉匹配出对外分享链接（一次 HEAD 探活判公共可读）
 *   local  本机 HTML 挂载：扫描 local.dirs（pages 下的归档目录）→ 一级目录/一级 html=一个案例；
 *          链接是相对 pages/ 的路径，file:// 直开；本机渠道不对客
 *   codeup 云效 Codeup：P2，需个人访问令牌，当前恒为 unconfigured
 * 粒度：一个「案例单元」= 一个目录（collection 模式下发布根的一级子目录）或整仓（site 模式）；目录内 html 为 pages。
 * 合并：按目录名/仓库名归一键（cases-model.caseKey，可经 aliases 手工并键）跨源合并，links 保留各渠道地址。
 * 护栏：单源失败或条数较上次腰斩（<50%）时沿用该源上次成功结果（--allow-shrink 放行）；三源都无数据则不写快照、退出 1。
 * 只存元数据（标题 / 描述 / 路径 / 链接），不存 html 正文，不存视频本体（播放走桥 /media/video/<token>）。配置 tools/cases.json（模板 .example）。
 * 用法：node tools/fetch/cases_fetch.js [--allow-shrink]
 */
'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const crypto = require('node:crypto');
const { execFile } = require('node:child_process');
const M = require('../../assets/models/cases-model.js');
const VM = require('../../scripts/lib/videomount.js');

const ROOT = path.join(__dirname, '..', '..');
const CONFIG_FILE = path.join(__dirname, '..', 'cases.json');
const PROFILES_JS = path.join(ROOT, 'data', 'cust_profiles.js');
const OUT_JS = path.join(ROOT, 'data', 'cases.js');
const OUT_JSON = path.join(ROOT, 'data', 'cases.json');
const STATE = path.join(ROOT, 'data', 'cases.state.json');
const A1 = process.env.A1_BIN || 'a1';
const OSSUTIL = process.env.OSSUTIL_BIN || 'ossutil';
const HEAD_CHARS = 8192;
const MAX_PAGES = 60;
/* 静态资源 / 模板目录不是案例（各源通用，配置 exclude 叠加其上） */
const BUILTIN_EXCLUDE = ['assets', 'static', 'css', 'js', 'img', 'images', 'fonts', 'lib', 'vendor', 'node_modules', '_*', '.*'];

function readJson(fp, fallback) { try { return JSON.parse(fs.readFileSync(fp, 'utf8')); } catch (e) { return fallback; } }
function atomicWrite(fp, content) {
  fs.mkdirSync(path.dirname(fp), { recursive: true });
  const tmp = fp + '.tmp'; fs.writeFileSync(tmp, content, 'utf8'); fs.renameSync(tmp, fp);
}
/* 本地时区时间戳（与 refresh.js nowStamp 同格式：YYYY-MM-DDTHH:mm:ss+08:00） */
function nowIso() {
  const d = new Date(), p = n => String(n).padStart(2, '0'), tz = -d.getTimezoneOffset();
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`
    + (tz >= 0 ? '+' : '-') + p(Math.floor(Math.abs(tz) / 60)) + ':' + p(Math.abs(tz) % 60);
}
function sh(bin, args, timeoutMs) {
  return new Promise(resolve => {
    execFile(bin, args, { timeout: timeoutMs || 60000, maxBuffer: 64 * 1024 * 1024, env: process.env }, (err, stdout, stderr) => {
      if (err) resolve({ ok: false, out: String(stdout || ''), note: (String(stderr || '').trim() || String(err.message || '')).split('\n')[0].slice(0, 200) });
      else resolve({ ok: true, out: String(stdout || '') });
    });
  });
}
async function pool(items, n, fn) {
  let i = 0;
  const workers = Array.from({ length: Math.min(n, items.length) }, async () => { while (i < items.length) { const k = i++; await fn(items[k], k); } });
  await Promise.all(workers);
}
/* 可达性探针：2xx/3xx 视为可达（不跟随跳转，SSO 跳登录也算站点在线） */
async function probe(url, ms) {
  const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), ms || 8000);
  try { const r = await fetch(url, { method: 'GET', redirect: 'manual', signal: ctl.signal }); return r.status < 400 ? 0 : r.status; }
  catch (e) { return -1; } finally { clearTimeout(t); }
}
function encodePath(p) { return String(p).split('/').map(encodeURIComponent).join('/'); }
function globMatch(name, pats) {
  return (pats || []).some(p => new RegExp('^' + String(p).replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*') + '$', 'i').test(name));
}

/* ---------------- 分组：html 文件 → 案例单元 ---------------- */
/* files: [{path(相对发布根), size, mtime?, etag?}]；mode collection = 一级子目录为单元，site = 整体一个单元 */
function groupUnits(files, opts) {
  const o = opts || {}, units = new Map();
  for (const f of files) {
    if (!/\.html?$/i.test(f.path)) continue;
    const seg = f.path.split('/');
    let name, dir;
    if (o.mode === 'site') { name = o.name; dir = ''; }
    else if (seg.length === 1) {
      if (/^index\.html?$/i.test(seg[0])) continue; /* 集合根索引页是导航，不是案例 */
      name = seg[0].replace(/\.html?$/i, ''); dir = '';
    } else { name = seg[0]; dir = seg[0]; }
    if (globMatch(name, BUILTIN_EXCLUDE.concat(o.exclude || []))) continue;
    const id = dir || '/' + name;
    if (!units.has(id)) units.set(id, { name, dir, files: [] });
    units.get(id).files.push(f);
  }
  return Array.from(units.values()).map(u => {
    const depth = p => p.split('/').length;
    const idx = u.files.filter(f => /(^|\/)index\.html?$/i.test(f.path)).sort((a, b) => depth(a.path) - depth(b.path));
    const entry = idx[0] || u.files.slice().sort((a, b) => depth(a.path) - depth(b.path) || a.path.length - b.path.length)[0];
    const mt = u.files.map(f => f.mtime || '').sort().pop() || '';
    return Object.assign(u, { entry, updatedAt: mt });
  });
}

/* 单元 → 单源原始案例；meta: path → {title, desc} */
function buildRaw(unit, ctx) {
  const em = ctx.meta[unit.entry.path] || {};
  const title = em.title || M.fileTitle(unit.entry.path) || unit.name;
  const pages = unit.files.filter(f => f !== unit.entry).sort((a, b) => a.path.localeCompare(b.path)).slice(0, MAX_PAGES).map(f => ({
    title: (ctx.meta[f.path] || {}).title || M.fileTitle(f.path) || f.path, path: f.path, url: ctx.url(f.path)
  }));
  const link = Object.assign({ src: ctx.src, scope: ctx.scope, url: ctx.url(unit.entry.path) }, ctx.linkExtra(unit));
  return {
    key: M.caseKey(unit.name), name: unit.name, src: ctx.src, title, desc: em.desc || '',
    updatedAt: unit.updatedAt || ctx.updatedAt || '', updatedBasis: unit.updatedAt ? 'file' : 'repo',
    pages, pageCount: unit.files.length, link
  };
}

/* ---------------- OSS ---------------- */
const LS_RE = /^(\d{4}-\d\d-\d\d) (\d\d:\d\d:\d\d) ([+-]\d\d)(\d\d) \S+\s+(\d+)\s+\S+\s+([0-9A-Fa-f-]+)\s+oss:\/\/[^/\s]+\/(.+)$/;
function parseOssLs(text) {
  const out = [];
  String(text || '').split('\n').forEach(line => {
    const m = LS_RE.exec(line.trim());
    if (m && !m[7].endsWith('/')) out.push({ path: m[7], size: +m[5], etag: m[6], mtime: m[1] + 'T' + m[2] + m[3] + ':' + m[4] });
  });
  return out;
}
async function fetchOss(cfg, cache, seen) {
  const c = cfg.oss || {};
  if (!c.bucket) return { status: 'unconfigured', note: '未配置 oss.bucket', raws: [], all: [] };
  const ls = await sh(OSSUTIL, ['ls', 'oss://' + c.bucket, '-r'], 120000);
  if (!ls.ok) return { status: 'error', note: 'ossutil ls 失败：' + ls.note, raws: [], all: [] };
  const all = parseOssLs(ls.out);
  const files = all.filter(f => /\.html?$/i.test(f.path));
  if (!files.length) return { status: 'error', note: 'ossutil ls 未解析到 html（输出格式变化？）', raws: [], all };
  const units = groupUnits(files, { mode: 'collection', exclude: c.exclude });
  const meta = {}, todo = [];
  units.forEach(u => u.files.forEach(f => {
    const ck = 'oss|' + c.bucket + '|' + f.path + '|' + f.etag;
    seen.add(ck);
    if (cache[ck]) meta[f.path] = cache[ck]; else todo.push([f, ck]);
  }));
  let fails = 0;
  await pool(todo, 6, async ([f, ck]) => {
    const r = await sh(OSSUTIL, ['cat', 'oss://' + c.bucket + '/' + f.path, '--head', String(HEAD_CHARS)], 30000);
    if (!r.ok) { fails++; return; }
    meta[f.path] = cache[ck] = M.extractMeta(r.out);
  });
  /* 原生兜底地址只给公共读对象（其余继承桶私有权限，只能走自定义域名回源）；ACL 按 etag 缓存 */
  const alt = c.altBase ? String(c.altBase).replace(/\/$/, '') : '';
  const acl = {};
  if (alt) {
    await pool(units, 6, async u => {
      const f = u.entry, ck = 'acl|' + c.bucket + '|' + f.path + '|' + f.etag;
      seen.add(ck);
      if (cache[ck]) { acl[f.path] = cache[ck].grant; return; }
      const r = await sh(OSSUTIL, ['api', 'get-object-acl', '--bucket', c.bucket, '--key', f.path], 20000);
      const m = r.ok && /<Grant>([a-z-]+)<\/Grant>/.exec(r.out);
      if (m) { acl[f.path] = m[1]; cache[ck] = { grant: m[1] }; }
    });
  }
  const pub = String(c.publicBase || 'https://' + c.bucket + '.oss-cn-beijing.aliyuncs.com').replace(/\/$/, '');
  const raws = units.map(u => buildRaw(u, {
    src: 'oss', scope: '对外', meta, url: p => pub + '/' + encodePath(p),
    linkExtra: un => Object.assign({ bucket: c.bucket, path: un.entry.path },
      alt && (acl[un.entry.path] || '').startsWith('public-read') ? { alt: alt + '/' + encodePath(un.entry.path) } : {})
  }));
  return { status: fails ? 'degraded' : 'ok', note: fails ? fails + ' 个页面标题读取失败（回落文件名）' : '', raws, all, files: files.length };
}

/* ---------------- 本机 HTML 挂载（pages 下的本地产物） ---------------- */
/* cfg.local.dirs：只读扫描目录（相对仓库根 / 绝对路径，~ 展开）；根下一级目录或一级 html = 一个案例单元。
 * 链接是相对 pages/ 的路径——file:// 直接打开、静态服同路径；本机渠道不对客，不给分享链接。 */
const PAGES_DIR = path.join(ROOT, 'pages');
function isoLocal(d) {
  const p = n => String(n).padStart(2, '0'), tz = -d.getTimezoneOffset();
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`
    + (tz >= 0 ? '+' : '-') + p(Math.floor(Math.abs(tz) / 60)) + ':' + p(Math.abs(tz) % 60);
}
function headText(fp) {
  const fd = fs.openSync(fp, 'r');
  try {
    const buf = Buffer.alloc(HEAD_CHARS);
    return buf.subarray(0, fs.readSync(fd, buf, 0, HEAD_CHARS, 0)).toString('utf8');
  } finally { fs.closeSync(fd); }
}
async function fetchLocal(cfg, cache, seen) {
  const lc = cfg.local || {};
  const dirs = [].concat(lc.dirs || []).map(d => String(d || '').trim()).filter(Boolean)
    .map(d => d.replace(/^~(?=\/|$)/, os.homedir()));
  if (!dirs.length) return { status: 'unconfigured', note: '未配置 local.dirs', raws: [] };
  const exclude = BUILTIN_EXCLUDE.concat(lc.exclude || []);
  const raws = [], missing = [], skipped = [];
  for (const dir of dirs) {
    const abs = path.isAbsolute(dir) ? dir : path.join(ROOT, dir);
    let real;
    try { real = fs.realpathSync(abs); } catch (e) { missing.push(dir); continue; }
    const base = path.relative(PAGES_DIR, real).split(path.sep).join('/');
    const url = p => (base ? base + '/' : '') + encodePath(p);
    const files = [], meta = {};
    const stack = [{ abs: real, rel: '' }];
    while (stack.length) {
      const cur = stack.pop();
      let ents;
      try { ents = fs.readdirSync(cur.abs, { withFileTypes: true }); } catch (e) { skipped.push(cur.rel || dir); continue; }
      for (const ent of ents) {
        if (ent.name[0] === '.') continue;
        const a = path.join(cur.abs, ent.name), rel = cur.rel ? cur.rel + '/' + ent.name : ent.name;
        if (ent.isDirectory()) { stack.push({ abs: a, rel }); continue; }
        if (!ent.isFile() || !/\.html?$/i.test(ent.name)) continue;
        if (rel.split('/').some(s => globMatch(s, exclude))) continue;
        let st;
        try { st = fs.statSync(a); } catch (e) { continue; }
        files.push({ path: rel, size: st.size, mtime: isoLocal(st.mtime), abs: a });
      }
    }
    if (!files.length) { skipped.push(dir + '（无 html）'); continue; }
    /* 标题按 大小 + mtime 缓存：页面改过才重读头部 */
    files.forEach(f => {
      const ck = 'local|' + f.abs + '|' + f.size + '|' + f.mtime;
      seen.add(ck);
      if (cache[ck]) { meta[f.path] = cache[ck]; return; }
      try { meta[f.path] = cache[ck] = M.extractMeta(headText(f.abs)); } catch (e) { meta[f.path] = {}; }
    });
    groupUnits(files, { mode: 'collection' }).forEach(u =>
      raws.push(buildRaw(u, { src: 'local', scope: '本机', meta, url, linkExtra: () => ({}) })));
  }
  const notes = [];
  if (missing.length) notes.push('不可读目录：' + missing.join('、'));
  if (skipped.length) notes.push('跳过：' + skipped.join('、'));
  if (!raws.length) return { status: 'error', note: notes.join('；') || '挂载目录内没有 html', raws };
  return { status: notes.length ? 'degraded' : 'ok', note: notes.join('；'), raws };
}

/* ---------------- Code 平台（a1） ---------------- */
async function a1Json(args, ms) {
  const r = await sh(A1, args.concat(['-f', 'json']), ms || 30000);
  if (!r.ok) return { ok: false, note: r.note };
  try { return { ok: true, data: JSON.parse(r.out) }; } catch (e) { return { ok: false, note: 'a1 输出非 JSON' }; }
}
async function fetchCodeRepo(spec, c, cache, seen, activity) {
  const repo = spec.repo;
  const [pg, ls] = await Promise.all([a1Json(['pages', 'view', '--repo', repo]), a1Json(['repo', 'file', 'list', '--repo', repo, '--type', 'RECURSIVE'], 60000)]);
  if (!ls.ok || !Array.isArray(ls.data)) return { ok: false, note: repo + ' 文件列表失败：' + (ls.note || '格式异常') };
  const html = ls.data.filter(x => x.type === 'blob' && /\.html?$/i.test(x.path));
  const pub = spec.publishDir != null ? spec.publishDir : (html.some(x => x.path.startsWith('public/')) ? 'public' : '');
  const pre = pub ? pub.replace(/\/$/, '') + '/' : '';
  const files = html.filter(x => x.path.startsWith(pre)).map(x => ({ path: x.path.slice(pre.length), full: x.path, size: x.size }));
  const units = groupUnits(files, { mode: spec.mode === 'collection' ? 'collection' : 'site', name: repo.split('/').pop(), exclude: c.exclude });
  const meta = {}, todo = [];
  units.forEach(u => u.files.forEach(f => {
    const ck = 'code|' + repo + '|' + f.full + '|' + f.size;
    seen.add(ck);
    if (cache[ck]) meta[f.path] = cache[ck]; else todo.push([f, ck]);
  }));
  let fails = 0;
  await pool(todo, 6, async ([f, ck]) => {
    const r = await a1Json(['repo', 'file', 'view', f.full, '--repo', repo, '--start-line', '1', '--end-line', '60'], 20000);
    if (!r.ok || !r.data || typeof r.data.content !== 'string') { fails++; return; }
    meta[f.path] = cache[ck] = M.extractMeta(r.data.content);
  });
  let site = pg.ok && pg.data && pg.data.url ? String(pg.data.url).replace(/\/$/, '') : '';
  let siteNote = site ? '' : repo + ' 未开通 Aone Pages（仅仓库链接）';
  if (site && units.length) {
    const code = await probe(site + '/' + encodePath(units[0].entry.path));
    if (code) { siteNote = repo + ' 的 Pages 站点不可达（' + (code < 0 ? '超时' : 'HTTP ' + code) + '），回落仓库链接'; site = ''; }
  }
  const web = 'https://code.example.com/' + repo;
  const raws = units.map(u => buildRaw(u, {
    src: 'code', scope: site ? '内网' : '仓库', meta, updatedAt: activity[repo] || '',
    url: p => site ? site + '/' + encodePath(p) : web,
    linkExtra: un => ({ repo, path: pre + un.entry.path, web })
  }));
  return { ok: true, raws, fails, note: siteNote };
}
async function fetchCode(cfg, cache, seen) {
  const c = cfg.code || {}, repos = (c.repos || []).filter(r => r && r.repo);
  if (!repos.length) return { status: 'unconfigured', note: '未配置 code.repos', raws: [] };
  const act = {}, lr = await a1Json(['repo', 'list', '--per-page', '100', '--order-by', 'last_activity_at']);
  if (lr.ok && Array.isArray(lr.data)) lr.data.forEach(r => { if (r.pathWithNamespace) act[r.pathWithNamespace] = r.lastActivityAt || ''; });
  const results = [];
  await pool(repos, 3, async spec => { results.push(await fetchCodeRepo(spec, c, cache, seen, act)); });
  const ok = results.filter(r => r.ok), notes = results.map(r => r.note).filter(Boolean);
  const fails = ok.reduce((s, r) => s + r.fails, 0);
  if (fails) notes.push(fails + ' 个页面标题读取失败（回落文件名）');
  return {
    status: !ok.length ? 'error' : ok.length < results.length || fails ? 'degraded' : 'ok',
    note: notes.join('；'), raws: [].concat(...ok.map(r => r.raws)), repos: ok.length + '/' + results.length
  };
}

/* ---------------- 本地视频案例挂载（scripts/lib/videomount.js 共用口径） ---------------- */
/* HEAD 探活：公共读才给对外链接（GET 会把 700MB 视频正文拉起来，恒用 HEAD） */
async function headOk(url, ms) {
  const ctl = new AbortController(), t = setTimeout(() => ctl.abort(), ms || 8000);
  try { const r = await fetch(url, { method: 'HEAD', redirect: 'manual', signal: ctl.signal }); return r.status < 400; }
  catch (e) { return false; } finally { clearTimeout(t); }
}
/* 本地挂载扫描 + OSS 同名前缀交叉匹配；raws 带 abs/dur/oss（进 state 不进快照，快照出公开视图时剥掉） */
async function fetchVideos(cfg, ossAll, ossRes) {
  /* cfg 已经来自 tools/cases.json：videos 缺省就按未配置处理，别再让 scan 回读磁盘配置 */
  const sc = VM.scan(ROOT, cfg.videos || {});
  if (sc.status === 'unconfigured' || sc.status === 'error')
    return { status: sc.status, note: sc.note, raws: [] };
  const o = cfg.oss || {}, vc = cfg.videos || {};
  const prefix = String(vc.ossPrefix || '').replace(/^\/+|\/+$/g, '');
  const notes = sc.note ? [sc.note] : [];
  /* OSS 交叉：桶内 ossPrefix 前缀对象 → 去前缀后的相对路径集合（与本地 relPath 精确匹配） */
  const ossSet = new Set(prefix && o.bucket
    ? (ossAll || []).map(f => f.path.indexOf(prefix + '/') === 0 ? f.path.slice(prefix.length + 1) : null).filter(Boolean)
    : []);
  let ossOk = false, pub = '', openBase = '';
  if (ossSet.size) {
    /* share=对外域名（给客户）；open=原生直连端点（pf 域名本机可能被云壳拦，直连恒可达） */
    pub = String(o.publicBase || 'https://' + o.bucket + '.oss-cn-beijing.aliyuncs.com').replace(/\/$/, '');
    openBase = String(o.altBase || pub).replace(/\/$/, '');
    ossOk = await headOk(openBase + '/' + encodePath(prefix) + '/' + encodePath(ossSet.values().next().value));
    if (!ossOk) notes.push('OSS 视频探活失败，本轮未带对外链接');
  } else if (prefix && o.bucket && (!ossAll || !ossAll.length)) {
    notes.push('OSS 列表不可用（' + ((ossRes && ossRes.status) || 'error') + '），视频缺对外链接');
  }
  const raws = sc.items.map(it => Object.assign({}, it, {
    dur: it.ext === '.webm' ? null : VM.mp4Duration(it.abs),
    oss: ossOk && ossSet.has(it.file)
      ? { share: pub + '/' + encodePath(prefix) + '/' + encodePath(it.file), open: openBase + '/' + encodePath(prefix) + '/' + encodePath(it.file) }
      : undefined
  }));
  /* 封面：刷新期抽帧（缓存按源 mtime），失败只记一条 note，不影响视频本体 */
  const cov = VM.makeCovers(ROOT, raws);
  VM.stampCovers(ROOT, raws);
  if (cov.failed) notes.push(cov.failed + ' 个视频封面抽帧失败（卡面回落渐变底）');
  return { status: sc.status, note: notes.join('；'), raws };
}
/* 快照公开视图：剥 abs/dur 内部字段残留，url 统一为桥内相对路径（页面自行拼桥 base） */
function videosSnap(sv) {
  if (sv.status === 'unconfigured')
    return { status: 'unconfigured', note: sv.note || '', count: 0, at: '', groups: [], items: [] };
  const gc = {};
  sv.raws.forEach(it => { gc[it.group] = (gc[it.group] || 0) + 1; });
  const groups = Object.keys(gc).sort((a, b) => a.localeCompare(b, 'zh')).map(name => ({ name, count: gc[name] }));
  const items = sv.raws.map(it => Object.assign({
    id: it.token, group: it.group, title: it.title, file: it.file, ext: it.ext,
    size: it.size, dur: it.dur || null, mtime: it.mtime, url: '/media/video/' + it.token,
    oss: it.oss ? { share: it.oss.share, open: it.oss.open } : undefined
  }, it.cover ? { cover: it.cover } : null));
  return { status: sv.status, note: sv.note || '', count: items.length, at: sv.at, groups, items };
}


function loadCustomers() {
  try {
    const ctx = { window: {} }; vm.createContext(ctx); vm.runInContext(fs.readFileSync(PROFILES_JS, 'utf8'), ctx);
    const ps = ctx.window.__CUST_PROFILES__ || {};
    return Object.keys(ps).map(k => ({ key: k, names: custNames(k, ps[k] && ps[k].pool) }));
  } catch (e) { return []; }
}
/* 简称 + 客户池全称 + 去地域前缀的叫法（上海示例客户戊 → 示例客户戊）；去前缀后不足 2 字不收 */
const REGION_RE = /^(北京|上海|天津|重庆|山东|济南|青岛|湖北|武汉|浙江|杭州|江苏|南京|广东|广州|深圳|河南|河北|山西|四川|成都)/;
function custNames(key, pool) {
  const out = [key];
  if (pool && pool !== key) out.push(pool);
  const short = key.replace(REGION_RE, '');
  if (short !== key && short.length >= 2) out.push(short);
  return out;
}
/* custAliases（案例键 → 客户简称）优先；否则在标题/描述/目录名中找最长的客户名 */
function matchCustomer(text, key, customers, custAliases) {
  if (custAliases && custAliases[key]) return custAliases[key];
  const s = String(text || '');
  let best = '', len = 0;
  customers.forEach(c => c.names.forEach(n => { if (n && n.length >= 2 && n.length > len && s.indexOf(n) >= 0) { best = c.key; len = n.length; } }));
  return best;
}

/* ---------------- 跨源合并 ---------------- */
const SRC_ORDER = ['oss', 'code', 'codeup', 'local'];
function mergeCases(raws, opts) {
  const o = opts || {}, aliases = o.aliases || {}, groups = new Map();
  raws.forEach(r => {
    const k = aliases[r.key] || r.key;
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(r);
  });
  /* 第二轮：标题完全相同且来源互不重叠的组合并（同一份 deck 在不同渠道用了不同目录名） */
  const byTitle = new Map();
  Array.from(groups.keys()).forEach(k => {
    const list = groups.get(k), t = M.caseKey(list[0].title);
    if (!t || t.length < 6) return;
    const hit = byTitle.get(t), srcs = list.map(r => r.src);
    if (hit && groups.has(hit) && !groups.get(hit).some(r => srcs.indexOf(r.src) >= 0)) {
      groups.set(hit, groups.get(hit).concat(list)); groups.delete(k);
    } else if (!hit) byTitle.set(t, k);
  });
  const out = [];
  groups.forEach((list, key) => {
    list.sort((a, b) => SRC_ORDER.indexOf(a.src) - SRC_ORDER.indexOf(b.src));
    const first = list[0];
    const titled = list.find(r => r.title && r.title !== r.name) || first;
    const richest = list.slice().sort((a, b) => b.pages.length - a.pages.length)[0];
    const title = titled.title, desc = (list.find(r => r.desc) || {}).desc || '';
    const type = M.inferType([title, desc, list.map(r => r.name).join(' ')].join(' '));
    const links = list.map(r => r.link);
    const c = {
      id: 'c' + crypto.createHash('sha1').update(key).digest('hex').slice(0, 10), key, title, desc, type,
      cust: matchCustomer([title, desc, list.map(r => r.name).join(' ')].join(' '), key, o.customers || [], o.custAliases),
      updatedAt: list.map(r => r.updatedAt || '').sort().pop() || '',
      updatedBasis: list.some(r => r.updatedBasis === 'file') ? 'file' : 'repo',
      entry: { src: first.src, url: first.link.url },
      srcs: Array.from(new Set(list.map(r => r.src))), links,
      pageCount: Math.max(...list.map(r => r.pageCount || 1)), pages: richest.pages
    };
    c.pocPublic = c.type === 'POC' && links.some(l => l.scope === '对外');
    out.push(c);
  });
  return M.query(out, {});
}

/* 单源结果落定：失败 / 腰斩时沿用上次成功的原始案例 */
function settle(res, prev, allowShrink) {
  const old = (prev && prev.raws) || [];
  if (res.status === 'unconfigured') return { status: 'unconfigured', note: res.note, raws: [], at: '' };
  if (res.status === 'error') {
    return old.length ? { status: 'degraded', note: res.note + '；沿用上次成功结果', raws: old, at: prev.at } : { status: 'error', note: res.note, raws: [], at: '' };
  }
  if (!allowShrink && old.length >= 4 && res.raws.length < old.length * 0.5) {
    return { status: 'degraded', note: '条数由 ' + old.length + ' 骤减到 ' + res.raws.length + '，拒绝覆盖（--allow-shrink 放行）', raws: old, at: prev.at };
  }
  return { status: res.status, note: res.note || '', raws: res.raws, at: nowIso() };
}
function worst(sts) {
  const live = sts.filter(s => s !== 'unconfigured');
  if (!live.length) return 'unconfigured';
  if (live.every(s => s === 'error')) return 'error';
  return live.every(s => s === 'ok') ? 'ok' : 'degraded';
}

async function main() {
  const allowShrink = process.argv.includes('--allow-shrink');
  const cfg = readJson(CONFIG_FILE, null);
  if (!cfg) { console.error('缺少 tools/cases.json（参考 tools/cases.json.example）'); process.exit(1); }
  const state = readJson(STATE, {}) || {};
  const cache = state.meta || {}, seen = new Set();
  const prev = state.sources || {};
  const [code, oss] = await Promise.all([fetchCode(cfg, cache, seen), fetchOss(cfg, cache, seen)]);
  const videos = await fetchVideos(cfg, oss.all || [], oss);
  const local = await fetchLocal(cfg, cache, seen);
  const src = {
    code: settle(code, prev.code, allowShrink),
    oss: settle(oss, prev.oss, allowShrink),
    videos: settle(videos, prev.videos, allowShrink),
    local: settle(local, prev.local, allowShrink)
  };
  const raws = src.code.raws.concat(src.oss.raws, src.local.raws);
  if (!raws.length && !src.videos.raws.length) {
    console.error('各源均无数据，保留旧快照：code=' + src.code.note + '；oss=' + src.oss.note + '；local=' + src.local.note + '；videos=' + src.videos.note);
    console.log(JSON.stringify({ ok: false, status: 'error', code: src.code.status, oss: src.oss.status, local: src.local.status, videos: src.videos.status }));
    process.exit(1);
  }
  const cases = mergeCases(raws, { aliases: cfg.aliases, custAliases: cfg.custAliases, customers: loadCustomers() });
  const status = worst([src.code.status, src.oss.status, src.local.status, src.videos.status]);
  const meta = s => ({ status: s.status, note: s.note, count: s.raws.length, at: s.at });
  const snap = {
    fetchedAt: nowIso(), status,
    note: [src.code.note && 'Code：' + src.code.note, src.oss.note && 'OSS：' + src.oss.note,
      src.local.note && '本机：' + src.local.note, src.videos.note && '视频：' + src.videos.note].filter(Boolean).join('；'),
    sources: { code: meta(src.code), oss: meta(src.oss), local: meta(src.local), videos: meta(src.videos), codeup: { status: 'unconfigured', note: 'P2：需云效个人访问令牌', count: 0, at: '' } },
    videos: videosSnap(src.videos),
    total: cases.length, stats: M.stats(cases), cases
  };
  /* 标题缓存只留本轮访问过的键；沿用旧结果的源保留其全部旧键 */
  const used = {}, keepSrc = ['code', 'oss', 'local'].filter(k => src[k].status !== 'ok');
  Object.keys(cache).forEach(k => { if (seen.has(k) || keepSrc.includes(k.split('|')[0])) used[k] = cache[k]; });
  atomicWrite(STATE, JSON.stringify({ meta: used, sources: { code: { raws: src.code.raws, at: src.code.at }, oss: { raws: src.oss.raws, at: src.oss.at }, local: { raws: src.local.raws, at: src.local.at }, videos: { raws: src.videos.raws, at: src.videos.at } } }));
  atomicWrite(OUT_JSON, JSON.stringify(snap, null, 2));
  atomicWrite(OUT_JS, '// Open Workbench · 解决方案案例库快照（npm run refresh -- --only cases 生成；仅元数据，无凭据，无视频本体）\nwindow.__CASES__ = ' + JSON.stringify(snap) + ';\n');
  console.log(JSON.stringify({ ok: true, status, total: cases.length, code: src.code.raws.length, oss: src.oss.raws.length, local: src.local.raws.length, videos: snap.videos.count, merged: raws.length - cases.length, customers: snap.stats.customers }));
}

if (require.main === module) main().catch(e => { console.error(e && e.stack || e); process.exit(1); });

module.exports = { parseOssLs, groupUnits, buildRaw, mergeCases, matchCustomer, custNames, settle, worst, globMatch, fetchVideos, videosSnap, fetchLocal };
