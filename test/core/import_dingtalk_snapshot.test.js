'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const root = path.join(__dirname, '..', '..');
const importPath = path.join(root, 'tools', 'fetch', 'import_dingtalk_snapshot.js');
const packageJson = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const subject = require(importPath);

const NOW_MS = Date.parse('2026-10-10T12:00:00.000Z');

function completeGroups(groups) {
  return {
    complete: true,
    failedCount: 0,
    failures: [],
    groups,
    hasMore: false,
    partial: false,
    stopReason: 'source_complete',
    truncated: false
  };
}

function completeActivity(items) {
  return {
    complete: true,
    failedCount: 0,
    failures: [],
    conversations: items,
    hasMore: false,
    partial: false,
    stopReason: 'complete'
  };
}

function partialActivity(items) {
  return {
    ok: false,
    outcome: 'partial_failure',
    data: {
      succeeded: [{ conversations: items, pagesFetched: 48 }],
      failed: [{
        id: 'page-49',
        error: {
          code: 'timeout',
          message: 'page failed',
          details: { failedCursor: 'cursor-secret' },
          authorization: 'must-not-leak',
          clientSecret: 'must-not-leak',
          stdout: 'must-not-leak'
        }
      }]
    },
    meta: {
      pagination: {
        endpoint_exhausted: false,
        next_token: 'must-not-leak'
      }
    }
  };
}

test('buildSnapshot keeps the authoritative catalog and merges optional details by real id', () => {
  const snapshot = subject.buildSnapshot({
    groupsPayload: completeGroups([
      { conversationId: 'cid-1', name: 'ACME 项目群', memberCount: 3 },
      { conversationId: 'cid-2', name: '内部群', createTime: 1700000000 }
    ]),
    detailsPayload: {
      complete: false,
      failures: [],
      chats: [
        {
          openConversationId: 'cid-1',
          name: 'ACME 客户项目群',
          createAt: '2024-02-03T04:05:06+08:00',
          memberCount: 9,
          groupType: 'INTERNAL_GROUP',
          myRole: 'OWNER'
        },
        { openConversationId: 'cid-not-in-catalog', name: '不得新增的群', createAt: 1700000000 }
      ]
    },
    activityPayload: partialActivity([
      { conversationId: 'cid-1', latestMessageTime: '2026-10-09T12:00:00Z' }
    ]),
    customers: [{ short: 'ACME', full: 'Acme, Inc.' }],
    nowMs: NOW_MS
  });

  assert.equal(snapshot.groups.length, 2);
  assert.deepEqual(snapshot.groups[0], {
    id: 'cid-1',
    name: 'ACME 客户项目群',
    custKeys: ['ACME'],
    customerStatus: 'matched',
    memberCount: 9,
    myRole: 'OWNER',
    groupType: 'INTERNAL_GROUP',
    createdAt: '2024-02-02T20:05:06.000Z',
    createdAtMs: 1706904306000,
    createdKnown: true,
    active90: true,
    activityKnown: true,
    lastActiveAt: '2026-10-09T12:00:00.000Z',
    lastActiveAtMs: 1791547200000
  });
  assert.equal(snapshot.groups[1].createdKnown, true);
  assert.equal(snapshot.groups[1].active90, null);
  assert.equal(snapshot.groups[1].activityKnown, false);
  assert.equal(snapshot.groupLedgerStatus, 'degraded');
  assert.deepEqual(snapshot.groupLedgerFailures.find(failure => failure.source === 'groupCreationDetails'), {
    source: 'groupCreationDetails',
    complete: false,
    stopReason: 'partial_details'
  });
  assert.equal(snapshot.groupLedgerFailures.some(failure => Object.hasOwn(failure, 'groupId')), false);
});

