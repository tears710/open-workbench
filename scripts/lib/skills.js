'use strict';
/*
 * Open Workbench · 本机技能（Skill）扫描 → health.js 快照的 skills 段
 *
 * 回答一个问题：本机装了哪些 Agent 技能、哪些真能被工作台的 AI 调用复用。
 * 结构逐段对齐 scripts/lib/mcp.js（sources → readSource → discover → viewOf → summary），
 * 分类维度也与 MCP 连接器同构，因此健康页可以复用同一套卡片/筛选/徽章交互。
 *
 * 四维分类：
 *   ① 来源 role   user / plugin / qoderwork / suppressed / workbench —— 注册表 SKILL_SOURCES
 *   ② 生效性      effective：插件技能要看 ~/.qoder/settings.json 的 enabledPlugins；
 *                  suppressed 与 workbench 恒不生效（前者被挪出加载路径，后者要装进 ~/.qoder/skills 才算）
 *   ③ 状态        ok / degraded / error / disabled / broken-link
 *   ④ 可复用性    prompt-only / tool-using —— 决定工作台能不能真用上它（见下）
 *
 * 为什么第④维是关键：scripts/lib/ai.js 走 QoderCLI headless，放开技能只给 `--tools Skill`
 * （Bash/Read/Write 仍全禁）。因此只有「纯提示词」技能真能被复用——带 scripts/ 或 references/ 的
 * 技能加载了也读不到自己的附属文件，标 tool-using 提示不可复用，避免用户以为勾上就能用。
 *
 * 红线（与 scan.js 同口径）：只读目录 + 解析 frontmatter；绝不调 qodercli skills enable/disable，
 *   不碰凭据，不执行技能内任何脚本；未安装的技能整项不进快照。
 * 成本提示：SKILL.md 会被整篇注入上下文（本机均值 13KB、最大 65KB），故 bytes 一并给出。
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const config = require('./config');
const updater = require('./update');
const MODEL = require('../../assets/models/datasource-model');

/* 技能名允许中文（qoderwork 自定义插件里大量存在，如「双周报汇总」），口径与 mcp.js NAME_RE 一致 */
const NAME_RE = /^[\w@.:\u4e00-\u9fa5 -]{1,80}$/;
const FRONT_MATTER_MAX = 64 * 1024;   /* 只读文件头，不为解析 frontmatter 把 65KB 正文全吃进来 */
/* 描述截断：卡片只显示前 220 字，存 600 纯属浪费——data/health.js 被 22 个页面引入 */
const DESC_MAX = 260;

function tilde(p) {
  const h = os.homedir();
  return String(p || '').indexOf(h) === 0 ? '~' + String(p).slice(h.length) : String(p || '');
}
function isDir(p) { try { return fs.statSync(p).isDirectory(); } catch (e) { return false; } }

/* ---------------- frontmatter 解析（YAML 子集，零依赖） ----------------
 * 只认顶层 `key: value`；遇到缩进块（metadata: 之类）整块跳过，不做递归解析——
 * 展示用不到，且避免为一个只读扫描引入 YAML 解析器。
 * 但块标量必须支持：本机技能大量写 `description: >` 后接缩进正文，
 * 不处理的话描述会被解析成一个 ">" 字符（真实发生过，页面上就显示个尖括号）。 */
const BLOCK_RE = /^[>|][+-]?\d*$/;
function parseFrontmatter(text) {
  const s = String(text || '');
  if (s.slice(0, 3) !== '---') return { ok: false, note: '文件未以 --- 开头' };
  const end = s.indexOf('\n---', 3);
  if (end < 0) return { ok: false, note: 'frontmatter 未闭合' };
  const lines = s.slice(3, end).split('\n');
  const out = {};
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    if (!raw.trim() || /^\s/.test(raw)) continue;          /* 空行与缩进块内容跳过 */
    const c = raw.indexOf(':');
    if (c <= 0) continue;
    const k = raw.slice(0, c).trim();
    if (!/^[A-Za-z_][\w-]*$/.test(k)) continue;
    let v = raw.slice(c + 1).trim();
    if (BLOCK_RE.test(v)) {
      /* 折叠标量（>）并成一行、字面标量（|）保留换行；缩进行读完即止 */
      const buf = [];
      while (i + 1 < lines.length && /^\s+\S/.test(lines[i + 1])) buf.push(lines[++i].trim());
      v = v[0] === '|' ? buf.join('\n') : buf.join(' ');
    }
    if (!v) continue;                                      /* 键下面是嵌套块，本层无值 */
    if ((v[0] === '"' && v.slice(-1) === '"') || (v[0] === "'" && v.slice(-1) === "'")) v = v.slice(1, -1);
    out[k] = v;
  }
  /* name 与 description 都要有：description 是宿主判断「什么时候该触发这个技能」的唯一依据，
   * 缺了它技能虽然还在目录里，实际上永远不会被自动选中 */
  const miss = [!out.name && 'name', !out.description && 'description'].filter(Boolean);
  if (miss.length) return { ok: false, note: 'frontmatter 缺 ' + miss.join(' 与 ') };
  return { ok: true, fields: out };
}
function boolOf(v) { return v === true || v === 'true' || v === 'yes'; }

