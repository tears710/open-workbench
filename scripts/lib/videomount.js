'use strict';
/*
 * Open Workbench · 本地视频案例挂载（案例库视频区唯一口径，零依赖）
 *
 * 双端共用，保证 token 口径一致：
 *   tools/fetch/cases_fetch.js —— 扫描挂载目录 → 快照 items（标题 / 大小 / 时长 / OSS 对外链接）
 *   scripts/bridge.js          —— GET /media/video/<token> 按 token 反查真身，Range 流式播放
 *
 * 配置（tools/cases.json，个人配置不入库）：
 *   "videos": { "dirs": ["~/Documents/SA-FY2027/video_case"], "exclude": ["_*"], "ossPrefix": "video_case" }
 *   dirs：本地挂载根，~ 展开；根下一级目录 = 「案例集」（与 OSS collection 模式同粒度）。
 *   exclude：* 通配，匹配案例集目录名（根级散文件按文件名匹配），叠加内置排除（assets/_* 等）。
 *   ossPrefix：OSS 桶内同名前缀，fetch 侧交叉匹配出对外分享链接（桥侧不用）。
 *
 * 护栏（与 statics.js 同口径）：
 *   1. 扩展名白名单：mp4 / mov / m4v / webm，其余一律不服务。
 *   2. 相对段 / 隐藏段拒绝（.. / . 开头段）。
 *   3. 双层越界检查：resolve 后必须在挂载目录内，再 realpath 对比防 symlink 逃逸。
 *   4. token 是 sha1(挂载名/相对路径) 前 12 位 hex —— URL 不含真实路径与客户名，快照里也只有相对路径。
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');

const VIDEO_EXT = {
  '.mp4': 'video/mp4',
  '.m4v': 'video/mp4',
  '.mov': 'video/quicktime',
  '.webm': 'video/webm'
};
/* 与 cases_fetch 的案例排除同源：静态资源 / 模板目录不是案例 */
const BUILTIN_EXCLUDE = ['assets', 'static', 'css', 'js', 'img', 'images', 'fonts', 'lib', 'vendor', 'node_modules', '_*', '.*'];
const MAX_ITEMS = 400;

function readJson(fp, fallback) { try { return JSON.parse(fs.readFileSync(fp, 'utf8')); } catch (e) { return fallback; } }

