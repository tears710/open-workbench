'use strict';
/*
 * Open Workbench · 小橙每日复盘与进化
 *
 * 每天在 config.pet.evolve.at（默认 22:30）之后跑一次：
 *   1) 只取当天 daily（与小橙的对话摘要 + 手动笔记），没有素材就记一条「跳过」，不调用模型；
 *   2) 本机 QoderCLI（localOnly）按 prompts.get('pet.evolve') 产出 JSON：
 *      当日摘要 / 一条短期记忆 / 候选长期记忆 / 人设与技能提案；
 *   3) 短期与长期记忆自动落库；人设、技能改动一律进 proposal 表待批（默认）；
 *   4) 应用提案前留版本/旧值快照，支持回滚。
 * 隐私：素材来自本机记忆库，提示词经 stdin 交给本机引擎；不回落云端、不把库内容写日志。
 */
const path = require('path');
const store = require('./store');
const persona = require('./persona');
const memory = require('./memory');
const skills = require('./skills');
const config = require('../config');

const LONG_KINDS = ['fact', 'preference', 'decision', 'relationship', 'goal'];
const PERSONA_TARGETS = ['identity', 'voice', 'rules'];
const MAX_LONG = 5, MAX_PERSONA = 2, MAX_SKILLS = 2;
const MAX_AUTO_ATTEMPTS = 3;

function clip(v, n) {
  const s = String(v == null ? '' : v).replace(/\s+/g, ' ').trim();
  return s.length <= n ? s : s.slice(0, n);
}
function ml(v, n) {
  const s = String(v == null ? '' : v).replace(/\0/g, '').replace(/\r\n/g, '\n').trim();
  return s.length <= n ? s : s.slice(0, n);
}
function nameOf(petCfg) { return String((petCfg || {}).name || '小橙').trim() || '小橙'; }

function sanitizeLong(raw) {
  return (Array.isArray(raw) ? raw : []).slice(0, MAX_LONG).map(function (x) {
    if (!x || typeof x !== 'object') return null;
    const kind = LONG_KINDS.indexOf(String(x.kind || '')) >= 0 ? String(x.kind) : 'fact';
    const key = clip(x.key, 80), value = ml(x.value, 400);
    if (!key || !value) return null;
    let conf = Number(x.confidence);
    if (!isFinite(conf)) conf = 0.7;
    return { kind: kind, key: key, value: value, confidence: Math.min(Math.max(conf, 0), 1), evidence: clip(x.evidence, 300) };
  }).filter(Boolean);
}
function sanitizePersona(raw) {
  return (Array.isArray(raw) ? raw : []).slice(0, MAX_PERSONA).map(function (x) {
    if (!x || typeof x !== 'object') return null;
    const target = String(x.target || '').trim();
    const text = ml(x.text, 3000);
    if (PERSONA_TARGETS.indexOf(target) < 0 || !text) return null;
    return { target: target, title: clip(x.title, 80) || '人设调整建议', text: text, rationale: ml(x.rationale, 600) };
  }).filter(Boolean);
}
function sanitizeSkills(raw) {
  const valid = new Set(skills.BUILTIN.map(b => b.id));
  return (Array.isArray(raw) ? raw : []).slice(0, MAX_SKILLS).map(function (x) {
    if (!x || typeof x !== 'object') return null;
    const action = x.action === 'enable' || x.action === 'disable' ? x.action : null;
    const list = (Array.isArray(x.skills) ? x.skills : [])
      .map(s => String(s == null ? '' : s).trim())
      .filter(s => valid.has(s) && s !== 'memory' && s !== 'evolution');
    if (!action || !list.length) return null;
    return { action: action, skills: Array.from(new Set(list)), title: clip(x.title, 80) || '技能调整建议', rationale: ml(x.rationale, 600) };
  }).filter(Boolean);
}

function proposalPayload(p) {
  try { return typeof p.payload === 'string' ? JSON.parse(p.payload) : p.payload; } catch (e) { return null; }
}