/* ---------------- 来源 ---------------- */
function sources(cfg) {
  const c = cfg || config.load();
  const extra = Array.isArray((c.skills || {}).sources) ? (c.skills || {}).sources : [];
  return MODEL.skillSources(extra).map(function (s) {
    /* '@repo' 前缀 = 相对本仓库根（本仓自带的 skill/ 目录）；其余走 config.expand 处理 ~ */
    const isRepo = String(s.dir).indexOf('@repo') === 0;
    const dir = isRepo ? path.join(config.ROOT, String(s.dir).slice(5).replace(/^\/+/, '')) : config.expand(s.dir);
    return {
      role: s.role,
      label: s.label,
      effective: s.effective === true,
      /* kind: flat = 目录下每个子目录一个技能；walk = 递归找 skills/<name>/SKILL.md（插件缓存形态）；
       * single = 该路径本身就是一个技能目录（本仓 skill/） */
      kind: s.kind || 'flat',
      dir: dir,
      shown: isRepo ? '<repo>' + String(s.dir).slice(5) : tilde(dir)
    };
  });
}

/* 递归找 skills/<name>/SKILL.md（插件缓存形态），深度封顶避免误扫进 node_modules 一类的大目录 */
function walkPluginSkills(root, maxDepth) {
  const out = [];
  const limit = maxDepth || 6;
  (function step(dir, depth) {
    if (depth > limit) return;
    let entries = null;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { return; }
    for (const e of entries) {
      if (!e.isDirectory() && !e.isSymbolicLink()) continue;
      if (e.name === 'node_modules' || e.name[0] === '.') continue;
      const fp = path.join(dir, e.name);
      if (e.name === 'skills' && isDir(fp)) {
        let subs = null;
        try { subs = fs.readdirSync(fp, { withFileTypes: true }); } catch (err) { continue; }
        for (const sd of subs) {
          const sk = path.join(fp, sd.name, 'SKILL.md');
          try { if (fs.statSync(sk).isFile()) out.push({ dir: path.join(fp, sd.name), file: sk, plugin: dir }); } catch (err) { /* 无 SKILL.md */ }
        }
        continue;
      }
      step(fp, depth + 1);
    }
  })(root, 0);
  return out;
}

/* 读一个来源：返回该源下所有技能条目（未合并、未判生效） */
function readSource(src) {
  const res = { exists: false, error: null, items: [] };
  if (src.kind === 'single') {
    const fp = path.join(src.dir, 'SKILL.md');
    try { if (!fs.statSync(fp).isFile()) return Object.assign(res, { error: '未找到 SKILL.md' }); } catch (e) { return Object.assign(res, { error: '路径不存在' }); }
    res.exists = true;
    res.items.push({ dir: src.dir, file: fp, plugin: null });
    return res;
  }
  if (!isDir(src.dir)) return Object.assign(res, { error: '目录不存在' });
  res.exists = true;
  if (src.kind === 'walk') {
    res.items = walkPluginSkills(src.dir, 6);
    return res;
  }
  let entries = null;
  try { entries = fs.readdirSync(src.dir, { withFileTypes: true }); } catch (e) { return Object.assign(res, { error: '目录不可读' }); }
  for (const e of entries) {
    if (e.name[0] === '.') continue;
    const fp = path.join(src.dir, e.name);
    /* 软链要单独判：本机 ~/.qoder/skills 86 项里 38 个是软链、6 个目标已失效，
     * 直接用 statSync 会把断链和「目录不存在」混成一类，用户看不出是链接坏了 */
    let lst = null;
    try { lst = fs.lstatSync(fp); } catch (err) { continue; }
    const item = { dir: fp, file: path.join(fp, 'SKILL.md'), plugin: null, symlink: lst.isSymbolicLink() };
    if (lst.isSymbolicLink()) {
      let target = null;
      try { target = fs.readlinkSync(fp); } catch (err) { target = null; }
      item.linkTarget = target ? tilde(path.isAbsolute(target) ? target : path.resolve(src.dir, target)) : null;
      try { fs.statSync(fp); } catch (err) { item.broken = true; res.items.push(item); continue; }
    }
    if (!lst.isDirectory() && !item.symlink) continue;
    try { if (!fs.statSync(item.file).isFile()) { item.noSkillMd = true; } } catch (err) { item.noSkillMd = true; }
    res.items.push(item);
  }
  return res;
}

