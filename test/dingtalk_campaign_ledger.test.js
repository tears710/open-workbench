'use strict';
/*
 * 重点关注战役群台账（dingtalk · 战役群台账 Tab）：
 * 群名关键词归类、群类型/最近活跃取值、筛选与转义。
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const NOW = Date.parse('2026-11-12T08:00:00+08:00');
const DAY = 86400000;

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
function makeElement(id) {
  const el = {
    id, innerHTML: '', textContent: '', value: '', dataset: {},
    addEventListener() {},
    querySelectorAll() { return []; }
  };
  if (id === 'dtCampaignChips') {
    el._btns = new Map();
    el.querySelectorAll = function (selector) {
      if (selector !== '[data-camp]') return [];
      const out = [];
      const re = /data-camp="([^"]*)"/g;
      let m;
      while ((m = re.exec(this.innerHTML))) {
        const camp = m[1];
        const btn = this._btns.get(camp) || { dataset: { camp }, onclick: null };
        this._btns.set(camp, btn);
        out.push(btn);
      }
      return out;
    };
  }
  return el;
}

function snapshot() {
  return {
    status: 'ok',
    groupLedgerStatus: 'ok',
    scan: { sourceIntegrity: [{ source: 'groups', complete: true, ok: true, failures: [] }] },
    groups: [
      {
        id: 'cid-qw', name: '【客】示例客户甲&千问办公交流群', custKeys: ['中国示例客户甲'], customerStatus: 'matched',
        memberCount: 21, myRole: '普通成员', createdAtMs: NOW - 60 * DAY, createdKnown: true,
        active90: true, lastActiveAtMs: NOW - 2 * DAY
      },
      {
        id: 'cid-qoder', name: 'QoderWork 天使用户内测群', custKeys: [], customerStatus: 'pending',
        memberCount: 30650, myRole: '普通成员', createdAtMs: 0, createdKnown: false,
        active90: true, lastActiveAtMs: NOW - 1 * DAY
      },
      {
        id: 'cid-aw', name: '【内】示例信息AutoWonder技术交流', custKeys: ['示例信息'], customerStatus: 'matched',
        memberCount: 4, myRole: '群主', createdAtMs: NOW - 100 * DAY, createdKnown: true,
        active90: null, lastActiveAtMs: 0
      },
      {
        id: 'cid-other', name: '与三个战役无关的群', custKeys: [], customerStatus: 'pending',
        memberCount: 3, myRole: '普通成员', createdAtMs: NOW - 5 * DAY, createdKnown: true,
        active90: true, lastActiveAtMs: NOW
      },
      {
        id: 'cid-evil', name: '<img src=x onerror="globalThis.__xss=1"> Qoder 恶意群', custKeys: [], customerStatus: 'pending',
        memberCount: 2, myRole: '普通成员', createdAtMs: 0, createdKnown: false,
        active90: null, lastActiveAtMs: 0
      }
    ],
    conversations: [
      { id: 'cid-conv', name: '【客】示例客户辛&阿里云—千问办公', single: false, custKeys: [], memberCount: null, lastMsgAt: '', lastMsgAtMs: 0 },
      { id: 'cid-qw', name: '【客】示例客户甲&千问办公交流群', single: false, custKeys: ['中国示例客户甲'], memberCount: 21, lastMsgAt: '', lastMsgAtMs: 0 }
    ]
  };
}

function details() {
  return {
    groups: {
      'cid-qw': { id: 'cid-qw', kind: 'external', lastMsgAtMs: NOW - 2 * DAY, link: 'dingtalk://dingtalkclient/page/conversation?cid=123' },
      'cid-qoder': { id: 'cid-qoder', kind: 'external', lastMsgAtMs: NOW - 1 * DAY, link: null },
      'cid-aw': { id: 'cid-aw', kind: 'internal', lastMsgAtMs: NOW - 40 * DAY, link: null }
    }
  };
}

function renderEnv() {
  const elements = new Map();
  const document = {
    getElementById(id) {
      if (!elements.has(id)) elements.set(id, makeElement(id));
      return elements.get(id);
    }
  };
  ['dt-campaign-activity', 'dt-campaign-kind', 'dt-campaign-role'].forEach(id => {
    document.getElementById(id).value = 'all';
  });
  const window = {
    __SA_TEST__: true,
    __DINGTALK__: snapshot(),
    __DT_GROUPS__: details(),
    SA: {
      esc: escapeHtml,
      boot(cb) { window.__boot = cb; },
      relAgeMs() { return { cls: 'ok', text: '2天前' }; },
      openCust() {},
      CUST_META: {},
      atom: {
        custChip(key, o) {
          o = o || {};
          return '<button class="cchip' + (o.cls ? ' ' + o.cls : '') + '" data-cust="' + escapeHtml(key) + '">' + escapeHtml(o.label || key) + '</button>';
        }
      }
    }
  };
  vm.runInNewContext(
    fs.readFileSync(path.join(root, 'assets', 'pages', 'dingtalk.js'), 'utf8'),
    { window, document, Date: class extends Date { static now() { return NOW; } } }
  );
  return { window, elements, test: window.__DINGTALK_PAGE_TEST__ };
}

test('战役归类与群类型/最近活跃取值', () => {
  const env = renderEnv();
  const t = env.test;
  const camps = name => t.campaignsOf(name).map(c => c.name).join(',');
  assert.equal(camps('QoderWork 天使用户内测群'), 'Qoder');
  assert.equal(camps('示例现代灵码专属版迁移qodercnVPC沟通群'), 'Qoder');
  assert.equal(camps('【客】AW-示例客户辛软件&阿里云-AutoWonder'), 'AutoWonder');
  assert.equal(camps('千问办公集团内GTM答疑1群'), '千问办公');
  assert.equal(camps('千问APP-内测用户群'), '');
  assert.equal(camps('OpenClaw实操分享'), '');

  assert.equal(t.campaignKind({ name: '任意群' }, { kind: 'internal' }).key, 'internal');
  assert.equal(t.campaignKind({ name: '【客】某客户群' }, null).key, 'external');
  assert.equal(t.campaignKind({ name: '【内】某内部群' }, null).key, 'internal');
  assert.equal(t.campaignKind({ name: 'Qoder IDE 阿里巴巴内测群' }, null).key, 'unknown');

  const newer = t.campaignLastActive({ lastActiveAtMs: NOW - 3 * DAY }, { lastMsgAtMs: NOW - DAY });
  assert.equal(newer.at, NOW - DAY);
  assert.equal(newer.src, 'detail');
  const scanned = t.campaignLastActive({ lastActiveAtMs: NOW - DAY }, { lastMsgAtMs: NOW - 3 * DAY });
  assert.equal(scanned.at, NOW - DAY);
  assert.equal(scanned.src, 'scan');
  assert.equal(t.campaignLastActive({ lastActiveAtMs: 0 }, null), null);
});

test('战役群台账渲染：三战役分组、目录外补入、活跃口径与转义', () => {
  const env = renderEnv();
  env.test.renderCampaignLedger();
  const body = env.elements.get('dt-campaign-body').innerHTML;
  const chipHtml = env.elements.get('dtCampaignChips').innerHTML;
  const kpis = env.elements.get('dtCampaignKpis').innerHTML;

  assert.match(kpis, />5<\/b>战役群/);
  assert.match(kpis, />2<\/b>近30天活跃/);
  assert.match(kpis, />2<\/b>已关联客户/);
  assert.match(env.elements.get('dtCampaignHint').textContent, /共 5 个群 · 近30天活跃 2/);

  assert.match(chipHtml, /data-camp="all">全部<span class="c">5<\/span>/);
  assert.match(chipHtml, /data-camp="千问办公">千问办公<span class="c">2<\/span>/);
  assert.match(chipHtml, /data-camp="Qoder">Qoder<span class="c">2<\/span>/);
  assert.match(chipHtml, /data-camp="AutoWonder">AutoWonder<span class="c">1<\/span>/);

  assert.equal((body.match(/<tr>/g) || []).length, 5, '三个战役共 5 个群（含目录外补入），无关群不出现');
  assert.match(body, /示例客户辛&amp;阿里云—千问办公/);
  assert.match(body, /目录外/);
  assert.match(body, /href="dingtalk:\/\/dingtalkclient\/page\/conversation\?cid=123" title="在钉钉客户端打开该群"/);
  assert.match(body, /群明细最后消息/, '群明细最后消息时间优先展示');
  assert.match(body, /中国示例客户甲/, '客户 chip 渲染');
  assert.equal(body.includes('<img src=x'), false, '群名未转义');
  assert.equal(body.includes('onerror="globalThis'), false, '群名属性未转义');
  assert.ok(body.indexOf('千问办公') < body.indexOf('Qoder 恶意群'), '按战役顺序排序');
});

test('战役群台账筛选：战役 chip / 类型 / 活跃度 / 角色 / 关键词', () => {
  const env = renderEnv();
  const body = () => env.elements.get('dt-campaign-body').innerHTML;
  env.test.renderCampaignLedger();

  env.elements.get('dtCampaignChips')._btns.get('Qoder').onclick();
  assert.equal((body().match(/<tr>/g) || []).length, 2, 'Qoder chip 只留 Qoder 群');
  assert.equal(body().includes('千问办公'), false);

  env.elements.get('dtCampaignChips')._btns.get('all').onclick();
  env.elements.get('dt-campaign-kind').value = 'internal';
  env.test.renderCampaignLedger();
  assert.match(body(), /示例信息AutoWonder技术交流/);
  assert.equal(body().includes('示例客户甲&amp;千问办公'), false);

  env.elements.get('dt-campaign-kind').value = 'all';
  env.elements.get('dt-campaign-activity').value = 'dormant';
  env.test.renderCampaignLedger();
  assert.match(body(), /示例信息AutoWonder技术交流/, '群明细最后消息早于 30 天的群算无消息');
  assert.equal(body().includes('示例客户甲&amp;千问办公'), false);

  env.elements.get('dt-campaign-activity').value = 'all';
  env.elements.get('dt-campaign-role').value = '群主';
  env.test.renderCampaignLedger();
  assert.match(body(), /示例信息AutoWonder技术交流/);
  assert.equal((body().match(/<tr>/g) || []).length, 1);

  env.elements.get('dt-campaign-role').value = 'all';
  env.elements.get('dt-campaign-q').value = '示例客户甲';
  env.test.renderCampaignLedger();
  assert.equal((body().match(/<tr>/g) || []).length, 1);
  assert.match(body(), /示例客户甲&amp;千问办公/);
});