test('complete activity marks unmatched catalog groups known inactive', () => {
  const snapshot = subject.buildSnapshot({
    groupsPayload: completeGroups([
      { conversationId: 'cid-active', name: '活跃群' },
      { conversationId: 'cid-inactive', name: '不活跃群' }
    ]),
    detailsPayload: { complete: true, failures: [], chats: [] },
    activityPayload: completeActivity([
      { openConversationId: 'cid-active', latestMessageTime: '2026-10-10T11:00:00Z' }
    ]),
    customers: [],
    nowMs: NOW_MS
  });

  assert.equal(snapshot.groups[0].active90, true);
  assert.equal(snapshot.groups[0].activityKnown, true);
  assert.equal(snapshot.groups[1].active90, false);
  assert.equal(snapshot.groups[1].activityKnown, true);
  assert.equal(snapshot.stats.activityUnknownGroups, 0);
  assert.equal(snapshot.groupLedgerStatus, 'ok');
  assert.deepEqual(snapshot.groupLedgerFailures, []);
});

test('partial group catalogs remain usable but hard failure or zero valid groups aborts', () => {
  const partial = subject.buildSnapshot({
    groupsPayload: {
      complete: false,
      failedCount: 1,
      failures: [{ code: 'page_failed', password: 'must-not-leak' }],
      groups: [{ conversationId: 'cid-retained', name: '保留群' }]
    },
    activityPayload: completeActivity([]),
    customers: [],
    nowMs: NOW_MS
  });

  assert.equal(partial.groups.length, 1);
  assert.equal(partial.groupLedgerStatus, 'degraded');
  assert.throws(() => subject.buildSnapshot({
    groupsPayload: {
      ok: false,
      outcome: 'error',
      complete: false,
      failures: [{ code: 'hard_failure' }],
      groups: [{ conversationId: 'cid-stale', name: '不可导入的残留群' }]
    },
    activityPayload: completeActivity([]),
    customers: [],
    nowMs: NOW_MS
  }), /硬失败/);
  assert.throws(() => subject.buildSnapshot({
    groupsPayload: { complete: false, failures: [{ code: 'failed' }], groups: [] },
    activityPayload: completeActivity([]),
    customers: [],
    nowMs: NOW_MS
  }), /没有有效群|零有效群/);
  assert.throws(() => subject.buildSnapshot({
    groupsPayload: completeGroups([{ name: '没有真实 ID' }]),
    activityPayload: completeActivity([]),
    customers: [],
    nowMs: NOW_MS
  }), /没有有效群|零有效群/);
});

test('snapshot contract stays page-compatible without pretending conversation analysis succeeded', () => {
  const snapshot = subject.buildSnapshot({
    groupsPayload: completeGroups([
      { conversationId: 'cid-1', name: 'ACME 项目群', createTime: 1700000000 },
      { conversationId: 'cid-2', name: '内部群' }
    ]),
    activityPayload: partialActivity([
      { conversationId: 'cid-1', latestMessageTime: '2026-10-09T12:00:00Z' }
    ]),
    customers: [{ short: 'ACME', full: 'Acme, Inc.' }],
    nowMs: NOW_MS
  });

  assert.equal(snapshot.status, 'degraded');
  assert.equal(snapshot.degraded, true);
  assert.equal(snapshot.conversationAnalysisStatus, 'not_collected');
  assert.deepEqual(snapshot.conversations, []);
  assert.deepEqual(snapshot.todos, []);
  assert.deepEqual(snapshot.contextMsgs, []);
  assert.equal(snapshot.window.groupActivityDays, 30);
  assert.equal(snapshot.scan.totalGroups, 2);
  assert.deepEqual(snapshot.stats, {
    totalGroups: 2,
    customerMatchedGroups: 1,
    pendingCustomerGroups: 1,
    activeGroups90: 1,
    activityUnknownGroups: 1,
    knownCreatedGroups: 1,
    groupActivityDays: 30,
    total: 0,
    groups: 0,
    singles: 0,
    customerConvs: 0,
    kaConvs: 0,
    bteConvs: 0,
    recentActive: 0,
    todos: 0
  });
  assert.match(snapshot.generatedBy, /import_dingtalk_snapshot\.js/);

  const serialized = JSON.stringify(snapshot);
  for (const secret of ['must-not-leak', 'cursor-secret', 'next_token', 'nextToken', 'authorization', 'clientSecret', 'stdout']) {
    assert.equal(serialized.includes(secret), false, `${secret} must not enter the snapshot`);
  }
});