/* 插件是否启用：cache/<bundler>/<plugin>/… 对应 settings.json enabledPlugins["<plugin>@<bundler>"] */
function enabledPlugins() {
  try {
    const s = JSON.parse(fs.readFileSync(path.join(os.homedir(), '.qoder', 'settings.json'), 'utf8'));
    return s && typeof s.enabledPlugins === 'object' && s.enabledPlugins ? s.enabledPlugins : {};
  } catch (e) { return {}; }
}
function pluginKeyOf(pluginDir) {
  if (!pluginDir) return null;
  const rel = path.relative(path.join(os.homedir(), '.qoder', 'plugins', 'cache'), pluginDir);
  if (!rel || rel.indexOf('..') === 0) return null;
  const seg = rel.split(path.sep);
  return seg.length >= 2 ? seg[1] + '@' + seg[0] : null;
}
function usageMap() {
  try {
    const u = JSON.parse(fs.readFileSync(path.join(os.homedir(), '.qoder', 'skill-usage.json'), 'utf8'));
    return u && typeof u === 'object' ? u : {};
  } catch (e) { return {}; }
}

/* 可复用性：无 scripts/ 与 references/ 才算 prompt-only */
function reusabilityOf(dir) {
  for (const sub of ['scripts', 'references']) {
    if (isDir(path.join(dir, sub))) return 'tool-using';
  }
  return 'prompt-only';
}
function sizeOf(fp) { try { return fs.statSync(fp).size; } catch (e) { return 0; } }
function mtimeOf(fp) { try { return fs.statSync(fp).mtimeMs; } catch (e) { return 0; } }
function statusOf(e) {
  return e.broken ? 'broken-link'
    : e.noSkillMd ? 'error'
      : e.suppressed ? 'disabled'
        : !e.fmOk ? 'degraded'
          : 'ok';
}

/* ---------------- 出站视图 ----------------
 * data/health.js 被 22 个页面引入，169 个技能逐项铺开体积很可观：
 * 可选字段为空时整个键都不写（存 null 每字段每项要多花约 19 字节），mtimeMs 只用于内部去重不出站。 */
