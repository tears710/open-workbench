'use strict';

/* 案例统一库（casehub）：构建步归一化 ＋ 统一筛选模型。
 * 归一化是统一库的口径核心——四库原始口径 → 统一 publicity / kind / 分面字段，
 * 两边（构建脚本与页面模型）必须答一致，这里用固定夹具钉住。只读内存夹具，不触网。 */

const test = require('node:test');
const assert = require('node:assert/strict');

const build = require('../../tools/fetch/casehub_build.js');
const M = require('../../assets/models/casehub-model.js');

const NOW = Date.parse('2026-11-14T12:00:00+08:00');

/* 夹具：四库各两条左右的最小形状（与真实快照字段一致） */
function fixture() {
  return {
    cases: {
      status: 'ok', fetchedAt: '2026-11-14T08:00:00+08:00',
      cases: [
        { id: 'c1', title: '对外方案', desc: 'd1', type: '方案', cust: '甲客户', updatedAt: '2026-11-10T10:00:00+08:00', updatedBasis: 'file',
          links: [{ src: 'oss', scope: '对外', url: 'https://pf.example.com/a/index.html' }], srcs: ['oss'], pocPublic: false },
        { id: 'c2', title: '内网方案', desc: 'd2', type: 'POC', cust: '乙客户', updatedAt: '2026-06-01T10:00:00+08:00', updatedBasis: 'repo',
          links: [{ src: 'code', scope: '内网', url: 'https://intra.example.com/b/' }], srcs: ['code'], pocPublic: true },
        { id: 'c3', title: '仅本机', desc: 'd3', type: 'Demo', cust: '', updatedAt: '', updatedBasis: 'file',
          links: [{ src: 'local', scope: '本机', url: 'arch/c/index.html' }], srcs: ['local'], pocPublic: false }
      ],
      videos: { status: 'ok', count: 2, groups: [], items: [
        { id: 'v1', title: '对外视频', group: 'g1', file: 'a.mp4', dur: 61, size: 1024, mtime: '2026-11-12 09:00:00', url: '/media/video/x', oss: { open: 'https://o.example.com/a.mp4', share: 'https://o.example.com/a.mp4' } },
        { id: 'v2', title: '本地视频', group: 'g1', file: 'b.mp4', dur: 30, size: 1024, mtime: '2026-10-01 09:00:00', url: '/media/video/y' }
      ] }
    },
    qwc: {
      status: 'ok', fetchedAt: '2026-11-14T08:00:00+08:00',
      scenes: [
        { id: 's1', customer: '甲客户', scene: '合同要素提取', industry: '制造', tags: ['文档'], roles: [], prompt: 'P', assets: {}, hasPractice: false }
      ],
      practices: [
        { id: 'p1', customer: '甲客户', title: '对外实践', pr: '是', scenes: ['合同'], industry: '制造', owner: '张三', date: '2026-11-01', article: '' },
        { id: 'p2', customer: '乙客户', title: '授权实践', pr: '是（单独授权）', scenes: [], industry: '能源', owner: '', date: '2026-11-02', article: '' },
        { id: 'p3', customer: '丙客户', title: '需沟通实践', pr: '否', scenes: [], industry: '金融', owner: '', date: '2026-09-01', article: '' }
      ],
      customers: [], stats: {}
    },
    ci: {
      status: 'ok', builtAt: '2026-11-14T08:00:00+08:00', total: 3,
      items: [
        { id: 'i1', title: 'A级证据', subject: '甲客户', source: 'ata', sourceLib: 'ai-project', industry: '制造', products: ['百炼'], scenes: ['质检'],
          value: 'v', facts: [], links: [{ label: 'l', url: 'https://ata.example.com/1', system: 'ATA', access: 'public' }], form: '文章', publicity: 'A', date: '2026-11-05', publishedAt: '', author: '', metrics: {}, tags: [] },
        { id: 'i2', title: 'B级证据', subject: '乙客户', source: 'yunzhidao', sourceLib: 'cloud', industry: '能源', products: [], scenes: [],
          value: 'v', facts: [], links: [{ label: 'l', url: 'https://y.example.com/2', system: '云知道', access: 'intranet' }], form: '文章', publicity: 'B', date: '2026-11-06', publishedAt: '', author: '', metrics: {}, tags: [] },
        { id: 'i3', title: 'C级证据', subject: '丙客户', source: 'ata', sourceLib: 'compliance', industry: '金融', products: [], scenes: [],
          value: 'v', facts: [], links: [{ label: 'l', url: 'https://ata.example.com/3', system: 'ATA', access: 'limited' }], form: '文章', publicity: 'C', date: '2026-11-07', publishedAt: '', author: '', metrics: {}, tags: [] }
      ]
    },
    industry: {
      status: 'ok', fetchedAt: '2026-11-14T08:00:00+08:00',
      works: [
        { id: 'w1', title: '工作沉淀', summary: 's', domain: 'cad', kind: '方案', date: '2026-11-03', tags: [], auto: false, session: null, artifacts: [] }
      ],
      cases: [
        { id: 'k1', title: '厂商案例', domain: 'cae', vendor: '某CAD厂商', customer: '丁客户', what: 'w', metrics: ['指标1'], year: 2025, tags: [], links: [], note: '' }
      ],
      salon: { event: '沙龙', date: '2026-10-28', title: 'T', videos: [
        { id: 'sv1', title: '沙龙视频', file: 'c.mp4', order: '01', group: '', dur: 60, size: 1024, mtime: '2026-10-28 10:00:00', url: '/media/video/z' }
      ] },
      videos: { items: [] }, discover: {}, profile: null
    }
  };
}

