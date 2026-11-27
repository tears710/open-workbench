#!/usr/bin/env node
'use strict';
/*
 * Open Workbench · 案例统一库（casehub）构建步
 *
 * 把四条既有案例管线的快照归一成一个 schema、一个快照：
 *   输入  data/cases.json（解决方案案例库，Code/OSS/本机/视频）
 *         data/qwc.json（千问办公场景实践 / 最佳实践）
 *         data/case-index.json（内部案例索引，ATA / 云知道 / 钉钉文档）
 *         data/industry.json（AI×工业软件：行业案例 / 工作沉淀 / 沙龙视频）
 *   输出  data/casehub.json + data/casehub.js（window.__CASEHUB__）
 *
 * 条目 = 归一化分面字段（筛选 / 排序 / 统计用）+ ref 指回原条目。
 * 页面侧 assets/components/hub-view.js 从四份 window.__*__ 快照按 ref 取原对象，
 * 交给各库视图的卡片渲染与详情交互（统一视图不复制卡片逻辑）。
 *
 * 统一可用口径 publicity（「能不能对外讲」的统一答案）：
 *   shareable 对外可讲（有对外渠道或官方标注可复用）
 *   internal  仅内部（内网 / 仓库 / 仅内部可见）
 *   confirm   需确认（需脱敏 / 需客户确认 / 口径未标注）
 * 形态 kind：
 *   release 发布材料 / practice 实践案例 / demo 可复现Demo / evidence 文章证据
 *   vendor 厂商案例 / video 视频 / work 工作沉淀
 *
 * 特性：零依赖；只读四份 json，不触网；幂等重跑；任一源缺失该源按未接入处理，其余照常归一。
 * 触发：npm run casehub；npm run refresh 末步自动重建（读本地文件，亚秒级）。
 */

const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');
const DATA = path.join(ROOT, 'data');

