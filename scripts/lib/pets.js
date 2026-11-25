'use strict';
/*
 * Open Workbench · 桌宠包发现（Petdex / Codex 兼容格式，只读）
 *
 * 宠物包 = <root>/<slug>/pet.json + 同目录唯一 spritesheet.webp|png
 * （8 列 × 9 行 v1 / × 11 行 v2 图集，推荐 1536×1872；行序见 assets/components/pet.js）。
 * 素材来自第三方（npx petdex install <slug>），仓库不内置不复制，桥只按需读本机目录。
 * 护栏：slug 白名单正则；只认目录内两种固定文件名；realpath 防 symlink 逃逸；体积上限。
 */
const fs = require('fs');
const os = require('os');
const path = require('path');

const SLUG_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/i;
const SHEETS = ['spritesheet.webp', 'spritesheet.png'];
const TYPES = { '.webp': 'image/webp', '.png': 'image/png' };
const MAX_JSON = 64 * 1024;
const MAX_SHEET = 12 * 1024 * 1024;

function defaultRoots() {
  const h = os.homedir();
  return [
    { dir: path.join(h, '.petdex', 'pets'), source: 'petdex' },
    { dir: path.join(h, '.codex', 'pets'), source: 'codex' }
  ];
}

function inside(rootReal, abs) {
  let real;
  try { real = fs.realpathSync(abs); } catch (e) { return null; }
  return real.startsWith(rootReal + path.sep) ? real : null;
}

function readPack(root, slug) {
  if (!SLUG_RE.test(slug)) return null;
  let rootReal;
  try { rootReal = fs.realpathSync(root.dir); } catch (e) { return null; }
  const dir = path.join(root.dir, slug);
  const jsonAbs = inside(rootReal, path.join(dir, 'pet.json'));
  if (!jsonAbs) return null;
  let meta = {};
  try {
    if (fs.statSync(jsonAbs).size > MAX_JSON) return null;
    meta = JSON.parse(fs.readFileSync(jsonAbs, 'utf8')) || {};
  } catch (e) { return null; }
  const sheets = SHEETS.map(f => inside(rootReal, path.join(dir, f))).filter(Boolean);
  if (sheets.length !== 1) return null;
  let st;
  try { st = fs.statSync(sheets[0]); } catch (e) { return null; }
  if (!st.isFile() || st.size <= 0 || st.size > MAX_SHEET) return null;
  const str = v => (typeof v === 'string' ? v.trim().slice(0, 80) : '');
  return {
    slug,
    name: str(meta.displayName) || str(meta.name) || slug,
    description: str(meta.description),
    source: root.source,
    abs: sheets[0],
    type: TYPES[path.extname(sheets[0])],
    size: st.size
  };
}

function list(roots) {
  const seen = new Set(), out = [];
  (roots || defaultRoots()).forEach(root => {
    let names = [];
    try { names = fs.readdirSync(root.dir); } catch (e) { return; }
    names.sort().forEach(n => {
      if (seen.has(n)) return;
      const p = readPack(root, n);
      if (!p) return;
      seen.add(n);
      out.push({ slug: p.slug, name: p.name, description: p.description, source: p.source });
    });
  });
  return out;
}

function sheet(slug, roots) {
  const rs = roots || defaultRoots();
  for (let i = 0; i < rs.length; i++) {
    const p = readPack(rs[i], String(slug || ''));
    if (p) return p;
  }
  return null;
}

module.exports = { list, sheet, SLUG_RE };