function byId(items, id) { return items.filter(x => x.id === id)[0] || null; }

test('归一化：来源 / 形态 / 计数与 ref 指针', () => {
  const hub = build.normalize(fixture(), NOW);
  assert.equal(hub.counts.total, 15, '四库条目全量归一（3 案例 + 2 视频 + 1 场景 + 3 实践 + 3 索引 + 1 厂商案例 + 1 工作 + 1 沙龙）');
  assert.deepEqual(hub.counts.bySrc, { mine: 5, qwc: 4, intel: 3, industry: 3 });
  assert.deepEqual(hub.counts.byKind, { release: 3, video: 3, demo: 1, practice: 3, evidence: 3, vendor: 1, work: 1 });
  const c1 = byId(hub.items, 'mine:c1');
  assert.equal(c1.kind, 'release', 'mine 案例 → 发布材料');
  assert.deepEqual(c1.ref, { from: 'cases', id: 'c1' }, 'ref 指回原快照');
  assert.equal(c1.type, '方案', '类型字段保留（类型筛选轴）');
  assert.equal(c1.tags[0], '方案', '类型同时进标签便于检索');
  assert.equal(byId(hub.items, 'indv:sv1').kind, 'video', '沙龙视频 → 视频形态');
  assert.equal(byId(hub.items, 'qsc:s1').kind, 'demo', '千问场景 → 可复现 Demo');
});

