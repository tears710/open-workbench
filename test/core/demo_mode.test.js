'use strict';
/* 演示模式：数值 blur + 客户名/项目名替换为别名，结构与说明文字保持清晰。
 * 实现拆为两个可独立求值的模块（架构评审 2026-10-19 的模块化结果）：
 *   assets/models/demo-model.js   词典收集 / 归并 / 派生规则（浏览器与 refresh 生成器共用）
 *   assets/components/demo-mode.js DOM 管线（包裹 / 属性 / observer / 还原）+ 对外契约 OW_DEMO_UI
 * 故本测试直接求值两个模块文件，不再用正则从 core.js 切片（切片对重构零容忍，是隐性耦合）；
 * core.js 侧只断言窄桥接（boot 回调、SA 导出、hash 别名、⌘K 不预填、页面接线）。
 * CSS 侧断言 data-dnum 模糊、data-dname 不模糊（已替换为别名，无需再糊）、含内部 URL 与外部内容的弹层隐藏。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..', '..');
const read = fp => fs.readFileSync(path.join(ROOT, fp), 'utf8');

function lsStub(initial) {
  const store = Object.assign({}, initial || {});
  return {
    store,
    getItem(k) { return Object.prototype.hasOwnProperty.call(store, k) ? store[k] : null; },
    setItem(k, v) { store[k] = String(v); },
    removeItem(k) { delete store[k]; }
  };
}
function docStub() {
  const calls = { add: [], toggle: [], attr: [] };
  return {
    calls,
    documentElement: {
      classList: {
        add(c) { calls.add.push(c); },
        toggle(c, on) { calls.toggle.push([c, on]); }
      },
      setAttribute(k, v) { calls.attr.push([k, v]); }
    },
    getElementById() { return null; },
    querySelectorAll() { return []; }
  };
}
/* 在桩环境里依次求值 demo-model.js（挂 window.OW_DEMO）与 demo-mode.js（挂 window.OW_DEMO_UI），
 * 返回统一形状的 API。win 可预置 data/*.js 快照桩与 __DEMO_ALIAS__ 预生成词典。 */
function loadDemo(ls, doc, win) {
  const w = Object.assign({}, win || {});
  new Function('window', 'module', read('assets/models/demo-model.js'))(w, undefined);
  new Function('localStorage', 'document', 'window', 'MutationObserver', read('assets/components/demo-mode.js'))(ls, doc || docStub(), w, undefined);
  const U = w.OW_DEMO_UI;
  assert.ok(U, 'demo-mode.js 求值后挂出 OW_DEMO_UI 契约');
  return {
    demoOn: U.on, demoSet: U.set, numRanges: U.numRanges, wrapText: U.wrapText,
    nameRanges: U.nameRanges, aliasText: U.aliasText, attrText: U.attrText,
    alias: U.alias, unalias: U.unalias, learn: U.learn, collect: U.collect
  };
}
/* 把区间映射回文本片段，断言可读性 */
const frags = (t, d) => (d.numRanges(t) || []).map(r => t.slice(r.s, r.e));
/* 名称词典环境：喂 data/*.js 快照桩（+ 可选 demoLearn 名单），返回已建好词典的模块 API */
function nameEnv(win, learned, ls) {
  const d = loadDemo(ls || lsStub(), docStub(), win || {});
  if (learned) d.learn(learned);
  return d;
}
/* 以下用例的实体名全是虚构样本（本文件入 git，真实客户名 / ecid 会触发 no_personal 护栏）。
 * 只断言「同实体同编号」「异实体异编号」的关系，避免编号顺序把用例钉死。 */
const same = (d, a, b, msg) => {
  const x = d.aliasText(a), y = d.aliasText(b);
  assert.ok(x && y, (msg || '同一实体') + `：两边都该有别名，实得 ${a}→${x} / ${b}→${y}`);
  assert.equal(x, y, (msg || '同一实体') + `：${a}→${x} / ${b}→${y}`);
};

