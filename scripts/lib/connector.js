'use strict';
/* 通用 CSV / JSON 连接器：本机文件 → 只读快照。
 * 安全边界：
 *  - 名称白名单（小写字母起头），输出只写 <root>/data/ 下的固定前缀 conn_；
 *  - 源文件 ≤ 5MB、≤ 20000 行、≤ 64 列、单元格 ≤ 10000 字符，超限直接拒绝，不静默截断；
 *  - 快照只记源文件 basename，绝对路径只留在 OW_HOME/connectors.json（0600）；
 *  - 生成文件带 marker，覆盖前校验，避免误伤真实快照。 */

const fs = require('fs');
const path = require('path');
const config = require('./config');
const datasets = require('./datasets');

const NAME_RE = /^[a-z][a-z0-9_-]{0,31}$/;
const SOURCE_MAX = 5 * 1024 * 1024;
const ROWS_MAX = 20000;
const FIELDS_MAX = 64;
const CELL_MAX = 10000;
const MARKER = 'open-workbench connect';
const FILES = { config: 'connectors.json' };

function rootOf(opt) {
  return (opt && opt.root) || process.env.OW_ROOT || config.ROOT;
}

function configFile(opt) {
  return path.join((opt && opt.home) || config.home(), FILES.config);
}

function readConfig(opt) {
  const raw = config.readJson(configFile(opt), null);
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.datasets)) return { version: 1, datasets: [] };
  return { version: 1, datasets: raw.datasets.filter(d => d && typeof d.name === 'string') };
}

function writeConfig(cfg, opt) {
  config.secureWrite(configFile(opt), JSON.stringify(cfg, null, 2) + '\n');
}

function checkName(name) {
  if (typeof name !== 'string' || !NAME_RE.test(name)) return '名称需匹配 ^[a-z][a-z0-9_-]{0,31}$';
  if (datasets.DATASETS.some(d => d.id === name)) return '名称与内置数据集冲突：' + name;
  return '';
}

function checkFields(list, fields, label) {
  if (list == null) return '';
  if (!Array.isArray(list)) return label + ' 必须是字段数组';
  const bad = list.filter(f => typeof f !== 'string' || !/^[^\u0000-\u001f,\u007f]{1,64}$/u.test(f));
  if (bad.length) return label + ' 含非法字段名：' + bad.slice(0, 3).join('、');
  const missing = list.filter(f => fields.indexOf(f) < 0);
  if (missing.length) return label + ' 字段不在数据中：' + missing.slice(0, 3).join('、');
  return '';
}

/* RFC4180 子集：引号包裹、双引号转义、字段内换行、CRLF；BOM 先剥掉 */
function parseCsv(text, delimiter) {
  const d = delimiter || ',';
  if ([',', ';', '\t'].indexOf(d) < 0) throw new Error('分隔符只支持 , ; \\t');
  const s = String(text).replace(/^\uFEFF/, '');
  const rows = [];
  let row = [], cell = '', quoted = false;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (quoted) {
      if (ch === '"') {
        if (s[i + 1] === '"') { cell += '"'; i++; }
        else quoted = false;
      } else cell += ch;
      continue;
    }
    if (ch === '"') { quoted = true; continue; }
    if (ch === d) { row.push(cell); cell = ''; continue; }
    if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && s[i + 1] === '\n') i++;
      row.push(cell); rows.push(row); row = []; cell = '';
      continue;
    }
    cell += ch;
  }
  if (quoted) throw new Error('CSV 引号未闭合');
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  while (rows.length && rows[rows.length - 1].every(v => v === '')) rows.pop();
  if (!rows.length) throw new Error('CSV 没有数据行');
  return rows;
}

function rowsFromCsv(text, delimiter) {
  const grid = parseCsv(text, delimiter);
  const header = grid.shift().map((h, i) => String(h).trim() || ('col' + (i + 1)));
  if (new Set(header).size !== header.length) throw new Error('CSV 表头重复');
  return grid.map((cols, i) => {
    if (cols.length > header.length) throw new Error('第 ' + (i + 2) + ' 行列数超过表头');
    const o = {};
    header.forEach((h, j) => { o[h] = cols[j] == null ? '' : cols[j]; });
    return o;
  });
}