function viewOf(name, entries, opts) {
  /* 同名多处（含插件缓存的多历史版本）合并为一项：生效来源优先，其次版本号，
   * 版本不可比或相同再取 SKILL.md 最新的那份（文件系统 mtime 精度在 CI/Linux 上可能相同）。 */
  const sorted = entries.slice().sort(function (a, b) {
    if (a.effective !== b.effective) return a.effective ? -1 : 1;
    const av = a.fm && a.fm.version, bv = b.fm && b.fm.version;
    if (av && bv) {
      try { const d = updater.compareVersion(bv, av); if (d) return d; } catch (e) { /* 非 semver 回落到 mtime */ }
    }
    return (b.mtimeMs || 0) - (a.mtimeMs || 0);
  });
  const best = sorted[0];
  const fm = best.fm || {};
  const effective = sorted.some(function (e) { return e.effective; });
  const status = statusOf(best);
  const v = {
    name: name,
    status: status,
    effective: effective,
    sources: Array.from(new Set(sorted.map(function (e) { return e.role; }))),
    path: tilde(best.dir),
    /* 可复用 = 生效 ＋ 纯提示词 ＋ 状态正常，三者缺一不可：
     * 未被生效宿主加载的技能（如 QoderWork 自定义插件）QoderCLI 根本调不到，标成可复用会误导 */
    reusable: effective && status === 'ok' && best.reusable === 'prompt-only',
    reusability: best.reusable || 'unknown',
    description: String(fm.description || fm.description_zh || '').slice(0, DESC_MAX)
  };
  /* 目录名与技能名不同才带（中文名技能的目录往往是 ASCII，搜索时要能命中两者） */
  if (best.dirName && best.dirName !== name) v.dirName = best.dirName;
  if (best.bytes) v.bytes = best.bytes;
  if (fm.version) v.version = fm.version;
  if (fm.author) v.author = String(fm.author).slice(0, 80);
  if (fm['user-invocable'] != null) v.userInvocable = boolOf(fm['user-invocable']);
  if (fm['argument-hint']) v.argumentHint = String(fm['argument-hint']).slice(0, 120);
  if (fm.description_zh && String(fm.description_zh) !== String(fm.description || '')) {
    v.descriptionZh = String(fm.description_zh).slice(0, DESC_MAX);
  }
  if (best.symlink) v.symlink = true;
  if (best.linkTarget && best.broken) v.linkTarget = best.linkTarget;
  if (best.pluginKey) v.pluginKey = best.pluginKey;
  /* 同名多来源：每个 role 保留一条明细，供页面展开与人工裁决；同 role 的多历史版本
   * （插件缓存）仍按生效优先、mtime 最新合并，不算冲突 */
  const perRole = [], seenRole = new Set();
  for (const e of sorted) if (!seenRole.has(e.role)) { seenRole.add(e.role); perRole.push(e); }
  if (perRole.length > 1) {
    v.variants = perRole.slice(0, 6).map(function (e) {
      const x = {
        role: e.role, path: tilde(e.dir), effective: !!e.effective, status: statusOf(e),
        bytes: e.bytes || 0, reusable: !!(e.effective && !e.broken && !e.noSkillMd && e.reusable === 'prompt-only')
      };
      if (e.fm && e.fm.version) x.version = String(e.fm.version);
      return x;
    });
    const reasons = [];
    if (perRole.filter(function (e) { return e.effective && !e.broken && !e.noSkillMd; }).length >= 2) reasons.push('multi-effective');
    const versions = perRole.map(function (e) { return e.fm && e.fm.version; }).filter(Boolean);
    if (versions.length >= 2 && new Set(versions).size > 1) reasons.push('version-diff');
    if (reasons.indexOf('version-diff') < 0) {
      const sizes = perRole.map(function (e) { return e.bytes || 0; }).filter(function (n) { return n > 0; });
      if (sizes.length >= 2 && new Set(sizes).size > 1) reasons.push('size-diff');
    }
    if (reasons.length) { v.conflict = true; v.conflictReason = reasons; }
  }
  const u = opts.usage && opts.usage[name];
  if (u && typeof u === 'object') v.usage = { usageCount: Number(u.usageCount) || 0, lastUsedAt: Number(u.lastUsedAt) || null };
  const note = best.note || (status === 'broken-link' ? '软链目标已失效：' + (best.linkTarget || '?')
    : status === 'error' ? '目录下没有 SKILL.md'
      : status === 'disabled' ? '已被宿主停用（挪出加载路径）'
        : status === 'degraded' ? (best.fmNote || 'frontmatter 不完整')
          : '');
  if (note) v.note = note;
  return v;
}

