'use strict';
/*
 * 凌云直上 · 案例封面图渲染（零依赖，macOS 本地工具）
 *
 * 输入：data/lingyun.index.json（lingyun_import.js 生成的素材 token 索引）
 * 输出：data/lingyun-media/<素材 token>.png
 *   · PDF  ：pdftoppm 渲染第 1 页（案例材料一般首页就是封面页）
 *   · PPTX ：先抽首页里最大的内嵌图（多数提报 PPT 首页即整页截图），抽不到再 qlmanage 出首页缩略图
 *   · 其他 ：qlmanage 兜底
 * 文件名严格用「素材 token」，与 lingyun_import.js 的 sha1('lingyun-cover:'+token) 封面口径对齐；
 * 渲染完重跑 node tools/fetch/lingyun_import.js 才会把 cover 写进条目与索引。
 * 工具缺失 / 渲染失败只跳过该条（不算错误），卡片回落无封面。
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { readZip } = require('../../scripts/lib/xlsx');

const ROOT = path.join(__dirname, '..', '..');
const ART = path.join(ROOT, 'data', 'lingyun.index.json');
const MIN_SLIDE_IMG = 60 * 1024;

function cfgMediaDir() {
  try {
    const cfg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'lingyun.json'), 'utf8'));
    return path.join(ROOT, cfg.mediaDir || 'data/lingyun-media');
  } catch (e) { return path.join(ROOT, 'data', 'lingyun-media'); }
}

function run(cmd, args) {
  const r = spawnSync(cmd, args, { encoding: 'utf8', maxBuffer: 1 << 26 });
  if (r.error) return { ok: false, why: (r.error.code === 'ENOENT' ? cmd + ' 未安装' : r.error.message) };
  if (r.status !== 0) {
    const msg = String(r.stderr || r.stdout || '').trim().split('\n').pop();
    return { ok: false, why: (msg || cmd + ' 退出码 ' + r.status).slice(-160) };
  }
  return { ok: true };
}

function tmpStem(tag) {
  return path.join(os.tmpdir(), 'ly-media-' + tag + '-' + process.pid + '-' + Date.now());
}

function fromPdf(src, out) {
  const stem = tmpStem('pdf');
  const r = run('pdftoppm', ['-f', '1', '-l', '1', '-r', '120', '-png', '-singlefile', src, stem]);
  if (!r.ok) return r;
  try { fs.copyFileSync(stem + '.png', out); fs.unlinkSync(stem + '.png'); }
  catch (e) { return { ok: false, why: '第 1 页没出图' }; }
  return { ok: true };
}

function fromFirstSlide(src, out) {
  let zip;
  try { zip = readZip(fs.readFileSync(src)); } catch (e) { return { ok: false, why: '' }; }
  const rels = zip.read('ppt/slides/_rels/slide1.xml.rels');
  if (!rels) return { ok: false, why: '' };
  const names = (String(rels).match(/media\/[^"']+\.(?:png|jpe?g)/gi) || []).map(s => 'ppt/' + s);
  let best = null, bestSize = 0;
  names.forEach(nm => {
    let buf = null;
    try { buf = zip.read(nm); } catch (e) { return; }
    if (buf && buf.length > bestSize) { best = buf; bestSize = buf.length; }
  });
  if (!best || bestSize < MIN_SLIDE_IMG) return { ok: false, why: '' };
  fs.writeFileSync(out, best);
  return { ok: true };
}

function fromQuickLook(src, out) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ly-ql-'));
  const r = run('qlmanage', ['-t', '-s', '1600', '-o', dir, src]);
  const made = r.ok ? fs.readdirSync(dir).filter(n => /\.png$/i.test(n))[0] : '';
  if (made) fs.copyFileSync(path.join(dir, made), out);
  fs.rmSync(dir, { recursive: true, force: true });
  return made ? { ok: true } : { ok: false, why: r.ok ? 'QuickLook 没出图' : r.why };
}

function render(src, out) {
  const ext = path.extname(src).toLowerCase();
  if (ext === '.pdf') return fromPdf(src, out);
  if (ext === '.pptx') {
    /* 先走 QuickLook：出的是「首页成品」；抽内嵌图常抽到整页背景（一张纯底色壁纸），只作兜底 */
    const ql = fromQuickLook(src, out);
    if (ql.ok) return ql;
    return fromFirstSlide(src, out);
  }
  if (ext === '.png' || ext === '.jpg' || ext === '.jpeg' || ext === '.webp') {
    try { fs.copyFileSync(src, out); return { ok: true }; } catch (e) { return { ok: false, why: e.message }; }
  }
  return fromQuickLook(src, out);
}

function main() {
  const force = process.argv.indexOf('--force') >= 0;
  let idx;
  try { idx = JSON.parse(fs.readFileSync(ART, 'utf8')); }
  catch (e) { console.log('未找到 data/lingyun.index.json，先跑 node tools/fetch/lingyun_import.js'); return; }
  const media = cfgMediaDir();
  fs.mkdirSync(media, { recursive: true });
  const rows = [];
  Object.keys(idx.items || {}).forEach(token => {
    const it = idx.items[token];
    if (!it || it.role !== 'material' || !it.path) return;
    const out = path.join(media, token + '.png');
    const name = it.itemId || token;
    if (!fs.existsSync(it.path)) { rows.push(['✗', name, '源文件不存在']); return; }
    if (!force && fs.existsSync(out) && fs.statSync(out).mtimeMs >= fs.statSync(it.path).mtimeMs) {
      rows.push(['·', name, '已有封面']); return;
    }
    const r = render(it.path, out);
    rows.push([r.ok ? '✓' : '✗', name, r.ok ? path.basename(out) : r.why || '未渲染']);
  });
  rows.forEach(r => console.log(r[0] + ' ' + r[1] + ' — ' + r[2]));
  const ok = rows.filter(r => r[0] === '✓').length;
  const skip = rows.filter(r => r[0] === '·').length;
  console.log('封面：新生成 ' + ok + ' 张，已有 ' + skip + ' 张，共 ' + rows.length + ' 份素材；重跑 node tools/fetch/lingyun_import.js 挂到条目上');
}

if (require.main === module) main();

module.exports = { render };