test('数值识别：金额 / 数量 / 百分比 / 天数 / 千分位 / 独立数值 → 模糊', () => {
  const d = loadDemo(lsStub(), docStub());
  assert.deepEqual(frags('702.12', d), ['702.12'], 'KPI 独立数值');
  assert.deepEqual(frags('49 / 62', d), ['49 / 62'], '计数比分母整体');
  assert.deepEqual(frags('30.00 万 起量', d), ['30.00'], '金额：数值模糊、单位清晰');
  assert.deepEqual(frags('FY27Q2-示例客户庚-千问办公 3000.00 万', d), ['3000.00'], '项目行内金额');
  assert.deepEqual(frags('逾期 11 天', d), ['11'], '逾期天数');
  assert.deepEqual(frags('2 小时前', d), ['2'], '时间量级');
  assert.deepEqual(frags('83%', d), ['83%'], '百分比');
  assert.deepEqual(frags('62 户', d), ['62'], '户数');
  assert.deepEqual(frags('1,234.56 万元', d), ['1,234.56'], '千分位');
  assert.deepEqual(frags('10.20.30.40', d), ['10.20.30.40'], 'IP 整体（内网服务地址；公网 IP 不入库，隐私护栏）');
  assert.deepEqual(frags('836', d), ['836'], '独立数值节点（图表标签拆分渲染）');
  assert.deepEqual(frags('3 场客户会议', d), ['3'], '场次计数');
  assert.deepEqual(frags('真实待办 0 · 群消息 @我 12 · 同题已去重', d), ['0', '12'], '间隔号分隔的多计数（前缀取齐不偏移）');
  assert.deepEqual(frags('43.55 万 第 1 MC6', d), ['43.55'], '金额命中；MC6 序号尾数字保持清晰');
  assert.deepEqual(frags('2026.10 · 1.2 亿', d), ['1.2'], '年月片段后跟 · 仍清晰，仅金额命中');
  assert.deepEqual(frags('MC6 62 户', d), ['62'], '字母编号后的户数取齐命中（不吞前缀位）');
  assert.deepEqual(frags('914 → 948', d), ['914', '948'], '裸整数：席位前后值（无单位）');
  assert.deepEqual(frags('149 潜在商机', d), ['149'], '裸整数：计数后跟名词');
  assert.deepEqual(frags('Qoder 914 · CN 664 · Δ+34', d), ['914', '664', '+34'], '变化量带符号整体模糊');
  assert.deepEqual(frags('当日 HTTP 302 返回', d), ['302'], '状态码等裸整数同样模糊');
});

test('裸整数规则的边界：序数 / 阶段码 / 年份 / #序号 / 端口 / 序词 → 保持清晰', () => {
  const d = loadDemo(lsStub(), docStub());
  assert.equal(d.numRanges('第 3 名'), null, '"第 N"序数');
  assert.equal(d.numRanges('08 运营与增购'), null, '0 打头两位阶段码');
  assert.equal(d.numRanges('4 阶段 9 环节'), null, '方法论序词');
  assert.equal(d.numRanges('SA业务数据-PPL小时同步 #57'), null, '#序号');
  assert.equal(d.numRanges('daemon 在线 :19820'), null, '端口');
  assert.equal(d.numRanges('截至 2026 年 10 月'), null, '年月序词与裸年份');
  assert.equal(d.numRanges('Qwen3 · H20 · S2 打法'), null, '型号 / 代号尾数字');
});

test('数值识别：日期 / 时间 / 编号 / 纯文字 → 保持清晰（不模糊）', () => {
  const d = loadDemo(lsStub(), docStub());
  assert.equal(d.numRanges('10/13 周二'), null, '月日日期');
  assert.equal(d.numRanges('2026-10-12 05:22'), null, '完整日期时间');
  assert.equal(d.numRanges('14:00–15:30'), null, '日程时间');
  assert.equal(d.numRanges('FY2027'), null, '财年编号');
  assert.equal(d.numRanges('FY27Q2-示例客户庚-千问办公'), null, '项目编号');
  assert.equal(d.numRanges('示例客户庚 · 项目赢单'), null, '纯文字');
  assert.equal(d.numRanges('—'), null, '占位符');
  assert.equal(d.numRanges('2026.10'), null, '年月标签（时间轴）');
  assert.equal(d.numRanges('2026-03-20'), null, '日期整体');
  assert.equal(d.numRanges('10/13 · 已完成'), null, '月日后跟 · 不误伤');
});

test('名称词典：客户短名 / 法人全称 / 项目名 / 线索品牌名逐源收进来', () => {
  const d = nameEnv({
    __CUST_PROFILES__: { '澜图': { pool: '杭州澜图智能科技有限公司', ecid: 'ECA1' }, '示例客户庚': { pool: '示例客户庚集团有限公司', ecid: 'ECA2' } },
    __CUST_POOL__: [{ name: '临江曜石控股有限公司', ecid: 'ECA3' }],
    __PPL__: { rows: [{ projectName: 'FY27Q3-示例客户庚-GPU续约-测试2.0', customerName: '示例客户庚集团有限公司' }] },
    __LEADS__: { rows: [{ name: '星槎', legal: '深圳星槎动力科技有限公司', bucket: 'taken' }] },
    __CAMPAIGN__: { meta: { '云栖样本': {} }, segDefs: [{ keys: ['安昂样本'] }] },
    __OPS__: { groups: [{ group: '【客】示例客户庚AI大模型对接-阿里云', cust: '示例客户庚' }] },
    __SA_WECHAT__: { groups: [{ name: '澜图 Qoder', custKeys: ['澜图'] }] },
    __DINGTALK__: { conversations: [{ name: '工作通知:样本', custKeys: ['云栖样本'] }] },
    __ONTOLOGY__: { unresolved: [{ name: '白犀样本', rawName: '白犀样本', candidates: [{ name: '江北白犀样本信息技术有限公司' }] }] }
  });
  assert.equal(d.aliasText('杭州澜图智能科技有限公司'), '客户01', '法人全称整体替换，不留「智能科技有限公司」尾巴');
  assert.equal(d.aliasText('临江曜石控股有限公司'), '客户02', '客户池实体');
  assert.equal(d.aliasText('FY27Q3-示例客户庚-GPU续约-测试2.0'), '项目01', '项目名整体替换（长名优先，不被内嵌客户名切碎）');
  assert.equal(d.aliasText('示例客户庚'), '客户03', '客户短名');
  assert.equal(d.aliasText('星槎'), '客户04', '拓新线索品牌名同样脱敏');
  assert.equal(d.aliasText('云栖样本'), '客户05', '战役口径 meta 键');
  assert.equal(d.aliasText('安昂样本'), '客户06', '分层定义 keys');
  assert.equal(d.aliasText('白犀样本'), '客户07', '本体未消解实体');
  assert.equal(d.aliasText('江北白犀样本信息技术有限公司'), '客户08', '本体候选是「疑似同名」未确认，各自独立编号（不替用户猜）');
  same(d, '深圳星槎动力科技有限公司', '星槎', '线索法人全称与品牌名同属一个实体');
  same(d, '示例客户庚集团有限公司', '示例客户庚', '法人全称与短名同属一个实体');
});

