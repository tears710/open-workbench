'use strict';
/* 客户运营 · 云资源用量（七大件）接线校验：
 * ① 数据源登记（组 / 能力位 / 新鲜度 / 通道行）② refresh 编排与快照产物 ③ 用户空间同步清单
 * ④ 页面引脚本 ⑤ 生命周期页 usage 子 Tab 源码契约 ⑥ 抓取器红线（只读、不落/不打印 cookie 值）
 * ⑦ 示例快照形状；本机有真快照时再做一次算术核对（无则跳过，不臆造）。 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
const read = fp => fs.readFileSync(path.join(ROOT, fp), 'utf8');
const P = require('./_pages');
const MODEL = require('../assets/models/datasource-model');

test('数据源登记：custusage 组 / custUsage 能力位 / 每日自动 / FBI 616045 通道行', () => {
  assert.ok(MODEL.groupIds().includes('custusage'), '组 custusage 已登记');
  assert.equal(MODEL.groupOf('custusage').id, 'custusage', '组已登记');
  assert.equal(MODEL.capOf('custUsage').grp, 'custusage', '能力位归 custusage 组');

  const cap = MODEL.caps.find(c => c.id === 'custUsage');
  assert.ok(cap, 'custUsage 能力位存在');
  assert.deepEqual(cap.requires, ['bin:python3', 'session:oa'], '依赖 python3 + OA 登录态');

  const ttl = MODEL.FRESH_TTL.custusage;
  assert.ok(ttl && ttl.auto === true, 'custusage 参与自动刷新');
  assert.equal(ttl.cap, 'custUsage', '新鲜度挂到能力位');
  assert.equal(ttl.ttlMs, 24 * MODEL.FRESH_HOUR, '上游 T+2，按 24h 抓一次');

  const src = MODEL.sources.filter(s => s.cap === 'custUsage');
  assert.equal(src.length, 1, '恰好一条通道行');
  const s = src[0];
  assert.equal(s.via, 'tools/fetch/cust_usage_fetch.py');
  assert.deepEqual(s.globals, ['__CUST_USAGE__']);
  assert.deepEqual(s.pages, ['lifecycle']);
  assert.match(s.cmd, /--only custusage/);
  assert.match(s.api, /616045/, '接口写明 FBI 看板 id');
  assert.match(s.note, /未覆盖|臆造/, '注明安全/大数据未覆盖口径');
});

test('refresh 编排：抓取器 → 快照写入、排在 cust 之后、纳入快照清单', () => {
  const js = read('scripts/refresh.js');
  assert.match(js, /cust_usage_fetch\.py/, '调用抓取器');
  assert.match(js, /function writeCustUsageSnapshot\(\)/, '快照写入函数');
  assert.match(js, /window\.__CUST_USAGE__ = /, '落 data/cust_usage.js 全局');
  assert.match(js, /custusage: refreshCustUsage/, 'RUNNERS 注册');
  assert.match(js, /plan\.filter\(g => g === 'custusage'\)/, '依赖 cust 顺序：单独排在 cust 之后');
  assert.match(js, /partial = !!stat\.expected && stat\.rows < stat\.expected/, '未取全降级而非报成功');
  assert.match(js, /'cust_usage\.js', 'cust_usage\.json'/, '纳入刷新快照清单');
});

test('用户空间：个人快照与 inbox/缓存随人切换', () => {
  const U = require('../scripts/lib/userspace');
  const files = U.SNAPSHOT_FILES.flat().map(String);
  assert.ok(files.some(x => x.endsWith(path.join('data', 'cust_usage.js'))), '快照文件归档');
  assert.ok(files.some(x => x.endsWith(path.join('data', 'cust_usage.js.example'))), '示例文件归档');
  assert.ok(U.EXTRA_FILES.includes('tools/inbox/cust_usage.json'), 'inbox 产物随人');
  assert.ok(U.EXTRA_FILES.includes('tools/inbox/cust_usage_cache.json'), '同数据日缓存随人');
});

test('页面引脚本：lifecycle.html 在 cust_profiles 之后加载 cust_usage.js', () => {
  const html = P.readPage('lifecycle');
  assert.match(html, /data\/cust_profiles\.js[^]*data\/cust_usage\.js/, '顺序：客户池先于云资源用量');
  assert.match(html, /cust_usage\.js" onerror="window\.__CUST_USAGE_ERR__=1"/, '缺快照可观测');
});

test('lifecycle 页面契约：usage 子 Tab 受能力位与数据双重门控，深链与搜索接通', () => {
  const js = P.readPageJs('lifecycle');
  assert.match(js, /function usageOn\(\) \{ return S\.capState\('custUsage'\) !== 'disabled' && !!usageData\(\); \}/, '能力位 + 数据双重门控');
  assert.match(js, /if \(usageOn\(\)\) blocks\.push\(\{\s*id: 'usage'/, '云资源用量作为独立子 Tab 挂入 D 阶段');
  assert.match(js, /\['board', 'card', 'ledger', 'usage', 'resledger', 'maas'\]/, '#grow:usage / #grow:resledger 深链白名单');
  assert.match(js, /id="cu-q"/, '矩阵搜索框');
  assert.match(js, /usageTableRows\(usageQuery\)/, '输入即过滤（不整块重渲染）');
  assert.match(js, /S\.fmtPct\(r\.ecs_vcpu_d\)/, '日环比按比例值格式化');
  assert.match(js, /uHasRes/, '「有资源客户」按真实分量判定，不按资源类型数');
  assert.match(js, /明细表没有按客户的用量列/, '安全列如实标未覆盖');
  assert.match(js, /接口返回该列全为空值/, '大数据列如实标未覆盖');
  assert.match(js, /未采集 ' \+ gap \+ ' 户/, '覆盖不足如实标注');
  /* 资源台账：周 / 月 / 季度环比 + 逐户趋势；只读取快照里的 wow / mom / qoq / trend，不在页面重算 */
  assert.match(js, /id: 'resledger'/, '资源台账作为独立子 Tab 挂入 D 阶段');
  assert.match(js, /function resLedgerPanel\(\)/, '台账面板');
  assert.match(js, /id="rl-q"/, '台账搜索');
  assert.match(js, /id="rl-down"/, '只看提醒下降');
  assert.match(js, /r\.wowAlert/, '提醒口径由抓取器写入，页面只读');
  assert.match(js, /wowBaseDate/, '展示对比数据日');
  assert.match(js, /周环比待累积/, '缺历史基数如实提示，不推算');
  assert.match(js, /左右滑动查看全部列/, '窄屏横向滚动提示');
  assert.match(js, /\[data-cu-period\],\[data-rl-period\]/, '矩阵 / 台账三期切换事件');
  assert.match(js, /data-' \+ pid \+ '-period/, '矩阵 / 台账周期按钮按作用域生成');
  assert.match(js, /RES_PERIODS/, '周 / 月 / 季度口径单一出处');
  assert.match(js, /function periodCell\(/, '按选定周期取环比');
  assert.match(js, /function trendSpark\(/, '逐户趋势折线');
  assert.match(js, /cu-trendcell/, '趋势列');
  assert.match(js, /momBaseDate/, '月环比基线展示');
  assert.match(js, /qoqBaseDate/, '季度环比基线展示');
  assert.match(js, /近期趋势/, '行内趋势图列名');
  assert.match(js, /function trendHeadTip\(\)/, '趋势列表头短标题 + 完整口径提示');
  assert.match(js, /class="ctbl cu-table"/, '两张表用紧凑列宽，保证趋势列在桌面首屏可见');
  assert.match(js, /function periodCell\(r, k, pid\)/, '按指定周期取数，判定不拿周环比顶替月 / 季');
  assert.match(js, /periodMicroDown\(r\)/, '台账判定跟随选定周期');
  assert.doesNotMatch(js, /wowMicroDown\(r\)/, '不再用周环比判定月 / 季台账');
  /* 这一段只消费快照字段：不得出现把估算值乘系数充数的写法 */
  const seg = js.slice(js.indexOf('云资源用量（七大件）'), js.indexOf('function renderGrow'));
  assert.ok(seg.length > 3000, '定位到云资源用量实现段');
  assert.doesNotMatch(seg, /Math\.(round|random)\([^)]*\)\s*\*\s*\d+/, '不拿推算数字充数');
});

