'use strict';
/*
 * Open Workbench · 小橙技能（与工作台 AI 的技能白名单不是同一层）
 *
 * 两类：
 *   ① 内置能力 —— 由工作台代码真正执行，勾选即生效：
 *        workbench  工作台检索（本体/关系/客户/OKR/案例/台账，决定问答可检索的范围）
 *        kb         知识库联邦检索（走钉钉/百炼云通道，默认关，勾选时 UI 必须明示）
 *        memory     记忆回想（长期 + 短期 + 当日记忆注入）
 *        daily      每日复盘（每日把当天对话/手记提炼成短期与长期记忆）
 *        evolution  自进化提案（人设/技能改动只生成待批提案，不自动生效）
 *   ② Qoder 提示词技能 —— 只把 SKILL.md 的名称与描述作为「方法参考」注入上下文，
 *      不加载其附属文件、不执行其脚本。工作台 AI 的 --tools 仍为空，
 *      因此页面上必须写清「参考」而不是「已接入工具」。
 *
 * 配置：config.pet.skills.enabled（内置 id 白名单）、config.pet.skills.qoder（参考技能名，最多 8 个）。
 */
const config = require('../config');

const BUILTIN = [
  { id: 'workbench', name: '工作台检索', desc: '检索本体、协作关系、客户与商机、OKR、案例、工作台账，回答带 [n] 引用', scopes: ['ontology', 'relations', 'customers', 'okr', 'cases', 'work'], network: false, def: true },
  { id: 'kb', name: '知识库检索', desc: '钉钉 / Obsidian / 百炼 / 阿里云官方文档；查询词会经已配置来源（含云通道）出本机', scopes: ['kb'], network: true, def: false },
  { id: 'memory', name: '记忆回想', desc: '把长期记忆、近期短期记忆与当日记录作为本地背景注入回答', scopes: [], network: false, def: true },
  { id: 'daily', name: '每日复盘', desc: '每天定时把当日对话与手记提炼成短期记忆，并沉淀候选长期记忆', scopes: [], network: false, def: true },
  { id: 'evolution', name: '自进化提案', desc: '复盘时提出人设 / 技能调整建议；必须由你在页面上确认后才生效', scopes: [], network: false, def: true }
];
const BUILTIN_MAP = new Map(BUILTIN.map(s => [s.id, s]));
const QODER_MAX = 8;
const REF_DESC_MAX = 240;
const CACHE_TTL = 60000;
let refCache = { at: 0, items: [] };

function ids(v) {
  return (Array.isArray(v) ? v : []).map(x => String(x == null ? '' : x).trim())
    .filter(x => BUILTIN_MAP.has(x));
}
function enabledOf(petCfg) {
  const s = (petCfg || {}).skills || {};
  if (s.enabled === false) return [];
  if (Array.isArray(s.enabled)) return Array.from(new Set(ids(s.enabled)));
  return BUILTIN.filter(b => b.def).map(b => b.id);
}
function qoderOf(petCfg) {
  const s = (petCfg || {}).skills || {};
  return Array.from(new Set((Array.isArray(s.qoder) ? s.qoder : [])
    .map(x => String(x == null ? '' : x).trim())
    .filter(x => /^[\w@.:\u4e00-\u9fa5 -]{1,80}$/.test(x)))).slice(0, QODER_MAX);
}
function allowedScopes(petCfg) {
  const on = enabledOf(petCfg), out = [];
  for (const id of on) {
    const b = BUILTIN_MAP.get(id);
    if (!b) continue;
    for (const sc of b.scopes) if (out.indexOf(sc) < 0) out.push(sc);
  }
  return out;
}
function on(petCfg, id) { return enabledOf(petCfg).indexOf(id) >= 0; }

/* Qoder 技能清单：只读扫描，60s 缓存；只取 prompt-only 且状态正常的条目 */
function qoderAvailable(cfg) {
  const now = Date.now();
  if (now - refCache.at < CACHE_TTL) return refCache.items;
  let items = [];
  try {
    const d = require('../skills').discover(cfg || config.load());
    items = (d.skills || [])
      .filter(s => s.status === 'ok' && s.reusability === 'prompt-only')
      .map(function (s) {
        return {
          name: s.name,
          description: String(s.description || s.descriptionZh || '').slice(0, REF_DESC_MAX),
          source: (s.sources || []).join(' / '),
          bytes: s.bytes || 0,
          effective: !!s.effective
        };
      })
      .sort((a, b) => String(a.name).localeCompare(String(b.name)));
  } catch (e) { items = []; }
  refCache = { at: now, items: items };
  return items;
}

/* 注入 AI 的技能说明：内置能力 + 选中的参考技能（只给名称与描述） */
function contextOf(petCfg) {
  const onIds = enabledOf(petCfg), lines = [];
  for (const b of BUILTIN) {
    if (onIds.indexOf(b.id) < 0) continue;
    if (b.id === 'workbench' || b.id === 'kb' || b.id === 'memory') {
      lines.push('- ' + b.name + '：' + b.desc);
    }
  }
  const refs = qoderOf(petCfg);
  if (refs.length) {
    const all = qoderAvailable();
    const picked = refs.map(n => all.filter(x => x.name === n)[0]).filter(Boolean);
    for (const r of picked) lines.push('- 参考技能「' + r.name + '」：' + (r.description || '（无描述）'));
    if (picked.length) lines.push('（参考技能只提供方法提示，不加载其附属文件、不执行其中的脚本。）');
  }
  return lines.length ? lines.join('\n') : '';
}

function view(cfg) {
  const c = cfg || config.load();
  const petCfg = c.pet || {};
  const onIds = enabledOf(petCfg), selected = qoderOf(petCfg);
  const avail = qoderAvailable(c);
  return {
    ok: true,
    builtin: BUILTIN.map(b => Object.assign({}, b, {
      enabled: onIds.indexOf(b.id) >= 0,
      /* 内置技能开关受总开关约束：关闭技能体系时全列 greyed，而不是假装仍生效 */
      usable: (petCfg.skills || {}).enabled === false ? false : onIds.indexOf(b.id) >= 0
    })),
    qoder: {
      selected: selected,
      available: avail.slice(0, 200),
      total: avail.length,
      max: QODER_MAX,
      note: '只注入名称与描述作为方法参考；工作台 AI 仍无 Bash/Read/Write 权限，带 scripts/ 或 references/ 的技能不会被真正执行。'
    },
    scopes: allowedScopes(petCfg)
  };
}

function resetCache() { refCache = { at: 0, items: [] }; }

module.exports = {
  BUILTIN, BUILTIN_MAP, QODER_MAX, ids, enabledOf, qoderOf,
  allowedScopes, on, qoderAvailable, contextOf, view, resetCache
};