test('简称派生：只剥一层地名前缀；剥剩通用词一律不收（否则正文被整片换成「客户NN」）', () => {
  const d = nameEnv({
    __CAMPAIGN__: { meta: { '杭州云栖样本': {}, '济南日报': {}, '钉钉': {}, '上海澜图': {} } },
    __CUST_PROFILES__: { '示例客户庚': { pool: '示例客户庚集团有限公司' } }
  });
  same(d, '云栖样本', '杭州云栖样本', '剥掉地名前缀后是同一家');
  same(d, '示例客户庚集团有限公司', '示例客户庚集团有限公司', '法人全称剥前缀');
  assert.equal(d.aliasText('日报已自动生成，待复核'), null, '「济南日报」剥出的"日报"是通用词，不入词典');
  assert.equal(d.aliasText('钉钉办公 · 当日活跃会话'), null, '脏 custKey「钉钉」被通用词表挡掉');
  assert.equal(d.aliasText('知识库统一检索：钉钉 / Obsidian / 百炼'), null, '侧栏与说明文字不受影响');
  assert.equal(d.aliasText('数字员工：本地 / ECS / MacMini 三端'), null, '短 ASCII 产品缩写不当项目名');
  assert.equal(d.aliasText('数据由常驻服务自动维护'), null);
});

test('项目名门槛：PPL 里大量项目名就是通用产品词，短的一律不收', () => {
  const d = nameEnv({
    __PPL__: { rows: [
      { projectName: '续费', customerName: '杭州澜图智能科技有限公司' },
      { projectName: 'ECS服务器', customerName: '杭州澜图智能科技有限公司' },
      { projectName: '数据库', customerName: '杭州澜图智能科技有限公司' },
      { projectName: 'FY27Q3-澜图智能-模型调用需求', customerName: '杭州澜图智能科技有限公司' }
   ] }
  });
  assert.equal(d.aliasText('续费'), null, '"续费" 是通用词，收进词典会毁掉全站文案');
  assert.equal(d.aliasText('ECS服务器'), null);
  assert.equal(d.aliasText('数据库'), null);
  assert.equal(d.aliasText('资源包按量计费'), null);
  assert.equal(d.aliasText('FY27Q3-澜图智能-模型调用需求'), '项目01', '真实项目名照换');
  assert.equal(d.aliasText('杭州澜图智能科技有限公司的数据库续费'), '客户01的数据库续费', '短项目名里若含客户名，由企业词典子串兜住');
});

test('名称替换：群名 / 会议标题 / 消息摘录里的客户名按子串命中，其余文字保留', () => {
  const d = nameEnv({ __CUST_PROFILES__: { '澜图': { pool: '杭州澜图智能科技有限公司' }, '示例客户庚': {} } });
  assert.equal(d.aliasText('【客】示例客户庚AI大模型对接-阿里云'), '【客】客户01AI大模型对接-阿里云', '群名只换客户名，业务语义留着可讲');
  assert.equal(d.aliasText('10/13 与澜图对齐 MaaS 用量'), '10/13 与客户02对齐 MaaS 用量', '日程标题');
  assert.equal(d.aliasText('杭州澜图智能科技有限公司 与 澜图 同一实体'), '客户02 与 客户02 同一实体', '短名与法人全称共用编号');
  assert.equal(d.aliasText('客户01 的用量已经起量'), null, '别名自身不再被二次替换（无命中即不动 DOM）');
  assert.equal(d.aliasText('纯说明文字，没有实体名'), null, '无命中返回 null（不动 DOM）');
});

test('人名不进词典：同事真名 / 花名 / 群主名保持清晰（脱敏范围只有客户与项目）', () => {
  const d = nameEnv({
    __CUST_PROFILES__: { '澜图': {} },
    __RELATIONS__: { rows: [{ name: '陈某某', nick: '某某' }] },
    __SA_WECHAT__: { groups: [{ name: '澜图 Qoder', owner: '陈某某', people: ['某某'], custKeys: ['澜图'] }], me: { name: '云-SA-陈某某' } },
    __DINGTALK__: { conversations: [{ name: '陈某某', custKeys: [] }] }
  });
  assert.equal(d.aliasText('陈某某'), null, 'relations 真名不替换');
  assert.equal(d.aliasText('某某'), null, '花名不替换');
  assert.equal(d.aliasText('云-SA-陈某某'), null, '本人身份不替换');
  assert.equal(d.aliasText('澜图'), '客户01', '同一环境里客户名照换');
});