function nowStamp() {
  const d = new Date(), p = n => String(n).padStart(2, '0');
  const tz = -d.getTimezoneOffset(), sg = tz >= 0 ? '+' : '-', ah = p(Math.floor(Math.abs(tz) / 60)), am = p(Math.abs(tz) % 60);
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}${sg}${ah}${am}`;
}

/* 源定义：json 文件 → 条目抽取与归一化 */
function readJson(fp) {
  try { return JSON.parse(fs.readFileSync(fp, 'utf8')); } catch (e) { return null; }
}
function day(s) { return s ? String(s).slice(0, 10) : ''; }
function str(v) { return v == null ? '' : String(v).trim(); }
function uniq(list) { return Array.from(new Set(list.filter(Boolean))); }

/* 当前用户（快照归属）：OW_USER_ID 优先，其次 data/.owner.json；无用户不盖章（与 refresh 同口径） */
function ownerStamp(now) {
  const a = (() => {
    try { return JSON.parse(fs.readFileSync(path.join(DATA, '.owner.json'), 'utf8')); } catch (e) { return null; }
  })();
  const id = process.env.OW_USER_ID || (a && a.empId);
  if (!id || !/^[A-Za-z0-9_-]{1,32}$/.test(String(id))) return null;
  let nick = '';
  try {
    const p = JSON.parse(fs.readFileSync(path.join(os.homedir(), '.open-workbench', 'users', String(id), 'profile.json'), 'utf8'));
    nick = (p && p.user && (p.user.nick || p.user.realName)) || '';
  } catch (e) { /* 无 profile：只记工号 */ }
  return { empId: String(id), nick: nick, at: now };
}

/* ---------------- 归一化规则（与 assets/models/casehub-model.js 的口径表一一对应） ---------------- */

/* mine 案例：有对外渠道 → shareable（POC 另加备注）；否则内网/仓库 → internal；仅本机 → confirm */
function mineCasePub(c) {
  const links = c.links || [];
  if (links.some(l => l.scope === '对外')) return { pub: 'shareable', note: c.pocPublic ? 'POC 材料 · 不对客，复制前二次确认' : '' };
  if (links.some(l => l.scope === '内网' || l.scope === '仓库')) return { pub: 'internal', note: '' };
  return { pub: 'confirm', note: '仅本机挂载 · 未发布' };
}
/* qwc 最佳实践：表格「对外可讲」口径 —— 是/是（单独授权）可复用，其余需先沟通 */
function qwcPracticePub(p) {
  const v = str(p.pr);
  if (/^是/.test(v)) return /授权/.test(v) ? { pub: 'shareable', note: '需单独授权' } : { pub: 'shareable', note: '' };
  return { pub: 'confirm', note: v ? '需先与客户沟通' : '分享口径未标注' };
}
/* 内部索引：A 可直接引用 / B 需改写脱敏 / C 仅内部 */
function intelPub(it) {
  return { A: { pub: 'shareable', note: '' }, B: { pub: 'confirm', note: '需改写脱敏后使用' }, C: { pub: 'internal', note: '仅内部' } }[it.publicity] || { pub: 'confirm', note: '口径未标注' };
}
/* mine 视频：已发布 OSS → shareable；仅本地挂载 → confirm */
function videoPub(v) { return v.oss ? { pub: 'shareable', note: '' } : { pub: 'confirm', note: '仅本地挂载 · 未发布' }; }

function item(o) {
  return {
    id: o.id, src: o.src, kind: o.kind,
    title: str(o.title) || '未命名条目',
    desc: str(o.desc),
    cust: str(o.cust), subject: str(o.subject), vendor: str(o.vendor),
    domain: str(o.domain), industry: str(o.industry),
    type: str(o.type),
    scenes: o.scenes || [], products: o.products || [], tags: o.tags || [],
    publicity: o.pub, pubNote: o.note || '',
    date: o.date || '', ref: o.ref
  };
}

function normalize(payload, now) {
  /* 保留 null：文件缺失（readJson 失败）≠ 配置了但为空 —— 前者标 missing，后者标原状态 */
  const cases = payload.cases || null;
  const qwc = payload.qwc || null;
  const ci = payload.ci || null;
  const ind = payload.industry || null;
  const items = [];

  /* 解决方案案例库：发布材料 + 本地视频 */
  ((cases && cases.cases) || []).forEach(c => {
    const p = mineCasePub(c);
    items.push(item({
      id: 'mine:' + c.id, src: 'mine', kind: 'release',
      title: c.title, desc: c.desc, cust: c.cust, type: c.type, tags: [c.type].filter(Boolean),
      pub: p.pub, note: p.note, date: day(c.updatedAt), ref: { from: 'cases', id: c.id }
    }));
  });
  ((cases && cases.videos || {}).items || []).forEach(v => {
    if (!v || !v.id) return;
    const p = videoPub(v);
    items.push(item({
      id: 'vid:' + v.id, src: 'mine', kind: 'video',
      title: v.title || v.file, desc: v.group ? '案例集 · ' + v.group : '', tags: v.group ? [v.group] : [],
      pub: p.pub, note: p.note, date: day(v.mtime), ref: { from: 'vids', id: v.id }
    }));
  });

  /* 千问办公：可复现 Demo（场景实践）+ 实践案例（最佳实践） */
  ((qwc && qwc.scenes) || []).forEach(s => {
    items.push(item({
      id: 'qsc:' + s.id, src: 'qwc', kind: 'demo',
      title: s.scene || '未命名场景', desc: s.customer ? '客户：' + s.customer : '',
      cust: s.customer, industry: s.industry, tags: s.tags || [],
      pub: 'confirm', note: '口径未标注 · 对外前需与客户确认', date: '', ref: { from: 'qsc', id: s.id }
    }));
  });
  ((qwc && qwc.practices) || []).forEach(p => {
    const pub = qwcPracticePub(p);
    items.push(item({
      id: 'qpr:' + p.id, src: 'qwc', kind: 'practice',
      title: p.title || p.customer || '未命名实践', cust: p.customer, industry: p.industry,
      scenes: p.scenes || [], tags: [p.owner].filter(Boolean),
      pub: pub.pub, note: pub.note, date: day(p.date), ref: { from: 'qpr', id: p.id }
    }));
  });

  /* 内部案例索引：文章证据 */
  ((ci && ci.items) || []).forEach(it => {
    const pub = intelPub(it);
    const row = item({
      id: 'ix:' + it.id, src: 'intel', kind: 'evidence',
      title: it.title, desc: it.value, subject: it.subject, industry: it.industry,
      scenes: it.scenes || [], products: it.products || [], tags: it.tags || [],
      pub: pub.pub, note: pub.note, date: day(it.date || it.publishedAt), ref: { from: 'ix', id: it.id }
    });
    /* 演示模式护栏：C 级（仅内部）整条隐藏——统一口径盖不住 A/B/C 粒度，这里显式带出来 */
    if (it.publicity === 'C') row.demoHide = true;
    items.push(row);
  });

  /* AI×工业软件：厂商案例 + 工作沉淀 + 沙龙视频 */
  ((ind && ind.cases) || []).forEach(c => {
    items.push(item({
      id: 'indc:' + c.id, src: 'industry', kind: 'vendor',
      title: c.title, desc: c.what, cust: c.customer, vendor: c.vendor, domain: c.domain,
      tags: c.tags || [], scenes: c.metrics || [],
      pub: 'shareable', note: '厂商官方公开来源', date: c.year ? String(c.year) : '', ref: { from: 'indc', id: c.id }
    }));
  });
  ((ind && ind.works) || []).forEach(w => {
    items.push(item({
      id: 'indw:' + w.id, src: 'industry', kind: 'work',
      title: w.title, desc: w.summary, domain: w.domain, tags: w.tags || [],
      pub: 'internal', note: w.auto ? '自动发现 · 只作线索' : '内部工作记录', date: day(w.date), ref: { from: 'indw', id: w.id }
    }));
  });
  (((ind && ind.salon) || {}).videos || []).forEach(v => {
    if (!v || !v.id) return; /* 未挂载的沙龙视频没有 id，不进统一库 */
    items.push(item({
      id: 'indv:' + v.id, src: 'industry', kind: 'video',
      title: v.title || v.file, desc: v.desc || '', tags: v.group ? [v.group] : [],
      pub: 'confirm', note: '客户现场素材 · 对外需书面确认', date: day(v.mtime), ref: { from: 'indv', id: v.id }
    }));
  });

  /* 源状态：四库快照的可用性原样带过来（hub 视图据此提示与隐藏分面） */
  const srcOf = (d, file) => {
    if (!d) return { status: 'missing', note: file + ' 未生成（先跑对应库的刷新）', count: 0 };
    const st = d.status || 'ok';
    const n = (d.cases || d.items || []).length
      + ((d.videos || {}).items || []).length + (d.scenes || []).length + (d.practices || []).length;
    return { status: st, note: st === 'ok' ? '' : (d.note || st), count: n };
  };
  const sources = {
    mine: srcOf(cases, 'data/cases.json'),
    qwc: srcOf(qwc, 'data/qwc.json'),
    intel: srcOf(ci, 'data/case-index.json'),
    industry: srcOf(ind, 'data/industry.json')
  };
  sources.mine.count = ((cases && cases.cases) || []).length + (((cases && cases.videos) || {}).items || []).length;
  sources.qwc.count = ((qwc && qwc.scenes) || []).length + ((qwc && qwc.practices) || []).length;
  sources.intel.count = ((ci && ci.items) || []).length;
  sources.industry.count = ((ind && ind.cases) || []).length + ((ind && ind.works) || []).length + (((ind && ind.salon) || {}).videos || []).filter(v => v && v.id).length;

  /* 统计（页面 KPI 与分面校验用） */
  const by = key => {
    const m = {};
    items.forEach(it => { (Array.isArray(it[key]) ? it[key] : [it[key]]).filter(Boolean).forEach(v => { m[v] = (m[v] || 0) + 1; }); });
    return m;
  };
  const counts = {
    total: items.length,
    bySrc: by('src'), byKind: by('kind'), byPub: by('publicity'),
    customers: uniq(items.map(it => it.cust || it.subject)).length,
    industries: uniq(items.map(it => it.industry)).length,
    recent30: items.filter(it => {
      if (!it.date) return false;
      const t = new Date(it.date).getTime();
      return isFinite(t) && (now - t) <= 30 * 86400000;
    }).length
  };
  return { sources: sources, counts: counts, items: items };
}

function main() {
  const now = new Date().toISOString();
  const payload = {
    cases: readJson(path.join(DATA, 'cases.json')),
    qwc: readJson(path.join(DATA, 'qwc.json')),
    ci: readJson(path.join(DATA, 'case-index.json')),
    industry: readJson(path.join(DATA, 'industry.json'))
  };
  const hub = normalize(payload, Date.parse(now));
  const allEmpty = hub.counts.total === 0;
  const out = {
    builtAt: now,
    status: allEmpty ? 'unconfigured' : 'ok',
    note: allEmpty ? '四库快照均无数据：先跑 npm run refresh（cases / qwc / industry 组）与 npm run case-index' : '',
    sources: hub.sources,
    counts: hub.counts,
    items: hub.items
  };
  const owner = ownerStamp(nowStamp());
  if (owner) out._owner = owner;

  const json = JSON.stringify(out, null, 2);
  /* 原子写：.tmp → rename（与全仓快照同一纪律） */
  const jp = path.join(DATA, 'casehub.json'), sp = path.join(DATA, 'casehub.js');
  fs.writeFileSync(jp + '.tmp', json, 'utf8');
  fs.renameSync(jp + '.tmp', jp);
  fs.writeFileSync(sp + '.tmp', 'window.__CASEHUB__ = ' + JSON.stringify(out) + ';', 'utf8');
  fs.renameSync(sp + '.tmp', sp);

  const b = hub.counts.bySrc || {};
  console.log(JSON.stringify({
    ok: true, status: out.status, total: hub.counts.total,
    mine: b.mine || 0, qwc: b.qwc || 0, intel: b.intel || 0, industry: b.industry || 0,
    shareable: (hub.counts.byPub || {}).shareable || 0, recent30: hub.counts.recent30 || 0
  }));
}

if (require.main === module) main();

/* 测试与编排共用：normalize(payload, nowMs) 纯函数（payload = 四份 json 读出的对象） */
module.exports = { normalize: normalize, mineCasePub: mineCasePub, qwcPracticePub: qwcPracticePub, intelPub: intelPub };