function rowsFromJson(text) {
  let doc;
  try { doc = JSON.parse(text); } catch (e) { throw new Error('JSON 解析失败：' + e.message); }
  let arr = doc;
  if (!Array.isArray(doc)) {
    if (!doc || typeof doc !== 'object') throw new Error('JSON 顶层需是数组或含 rows/items/data 数组的对象');
    arr = ['rows', 'items', 'data'].map(k => doc[k]).filter(Array.isArray)[0];
    if (!arr) throw new Error('JSON 顶层需是数组或含 rows/items/data 数组的对象');
  }
  return arr.map((r, i) => {
    if (!r || typeof r !== 'object' || Array.isArray(r)) throw new Error('第 ' + (i + 1) + ' 条不是对象');
    const o = {};
    Object.keys(r).forEach(k => {
      const v = r[k];
      o[k] = v == null ? '' : (typeof v === 'object' ? JSON.stringify(v) : v);
    });
    return o;
  });
}

function parseSource(text, format, delimiter) {
  const rows = format === 'json' ? rowsFromJson(text) : rowsFromCsv(text, delimiter);
  if (!rows.length) throw new Error('数据为空');
  if (rows.length > ROWS_MAX) throw new Error('行数超过上限 ' + ROWS_MAX);
  const fields = Object.keys(rows[0] || {});
  if (!fields.length) throw new Error('没有可用字段');
  if (fields.length > FIELDS_MAX) throw new Error('字段数超过上限 ' + FIELDS_MAX);
  for (let i = 0; i < rows.length; i++) {
    const keys = Object.keys(rows[i]);
    if (keys.length !== fields.length) throw new Error('第 ' + (i + 1) + ' 条字段数与首条不一致');
    for (const f of fields) {
      const v = rows[i][f];
      if (typeof v === 'string' && v.length > CELL_MAX) throw new Error('第 ' + (i + 1) + ' 条字段 ' + f + ' 超过 ' + CELL_MAX + ' 字符');
    }
  }
  return { rows, fields };
}

function applyFields(rows, fields, opt) {
  const drop = (opt && opt.drop) || [];
  const redact = (opt && opt.redact) || [];
  for (const f of drop.concat(redact)) {
    if (fields.indexOf(f) < 0) throw new Error('字段不存在：' + f);
  }
  const keep = fields.filter(f => drop.indexOf(f) < 0);
  const out = rows.map(r => {
    const o = {};
    for (const f of keep) o[f] = redact.indexOf(f) >= 0 ? '[redacted]' : r[f];
    return o;
  });
  return { rows: out, fields: keep };
}

function readSource(file) {
  let st;
  try { st = fs.statSync(file); } catch (e) { throw new Error('读不到源文件：' + path.basename(file)); }
  if (!st.isFile()) throw new Error('源路径不是文件：' + path.basename(file));
  if (st.size > SOURCE_MAX) throw new Error('源文件超过 ' + Math.round(SOURCE_MAX / 1024 / 1024) + 'MB');
  return fs.readFileSync(file, 'utf8');
}

function formatOf(file, explicit) {
  if (explicit) {
    if (['csv', 'json'].indexOf(explicit) < 0) throw new Error('--format 只支持 csv / json');
    return explicit;
  }
  const ext = path.extname(file).toLowerCase();
  if (ext === '.csv' || ext === '.tsv') return 'csv';
  if (ext === '.json') return 'json';
  throw new Error('无法从扩展名判断格式，请用 --format csv|json');
}

function dataFiles(root, name) {
  const dir = path.join(rootOf({ root }), 'data');
  return { dir, json: path.join(dir, 'conn_' + name + '.json'), js: path.join(dir, 'conn_' + name + '.js'), indexJson: path.join(dir, 'connectors.json'), indexJs: path.join(dir, 'connectors.js') };
}

function writeIndex(list, opt, when) {
  const files = dataFiles(rootOf(opt));
  const sorted = list.slice().sort((a, b) => a.name.localeCompare(b.name));
  const index = {
    version: 1,
    generatedAt: when,
    datasets: sorted.map(d => ({
      name: d.name, file: 'data/conn_' + d.name + '.json', js: 'data/conn_' + d.name + '.js',
      source: path.basename(d.source), count: d.count || 0, fields: d.fields || [], redacted: d.redact || [], updatedAt: d.updatedAt
    }))
  };
  writeAtomic(files.indexJson, JSON.stringify(index, null, 2) + '\n');
  writeAtomic(files.indexJs, '/* ' + MARKER + ' · 连接器索引 */\nwindow.__CONNECTORS__ = ' + JSON.stringify(index) + ';\n');
  return index;
}

function assertSafeTarget(file) {
  let s = '';
  try { s = fs.readFileSync(file, 'utf8'); } catch (e) { return; }
  if (s.indexOf(MARKER) < 0) throw new Error('目标已存在且不是连接器生成：' + path.basename(file) + '（换个名称）');
}