test('千问办公案例库：标题前缀（材料的叫法）与 customers 规范名并成同一实体，短名不漏', () => {
  const d = nameEnv({
    __QWC__: {
      customers: [{ name: '澜图数字花园有限公司' }],
      practices: [{ customer: '澜图数字花园有限公司', title: '澜图花园：把经验变成可复用的智能体' }]
    }
  });
  assert.equal(d.aliasText('澜图花园：把经验变成可复用的智能体'), '客户01：把经验变成可复用的智能体', '标题前缀替换，业务语义保留');
  same(d, '澜图花园', '澜图数字花园有限公司', '标题前缀与规范名共用编号');
});

test('别名稳定：同真名恒同别名；持久化到 localStorage(sa.demo.alias)；跨"页面"重载后编号不漂', () => {
  const ls = lsStub();
  const win = { __CUST_PROFILES__: { '澜图': {}, '示例客户庚': {} }, __PPL__: { rows: [{ projectName: 'FY27Q3-示例客户庚-POC验证' }] } };
  const d1 = nameEnv(win, null, ls);
  assert.equal(d1.aliasText('澜图'), '客户01');
  assert.equal(d1.aliasText('澜图'), '客户01', '重复命中不递增');
  assert.equal(d1.aliasText('示例客户庚'), '客户02');
  assert.equal(d1.aliasText('FY27Q3-示例客户庚-POC验证'), '项目01', '项目走独立编号空间');
  const saved = JSON.parse(ls.getItem('sa.demo.alias'));
  assert.deepEqual(saved.c, { '澜图': '客户01', '示例客户庚': '客户02' }, '别名表落盘');
  assert.deepEqual(saved.p, { 'FY27Q3-示例客户庚-POC验证': '项目01' });
  assert.deepEqual(saved.n, { c: 2, p: 1 }, '编号计数单独存，不按 map 键数推（一组多键会多算）');
  /* 换一个只加载了部分快照的"页面"：编号沿用已落盘的，不重新起算 */
  const d2 = nameEnv({ __CUST_PROFILES__: { '示例客户庚': {} } }, null, ls);
  assert.equal(d2.aliasText('示例客户庚'), '客户02', '跨页面同一客户同一编号（否则演示里前后对不上）');
  assert.equal(d2.unalias('c', '客户02'), '示例客户庚', '别名反查真名（#/cust/<别名> 路由用）');
  assert.equal(d2.unalias('c', '客户99'), null, '未知别名返回 null');
});

test('demoLearn：桥接页（本体管理）把不在快照里的实体名喂进词典，缓存即时失效', () => {
  const d = loadDemo(lsStub(), docStub(), { __CUST_PROFILES__: { '澜图': {} } });
  assert.equal(d.aliasText('星槎动力'), null, '未喂之前不认识');
  d.learn(['星槎动力', '  白犀样本  ', 42, null, '星槎动力']);
  assert.equal(d.aliasText('星槎动力'), '客户01', '喂入后生效（编号按首次命中顺序，与词典里已收录但未命中的名字无关）');
  assert.equal(d.aliasText('白犀样本'), '客户02', '首尾空白已 trim');
  d.learn('单');
  assert.equal(d.aliasText('单'), null, '单字名不入词典（会误伤普通文案）');
});

test('名称区间：demoNameRanges 给出 real 与 kind，供 DOM 包裹与属性替换共用', () => {
  const d = nameEnv({ __CUST_PROFILES__: { '澜图': {} }, __PPL__: { rows: [{ projectName: 'FY27Q3-澜图智能-降本验证' }] } });
  const rs = d.nameRanges('本周推进 FY27Q3-澜图智能-降本验证，并回访澜图');
  assert.equal(rs.length, 2);
  assert.deepEqual([rs[0].real, rs[0].kind], ['FY27Q3-澜图智能-降本验证', 'p'], '长名优先命中项目');
  assert.deepEqual([rs[1].real, rs[1].kind], ['澜图', 'c'], '其后的裸客户名走企业空间');
  assert.equal(rs[1].s, '本周推进 FY27Q3-澜图智能-降本验证，并回访'.length, '区间起点不偏移');
  assert.equal(d.nameRanges(''), null);
  assert.equal(d.nameRanges(null), null);
});

