'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const config = require('../config');
const { snippetOf, terms } = require('./util');

const REG = () => path.join(os.homedir(), 'Library/Application Support/obsidian/obsidian.json');
const MAX_FILES = 5000, MAX_BYTES = 1024 * 1024, TTL = 60 * 1000;
/* vault 绝对路径 → { at, notes: Map<rel, {title, mtime, size, text, tags}> } */
const CACHE = new Map();

function discover() {
  const reg = config.readJson(REG()) || {};
  return Object.values(reg.vaults || {}).filter(v => v && v.path).map(v => ({
    path: v.path, name: path.basename(v.path), open: !!v.open, exists: fs.existsSync(v.path)
  }));
}

function vaultRoot(src) {
  const p = config.expand(src.vault);
  try { return fs.realpathSync(p); } catch (e) { return null; }
}

function tagsOf(head) {
  const front = head.match(/^---\s*\n([\s\S]*?)\n---/);
  if (!front) return [];
  const one = front[1].match(/^tags:\s*\[([^\]]*)\]/m);
  if (one) return one[1].split(',').map(x => x.trim().replace(/^['"]|['"]$/g, '')).filter(Boolean).slice(0, 12);
  const many = front[1].match(/^tags:\s*\n((?:\s*-\s*.+\n?)+)/m);
  return many ? many[1].split('\n').map(x => x.replace(/^\s*-\s*/, '').trim()).filter(Boolean).slice(0, 12) : [];
}

/* 增量索引：TTL 内直接复用；过期后重扫目录，只重读 mtime 变化的文件 */
function index(root) {
  const prev = CACHE.get(root);
  if (prev && Date.now() - prev.at < TTL) return prev.notes;
  const old = prev ? prev.notes : new Map(), notes = new Map();
  (function walk(dir, depth) {
    if (notes.size >= MAX_FILES || depth > 10) return;
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { return; }
    for (const e of entries) {
      if (notes.size >= MAX_FILES) return;
      if (e.name.startsWith('.')) continue;
      const fp = path.join(dir, e.name);
      if (e.isDirectory()) { walk(fp, depth + 1); continue; }
      if (!e.isFile() || !e.name.toLowerCase().endsWith('.md')) continue;
      try {
        const st = fs.statSync(fp);
        if (st.size > MAX_BYTES) continue;
        const rel = path.relative(root, fp).split(path.sep).join('/');
        const o = old.get(rel);
        if (o && o.mtime === st.mtimeMs) { notes.set(rel, o); continue; }
        const text = fs.readFileSync(fp, 'utf8');
        notes.set(rel, { title: e.name.replace(/\.md$/i, ''), mtime: st.mtimeMs, size: st.size, text, low: text.toLowerCase(), tags: tagsOf(text.slice(0, 4096)) });
      } catch (err) { /* 单文件失败不阻断 */ }
    }
  })(root, 0);
  CACHE.set(root, { at: Date.now(), notes });
  return notes;
}

function inDirs(rel, dirs) {
  return !dirs || !dirs.length || dirs.some(d => rel === d || rel.startsWith(d.replace(/\/+$/, '') + '/'));
}

function item(src, root, rel, n) {
  return {
    sourceId: src.id, type: 'obsidian', id: rel, key: path.join(root, rel), title: n.title,
    space: rel.includes('/') ? rel.split('/')[0] : '', path: rel, mtime: new Date(n.mtime).toISOString(), tags: n.tags,
    url: 'obsidian://open?vault=' + encodeURIComponent(path.basename(root)) + '&file=' + encodeURIComponent(rel.replace(/\.md$/i, ''))
  };
}

async function test(src) {
  const root = vaultRoot(src);
  if (!root) return { ok: false, note: 'vault 路径不存在' };
  return { ok: true, note: '共 ' + index(root).size + ' 篇笔记' };
}

/* 左侧树：顶层目录 + 每个目录的笔记数 */
async function spaces(src) {
  const root = vaultRoot(src);
  if (!root) throw new Error('vault 路径不存在');
  const cnt = new Map();
  for (const rel of index(root).keys()) {
    if (!inDirs(rel, src.dirs)) continue;
    const top = rel.includes('/') ? rel.split('/')[0] : '';
    cnt.set(top, (cnt.get(top) || 0) + 1);
  }
  return Array.from(cnt.entries()).sort((a, b) => b[1] - a[1]).map(([id, n]) => ({ id, name: id || '（根目录）', count: n, leaf: true }));
}

async function list(src, space) {
  const root = vaultRoot(src);
  if (!root) throw new Error('vault 路径不存在');
  const out = [];
  for (const [rel, n] of index(root)) {
    if (!inDirs(rel, src.dirs)) continue;
    const top = rel.includes('/') ? rel.split('/')[0] : '';
    if (space != null && top !== space) continue;
    out.push(item(src, root, rel, n));
  }
  return out.sort((a, b) => b.mtime.localeCompare(a.mtime)).slice(0, 300);
}

async function search(src, q, k) {
  const root = vaultRoot(src);
  if (!root) throw new Error('vault 路径不存在');
  const ts = terms(q);
  if (!ts.length) return [];
  const hits = [];
  for (const [rel, n] of index(root)) {
    if (!inDirs(rel, src.dirs)) continue;
    const title = n.title.toLowerCase();
    let score = 0, all = true;
    for (const t of ts) {
      const inTitle = title.includes(t), inTag = n.tags.some(x => x.toLowerCase().includes(t));
      let c = 0, i = n.low.indexOf(t);
      while (i >= 0 && c < 10) { c++; i = n.low.indexOf(t, i + t.length); }
      if (!inTitle && !inTag && !c) { all = false; break; }
      score += (inTitle ? 6 : 0) + (inTag ? 3 : 0) + c;
    }
    if (!all) continue;
    hits.push(Object.assign(item(src, root, rel, n), { score, snippet: snippetOf(n.text.replace(/^---[\s\S]*?\n---/, ''), ts) }));
  }
  hits.sort((a, b) => b.score - a.score || b.mtime.localeCompare(a.mtime));
  return hits.slice(0, k).map((h, i) => Object.assign(h, { rank: i + 1 }));
}

/* 只读 vault 内的 .md：realpath 后必须仍在 vault 根下（挡 ../ 与软链越界） */
function safePath(root, rel) {
  if (typeof rel !== 'string' || !rel || rel.length > 1024 || rel.includes('\0') || !/\.md$/i.test(rel)) return null;
  let fp;
  try { fp = fs.realpathSync(path.resolve(root, rel)); } catch (e) { return null; }
  return fp.startsWith(root + path.sep) ? fp : null;
}

async function read(src, id) {
  const root = vaultRoot(src);
  if (!root) throw new Error('vault 路径不存在');
  const fp = safePath(root, id);
  if (!fp) throw new Error('非法路径');
  const body = fs.readFileSync(fp, 'utf8').slice(0, 200 * 1024);
  return { title: path.basename(fp).replace(/\.md$/i, ''), format: 'md', body, url: item(src, root, id, { title: '', mtime: 0, tags: [] }).url };
}

module.exports = { type: 'obsidian', label: '本地 Obsidian', discover, test, spaces, list, search, read, safePath, _cache: CACHE };