test('CLI writes both snapshots atomically to an injected output directory and prints refresh-compatible stats', () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-dingtalk-import-'));
  const inputDir = path.join(tempDir, 'input');
  const outputDir = path.join(tempDir, 'output');
  fs.mkdirSync(inputDir);
  const groupsFile = path.join(inputDir, 'groups.json');
  const activityFile = path.join(inputDir, 'activity.json');
  fs.writeFileSync(groupsFile, JSON.stringify(completeGroups([
    { conversationId: 'cid-1', name: 'ACME 项目群', createAt: '2024-01-01T00:00:00Z' },
    { conversationId: 'cid-2', name: '内部群' }
  ])));
  fs.writeFileSync(activityFile, JSON.stringify(partialActivity([
    { conversationId: 'cid-1', latestMessageTime: '2026-10-09T12:00:00Z' }
  ])));

  const result = spawnSync(process.execPath, [
    importPath,
    '--groups-file', groupsFile,
    '--activity-file', activityFile,
    '--output-dir', outputDir,
    '--now', new Date(NOW_MS).toISOString()
  ], { cwd: root, encoding: 'utf8' });

  assert.equal(result.status, 0, result.stderr || result.stdout);
  const jsonPath = path.join(outputDir, 'dingtalk.json');
  const jsPath = path.join(outputDir, 'dingtalk.js');
  assert.equal(fs.existsSync(jsonPath), true);
  assert.equal(fs.existsSync(jsPath), true);
  assert.equal(fs.existsSync(jsonPath + '.tmp'), false);
  assert.equal(fs.existsSync(jsPath + '.tmp'), false);
  const snapshot = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
  assert.equal(snapshot.groups.length, 2);
  assert.match(fs.readFileSync(jsPath, 'utf8'), /^window\.__DINGTALK__ = /m);

  const stat = JSON.parse(result.stdout.trim().split('\n').at(-1));
  assert.equal(stat.ok, true);
  assert.equal(stat.status, 'degraded');
  assert.equal(stat.totalGroups, 2);
  assert.equal(Number.isInteger(stat.customerMatchedGroups), true);
  assert.equal(Number.isInteger(stat.pendingCustomerGroups), true);
  assert.equal(stat.customerMatchedGroups + stat.pendingCustomerGroups, 2);
  assert.equal(stat.activeGroups90, 1);
  assert.equal(stat.activityUnknownGroups, 1);
  assert.equal(stat.knownCreatedGroups, 1);
  assert.equal(stat.groupActivityDays, 30);
});

test('CLI aborts before replacing an existing snapshot when the group catalog is unusable', () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-dingtalk-import-fail-'));
  const outputDir = path.join(tempDir, 'output');
  fs.mkdirSync(outputDir);
  const groupsFile = path.join(tempDir, 'groups.json');
  const activityFile = path.join(tempDir, 'activity.json');
  fs.writeFileSync(groupsFile, JSON.stringify({ complete: false, failures: [{ code: 'failed' }], groups: [] }));
  fs.writeFileSync(activityFile, JSON.stringify(completeActivity([])));
  fs.writeFileSync(path.join(outputDir, 'dingtalk.json'), 'old snapshot');
  fs.writeFileSync(path.join(outputDir, 'dingtalk.js'), 'old js snapshot');

  const result = spawnSync(process.execPath, [
    importPath,
    '--groups-file', groupsFile,
    '--activity-file', activityFile,
    '--output-dir', outputDir
  ], { cwd: root, encoding: 'utf8' });

  assert.notEqual(result.status, 0);
  assert.equal(fs.readFileSync(path.join(outputDir, 'dingtalk.json'), 'utf8'), 'old snapshot');
  assert.equal(fs.readFileSync(path.join(outputDir, 'dingtalk.js'), 'utf8'), 'old js snapshot');
});

test('package exposes the importer without hard-coded temporary paths', () => {
  assert.equal(packageJson.scripts['refresh:dingtalk:import'], 'node tools/fetch/import_dingtalk_snapshot.js');
  assert.equal(JSON.stringify(packageJson.scripts).includes('/tmp/'), false);
  assert.equal(JSON.stringify(packageJson.scripts).includes('/Users/'), false);
});
