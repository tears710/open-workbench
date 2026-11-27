'use strict';
/*
 * 方案工坊 · 运行记录（本机唯一真身）
 *
 * 存储：OW_HOME/presales/runs.json（0600）——需求卡、Multica issue、架构产物索引。
 * 快照：data/presales-runs.js（window.__PRESALES_RUNS__）——页面离线可读的脱敏副本。
 * 口径：只存本人确认的需求卡与运行状态；不存听记转写原文、不存参会人清单。
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const config = require('../config');

const VERSION = 1;
const MAX_RUNS = 80;
const MAX_EVENTS = 40;

function presalesDir() { return path.join(config.paths().home, 'presales'); }
function runsFile() { return path.join(presalesDir(), 'runs.json'); }
function artifactsDir() { return path.join(presalesDir(), 'artifacts'); }
function artifactDir(id) { return path.join(artifactsDir(), id); }
function snapshotFile(root) { return path.join(root || config.ROOT, 'data', 'presales-runs.js'); }

function nowIso() { return new Date().toISOString(); }
function readJson(fp) { try { return JSON.parse(fs.readFileSync(fp, 'utf8')); } catch (e) { return null; } }
function emptyDoc() { return { version: VERSION, updatedAt: nowIso(), runs: [] }; }

function readDoc() {
  const doc = readJson(runsFile());
  if (!doc || typeof doc !== 'object') return emptyDoc();
  return {
    version: VERSION,
    updatedAt: doc.updatedAt || nowIso(),
    runs: Array.isArray(doc.runs) ? doc.runs.filter(r => r && typeof r.id === 'string') : []
  };
}

function materialize(doc, root) {
  const snap = {
    version: VERSION,
    updatedAt: doc.updatedAt || nowIso(),
    runs: doc.runs.map(run => ({
      id: run.id,
      status: run.status,
      stage: run.stage,
      createdAt: run.createdAt,
      updatedAt: run.updatedAt,
      minute: run.minute || null,
      card: run.card || null,
      multica: run.multica ? {
        identifier: run.multica.identifier || '',
        status: run.multica.status || '',
        statusCategory: run.multica.statusCategory || '',
        url: run.multica.url || '',
        updatedAt: run.multica.updatedAt || ''
      } : null,
      archify: run.archify || null,
      events: (run.events || []).slice(-8)
    }))
  };
  const fp = snapshotFile(root);
  config.secureWrite(fp, '// Open Workbench · 方案工坊运行快照（本地桥写入；仅需求卡与状态，不含听记原文）\nwindow.__PRESALES_RUNS__ = '
    + JSON.stringify(snap) + ';\n');
  return fp;
}

function writeDoc(doc) {
  doc.version = VERSION;
  doc.updatedAt = nowIso();
  doc.runs = doc.runs
    .sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')))
    .slice(0, MAX_RUNS);
  config.secureWrite(runsFile(), JSON.stringify(doc, null, 2));
  materialize(doc);
  return doc;
}

function list() { return readDoc().runs; }

function get(id) {
  if (!id || !/^[\w-]{4,64}$/.test(String(id))) return null;
  return readDoc().runs.find(r => r.id === id) || null;
}

function newId() {
  return 'ps_' + Date.now().toString(36) + '_' + crypto.randomBytes(3).toString('hex');
}

function event(run, type, note) {
  if (!run) return;
  run.events = Array.isArray(run.events) ? run.events : [];
  run.events.push({ at: nowIso(), type: String(type || '').slice(0, 32), note: String(note || '').replace(/[\r\n]+/g, ' ').slice(0, 240) });
  if (run.events.length > MAX_EVENTS) run.events = run.events.slice(-MAX_EVENTS);
}

function save(run) {
  if (!run || !run.id) throw new Error('运行记录缺少 id');
  const doc = readDoc();
  const i = doc.runs.findIndex(r => r.id === run.id);
  run.updatedAt = nowIso();
  if (i >= 0) doc.runs[i] = run; else doc.runs.unshift(run);
  writeDoc(doc);
  return run;
}

function create(fields) {
  const f = fields || {};
  const minute = f.minute || {};
  const run = {
    id: f.id && /^[\w-]{4,64}$/.test(f.id) ? f.id : newId(),
    status: f.status || 'draft',
    stage: f.stage || 'draft',
    createdAt: nowIso(),
    updatedAt: nowIso(),
    minute: {
      id: String(minute.id || '').slice(0, 80),
      title: String(minute.title || '').slice(0, 120),
      startTime: String(minute.startTime || '').slice(0, 40),
      url: /^https:\/\//.test(String(minute.url || '')) ? String(minute.url).slice(0, 512) : ''
    },
    card: null,
    draft: null,
    multica: null,
    archify: null,
    events: []
  };
  event(run, 'created', '从听记新建方案工作区');
  save(run);
  return run;
}

/* 产物目录：只允许 runId 白名单，防目录穿越 */
function ensureArtifactDir(id) {
  if (!/^[\w-]{4,64}$/.test(String(id))) throw new Error('运行 id 非法');
  const dir = artifactDir(id);
  config.ensureDir(dir);
  return dir;
}

module.exports = {
  VERSION, MAX_RUNS, presalesDir, runsFile, artifactsDir, artifactDir, snapshotFile,
  readDoc, list, get, newId, create, save, event, materialize, ensureArtifactDir
};