test('抓取器红线：只读接口、按 GC 分区、缓存合并、不打印 cookie 值', () => {
  const py = read('tools/fetch/cust_usage_fetch.py');
  assert.match(py, /GC_VALUES = \["GC5", "GC6", "GC1", "GC3", "GC0", "GC2", "GC7", "GC4"\]/, 'GC 分区顺序');
  assert.match(py, /CACHE_FP = os\.path\.join\(OUT, "cust_usage_cache\.json"\)/, '同数据日缓存');
  assert.match(py, /class Throttled/, '限流按异常处理并退避');
  assert.match(py, /self\.left -= 1/, '额度只在成功请求后扣减');
  assert.match(py, /assert abs\(part - tot\[k\]\) < 1e-6/, '汇总做算术校验');
  const leaks = py.split('\n').filter(l => /print\(/.test(l) && /header\[["']Cookie["']\]/.test(l)
    && !/len\(header\[["']Cookie["']\]\)/.test(l));
  assert.deepEqual(leaks, [], '绝不打印 cookie 值（只允许 len() 计数）');
  assert.doesNotMatch(py, /open\([^\n]*cookie[^\n]*,\s*["']w/, '绝不落盘 cookie 值');
  assert.match(py, /len\(header\["Cookie"\]\)/, '只打印长度');
  assert.match(py, /"cookieSource": source/, '只记来源名');
});

test('抓取器周环比：按数据日累积 history、7 天基线、缺基数不推算、可离线重算', () => {
  const py = read('tools/fetch/cust_usage_fetch.py');
  assert.match(py, /HISTORY_KEEP = 130/, '本地按数据日保留 history（季度环比需 ≥90 天）');
  assert.match(py, /def cache_put\(/, '同数据日合并进 history');
  assert.match(py, /def pick_wow_base\(/, '选择 7 天前对比日');
  assert.match(py, /WOW_TOLERANCE = 1/, '允许 ±1 天');
  assert.match(py, /prev == 0 and cur == 0/, '0 vs 0 视为持平');
  assert.match(py, /基数为 0 且本期有量：不推算增幅/, '基数为 0 不推算');
  assert.match(py, /WOW_ALERT = \{/, '提醒阈值有单一出处');
  assert.match(py, /def wow_alert_hits\(/, '逐户判定提醒件数');
  assert.match(py, /--snapshot-only/, '支持不发请求按本地 history 重算');
  assert.match(py, /"fromCache": mode in \("cache", "snapshot"\)/, '缓存重算如实标记');
  assert.match(py, /按本地缓存最新数据日重算/, '限流时缓存兜底');
});

test('抓取器三期环比与趋势：周 / 月 / 季度基线、批量回补、逐户序列', () => {
  const py = read('tools/fetch/cust_usage_fetch.py');
  assert.match(py, /PERIODS = \[\s*\("wow", WOW_DAYS, WOW_TOLERANCE\),\s*\("mom", 30, 4\),\s*\("qoq", 90, 10\),\s*\]/, '周 / 月 / 季三档基线');
  assert.match(py, /def pick_period_base\(/, '通用周期基线选择');
  assert.match(py, /def periods_of\(/, '逐户计算三期环比');
  assert.match(py, /def trend_of\(/, '逐户输出时间序列');
  assert.match(py, /TREND_DAYS = 120/, '趋势序列最长天数');
  assert.match(py, /--backfill/, '支持按最新数据日往前批量回补');
  assert.match(py, /"momBaseDate"|"qoqBaseDate"/, '快照记录月 / 季基线日期');
  assert.match(py, /"alerts": alerts|r\["alerts"\] = alerts/, '逐期提醒件数写入行');
  assert.match(py, /def _slim_row\(/, '旧数据日裁剪，控制缓存体积');
});

test('周环比本机快照（存在时）：p / d 与两期原始值一致，wowAlert 与阈值一致', () => {
  const fp = path.join(ROOT, 'data', 'cust_usage.js');
  const cfp = path.join(ROOT, 'tools', 'inbox', 'cust_usage_cache.json');
  if (!fs.existsSync(fp) || !fs.existsSync(cfp)) return;
  const ctx = { window: {} };
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(fp, 'utf8'), ctx);
  const d = ctx.window.__CUST_USAGE__;
  if (!d.wowBaseDate) return; /* 本地还没回补历史 */
  const cache = JSON.parse(fs.readFileSync(cfp, 'utf8'));
  const base = ((cache.history || {})[d.wowBaseDate] || {}).rows || {};
  const cur = k => k === 'ecs' ? ['ecs_vcpu'] : k === 'oss' ? ['oss_tb'] : k === 'db' ? ['db_cpu']
    : k === 'cloud' ? ['ack_cpu', 'eci_cpu'] : ['net_cu'];
  let checked = 0;
  for (const r of d.rows) {
    if (!r.wow || !base[String(r.cid)]) continue;
    for (const k of Object.keys(r.wow)) {
      const keys = cur(k);
      const val = rec => keys.reduce((a, x) => a + (typeof rec[x] === 'number' ? rec[x] : 0), 0);
      const now = val(r), prev = val(base[String(r.cid)]);
      const p = prev > 0 ? (now - prev) / prev : 0;
      assert.ok(Math.abs(r.wow[k].p - p) < 1e-6, '周环比 p 与原始值一致：' + r.name + ' / ' + k);
      assert.ok(Math.abs(r.wow[k].d - (now - prev)) < 1e-3, '周环比绝对增减与原始值一致：' + r.name + ' / ' + k);
      checked++;
    }
    const rule = { ecs: [0.01, 1], oss: [0.01, 0.1], db: [0.01, 1], cloud: [0.01, 1], net: [0.10, 10] };
    const hits = Object.keys(r.wow).filter(k => r.wow[k].p <= -rule[k][0] && r.wow[k].d <= -rule[k][1]);
    assert.deepEqual([...(r.wowAlert || [])].sort(), hits.sort(), '提醒件数按同一阈值：' + r.name);
  }
  assert.ok(checked > 0, '至少校验一户的周环比');
});

test('三期环比与趋势（存在时）：mom / qoq 与对应基线原始值一致，trend 末点等于当前值', () => {
  const fp = path.join(ROOT, 'data', 'cust_usage.js');
  const cfp = path.join(ROOT, 'tools', 'inbox', 'cust_usage_cache.json');
  if (!fs.existsSync(fp) || !fs.existsSync(cfp)) return;
  const ctx = { window: {} };
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(fp, 'utf8'), ctx);
  const d = ctx.window.__CUST_USAGE__;
  const cache = JSON.parse(fs.readFileSync(cfp, 'utf8'));
  const keysOf = k => k === 'ecs' ? ['ecs_vcpu'] : k === 'oss' ? ['oss_tb'] : k === 'db' ? ['db_cpu']
    : k === 'cloud' ? ['ack_cpu', 'eci_cpu'] : ['net_cu'];
  const val = (rec, keys) => keys.reduce((a, x) => a + (typeof rec[x] === 'number' ? rec[x] : 0), 0);
  let checkedPeriods = 0, checkedTrend = 0;
  for (const r of d.rows) {
    for (const pid of ['mom', 'qoq']) {
      const baseDate = pid === 'mom' ? d.momBaseDate : d.qoqBaseDate;
      if (!baseDate || !r[pid]) continue;
      const base = ((cache.history || {})[baseDate] || {}).rows || {};
      if (!base[String(r.cid)]) continue;
      for (const k of Object.keys(r[pid])) {
        const now = val(r, keysOf(k)), prev = val(base[String(r.cid)], keysOf(k));
        const p = prev > 0 ? (now - prev) / prev : 0;
        assert.ok(Math.abs(r[pid][k].p - p) < 1e-6, pid + ' p 与原始值一致：' + r.name + ' / ' + k);
        assert.ok(Math.abs(r[pid][k].d - (now - prev)) < 1e-3, pid + ' d 与原始值一致：' + r.name + ' / ' + k);
        checkedPeriods++;
      }
    }
    if (!r.trend || !Array.isArray(r.trend.d)) continue;
    const t = r.trend;
    assert.equal(t.d[t.d.length - 1], d.dataDate, '趋势末点是最新数据日：' + r.name);
    for (const k of ['ecs', 'oss', 'db', 'cloud', 'net']) {
      if (!Array.isArray(t[k])) continue;
      const last = t[k][t[k].length - 1];
      assert.ok(Math.abs(last - val(r, keysOf(k))) < 1e-3, '趋势末值等于当前值：' + r.name + ' / ' + k);
      checkedTrend++;
    }
  }
  if (d.momBaseDate || d.qoqBaseDate) assert.ok(checkedPeriods > 0, '至少校验一户月 / 季环比');
  if (d.trendDays) assert.ok(checkedTrend > 0, '至少校验一户趋势序列');
});

test('示例快照：可被页面脚本加载且为空（不携带真实客户数据）', () => {
  const src = read('data/cust_usage.js.example');
  const ctx = { window: {} };
  vm.createContext(ctx);
  vm.runInContext(src, ctx);
  const d = ctx.window.__CUST_USAGE__;
  assert.ok(d && typeof d === 'object', '导出 __CUST_USAGE__');
  assert.equal(d.rows.length, 0, '示例不含客户行');
  assert.equal(d.partial, true, '示例标 partial');
  assert.match(d.source.url, /616045/);
});

test('本机快照（存在时）：覆盖不超声明行数，合计等于逐户加总', () => {
  const fp = path.join(ROOT, 'data', 'cust_usage.js');
  if (!fs.existsSync(fp)) return; /* 个人快照不入库：无则跳过 */
  const ctx = { window: {} };
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(fp, 'utf8'), ctx);
  const d = ctx.window.__CUST_USAGE__;
  if (!d.rows.length && !d.expected) return; /* 桥启动会铺空模板：无声明行数视同无快照 */
  assert.ok(Array.isArray(d.rows) && d.rows.length > 0, '有数据行');
  assert.ok(d.rows.length <= (+d.expected || d.rows.length), '覆盖不超过声明行数');
  assert.equal(new Set(d.rows.map(r => String(r.cid))).size, d.rows.length, 'cid 唯一');
  for (const k of ['ecs_vcpu', 'oss_tb', 'db_cpu', 'ack_cpu']) {
    const part = d.rows.reduce((a, r) => a + (typeof r[k] === 'number' ? r[k] : 0), 0);
    assert.ok(Math.abs(part - (+d.totals[k] || 0)) < 1e-6, '合计与逐户加总一致：' + k);
  }
});