/* 本地时区时间戳（与 refresh.js nowStamp 同格式：YYYY-MM-DDTHH:mm:ss+08:00） */
function isoLocal(d) {
  const p = n => String(n).padStart(2, '0'), tz = -d.getTimezoneOffset();
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`
    + (tz >= 0 ? '+' : '-') + p(Math.floor(Math.abs(tz) / 60)) + ':' + p(Math.abs(tz) % 60);
}

function globMatch(name, pats) {
  return (pats || []).some(p => new RegExp('^' + String(p).replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*') + '$', 'i').test(name));
}

/* tools/cases.json → 归一化视频配置；未配置返回 null */
function normalizeCfg(v) {
  if (!v || typeof v !== 'object' || !Array.isArray(v.dirs)) return null;
  const dirs = v.dirs.map(d => String(d || '').trim()).filter(Boolean).map(d => d.replace(/^~(?=\/|$)/, os.homedir()));
  if (!dirs.length) return null;
  return {
    dirs,
    exclude: Array.isArray(v.exclude) ? v.exclude : [],
    ossPrefix: String(v.ossPrefix || '').replace(/^\/+|\/+$/g, '')
  };
}
function loadCfg(rootDir) {
  const cfg = readJson(path.join(rootDir, 'tools', 'cases.json'), null);
  return cfg ? normalizeCfg(cfg.videos) : null;
}

function tokenOf(mountName, rel) {
  return crypto.createHash('sha1').update(mountName + '/' + rel).digest('hex').slice(0, 12);
}
function titleOf(base) {
  const t = base.replace(/\.[^.]+$/, '').replace(/_+/g, ' ').trim();
  return t || base;
}

/* 扫描挂载目录：一级目录 = 案例集；根级散文件归「未分组」。
 * 返回 { status, note, mounts, groups, items }。items 内部字段（abs/dirReal/mount）不进快照。 */
function scan(rootDir, cfgIn) {
  const cfg = cfgIn ? normalizeCfg(cfgIn) : loadCfg(rootDir);
  if (!cfg) return { status: 'unconfigured', note: '未配置 videos.dirs', mounts: [], groups: [], items: [] };
  const exclude = BUILTIN_EXCLUDE.concat(cfg.exclude);
  const mounts = [], items = [];
  const missing = [];
  for (const dir of cfg.dirs) {
    let real;
    try { real = fs.realpathSync(dir); } catch (e) { missing.push(dir); continue; }
    const name = path.basename(real.replace(/\/+$/, ''));
    let count = 0;
    /* 显式栈代替递归：跳过隐藏段与相对段（与 statics.resolvePath 同口径） */
    const stack = [{ abs: real, rel: '' }];
    while (stack.length) {
      const cur = stack.pop();
      let entries;
      try { entries = fs.readdirSync(cur.abs, { withFileTypes: true }); } catch (e) { continue; }
      for (const ent of entries) {
        if (ent.name === '.' || ent.name === '..' || ent.name[0] === '.') continue;
        const abs = path.join(cur.abs, ent.name);
        const rel = cur.rel ? cur.rel + '/' + ent.name : ent.name;
        if (ent.isDirectory()) {
          if (items.length >= MAX_ITEMS) continue;
          stack.push({ abs, rel });
        } else if (ent.isFile()) {
          const ext = path.extname(ent.name).toLowerCase();
          if (!VIDEO_EXT[ext]) continue;
          const seg = rel.split('/');
          const group = seg.length > 1 ? seg[0] : '未分组';
          /* exclude 对每一段（目录名 / 文件名）分别匹配：_draft 这类藏在二级目录里的草稿也能排掉 */
          if (seg.some(s => globMatch(s, exclude))) continue;
          let st;
          try { st = fs.statSync(abs); } catch (e) { continue; }
          if (!st.size) continue;
          count++;
          if (items.length >= MAX_ITEMS) continue;
          items.push({
            token: tokenOf(name, rel), group, title: titleOf(ent.name), file: rel, ext,
            size: st.size, mtime: isoLocal(st.mtime), abs, dirReal: real, mount: name
          });
        }
      }
    }
    mounts.push({ name, dir: real, count });
  }
  if (!mounts.length) return { status: 'error', note: '挂载目录全部不可读：' + missing.join('、'), mounts, groups: [], items: [] };
  /* 案例集目录枚举与排除走上面的文件分支；这里再按 items 汇总分组计数 */
  const gc = {};
  items.forEach(it => { gc[it.group] = (gc[it.group] || 0) + 1; });
  const groups = Object.keys(gc).sort((a, b) => a.localeCompare(b, 'zh')).map(name => ({ name, count: gc[name] }));
  items.sort((a, b) => b.mtime.localeCompare(a.mtime) || a.title.localeCompare(b.title, 'zh'));
  const notes = [];
  if (missing.length) notes.push('不可读目录：' + missing.join('、'));
  if (items.length >= MAX_ITEMS) notes.push('超过 ' + MAX_ITEMS + ' 个已截断');
  return { status: missing.length ? 'degraded' : 'ok', note: notes.join('；'), mounts, groups, items };
}

/* token → 可播放真身。绝不在 URL 里收路径，只收 12 位 hex token。 */
function resolve(rootDir, token, cfgIn, scanIn) {
  const cfg = cfgIn || loadCfg(rootDir);
  if (!cfg) return { ok: false, code: 404, note: '未配置视频挂载' };
  if (!/^[0-9a-f]{12}$/.test(String(token || ''))) return { ok: false, code: 404, note: '视频不存在' };
  const sc = scanIn || scan(rootDir, cfg);
  const item = sc.items.find(it => it.token === token);
  if (!item) return { ok: false, code: 404, note: '视频不存在（可能已移动或重命名，重跑刷新可校正）' };
  let real, st;
  try { real = fs.realpathSync(item.abs); st = fs.statSync(real); } catch (e) { return { ok: false, code: 404, note: '文件已不可用' }; }
  if (!st.isFile()) return { ok: false, code: 404, note: '文件已不可用' };
  /* 双层越界：resolve 在挂载目录内（scan 时已保证 abs 拼自 dirReal），realpath 防扫描后被换成外指软链 */
  if (real !== item.dirReal && real.indexOf(item.dirReal + path.sep) !== 0) return { ok: false, code: 403, note: '越界（软链）' };
  const ext = path.extname(real).toLowerCase();
  if (!VIDEO_EXT[ext]) return { ok: false, code: 403, note: '扩展名不在白名单' };
  return { ok: true, abs: real, size: st.size, type: VIDEO_EXT[ext] };
}

/* Range 头解析：null = 无/忽略（200 全量）；'unsat' = 416；{start,end} = 206（含后缀区间 bytes=-N）。
 * 多区间 / 奇形怪状一律忽略回落全量，浏览器会自己再切。 */
function parseRange(header, size) {
  if (!header) return null;
  const m = /^bytes=(\d*)-(\d*)$/.exec(String(header).trim());
  if (!m || (m[1] === '' && m[2] === '')) return null;
  if (!size) return 'unsat';
  let start = m[1] === '' ? null : +m[1];
  let end = m[2] === '' ? null : +m[2];
  if (start === null) { start = Math.max(0, size - (end || 0)); end = size - 1; }
  else end = end === null ? size - 1 : Math.min(end, size - 1);
  if (start >= size || start > end) return 'unsat';
  return { start, end };
}

/* ---------------- mp4 / mov 时长：走 ISO-BMFF 顶层 box 找 moov → mvhd（不读媒体数据） ----------------
 * mdat 用 size 跳过（718MB 文件也只读几 KB）；moov 在头（faststart）或尾都适用。
 * mvhd v0: timescale@p+12, duration@p+16；v1: timescale@p+20, duration(64bit)@p+24。
 * 'mvhd' 字样可能撞上 track 名里的文本，故逐候选校验 version 与时长合理域。 */
const MAX_MOOV = 2 * 1024 * 1024;
function readAt(fd, pos, len) {
  const b = Buffer.alloc(len);
  const n = fs.readSync(fd, b, 0, len, pos);
  return b.slice(0, n);
}
function parseMvhd(buf) {
  const needle = Buffer.from('mvhd');
  let i = buf.indexOf(needle);
  while (i >= 0) {
    const p = i + 4; /* version/flags 起点 */
    try {
      const ver = buf[p];
      let dur = null;
      if (ver === 0 && p + 20 <= buf.length) {
        const ts = buf.readUInt32BE(p + 12);
        if (ts) dur = buf.readUInt32BE(p + 16) / ts;
      } else if (ver === 1 && p + 32 <= buf.length) {
        const ts = buf.readUInt32BE(p + 20);
        if (ts) dur = Number(buf.readBigUInt64BE(p + 24)) / ts;
      }
      if (dur != null && dur > 0 && dur < 864000) return Math.round(dur);
    } catch (e) { /* 下一个候选 */ }
    i = buf.indexOf(needle, i + 4);
  }
  return null;
}
function mp4Duration(abs) {
  let fd;
  try { fd = fs.openSync(abs, 'r'); } catch (e) { return null; }
  try {
    let pos = 0;
    for (let guard = 0; guard < 64; guard++) {
      const h = readAt(fd, pos, 16);
      if (h.length < 8) return null;
      let size = h.readUInt32BE(0);
      const type = h.toString('latin1', 4, 8);
      if (size === 1) { if (h.length < 16) return null; size = Number(h.readBigUInt64BE(8)); }
      /* size==0 表示「到文件尾」（合法规格，只是少见）：moov 就按文件长度兜住，其余类型视为结束 */
      if (size === 0) {
        if (type !== 'moov') return null;
        const len = Math.max(0, fs.fstatSync(fd).size - pos - 8);
        return parseMvhd(readAt(fd, pos + 8, Math.min(len, MAX_MOOV)));
      }
      if (size < 8) return null;
      if (type === 'moov') return parseMvhd(readAt(fd, pos + 8, Math.min(size - 8, MAX_MOOV)));
      pos += size;
    }
    return null;
  } finally { fs.closeSync(fd); }
}

/* ---------------- 封面：刷新期 ffmpeg 抽一帧 → data/video-covers/<token>.jpg ----------------
 * 只在 fetch 侧跑（桥的请求路径上不做重活）；makeCovers 抽帧、stampCovers 把存在的封面
 * 写成快照字段 cover='/media/cover/<token>.jpg'，页面卡面当海报帧用，缺封面回落渐变底。
 * 缓存口径：封面比源文件新就不重抽；ffmpeg 缺失 / 抽帧失败 → 不留半成品、不出 cover 字段。
 * 封面与视频同敏感度（客户现场画面）：演示模式不渲染，data/ 整目录 gitignore 不出本机。 */
const COVER_DIRNAME = 'video-covers';
function coverFile(rootDir, token) { return path.join(rootDir, 'data', COVER_DIRNAME, token + '.jpg'); }
function coverUrl(token) { return '/media/cover/' + token + '.jpg'; }
function makeCovers(rootDir, items, opts) {
  const o = opts || {};
  const bin = o.bin || process.env.FFMPEG_BIN || 'ffmpeg';
  const list = Array.isArray(items) ? items : [];
  if (!list.length) return { made: 0, skipped: 0, failed: 0 };
  const dir = path.join(rootDir, 'data', COVER_DIRNAME);
  let made = 0, skipped = 0, failed = 0;
  for (const it of list) {
    if (!it || !it.token || !it.abs) continue;
    const out = coverFile(rootDir, it.token);
    let cur; try { cur = fs.statSync(out); } catch (e) { cur = null; }
    let src; try { src = fs.statSync(it.abs); } catch (e) { continue; }
    if (cur && cur.size && cur.mtimeMs >= src.mtimeMs) { skipped++; continue; }
    /* 取靠前的一帧（片头常有黑场 / 录屏软件水印页，取 1/4 处且不超过 2 秒） */
    const at = Math.min(2, Math.max(0.5, (it.dur || 4) * 0.25));
    try { fs.mkdirSync(dir, { recursive: true }); } catch (e) { failed++; continue; }
    const r = spawnSync(bin, ['-y', '-loglevel', 'error', '-ss', String(at), '-i', it.abs,
      '-frames:v', '1', '-vf', 'scale=640:-2', '-q:v', '4', out], { timeout: 30000 });
    if (r.status === 0 && fs.existsSync(out) && fs.statSync(out).size > 0) made++;
    else { failed++; try { fs.rmSync(out, { force: true }); } catch (e) { /* 半成品下次重抽 */ } }
  }
  return { made, skipped, failed };
}
function stampCovers(rootDir, items) {
  (Array.isArray(items) ? items : []).forEach(it => {
    if (!it || !it.token) return;
    try { if (fs.statSync(coverFile(rootDir, it.token)).size > 0) it.cover = coverUrl(it.token); } catch (e) { /* 无封面回落渐变底 */ }
  });
  return items;
}

module.exports = { VIDEO_EXT, normalizeCfg, loadCfg, scan, resolve, parseRange, mp4Duration, tokenOf, globMatch, isoLocal,
  COVER_DIRNAME, coverFile, coverUrl, makeCovers, stampCovers };