test('统一口径：四库原始口径 → 对外可讲 / 需确认 / 仅内部', () => {
  const hub = build.normalize(fixture(), NOW);
  const pub = id => byId(hub.items, id).publicity;
  const note = id => byId(hub.items, id).pubNote;
  /* mine：有对外渠道 → shareable（POC 加备注）；仅内网 → internal；仅本机 → confirm */
  assert.equal(pub('mine:c1'), 'shareable');
  assert.equal(pub('mine:c2'), 'internal');
  const poc = build.mineCasePub({ links: [{ scope: '对外' }], pocPublic: true });
  assert.match(poc.note, /POC/, '对外 POC 材料带不对客备注（POC 语义挂在对外渠道上）');
  assert.equal(pub('mine:c3'), 'confirm');
  /* mine 视频：OSS 对外 → shareable；仅本地 → confirm */
  assert.equal(pub('vid:v1'), 'shareable');
  assert.equal(pub('vid:v2'), 'confirm');
  /* qwc：场景实践一律需确认；最佳实践按表格口径 */
  assert.equal(pub('qsc:s1'), 'confirm');
  assert.equal(pub('qpr:p1'), 'shareable');
  assert.equal(pub('qpr:p2'), 'shareable');
  assert.match(note('qpr:p2'), /单独授权/);
  assert.equal(pub('qpr:p3'), 'confirm');
  /* intel：A → shareable / B → confirm / C → internal + demoHide */
  assert.equal(pub('ix:i1'), 'shareable');
  assert.equal(pub('ix:i2'), 'confirm');
  assert.equal(pub('ix:i3'), 'internal');
  assert.equal(byId(hub.items, 'ix:i3').demoHide, true, 'C 级带演示隐藏标记');
  assert.ok(!byId(hub.items, 'ix:i1').demoHide, 'A 级不隐藏');
  /* industry：厂商案例 shareable / 工作沉淀 internal / 沙龙视频 confirm */
  assert.equal(pub('indc:k1'), 'shareable');
  assert.equal(pub('indw:w1'), 'internal');
  assert.equal(pub('indv:sv1'), 'confirm');
  /* 口径枚举闭合 + 计数对齐 */
  for (const it of hub.items) assert.ok(M.PUBLICITY[it.publicity], '口径枚举合法：' + it.publicity);
  assert.deepEqual(hub.counts.byPub, { shareable: 6, confirm: 6, internal: 3 });
});

test('未接入与空库：源缺失按 missing 处理，整体 unconfigured', () => {
  const hub = build.normalize({}, NOW);
  assert.equal(hub.counts.total, 0);
  assert.equal(hub.sources.mine.status, 'missing');
  assert.equal(hub.sources.qwc.status, 'missing');
  const hub2 = build.normalize({ cases: { status: 'ok', cases: [], videos: { items: [] } }, qwc: { status: 'ok', scenes: [], practices: [] }, ci: { status: 'ok', items: [] }, industry: { status: 'ok', works: [], cases: [] } }, NOW);
  assert.equal(hub2.counts.total, 0);
  assert.equal(hub2.sources.industry.status, 'ok', '源配置了但为空：源状态 ok，整体 unconfigured 由 total 判');
});

test('模型：query 筛选 / 排序 / 分面与检索', () => {
  const hub = build.normalize(fixture(), NOW);
  const items = hub.items;
  assert.equal(M.query(items, { pub: 'shareable' }).length, hub.counts.byPub.shareable, '口径筛选');
  assert.equal(M.query(items, { src: 'qwc' }).length, 4, '来源筛选');
  assert.equal(M.query(items, { kind: 'video' }).length, 3, '形态筛选');
  assert.equal(M.query(items, { cust: '甲客户' }).length, 4, '客户·主体筛选（mine 案例 + 千问场景 + 千问实践 + 内部索引主体）');
  const sorted = M.query(items, { sort: 'updated' });
  const dates = sorted.map(x => x.date).filter(Boolean);
  assert.deepEqual(dates, [...dates].sort().reverse(), '默认按日期倒序（空日期沉底由 localeCompare 保证）');
  assert.equal(M.query(items, { q: '合同要素' }).length, 1, '关键词命中场景标题');
  assert.equal(M.query(items, { q: '甲客户 制造' }).every(x => ['甲客户', '制造'].some(w => M.hay(x).includes('甲客户') || M.hay(x).includes('制造'))), true, '多词 AND 检索');
  const fac = M.facet(items, 'kind');
  assert.equal(fac.length, 7, '形态分面齐全');
  assert.equal(M.stats(hub).total, hub.counts.total, 'stats 优先用构建步计数');
});

test('模型：统一口径与来源/形态标签齐全（筛选条渲染依赖）', () => {
  assert.deepEqual(Object.keys(M.SOURCES), ['mine', 'qwc', 'intel', 'industry']);
  assert.deepEqual(Object.keys(M.PUBLICITY), ['shareable', 'confirm', 'internal']);
  for (const k of Object.keys(M.KINDS)) assert.ok(M.KINDS[k].t, '形态 ' + k + ' 有展示名');
});