/* 应用一条待批提案；成功后写回滚快照。返回 {ok, note, ...} */
function applyProposal(id, petCfg, deps) {
  const p = store.getProposal(id);
  if (!p) return { ok: false, note: '提案不存在' };
  if (p.status !== 'pending') return { ok: false, note: '提案已处理：' + p.status };
  const payload = proposalPayload(p);
  if (!payload) return { ok: false, note: '提案内容损坏' };

  if (p.kind === 'persona') {
    const target = String(payload.target || '');
    if (PERSONA_TARGETS.indexOf(target) < 0) return { ok: false, note: '未知人设文件' };
    const doc = persona.readDoc(target);
    if (!doc) return { ok: false, note: '读取人设失败' };
    const existed = !!String(doc.text || '').trim();
    const append = '\n\n<!-- 小橙自进化 · ' + store.dayOf() + ' · 提案 ' + p.id + ' · ' + clip(payload.title || p.title, 60) + ' -->\n' + payload.text;
    const next = (doc.text.trim() ? doc.text.replace(/\s+$/, '') : '') + append;
    const w = persona.writeDoc(target, next, { by: 'proposal:' + p.id });
    if (!w.ok) return w;
    return Object.assign({ ok: true, target: target, file: w.file }, store.setProposalStatus(p.id, 'applied', {
      revert: { kind: 'persona', target: target, existed: existed, version: w.version || null }
    }));
  }

  if (p.kind === 'skill') {
    const c = deps && deps.cfg ? deps.cfg() : config.load();
    const cur = skills.enabledOf(c.pet || {});
    const set = new Set(cur);
    for (const s of payload.skills || []) {
      if (payload.action === 'enable') set.add(s); else set.delete(s);
    }
    const next = Array.from(set);
    const saved = (deps && deps.save) ? deps.save({ pet: { skills: { enabled: next } } })
      : config.save({ pet: { skills: { enabled: next } } });
    if (!saved) return { ok: false, note: '保存技能配置失败' };
    skills.resetCache();
    return Object.assign({ ok: true, enabled: next }, store.setProposalStatus(p.id, 'applied', {
      revert: { kind: 'skill', enabled: cur }
    }));
  }
  return { ok: false, note: '未知提案类型：' + p.kind };
}

function revertProposal(id, deps) {
  const p = store.getProposal(id);
  if (!p) return { ok: false, note: '提案不存在' };
  if (p.status !== 'applied') return { ok: false, note: '只有已应用的提案可回滚' };
  const meta = p.meta || {};
  const rv = meta.revert;
  if (!rv) return { ok: false, note: '提案没有回滚快照' };
  if (rv.kind === 'persona') {
    if (rv.version) {
      const r = persona.restore(rv.target, rv.version);
      if (!r.ok) return r;
    } else {
      persona.writeDoc(rv.target, '', { by: 'revert:' + p.id });
    }
    return Object.assign({ ok: true }, store.setProposalStatus(p.id, 'reverted', meta));
  }
  if (rv.kind === 'skill') {
    const saved = (deps && deps.save) ? deps.save({ pet: { skills: { enabled: rv.enabled || [] } } })
      : config.save({ pet: { skills: { enabled: rv.enabled || [] } } });
    if (!saved) return { ok: false, note: '保存技能配置失败' };
    skills.resetCache();
    return Object.assign({ ok: true }, store.setProposalStatus(p.id, 'reverted', meta));
  }
  return { ok: false, note: '未知回滚类型' };
}

function dismissProposal(id) {
  const p = store.getProposal(id);
  if (!p) return { ok: false, note: '提案不存在' };
  if (p.status !== 'pending') return { ok: false, note: '提案已处理：' + p.status };
  return Object.assign({ ok: true }, store.setProposalStatus(id, 'dismissed'));
}