test('属性口径：title / aria-label 悬浮即显，blur 够不着 → 名称换别名、数值按位打点，一趟做完', () => {
  const d = nameEnv({
    __CUST_PROFILES__: { '澜图': { pool: '杭州澜图智能科技有限公司' } },
    __PPL__: { rows: [{ projectName: 'FY27Q3-澜图智能-模型调用需求' }] }
  });
  assert.equal(d.attrText('260.47 万元'), '•••.•• 万元', '数值打点，单位与小数点保留（形状可读、数值不可读）');
  assert.equal(d.attrText('待回复：【客】澜图QoderCN服务群'), '待回复：【客】客户01QoderCN服务群', '通知 title 里的客户名');
  assert.equal(d.attrText('FY27Q3-澜图智能-模型调用需求'), '项目01', '项目名整体替换：不能先打点，否则名里的数字被糊掉就匹配不上了');
  assert.equal(d.attrText('澜图 133.22 万 · 12 户'), '客户01 •••.•• 万 · •• 户', '名称与数值同串，各走各的口径');
  assert.equal(d.attrText('关闭'), null, '无命中返回 null（不写属性、不入还原栈）');
  const src = read('assets/components/demo-mode.js');
  assert.match(src, /root\.hasAttribute\('data-dattr'\)\) return/, '已处理过的元素打标记跳过：别名不会被二次当数值打点');
  assert.match(src, /\{ s: r\.s, e: r\.e, a: t\.slice\(r\.s, r\.e\)\.replace\(\/\\d\/g, '•'\) \}/, '数值区间按位打点');
});

test('开关行为：默认关；开后 localStorage 落 sa.demo=1 且 <html> 加 demo 类', () => {
  const ls = lsStub(), doc = docStub();
  const d = loadDemo(ls, doc);
  assert.equal(d.demoOn(), false);
  d.demoSet(true);
  assert.equal(ls.getItem('sa.demo'), '1');
  assert.deepEqual(doc.calls.toggle, [['demo', true]]);
  assert.deepEqual(doc.calls.attr, [['data-theme', 'dark']], '无 theme-boot 时回退为 <html data-theme="dark">');
  d.demoSet(false);
  assert.equal(ls.getItem('sa.demo'), null);
  assert.deepEqual(doc.calls.toggle, [['demo', true], ['demo', false]]);
  assert.deepEqual(doc.calls.attr, [['data-theme', 'dark'], ['data-theme', 'light']], '退出恢复浅色默认');
});

test('同步早启：localStorage 预置 sa.demo=1 时，模块求值期即给 <html> 加 demo 类（无闪帧）', () => {
  const ls = lsStub({ 'sa.demo': '1' }), doc = docStub();
  loadDemo(ls, doc);
  assert.deepEqual(doc.calls.add, ['demo'], 'demo-mode.js 求值同步落类，先于页面渲染脚本');
});

test('localStorage 抛错（隐私模式）：开关不崩，本会话内类切换仍生效', () => {
  const boom = {
    getItem() { throw new Error('denied'); },
    setItem() { throw new Error('denied'); },
    removeItem() { throw new Error('denied'); }
  };
  const doc = docStub();
  const d = loadDemo(boom, doc);
  assert.equal(d.demoOn(), false);
  d.demoSet(true);
  assert.deepEqual(doc.calls.toggle, [['demo', true]]);
});

test('demo-mode.js：initDemo 注入按钮与徽标；observer / unwrap 兜底；真名不落 DOM', () => {
  const src = read('assets/components/demo-mode.js');
  assert.match(src, /id = 'demoBadge'/, '左下角徽标');
  assert.match(src, /badge\.addEventListener\('click', function \(\) \{ demoSet\(false\); \}\)/, '徽标点击退出');
  assert.match(src, /t\.closest\('input,textarea,select,\[contenteditable="true"\]'\)/, '快捷键跳过输入态');
  assert.match(src, /new MutationObserver/, '动态内容（live/抽屉/⌘K/通知面板/悬浮说明）由 observer 兜底');
  assert.match(src, /createTreeWalker/, 'TreeWalker 遍历文本节点');
  assert.match(src, /setAttribute\('data-dnum', ''\)/, '数值包裹为 data-dnum');
  assert.match(src, /sp\.setAttribute\('data-dname', ''\);/, '名称包裹为 data-dname');
  assert.match(src, /DEMO\.orig\.set\(sp, r\.real\)/, '真名只存闭包 Map，不写进 DOM（截图外流也拿不到名单）');
  assert.match(src, /function demoUnwrap\(\)/, '退出时 unwrap 还原纯文本');
  assert.match(src, /const DEMO_SCOPE = '\.wrap,#cust-drawer,#drill-drawer,#cmdk,#sa-tip,\.ntf-panel';/, '通知面板与穿透抽屉纳入脱敏范围');
  assert.match(src, /DEMO\.attrs\.push\(\{ el: el, a: a, v: v \}\)/, '属性原值入栈，退出时还原');
  assert.match(src, /const DEMO_ATTRS = \['title', 'aria-label', 'placeholder', 'alt', 'data-tip'\];/, '可见属性清单（data-cust 是功能键，不在内）');
  assert.match(src, /p\.closest\('\[data-dnum\],\[data-dname\]'\)/, '文本遍历跳过已包裹的名称/数值 span');
  assert.match(src, /demoNameAttrs\(root\);\n    demoPass\(root, demoNameText\);\n    demoPass\(root, demoWrapText\);/, '名称先行、数值随后');
});

test('表单控件：textarea 文本不参与数值包裹（否则 value 丢数字、周报编辑器会写坏文档）', () => {
  const d = loadDemo(lsStub(), docStub());
  let touched = false;
  const parent = { nodeName: 'TEXTAREA', replaceChild() { touched = true; } };
  d.wrapText({ nodeValue: '计划再扩约100席', parentNode: parent });
  assert.equal(touched, false, 'textarea 文本节点原样跳过');
  const src = read('assets/components/demo-mode.js');
  assert.match(src, /p\.nodeName === 'SCRIPT' \|\| p\.nodeName === 'STYLE' \|\| p\.nodeName === 'TEXTAREA' \|\| p\.nodeName === 'INPUT'/, 'demoPass 收集文本时跳过表单控件');
});