/* ---------------- 发现 ---------------- */
/* 扫描内部结果：来源摘要 ＋ 按名分组的条目（条目含内部 dir，只供桥做路径校验，不出快照） */
function collect(cfg) {
  const srcs = sources(cfg);
  const enabled = enabledPlugins();
  const byName = new Map();
  const outSources = [];

  for (const s of srcs) {
    const r = readSource(s);
    outSources.push({
      role: s.role, label: s.label, shown: s.shown, effective: s.effective,
      exists: r.exists, count: r.items.length, error: r.error || null
    });
    if (!r.exists) continue;
    for (const it of r.items) {
      const dirName = path.basename(it.dir);
      let name = dirName, fm = {}, fmOk = false, fmNote = '';
      if (!it.broken && !it.noSkillMd) {
        let head = '';
        try {
          const fd = fs.openSync(it.file, 'r');
          const buf = Buffer.alloc(FRONT_MATTER_MAX);
          const n = fs.readSync(fd, buf, 0, FRONT_MATTER_MAX, 0);
          fs.closeSync(fd);
          head = buf.toString('utf8', 0, Math.max(0, n));
        } catch (e) { fmNote = 'SKILL.md 不可读'; }
        const parsed = head ? parseFrontmatter(head) : { ok: false, note: fmNote || '空文件' };
        fmOk = !!parsed.ok;
        fmNote = parsed.note || '';
        fm = parsed.fields || {};
        if (fm.name && NAME_RE.test(String(fm.name))) name = String(fm.name).trim();
      }
      if (!NAME_RE.test(name)) continue;
      /* 插件技能：宿主 enabledPlugins 里对应键为 true 才算生效 */
      const pluginKey = s.role === 'plugin' ? pluginKeyOf(it.plugin) : null;
      let effective = s.effective;
      if (s.role === 'plugin') effective = !!(pluginKey && enabled[pluginKey] === true);
      /* 断链 / 缺 SKILL.md 的条目宿主根本加载不了，不能因为所在来源整体生效就跟着标生效 */
      const unreadable = !!it.broken || !!it.noSkillMd;
      if (unreadable) effective = false;
      const entry = {
        role: s.role, dirName: dirName, dir: it.dir, effective: effective,
        broken: !!it.broken, noSkillMd: !!it.noSkillMd, suppressed: s.role === 'suppressed',
        symlink: !!it.symlink, linkTarget: it.linkTarget || null,
        fm: fm, fmOk: fmOk, fmNote: fmNote,
        /* 读不到内容就无从判断可复用性：记 unknown，别兜底成 tool-using（会让页面给出错误的原因） */
        reusable: unreadable ? 'unknown' : reusabilityOf(it.dir),
        bytes: unreadable ? 0 : sizeOf(it.file),
        mtimeMs: mtimeOf(it.file),
        pluginKey: pluginKey,
        note: ''
      };
      const hit = byName.get(name);
      if (hit) hit.push(entry); else byName.set(name, [entry]);
    }
  }

  return { sources: outSources, byName: byName };
}
function discover(cfg) {
  const usage = usageMap();
  const c = collect(cfg);
  const skills = Array.from(c.byName.entries())
    .map(function (kv) { return viewOf(kv[0], kv[1], { usage: usage }); })
    .sort(function (a, b) {
      /* 生效且可复用的排前面，其余按名字——健康页默认只出 status==='ok'，排序要稳定 */
      const rank = x => (x.effective ? 0 : 1) * 10 + (x.status === 'ok' ? 0 : 4) + (x.reusable ? 0 : 2);
      const d = rank(a) - rank(b);
      return d !== 0 ? d : String(a.name).localeCompare(String(b.name));
    });

  return {
    sources: c.sources,
    skills: skills,
    summary: {
      total: skills.length,
      effective: skills.filter(s => s.effective).length,
      notLoaded: skills.filter(s => !s.effective).length,
      ok: skills.filter(s => s.status === 'ok').length,
      degraded: skills.filter(s => s.status === 'degraded').length,
      broken: skills.filter(s => s.status === 'broken-link').length,
      disabled: skills.filter(s => s.status === 'disabled').length,
      error: skills.filter(s => s.status === 'error').length,
      promptOnly: skills.filter(s => s.reusability === 'prompt-only').length,
      toolUsing: skills.filter(s => s.reusability === 'tool-using').length,
      /* 读不到 SKILL.md（断链 / 缺文件）的无从判断，单列一档——混进 tool-using 会让页面给出错误原因 */
      reusabilityUnknown: skills.filter(s => s.reusability === 'unknown').length,
      reusable: skills.filter(s => s.reusable).length,
      bytes: skills.reduce((a, s) => a + (s.bytes || 0), 0)
    }
  };
}

/* 定位某个技能在各来源的实际目录：桥做引入路径白名单校验用（不出快照、不含正文） */
function locate(cfg, name) {
  const key = String(name == null ? '' : name).trim();
  if (!key) return [];
  const c = collect(cfg);
  return (c.byName.get(key) || []).map(function (e) {
    return {
      role: e.role, dir: e.dir, effective: !!e.effective, suppressed: !!e.suppressed,
      status: statusOf(e), version: e.fm && e.fm.version ? String(e.fm.version) : ''
    };
  });
}

module.exports = { sources, readSource, discover, viewOf, locate, parseFrontmatter, reusabilityOf, pluginKeyOf, enabledPlugins, usageMap, NAME_RE };