function buildSnapshot(entry, rows, fields) {
  const body = { generator: MARKER, name: entry.name, generatedAt: entry.updatedAt, source: path.basename(entry.source), count: rows.length, fields, rows };
  const json = JSON.stringify(body, null, 2) + '\n';
  const lit = JSON.stringify(body).replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
  const js = '/* ' + MARKER + ': ' + entry.name + ' · 本机生成，勿手改 */\n' +
    'window.__CONNECTOR__ = window.__CONNECTOR__ || {};\n' +
    'window.__CONNECTOR__[' + JSON.stringify(entry.name) + '] = ' + lit + ';\n';
  return { json, js };
}

function writeAtomic(file, text) {
  const tmp = file + '.tmp-' + process.pid;
  config.secureWrite(tmp, text);
  fs.renameSync(tmp, file);
}

function materialize(entry, opt) {
  const root = rootOf(opt);
  const files = dataFiles(root, entry.name);
  assertSafeTarget(files.js);
  assertSafeTarget(files.json);
  const text = readSource(entry.source);
  const parsed = parseSource(text, entry.format, entry.delimiter);
  const applied = applyFields(parsed.rows, parsed.fields, entry);
  entry.count = applied.rows.length;
  entry.fields = applied.fields;
  entry.updatedAt = new Date().toISOString();
  if (opt && opt.dryRun) return { entry, files, written: false };
  config.ensureDir(files.dir);
  const snap = buildSnapshot(entry, applied.rows, applied.fields);
  writeAtomic(files.json, snap.json);
  writeAtomic(files.js, snap.js);
  const cfg = readConfig(opt);
  writeIndex(cfg.datasets.filter(d => d.name !== entry.name).concat([entry]), opt, entry.updatedAt);
  return { entry, files, written: true };
}

function add(opt) {
  const name = String(opt.name || '');
  const bad = checkName(name);
  if (bad) throw new Error(bad);
  if (!opt.file) throw new Error('缺少 --file');
  const source = path.resolve(String(opt.file));
  const format = formatOf(source, opt.format);
  const delimiter = opt.delimiter || (path.extname(source).toLowerCase() === '.tsv' ? '\t' : undefined);
  const text = readSource(source);
  const parsed = parseSource(text, format, delimiter);
  const fieldErr = checkFields(opt.drop, parsed.fields, '--drop') || checkFields(opt.redact, parsed.fields, '--redact');
  if (fieldErr) throw new Error(fieldErr);
  const cfg = readConfig(opt);
  if (cfg.datasets.some(d => d.name === name) && !(opt.replace)) throw new Error('名称已存在：' + name + '（用 --replace 覆盖）');
  const entry = {
    name, source, format, delimiter,
    drop: opt.drop || [], redact: opt.redact || [],
    addedAt: new Date().toISOString(), updatedAt: null, count: 0, fields: []
  };
  const res = materialize(entry, opt);
  if (res.written) {
    const next = cfg.datasets.filter(d => d.name !== name).concat([entry]);
    next.sort((a, b) => a.name.localeCompare(b.name));
    cfg.datasets = next;
    writeConfig(cfg, opt);
  }
  return res;
}

function run(opt) {
  const cfg = readConfig(opt);
  const targets = opt.name ? cfg.datasets.filter(d => d.name === opt.name) : cfg.datasets;
  if (!targets.length) throw new Error(opt.name ? '未登记：' + opt.name : '还没有连接器，先 connect add');
  const results = targets.map(entry => materialize(entry, opt));
  if (!(opt && opt.dryRun)) {
    const byName = new Map(results.map(r => [r.entry.name, r.entry]));
    cfg.datasets = cfg.datasets.map(d => byName.get(d.name) || d);
    writeConfig(cfg, opt);
  }
  return results;
}

function remove(opt) {
  const name = String(opt.name || '');
  if (opt.confirm !== name) throw new Error('删除需要 --confirm 与名称一致');
  const cfg = readConfig(opt);
  const hit = cfg.datasets.filter(d => d.name === name)[0];
  if (!hit) throw new Error('未登记：' + name);
  const files = dataFiles(rootOf(opt), name);
  for (const f of [files.js, files.json]) {
    try { assertSafeTarget(f); } catch (e) { throw new Error(e.message); }
    try { fs.unlinkSync(f); } catch (e) { /* 已不存在 */ }
  }
  cfg.datasets = cfg.datasets.filter(d => d.name !== name);
  writeConfig(cfg, opt);
  writeIndex(cfg.datasets, opt, new Date().toISOString());
  return { removed: name, file: path.basename(files.json) };
}

module.exports = {
  NAME_RE, MARKER, SOURCE_MAX, ROWS_MAX, FIELDS_MAX,
  checkName, parseCsv, rowsFromCsv, rowsFromJson, parseSource, applyFields,
  readConfig, configFile, materialize, add, run, remove, dataFiles, rootOf
};