test('core.js 窄桥接：boot 回调模块、SA 导出转发、抽屉 hash 写别名、⌘K 不预填', () => {
  const src = read('assets/components/core.js');
  assert.doesNotMatch(src, /function demoNumRanges|const DEMO_KEY/, '演示管线已整体移出 core.js（单一职责）');
  assert.match(src, /const DM = window\.OW_DEMO_UI \|\| \{/, '缺模块时窄桥接 no-op 降级');
  assert.match(src, /      DM\.init\(\);\n      if \(pageInit\) pageInit\(\);\n      DM\.ready\(\);/, 'boot 先注入按钮、pageInit 渲染后再全量包裹');
  assert.match(src, /demo: DM\.set, demoOn: DM\.on, demoLearn: DM\.learn, demoText: DM\.text/, 'SA 导出转发模块契约');
  assert.match(src, /encodeURIComponent\(DM\.on\(\) \? DM\.alias\('c', key\) : key\)/, '客户抽屉 hash 写别名，地址栏不外露真名');
  assert.match(src, /const real = DM\.unalias\('c', key\); if \(real\) key = real;/, '路由解析时把别名换回真名');
  assert.doesNotMatch(src, /'(?:lifecycle|team|report|okr|workflow|presales|leads|strategy|learn|dispatch|agents|agentloop|ainews)\.html/, '不残留已移除页面的跳转');
});

test('页面接线：引 core.js 的页面都先引 demo_alias.js / demo-model.js / demo-mode.js', () => {
  const pages = fs.readdirSync(path.join(ROOT, 'pages')).filter(f => f.endsWith('.html'));
  let n = 0;
  for (const p of pages) {
    const s = read('pages/' + p);
    if (!s.includes('../assets/components/core.js')) continue;
    n++;
    assert.ok(s.includes('../data/demo_alias.js'), p + ' 引全站脱敏词典（否则快照稀疏的页面会漏客户名）');
    assert.ok(s.includes('../assets/models/demo-model.js'), p + ' 引词典模型');
    assert.ok(s.includes('../assets/components/demo-mode.js'), p + ' 引演示模式模块');
    assert.ok(s.indexOf('../data/demo_alias.js') < s.indexOf('../assets/components/core.js'), p + ' 词典先于 core.js 加载');
    assert.ok(s.indexOf('../assets/components/demo-mode.js') < s.indexOf('../assets/components/core.js'), p + ' 模块先于 core.js（求值期落 html.demo 类）');
  }
  assert.ok(n >= 19, '接线的页面数');
});

test('core.js 优先吃预生成全站词典：本页快照为空也能命中客户名与项目名', () => {
  /* 日周报 / 知识库 / 消息中心页只引 _site/_caps/health/sysstatus，运行时现收词典是空的——
   * 这正是之前漏名的根因，故必须有全站词典兜住 */
  const d = loadDemo(lsStub(), docStub(), {
    __DEMO_ALIAS__: {
      generatedAt: '2026-10-18T00:00:00.000Z',
      entities: [['澜图', '杭州澜图智能科技有限公司', '澜图智能']],
      projects: ['FY27Q3-澜图智能-模型调用需求']
    }
  });
  assert.equal(d.aliasText('杭州澜图智能科技有限公司'), '客户01', '法人全称');
  assert.equal(d.aliasText('澜图'), '客户01', '短名同组同编号');
  assert.equal(d.aliasText('澜图智能'), '客户01', '预生成的派生简称也在组里');
  assert.equal(d.aliasText('FY27Q3-澜图智能-模型调用需求'), '项目01', '项目名');
});

test('词典生成器：吃全量快照 + 本体生效图，同实体归并、通用词与短项目名挡掉', () => {
  const os = require('node:os');
  const gen = require('../../scripts/lib/demo_alias.js');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-demo-alias-'));
  fs.writeFileSync(path.join(tmp, 'cust_profiles.js'),
    'window.__CUST_PROFILES__={"澜图":{"pool":"杭州澜图智能科技有限公司","ecid":"ECA1"},"示例客户庚":{"pool":"示例客户庚集团有限公司","ecid":"ECA2"}};');
  fs.writeFileSync(path.join(tmp, 'leads.js'),
    'window.__LEADS__={"rows":[{"name":"星槎","legal":"深圳星槎动力科技有限公司","bucket":"taken"}]};');
  fs.writeFileSync(path.join(tmp, 'ppl.js'),
    'window.__PPL__={"rows":[{"projectName":"FY27Q3-示例客户庚-GPU续约-测试2.0","customerName":"示例客户庚集团有限公司"},{"projectName":"续费","customerName":"杭州澜图智能科技有限公司"}]};');
  fs.writeFileSync(path.join(tmp, 'dingtalk.js'),
    'window.__DINGTALK__={"conversations":[{"name":"工作通知","custKeys":["钉钉"]};');   // 故意写坏：坏快照要跳过而不是整份失败
  fs.writeFileSync(path.join(tmp, 'ontology_effective.json'), JSON.stringify({
    objects: {
      'customer:ECA1': { id: 'customer:ECA1', type: 'customer', ecid: 'ECA1', name: '杭州澜图智能科技有限公司', aliases: ['澜图智能', '澜图'] },
      'person:1': { id: 'person:1', type: 'person', name: '陈某某', aliases: ['某某'] },
      'opportunity:9': { id: 'opportunity:9', type: 'opportunity', name: 'FY27Q4-示例客户庚-智算扩容-二期' }
    }
  }));
  const dict = gen.build(tmp);
  fs.rmSync(tmp, { recursive: true, force: true });

  const find = n => dict.entities.filter(g => g.includes(n))[0] || [];
  assert.ok(dict.entities.length >= 3, '至少澜图 / 示例客户庚 / 星槎 三组');
  assert.deepEqual(find('澜图').sort(), ['杭州澜图智能科技有限公司', '澜图', '澜图智能', '澜图智能科技有限公司'].sort(), 'ecid 把画像键、法人全称与本体 aliases 并成同一实体（含派生简称）');
  assert.ok(find('示例客户庚').includes('示例客户庚集团有限公司'), '示例客户庚组含法人全称');
  assert.ok(find('示例客户庚').includes('示例客户庚集团有限公司'), '派生：剥掉地名前缀的简称同组');
  assert.deepEqual(find('星槎').sort(), ['星槎', '深圳星槎动力科技有限公司', '星槎动力科技有限公司'].sort(), '线索品牌名 / 法人全称 / 派生简称同组');
  for (const g of dict.entities) assert.ok(!g.includes('陈某某') && !g.includes('某某'), 'person 绝不进企业词典');
  assert.ok(!dict.entities.some(g => g.includes('钉钉')), '脏 custKey「钉钉」被通用词表挡掉');
  assert.ok(dict.projects.includes('FY27Q3-示例客户庚-GPU续约-测试2.0'), '真实项目名收录');
  assert.ok(dict.projects.includes('FY27Q4-示例客户庚-智算扩容-二期'), '本体 opportunity 也收');
  assert.ok(!dict.projects.includes('续费'), '通用产品词项目名不收');
  assert.equal(typeof dict.generatedAt, 'string');
});

test('词典缩水保护：新词典组数跌破现存一半时保留旧文件，--force 才覆盖', () => {
  const gen = require('../../scripts/lib/demo_alias.js');
  const fp = path.join(ROOT, 'data', 'demo_alias.js');
  const existed = fs.existsSync(fp);
  const backup = existed ? fs.readFileSync(fp) : null;
  /* 本机可能已有真实词典（refresh 产物）：先移开，保证首写不受缩水保护影响；finally 还原 */
  if (existed) fs.rmSync(fp, { force: true });
  try {
    const big = { generatedAt: 'x', entities: Array.from({ length: 20 }, (_, i) => ['企业样本' + i]), projects: [] };
    assert.equal(gen.write(big).skipped, false, '无现存词典时直接写');
    const small = { generatedAt: 'y', entities: [['企业样本0']], projects: [] };
    const r = gen.write(small);
    assert.equal(r.skipped, true, '跌幅超一半 → 跳过写入');
    assert.match(r.note, /保留旧文件/, '跳过原因可解释');
    assert.equal(JSON.parse(fs.readFileSync(fp, 'utf8').match(/window\.__DEMO_ALIAS__=(\{[\s\S]*\});/)[1]).entities.length, 20, '旧文件原样保留');
    const f = gen.write(small, undefined, { force: true });
    assert.equal(f.skipped, false, '--force 覆盖');
    assert.equal(JSON.parse(fs.readFileSync(fp, 'utf8').match(/window\.__DEMO_ALIAS__=(\{[\s\S]*\});/)[1]).entities.length, 1, 'force 后落小词典');
  } finally {
    if (existed) fs.writeFileSync(fp, backup); else fs.rmSync(fp, { force: true });
  }
  const src = read('scripts/lib/demo_alias.js');
  assert.match(src, /dict\.entities\.length < prev \* 0\.5/, '跌幅超一半即保留旧文件');
  assert.match(src, /process\.argv\.includes\('--force'\)/, 'CLI 提供 --force 覆盖通道');
  assert.match(read('scripts/refresh.js'), /if \(wr\.skipped\) console\.warn/, 'refresh 钩子把跳过当告警打出');
});

test('护栏：全站词典含真实客户名 → 不入库、有 example、登记 userspace 个人快照清单', () => {
  const { execFileSync } = require('node:child_process');
  const ig = execFileSync('git', ['check-ignore', '-v', 'data/demo_alias.js'], { cwd: ROOT, encoding: 'utf8' });
  assert.match(ig, /\.gitignore/, 'data/demo_alias.js 被 gitignore 覆盖');
  const ex = read('data/demo_alias.js.example');
  assert.match(ex, /window\.__DEMO_ALIAS__=\{"generatedAt":"","entities":\[\],"projects":\[\]\};/, 'example 是空态且形状与产物一致');
  const tracked = execFileSync('git', ['ls-files', 'data/'], { cwd: ROOT, encoding: 'utf8' });
  assert.ok(!tracked.split('\n').includes('data/demo_alias.js'), '真实词典不在 git 跟踪里');
  const userspace = require('../../scripts/lib/userspace.js');
  assert.ok(userspace.SNAPSHOT_FILES.some(x => x[0] === path.join('data', 'demo_alias.js')), '登记 SNAPSHOT_FILES（切换登录用户时随个人快照归档 / 清除）');
  assert.match(read('scripts/refresh.js'), /require\('\.\/lib\/demo_alias'\)/, 'refresh 末尾生成（排在殿后的 ontology 组之后）');
});

test('CSS：数值模糊、名称替换后不再模糊；含内部 URL / 外部内容的弹层隐藏', () => {
  const css = read('assets/css/app.css');
  assert.match(css, /html\.demo \[data-dnum\]\{filter:blur\(max\(\d+(?:\.\d+)?px,\s*\.\d+em\)\)/, '数值片段玻璃模糊，半径随字号放大（大字 KPI 不可辨读）');
  assert.doesNotMatch(css, /html\.demo \[data-dname\]\{[^}]*blur/, '名称已替换为别名，不再模糊（糊了就照着讲不动）');
  assert.match(css, /html\.demo \[data-dname\]\{background:var\(--amber-soft\)/, '别名加极淡底色标出替换位置');
  assert.doesNotMatch(css, /html\.demo \.wrap\{filter/, '不再整块模糊主数据区');
  assert.doesNotMatch(css, /html\.demo #cust-drawer>\*\{filter/, '不再整块模糊抽屉');
  assert.doesNotMatch(css, /html\.demo #cmdk \.ck-list\{filter/, '不再整块模糊命令面板');
  assert.match(css, /html\.demo \.lv-dock\{display:none!important\}/, '实时角标直接隐藏（含内部 URL）');
  assert.match(css, /html\.demo \.cs-prev\{display:none!important\}/, '案例内嵌预览隐藏（跨域 iframe，文本管线进不去）');
  assert.match(css, /\.demo-badge\[hidden\]\{display:none\}/, '徽标 hidden 生效');
  assert.match(css, /prefers-reduced-motion:no-preference/, 'filter 过渡仅在允许动效时启用');
});

test('页面覆盖：除单文件独立页（showcase 展示页 / personal-agent 长文）外每个页面都有 .wrap 数据容器', () => {
  const standalone = ['showcase.html', 'personal-agent.html'];
  const pages = fs.readdirSync(path.join(ROOT, 'pages')).filter(f => f.endsWith('.html') && !standalone.includes(f));
  assert.ok(pages.length >= 15, '页面数');
  for (const p of pages) {
    assert.match(read('pages/' + p), /class="wrap/, p + ' 含 .wrap');
    assert.match(read('pages/' + p), /\.\.\/assets\/components\/core\.js/, p + ' 引入 core.js');
  }
});

test('驾驶舱注意力：卡片在 .wrap 内，客户名走演示词典替换', () => {
  const html = read('pages/index.html');
  const body = html.slice(html.indexOf('class="wrap'), html.indexOf('</main>'));
  assert.ok(body.indexOf('id="blkAttn"') >= 0, '注意力面板在 .wrap 内');
  assert.ok(body.indexOf('id="attnFeed"') >= 0, '注意力列表在 .wrap 内');
  const d = loadDemo(lsStub(), docStub(), {
    __DEMO_ALIAS__: { generatedAt: '2026-11-01T00:00:00.000Z', entities: [['澜图', '杭州澜图智能科技有限公司']], projects: [] }
  });
  assert.equal(d.aliasText('商机节点临期：杭州澜图智能科技有限公司 · 模型项目'), '商机节点临期：客户01 · 模型项目');
});

test('源头替换：星图 / 图谱这类会被截断或整块重绘的文本，写 DOM 前就换掉', () => {
  const og = read('assets/components/ontology-graph.js');
  assert.match(og, /const dn = \(s\) => \(S && S\.demoText \? S\.demoText\(s\) : s\);/, '统一图谱引擎标签走源头替换');
  assert.match(og, /'<span class="rn-lb">' \+ esc\(shown\)/, '图谱节点标签用替换后的名字');
  assert.match(og, /dn\(n\.fullName \|\| n\.label \|\| n\.name \|\| n\.id\)/, '图谱用规范全名做脱敏源（显示名被 shortName 截断过，全名才匹配词典）');
  const rv = read('assets/components/rel-view.js');
  assert.match(rv, /const dn = \(s\) => \(S && S\.demoText \? S\.demoText\(s\) : s\);/, '关系全景悬浮卡走源头替换');
  assert.match(rv, /esc\(dn\(n\.fullName \|\| n\.name\)\)/, '关系全景悬浮卡用替换后的全名');
  const wx = read('assets/pages/wechat.js');
  assert.match(wx, /esc\(dn\(o\.fullName \|\| o\.name\)\)/, '微信图谱悬浮卡名字走源头替换');
});