/* 每日复盘主流程。deps: {cfg, ai, force, day, save}；返回结构化结果，不抛异常 */
async function run(deps) {
  const d = deps || {};
  const c = d.cfg || config.load();
  const petCfg = c.pet || {};
  const day = store.dayOf(d.day ? new Date(d.day) : undefined);
  const ev = petCfg.evolve || {};
  const force = d.force === true;
  const doneKey = 'evolve.done:' + day, attemptKey = 'evolve.attempt:' + day;

  if (!force) {
    const done = store.kvGet(doneKey);
    if (done) return { ok: true, skipped: true, note: '今日已复盘', day: day, result: done };
  }
  const attempts = Number(store.kvGet(attemptKey) || 0);
  if (!force && attempts >= MAX_AUTO_ATTEMPTS) {
    return { ok: true, skipped: true, note: '今日自动复盘已失败 ' + attempts + ' 次，等待手动重试', day: day };
  }
  if (!skills.on(petCfg, 'daily')) {
    store.addJournal({ day: day, kind: 'skip', title: '未开启每日复盘', text: '内置技能「每日复盘」已关闭。' });
    store.kvSet(doneKey, { at: Date.now(), skipped: true, why: 'daily-skill-off' });
    return { ok: true, skipped: true, note: '每日复盘技能已关闭', day: day };
  }

  const material = memory.evolveMaterial(day, { maxEntries: 40, maxChars: 12000 });
  if (!material.count) {
    store.addJournal({ day: day, kind: 'skip', title: '今天没有可复盘的素材', text: '没有对话或手记；未调用模型。' });
    store.kvSet(doneKey, { at: Date.now(), skipped: true, why: 'empty' });
    return { ok: true, skipped: true, note: '今天没有可复盘的素材', day: day };
  }

  const ai = d.ai || require('../ai');
  const promptDef = require('../prompts').get('pet.evolve');
  const prompt = promptDef.render({ day: day, name: nameOf(petCfg) }, material.text);
  store.kvSet(attemptKey, attempts + 1);
  const t0 = Date.now();
  const r = await ai.ask(prompt, {
    localOnly: true, timeoutMs: 180000,
    context: persona.compose(petCfg)
  });
  if (!r || !r.ok) {
    store.addJournal({
      day: day, kind: 'error', title: '今日复盘失败',
      text: clip((r && r.note) || '本机引擎未返回内容', 300),
      meta: { attempts: attempts + 1, ms: Date.now() - t0 }
    });
    return { ok: false, note: (r && r.note) || '本机引擎未返回内容', day: day, attempts: attempts + 1 };
  }
  const data = ai.parseJsonText ? ai.parseJsonText(r.text) : null;
  if (!data || typeof data !== 'object') {
    store.addJournal({
      day: day, kind: 'error', title: '复盘输出不是合法 JSON',
      text: clip(r.text, 300), meta: { attempts: attempts + 1, ms: Date.now() - t0 }
    });
    return { ok: false, note: '复盘输出不是合法 JSON', day: day, attempts: attempts + 1 };
  }

  const summary = clip(data.summary, 200) || '今日复盘完成';
  const longs = sanitizeLong(data.long);
  const personaProps = sanitizePersona(data.persona);
  const skillProps = sanitizeSkills(data.skills);
  const minConf = memory.cfgOf(petCfg).minConfidence;
  let short = null;
  if (data.short && typeof data.short === 'object' && String(data.short.summary || '').trim()) {
    const expDays = memory.cfgOf(petCfg).shortKeepDays;
    short = store.addShort({
      day: day, topic: clip(data.short.topic, 60) || '今日回顾',
      summary: ml(data.short.summary, 1000),
      weight: 1.2, source: 'evolve', expires_at: Date.now() + expDays * 86400000,
      meta: { proposalDay: day }
    });
  }
  const addedLong = [];
  for (const item of longs) {
    if (item.confidence < minConf && !item.pinned) continue;
    const row = store.addLong(Object.assign({ source: 'evolve', evidence: day + ' 复盘' }, item));
    if (row) addedLong.push(row);
  }
  const proposals = [];
  const autoPersona = ev.autoPersona === true, autoSkills = ev.autoSkills === true;
  for (const item of personaProps) {
    const p = store.addProposal({
      day: day, kind: 'persona', title: item.title,
      rationale: item.rationale || '复盘时提出的人设调整',
      payload: { target: item.target, text: item.text, title: item.title }
    });
    if (p) proposals.push(p);
  }
  for (const item of skillProps) {
    const p = store.addProposal({
      day: day, kind: 'skill', title: item.title,
      rationale: item.rationale || '复盘时提出的技能调整',
      payload: { action: item.action, skills: item.skills }
    });
    if (p) proposals.push(p);
  }
  if (autoPersona || autoSkills) {
    for (const p of proposals) {
      if ((p.kind === 'persona' && autoPersona) || (p.kind === 'skill' && autoSkills)) {
        try { applyProposal(p.id, petCfg, d); } catch (e) { /* 自动应用失败留在待批 */ }
      }
    }
  }
  const journal = store.addJournal({
    day: day, kind: 'evolve', title: clip(summary, 120) || '今日复盘',
    text: short ? short.summary : summary,
    meta: { longs: addedLong.length, proposals: proposals.length, material: material.count, ms: Date.now() - t0 }
  });
  try { memory.prune(petCfg); } catch (e) { /* 裁剪失败不影响复盘 */ }
  const result = {
    at: Date.now(), day: day, summary: summary,
    short: short ? { id: short.id, topic: short.topic, summary: short.summary } : null,
    longs: addedLong.length, proposals: proposals.length,
    journalId: journal && journal.id, ms: Date.now() - t0
  };
  store.kvSet(doneKey, result);
  store.kvSet(attemptKey, 0);
  return Object.assign({ ok: true, skipped: false }, result);
}

function view(petCfg) {
  const ev = (petCfg || {}).evolve || {};
  const day = store.dayOf();
  return {
    ok: true,
    cfg: {
      enabled: ev.enabled !== false,
      at: ev.at || '22:30',
      autoPersona: ev.autoPersona === true,
      autoSkills: ev.autoSkills === true
    },
    today: { day: day, done: store.kvGet('evolve.done:' + day) || null, attempts: Number(store.kvGet('evolve.attempt:' + day) || 0) },
    pending: store.listProposals({ status: 'pending', limit: 50 }),
    recent: store.listProposals({ limit: 30 }),
    journal: store.listJournal({ limit: 30 })
  };
}

module.exports = {
  LONG_KINDS, PERSONA_TARGETS, MAX_LONG, MAX_PERSONA, MAX_SKILLS,
  sanitizeLong, sanitizePersona, sanitizeSkills,
  run, applyProposal, revertProposal, dismissProposal, view, proposalPayload
};
