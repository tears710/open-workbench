'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const fetchPath = path.join(__dirname, '..', '..', 'tools', 'fetch', 'fetch_dingtalk.js');
const fixturePath = path.join(__dirname, '..', 'dws_partial_failure.fixture.json');
const source = fs.readFileSync(fetchPath, 'utf8');
const partialFailureFixture = JSON.parse(fs.readFileSync(fixturePath, 'utf8'));
const subject = require(fetchPath);
const loadSubject = () => subject;

function callDwsWith(execResult) {
  return subject.dws(['chat', 'list-top-conversations', '--format', 'json'], 1000, {
    findDwsBin: () => '/fake/dws',
    execFile(bin, args, options, callback) {
      callback(execResult.err || null, execResult.stdout || '', execResult.stderr || '');
    }
  });
}

test('dws parses successful JSON from stdout', async () => {
  const result = await callDwsWith({ stdout: JSON.stringify({ data: { items: [{ id: 'c1' }] } }) });

  assert.equal(result.ok, true);
  assert.deepEqual(JSON.parse(JSON.stringify(result.json)), { data: { items: [{ id: 'c1' }] } });
});

test('real partial_failure envelope preserves every completed page and pagination diagnostics', async () => {
  const { extractItems, extractCompleteness, sourceResult, assessSourceHealth } = loadSubject();
  const result = await callDwsWith({
    err: Object.assign(new Error('Command failed with exit code 7'), { code: 7 }),
    stdout: JSON.stringify(partialFailureFixture)
  });

  assert.equal(result.ok, false);
  assert.equal(result.partial, true);
  assert.deepEqual(extractItems(result.json).map(item => item.id), ['m-page-1', 'm-page-2']);
  assert.deepEqual(extractCompleteness(result.json), {
    complete: false,
    partial: true,
    failedCount: 1,
    nextToken: 'next-page-3',
    endpoint_exhausted: false,
    pagesFetched: 2,
    failures: [{ id: 'page-3', error: { code: 'upstream_timeout', message: 'page 3 timed out' } }]
  });

  const sourceResultValue = sourceResult('messages', result, extractItems(result.json).length);
  const health = assessSourceHealth([sourceResultValue]);
  assert.equal(sourceResultValue.itemCount, 2);
  assert.equal(health.status, 'degraded');
  assert.equal(health.sourceFailures[0].nextToken, 'next-page-3');
  assert.deepEqual(health.sourceFailures[0].failures, [
    { id: 'page-3', error: { code: 'upstream_timeout', message: 'page 3 timed out' } }
  ]);
});

test('failed dws results redact exact sensitive keys without dropping pagination tokens', async () => {
  const envelope = JSON.parse(JSON.stringify(partialFailureFixture));
  Object.assign(envelope, {
    token: 'must-not-leak',
    access_token: 'must-not-leak',
    refreshToken: 'must-not-leak',
    'id-token': 'must-not-leak',
    password: 'must-not-leak',
    cookie: 'must-not-leak',
    authorization: 'must-not-leak',
    api_key: 'must-not-leak',
    appSecret: 'must-not-leak',
    client_secret: 'must-not-leak',
    webhookToken: 'must-not-leak',
    secret: 'must-not-leak',
    stdout: 'must-not-leak',
    stderr: 'must-not-leak'
  });
  envelope.data.failed[0].error.authorization = 'must-not-leak';

  const result = await callDwsWith({
    err: Object.assign(new Error('Command failed with exit code 7'), { code: 7 }),
    stdout: JSON.stringify(envelope),
    stderr: 'must-not-leak'
  });
  const serialized = JSON.stringify(result);

  assert.equal(serialized.includes('must-not-leak'), false);
  assert.equal(result.json.meta.pagination.next_token, 'next-page-3');
  assert.equal(result.json.meta.pagination.page_token, 'page-3');
  assert.equal(Object.hasOwn(result, 'stdout'), false);
  assert.equal(Object.hasOwn(result, 'stderr'), false);
});

test('dws preserves safe structured error diagnostics and omits credentials', async () => {
  const result = await callDwsWith({
    err: new Error('exit 1'),
    stderr: JSON.stringify({
      error: {
        category: 'auth',
        code: 'not_authenticated',
        message: '请先登录',
        hint: 'dws auth login',
        reason: 'oauth_expired',
        retryable: true,
        trace_id: 'trace-1',
        server_error_code: 'AUTH-401',
        retry_after_seconds: 30,
        next_retry_at: '2026-10-08T12:00:00+08:00',
        details: { scope: 'chat.read', token: 'must-not-leak', nested: { secret: 'must-not-leak', kept: true } },
        actions: [{ label: '登录', command: 'dws auth login', stdout: 'must-not-leak' }],
        token: 'must-not-leak',
        secret: 'must-not-leak'
      }
    })
  });

  assert.deepEqual({
    ok: result.ok,
    auth: result.auth,
    code: result.code,
    message: result.message,
    hint: result.hint,
    reason: result.reason,
    retryable: result.retryable,
    trace_id: result.trace_id,
    server_error_code: result.server_error_code,
    retry_after_seconds: result.retry_after_seconds,
    next_retry_at: result.next_retry_at,
    details: result.details,
    actions: result.actions
  }, {
    ok: false,
    auth: true,
    code: 'not_authenticated',
    message: '请先登录',
    hint: 'dws auth login',
    reason: 'oauth_expired',
    retryable: true,
    trace_id: 'trace-1',
    server_error_code: 'AUTH-401',
    retry_after_seconds: 30,
    next_retry_at: '2026-10-08T12:00:00+08:00',
    details: { scope: 'chat.read', nested: { kept: true } },
    actions: [{ label: '登录', command: 'dws auth login' }]
  });
  assert.equal(Object.hasOwn(result, 'token'), false);
  assert.equal(Object.hasOwn(result, 'secret'), false);
});

test('DWS candidates honor overrides then prefer the always-on QoderWork shim over PATH', () => {
  const { dwsBinCandidates, findDwsBin } = loadSubject();

  assert.deepEqual(Array.from(dwsBinCandidates({
    OW_DWS_BIN: '/operator/sa-dws',
    DWS_BIN: '/operator/dws'
  }, '/home/tester')), [
    '/operator/sa-dws',
    '/operator/dws',
    '/home/tester/.qoderwork/bin/dws',
    '/home/tester/.qoder/bin/dws',
    'dws'
  ]);
  assert.deepEqual(Array.from(dwsBinCandidates({}, '/home/tester')), [
    '/home/tester/.qoderwork/bin/dws',
    '/home/tester/.qoder/bin/dws',
    'dws'
  ]);
  /* 存在性过滤：.qoderwork 不存在时落到 .qoder，两者皆缺省回退 PATH dws */
  assert.equal(findDwsBin({ env: {}, home: '/home/tester' }), 'dws');
  const os = require('node:os');
  const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'dws-home-'));
  fs.mkdirSync(path.join(tmpHome, '.qoder', 'bin'), { recursive: true });
  fs.writeFileSync(path.join(tmpHome, '.qoder', 'bin', 'dws'), '#!/bin/sh\n', { mode: 0o755 });
  assert.equal(findDwsBin({ env: {}, home: tmpHome }), path.join(tmpHome, '.qoder', 'bin', 'dws'));
  fs.rmSync(tmpHome, { recursive: true, force: true });

  const candidates = dwsBinCandidates({}, '/home/tester');
  assert.equal(candidates.some(candidate => candidate.includes('dws-core')), false);
  assert.equal(candidates.some(candidate => candidate.includes('/.qoderwork/bin/dws')), true);
});

test('extractItems reads nested data.data item containers', () => {
  const { extractItems } = loadSubject();

  assert.deepEqual(
    JSON.parse(JSON.stringify(extractItems({ data: { data: { items: [{ id: 'nested' }] } } }))),
    [{ id: 'nested' }]
  );
});

test('extractItems accepts stable chat-search groups and chats collections', () => {
  const { extractItems } = loadSubject();

  assert.deepEqual(Array.from(extractItems({ result: { groups: [{ id: 'g1' }] } })), [{ id: 'g1' }]);
  assert.deepEqual(Array.from(extractItems({ data: { chats: [{ id: 'c1' }] } })), [{ id: 'c1' }]);
});

test('partial, truncation, and failed pages degrade health with diagnostics', () => {
  const { extractCompleteness, sourceResult, assessSourceHealth } = loadSubject();

  const completeness = extractCompleteness({
    data: {
      data: {
        complete: true,
        hasMore: false,
        partial: true,
        truncated: true,
        truncatedByPageLimit: true,
        truncatedByResultLimit: false,
        failedCount: 2,
        nextPage: 'cursor-2',
        pagesFetched: 20,
        stopReason: 'page_limit',
        failures: [{ id: 'page:2', stderr: 'raw stderr must not enter snapshot', token: 'must-not-leak' }]
      }
    }
  });
  assert.deepEqual(JSON.parse(JSON.stringify(completeness)), {
    complete: true,
    hasMore: false,
    partial: true,
    truncated: true,
    truncatedByPageLimit: true,
    truncatedByResultLimit: false,
    failedCount: 2,
    nextPage: 'cursor-2',
    pagesFetched: 20,
    stopReason: 'page_limit',
    failures: [{ id: 'page:2' }]
  });

  for (const [field, value] of [
    ['complete', false],
    ['hasMore', true],
    ['partial', true],
    ['truncated', true],
    ['failedCount', 1]
  ]) {
    assert.equal(
      assessSourceHealth([{ source: field, ok: true, [field]: value }]).status,
      'degraded',
      `${field}=${String(value)} must degrade source health`
    );
  }

  const result = sourceResult('messages', {
    ok: false,
    code: 'upstream_failed',
    message: '请求失败',
    hint: '稍后重试',
    reason: 'rate_limited',
    retryable: true,
    trace_id: 'trace-2',
    server_error_code: '429',
    retry_after_seconds: 15,
    next_retry_at: '2026-10-08T12:00:15+08:00',
    details: { page: 2, token: 'must-not-leak' },
    actions: [{ label: '重试', stderr: 'raw stderr must not enter snapshot' }],
    stdout: 'raw stdout must not enter snapshot',
    stderr: 'raw stderr must not enter snapshot',
    json: { result: completeness }
  }, 3);
  const health = assessSourceHealth([result]);

  assert.equal(health.status, 'degraded');
  assert.equal(health.degraded, true);
  assert.deepEqual(JSON.parse(JSON.stringify(health.sourceFailures)), [{
    source: 'messages',
    code: 'upstream_failed',
    message: '请求失败',
    hint: '稍后重试',
    reason: 'rate_limited',
    retryable: true,
    trace_id: 'trace-2',
    server_error_code: '429',
    retry_after_seconds: 15,
    next_retry_at: '2026-10-08T12:00:15+08:00',
    details: { page: 2 },
    actions: [{ label: '重试' }],
    complete: true,
    hasMore: false,
    partial: true,
    truncated: true,
    truncatedByPageLimit: true,
    truncatedByResultLimit: false,
    failedCount: 2,
    nextPage: 'cursor-2',
    pagesFetched: 20,
    stopReason: 'page_limit',
    failures: [{ id: 'page:2' }]
  }]);
  assert.equal(Object.hasOwn(health.sourceFailures[0], 'stdout'), false);
  assert.equal(Object.hasOwn(health.sourceFailures[0], 'stderr'), false);
});

test('new DWS commands follow pagination contracts for each source', () => {
  const { buildDwsCommands } = loadSubject();

  const commands = buildDwsCommands({
    start: '2026-10-01 00:00:00',
    end: '2026-10-08 00:00:00',
    query: '客户甲'
  });
  assert.deepEqual(Array.from(commands.groups), [
    'chat', 'group', 'list-all', '--limit', '200', '--format', 'json'
  ]);
  assert.equal(commands.activity, undefined);
  assert.deepEqual(Array.from(commands.top), [
    'chat', 'list-top-conversations', '--limit', '100', '--format', 'json'
  ]);
  assert.deepEqual(Array.from(commands.search), [
    'chat', 'search', '--query', '客户甲', '--limit', '20', '--format', 'json'
  ]);
  assert.deepEqual(Array.from(commands.messages), [
    'chat', 'message', 'list-all', '--start', '2026-10-01 00:00:00', '--end', '2026-10-08 00:00:00',
    '--limit', '100', '--format', 'json'
  ]);
  assert.deepEqual(Array.from(commands.mentions), [
    'chat', 'message', 'list-mentions', '--start', '2026-10-01 00:00:00', '--end', '2026-10-08 00:00:00',
    '--limit', '50', '--format', 'json'
  ]);
  assert.deepEqual(Array.from(commands.agenda), [
    'calendar', 'event', 'list', '--start', '', '--end', '', '--limit', '100', '--format', 'json'
  ]);
  assert.deepEqual(Array.from(commands.reportOutbox), [
    'report', 'outbox', 'list', '--cursor', '0', '--size', '20', '--start', '', '--end', '', '--format', 'json'
  ]);

  assert.equal(commands.groupInfo, undefined);
  ['groups', 'top', 'search', 'messages', 'mentions', 'agenda'].forEach(key => {
    assert.equal(commands[key].includes('--cursor'), false, `${key} must not carry --cursor (dwsPageAll appends it)`);
    assert.equal(commands[key].includes('--page-all'), false, `${key} must not use removed +page-all shortcuts`);
  });

  const tokens = Object.values(commands).flatMap(command => Array.from(command));
  tokens.concat(['groups', 'top', 'search', 'messages', 'mentions', 'agenda'].flatMap(key => commands[key]))
    .forEach(token => {
      assert.equal(String(token).startsWith('+'), false, `shortcut token ${token} must not appear (plain subcommands only)`);
    });
  assert.equal(tokens.includes('list-top-conversations'), true);
  assert.equal(tokens.includes('list-mentions'), true);
});

test('pageCursor reads hasMore plus nextCursor across containers', () => {
  const { pageCursor } = loadSubject();

  assert.equal(pageCursor({ result: { hasMore: true, nextCursor: 'c2' } }), 'c2');
  assert.equal(pageCursor({ data: { hasMore: true, cursor: 'c3' } }), 'c3');
  assert.equal(pageCursor({ result: { hasMore: false, nextCursor: 'ignored' } }), null);
  assert.equal(pageCursor({ result: { hasMore: true } }), null);
  assert.equal(pageCursor({}), null);
});

test('dwsPageAll stitches cursor pages until exhausted', async () => {
  const { dwsPageAll } = loadSubject();
  const baseArgs = ['chat', 'group', 'list-all', '--limit', '200', '--format', 'json'];
  const calls = [];

  const page = await dwsPageAll(baseArgs, {
    maxPages: 10,
    dwsCall: async args => {
      calls.push(args);
      if (calls.length === 1) {
        return { ok: true, json: { result: { groups: [{ id: 'g1' }], hasMore: true, nextCursor: 'c2' } } };
      }
      return { ok: true, json: { result: { groups: [{ id: 'g2' }], hasMore: false } } };
    }
  });

  assert.deepEqual(calls, [
    baseArgs,
    baseArgs.concat(['--cursor', 'c2'])
  ]);
  assert.deepEqual(page.items, [{ id: 'g1' }, { id: 'g2' }]);
  assert.equal(page.pages, 2);
  assert.equal(page.ok, true);
  assert.deepEqual(JSON.parse(JSON.stringify(page.result)), {
    ok: true,
    json: { result: { hasMore: false, pagesFetched: 2 } }
  });
});

test('dwsPageAll stops with hasMore true at page budget', async () => {
  const { dwsPageAll } = loadSubject();

  const page = await dwsPageAll(['chat', 'group', 'list-all', '--format', 'json'], {
    maxPages: 2,
    dwsCall: async () => ({ ok: true, json: { result: { groups: [{ id: 'g' }], hasMore: true, nextCursor: 'c' } } })
  });

  assert.equal(page.items.length, 2);
  assert.deepEqual(JSON.parse(JSON.stringify(page.result)), {
    ok: true,
    json: { result: { hasMore: true, pagesFetched: 2, stopReason: 'page_limit' } }
  });
});

test('dwsPageAll retries retryable failures on the same cursor without consuming page budget', async () => {
  const { dwsPageAll } = loadSubject();
  const calls = [];

  const page = await dwsPageAll(['chat', 'group', 'list-all', '--format', 'json'], {
    maxPages: 10, retryAttempts: 3,
    dwsCall: async args => {
      calls.push(args);
      if (calls.length === 1) return { ok: false, retryable: true, code: 'rate_limited', retry_after_seconds: 0.01 };
      if (calls.length === 2) return { ok: true, json: { result: { groups: [{ id: 'g1' }], hasMore: true, nextCursor: 'c2' } } };
      if (calls.length === 3) return { ok: false, retryable: true, retry_after_seconds: 0.01 };
      return { ok: true, json: { result: { groups: [{ id: 'g2' }], hasMore: false } } };
    }
  });

  assert.equal(calls.length, 4);
  assert.deepEqual(calls[2], calls[3]);
  assert.deepEqual(page.items, [{ id: 'g1' }, { id: 'g2' }]);
  assert.deepEqual(JSON.parse(JSON.stringify(page.result)), {
    ok: true,
    json: { result: { hasMore: false, pagesFetched: 2 } }
  });

  /* 重试预算耗尽仍失败：如实返回末次失败 */
  let exhausted = 0;
  const failed = await dwsPageAll(['chat', 'group', 'list-all', '--format', 'json'], {
    retryAttempts: 2,
    dwsCall: async () => {
      exhausted++;
      return { ok: false, retryable: true, retry_after_seconds: 0.01, code: 'rate_limited' };
    }
  });
  assert.equal(exhausted, 2);
  assert.equal(failed.ok, false);
  assert.equal(failed.result.code, 'rate_limited');
});

test('dwsPageAll treats tail errors as exhausted only for analysis sources', async () => {
  const { dwsPageAll, extractMessageEntries } = loadSubject();
  const failure = { ok: false, code: 'biz', message: 'business error: success=false' };
  let calls = 0;

  const analysis = await dwsPageAll(['chat', 'message', 'list-all', '--format', 'json'], {
    maxPages: 5, tailAsExhausted: true, extract: extractMessageEntries,
    dwsCall: async () => {
      calls++;
      return calls === 1
        ? { ok: true, json: { result: { conversationMessagesList: [{ messages: [{ content: 'hi' }] }], hasMore: true, nextCursor: 'c2' } } }
        : failure;
    }
  });
  assert.equal(analysis.ok, true);
  assert.deepEqual(analysis.items, [{ content: 'hi', conversationName: '', singleChat: false }]);
  assert.deepEqual(JSON.parse(JSON.stringify(analysis.result)), {
    ok: true,
    json: { result: { hasMore: false, pagesFetched: 1 } }
  });

  /* 空窗口首页 0 条 + 尾页误报：仍按翻完处理，不产生失败噪音 */
  calls = 0;
  const emptyWindow = await dwsPageAll(['chat', 'message', 'list-all', '--format', 'json'], {
    tailAsExhausted: true, extract: extractMessageEntries,
    dwsCall: async () => {
      calls++;
      return calls === 1
        ? { ok: true, json: { result: { conversationMessagesList: [], hasMore: true, nextCursor: 'c2' } } }
        : Object.assign({}, failure);
    }
  });
  assert.equal(emptyWindow.ok, true);
  assert.deepEqual(emptyWindow.items, []);

  calls = 0;
  const authoritative = await dwsPageAll(['chat', 'group', 'list-all', '--format', 'json'], {
    dwsCall: async () => {
      calls++;
      return calls === 1
        ? { ok: true, json: { result: { groups: [{ id: 'g1' }], hasMore: true, nextCursor: 'c2' } } }
        : Object.assign({}, failure);
    }
  });
  assert.equal(authoritative.ok, false);
  assert.equal(authoritative.result.ok, false);
  assert.equal(authoritative.result.partial, true);
  assert.deepEqual(authoritative.items, [{ id: 'g1' }]);

  const firstPageFailure = await dwsPageAll(['chat', 'search', '--query', 'q', '--format', 'json'], {
    tailAsExhausted: true,
    dwsCall: async () => Object.assign({}, failure)
  });
  assert.equal(firstPageFailure.ok, false);
  assert.deepEqual(firstPageFailure.items, []);
});

test('extractMessageEntries flattens conversationMessagesList and backfills conversation name', () => {
  const { extractMessageEntries } = loadSubject();

  assert.deepEqual(extractMessageEntries({
    result: {
      conversationMessagesList: [
        {
          openConversationId: 'cid-1', title: '客户群', singleChat: false,
          messages: [{ content: 'hello', createTime: '2026-10-08 10:00:00', sender: '张三' }]
        },
        { openConversationId: 'cid-2', messages: [{ content: 'x' }] }
      ]
    }
  }), [
    { content: 'hello', createTime: '2026-10-08 10:00:00', sender: '张三', conversationName: '客户群', singleChat: false },
    { content: 'x', conversationName: '', singleChat: false }
  ]);
  assert.deepEqual(extractMessageEntries({}), []);
  assert.deepEqual(extractMessageEntries({ result: { conversationMessagesList: [{ messages: 'not-array' }] } }), []);
});

test('customer matching normalizes punctuation and case, deduplicates, and leaves zero hits pending', () => {
  const { matchCustomersForGroup } = loadSubject();
  const customers = [
    { short: '阿里 云', full: '阿里云（中国）有限公司' },
    { short: 'ACME', full: 'Acme, Inc.' },
    { short: 'A', full: 'X' },
    { short: 'acme', full: 'ACME' }
  ];

  assert.deepEqual(matchCustomersForGroup('项目群【阿里云(中国)有限公司】 / acme-inc', customers), {
    custKeys: ['阿里 云', 'ACME'],
    customerStatus: 'matched'
  });
  assert.deepEqual(matchCustomersForGroup('内部协作群', customers), {
    custKeys: [],
    customerStatus: 'pending'
  });
});

test('group creation time extraction normalizes seconds milliseconds and ISO without guessing unknown', () => {
  const { extractGroupCreatedAt } = loadSubject();

  assert.deepEqual(extractGroupCreatedAt({ createTime: 1700000000 }), {
    createdAt: '2023-11-14T22:13:20.000Z',
    createdAtMs: 1700000000000,
    createdKnown: true
  });
  assert.deepEqual(extractGroupCreatedAt({ createdAt: 1700000000123 }), {
    createdAt: '2023-11-14T22:13:20.123Z',
    createdAtMs: 1700000000123,
    createdKnown: true
  });
  assert.deepEqual(extractGroupCreatedAt({ groupCreateTime: '2024-02-03T04:05:06+08:00' }), {
    createdAt: '2024-02-02T20:05:06.000Z',
    createdAtMs: 1706904306000,
    createdKnown: true
  });
  assert.deepEqual(extractGroupCreatedAt({ createTime: 'not-a-date' }), {
    createdAt: null,
    createdAtMs: 0,
    createdKnown: false
  });
});

test('activity joins groups only by real conversation id and valid in-window time', () => {
  const { mapGroupActivity } = loadSubject();
  const nowMs = Date.parse('2026-10-08T00:00:00.000Z');
  const startMs = Date.parse('2026-07-10T00:00:00.000Z');
  const groups = [
    { id: 'cid-1', name: '同名群' },
    { id: 'cid-2', name: '同名群' },
    { id: 'cid-3', name: '其他群' }
  ];
  const activity = [
    { openConversationId: 'cid-1', latestMessageTime: '2026-10-01T12:00:00Z', title: '已改名' },
    { conversationId: 'cid-3', lastMsgTime: '2026-06-01T12:00:00Z' },
    { cid: 'missing-group', activeTime: '2026-10-02T12:00:00Z', title: '同名群' }
  ];

  assert.deepEqual(mapGroupActivity(groups, activity, startMs, nowMs, true), [
    {
      id: 'cid-1', name: '同名群', active90: true, activityKnown: true,
      lastActiveAt: '2026-10-01T12:00:00.000Z', lastActiveAtMs: 1790856000000
    },
    { id: 'cid-2', name: '同名群', active90: false, activityKnown: true, lastActiveAt: null, lastActiveAtMs: 0 },
    { id: 'cid-3', name: '其他群', active90: false, activityKnown: true, lastActiveAt: null, lastActiveAtMs: 0 }
  ]);
});

test('incomplete activity source keeps unmatched groups unknown instead of inactive', () => {
  const { mapGroupActivity } = loadSubject();
  const nowMs = Date.parse('2026-10-08T00:00:00.000Z');
  const startMs = Date.parse('2026-07-10T00:00:00.000Z');
  const groups = [{ id: 'cid-1' }, { id: 'cid-2' }];
  const activity = [{ openConversationId: 'cid-1', latestMessageTime: '2026-10-01T12:00:00Z' }];

  const rows = mapGroupActivity(groups, activity, startMs, nowMs, false);
  assert.equal(rows[0].active90, true);
  assert.equal(rows[0].activityKnown, true);
  assert.equal(rows[1].active90, null);
  assert.equal(rows[1].activityKnown, false);
});

test('conv ledger supplement adds off-catalog customer groups only, with unknown creation and role', () => {
  const { convLedgerSupplement } = loadSubject();
  const conversations = [
    { id: 'cid-out-1', name: '【内】示例客户丙动力百炼沟通群', single: false, custKeys: ['示例客户丙动力'], memberCount: 12 },
    { id: 'cid-out-2', name: '【客】示例信息QoderCN服务群', single: false, custKeys: ['示例信息'], memberCount: null },
    { id: 'cid-dir-1', name: '已在目录的客户群', single: false, custKeys: ['示例客户丙动力'] },
    { id: 'cid-out-3', name: '目录外但未命中客户', single: false, custKeys: [] },
    { id: 'cid-out-4', name: '目录外客户私聊', single: true, custKeys: ['示例信息'] }
  ];
  const directory = [{ id: 'cid-dir-1', name: '已在目录的客户群' }];

  assert.deepEqual(convLedgerSupplement(conversations, directory), [
    {
      id: 'cid-out-1', name: '【内】示例客户丙动力百炼沟通群', custKeys: ['示例客户丙动力'],
      customerStatus: 'matched', memberCount: 12, myRole: null,
      createdAt: null, createdAtMs: 0, createdKnown: false, ledgerSource: 'conv'
    },
    {
      id: 'cid-out-2', name: '【客】示例信息QoderCN服务群', custKeys: ['示例信息'],
      customerStatus: 'matched', memberCount: null, myRole: null,
      createdAt: null, createdAtMs: 0, createdKnown: false, ledgerSource: 'conv'
    }
  ]);
  assert.deepEqual(convLedgerSupplement(null, null), []);
});

test('authoritative group catalog is usable only after success or retained partial rows', () => {
  const { hasUsableGroupCatalog } = loadSubject();

  assert.equal(hasUsableGroupCatalog({ ok: true }, []), true);
  assert.equal(hasUsableGroupCatalog({ ok: false, partial: true }, [{ id: 'g1' }]), true);
  assert.equal(hasUsableGroupCatalog({ ok: false }, []), false);
  assert.equal(hasUsableGroupCatalog(null, []), false);
});

test('group creation time extraction reads conversation-info wrapper without guessing unknown', () => {
  const { extractGroupCreatedAt } = loadSubject();

  assert.deepEqual(extractGroupCreatedAt({
    result: { conversationInfo: { createAt: '2018-06-04 11:10:12' } }
  }), {
    createdAt: '2018-06-04T03:10:12.000Z',
    createdAtMs: 1528081812000,
    createdKnown: true
  });
});

test('real partial_failure envelope also preserves successful group collections', () => {
  const { extractItems, extractCompleteness } = loadSubject();
  const envelope = {
    outcome: 'partial_failure',
    data: {
      succeeded: [
        { groups: [{ openConversationId: 'g-page-1' }], pagesFetched: 1 },
        { items: [{ openConversationId: 'g-page-2' }], pagesFetched: 1 }
      ],
      failed: [{ id: 'page-3', error: { code: 'timeout' } }]
    },
    meta: { pagination: { next_token: 'group-page-3', endpoint_exhausted: false } }
  };

  assert.deepEqual(extractItems(envelope).map(item => item.openConversationId), ['g-page-1', 'g-page-2']);
  assert.deepEqual(extractCompleteness(envelope), {
    complete: false,
    partial: true,
    failedCount: 1,
    nextToken: 'group-page-3',
    endpoint_exhausted: false,
    pagesFetched: 2,
    failures: [{ id: 'page-3', error: { code: 'timeout' } }]
  });
});

test('watch defaults clamp group activity, calendar and report limits', () => {
  const { normalizeWatch } = loadSubject();

  assert.deepEqual(normalizeWatch({
    groupActivityDays: 0, maxMessagePages: 0, maxMentionPages: 999,
    calendarPastDays: -5, calendarFutureDays: 0, reportDays: 99, maxReportPages: 0, maxTodoPages: 0
  }), {
    groupActivityDays: 1,
    maxMessagePages: 1,
    maxMentionPages: 50,
    calendarPastDays: 0,
    calendarFutureDays: 1,
    reportDays: 20,
    maxReportPages: 1,
    maxTodoPages: 1
  });
  assert.deepEqual(normalizeWatch({}), {
    groupActivityDays: 30,
    maxMessagePages: 40,
    maxMentionPages: 10,
    calendarPastDays: 14,
    calendarFutureDays: 14,
    reportDays: 20,
    maxReportPages: 2,
    maxTodoPages: 3
  });
});

test('calendar source extracts events and timestamps across dateTime date-only and missing slots', () => {
  const { extractCalendarEvents, calendarEventTimeMs } = loadSubject();

  assert.deepEqual(extractCalendarEvents({ outcome: 'ok', data: { events: [{ eventId: 'e1' }] } }), [{ eventId: 'e1' }]);
  assert.deepEqual(extractCalendarEvents({ data: { events: [] } }), []);
  assert.deepEqual(extractCalendarEvents({}), []);

  assert.equal(calendarEventTimeMs({ start: { dateTime: '2026-10-08T10:00:00+08:00', timeZone: 'Asia/Shanghai' } }, 'start'),
    Date.parse('2026-10-08T10:00:00+08:00'));
  assert.equal(calendarEventTimeMs({ start: { date: '2026-10-08' } }, 'start'), Date.parse('2026-10-08'));
  assert.equal(calendarEventTimeMs({ start: { dateTime: 1791513600000 } }, 'start'), 1791513600000);
  assert.equal(calendarEventTimeMs({}, 'start'), 0);
  assert.equal(calendarEventTimeMs(null, 'start'), 0);
});

test('customer matching in event text follows list order, dedupes, and supports extra keywords', () => {
  const { matchCustomersInText } = loadSubject();
  const customers = [
    { short: '阿里 云', full: '阿里云（中国）有限公司' },
    { short: 'ACME', full: 'Acme, Inc.' }
  ];

  assert.deepEqual(matchCustomersInText('与阿里云(中国)有限公司周会 + acme 复盘，阿里云结论如下', customers),
    ['阿里 云', 'ACME']);
  assert.deepEqual(matchCustomersInText('内部例会', customers), []);
  assert.deepEqual(matchCustomersInText('推进中台专项', [], ['中台']), ['中台']);
  assert.deepEqual(matchCustomersInText('', customers), []);
});

test('calendar normalization drops cancelled unmatched out-of-window events and sorts desc', () => {
  const { normalizeCalendarEvents } = loadSubject();
  const customers = [
    { short: '阿里 云', full: '阿里云（中国）有限公司' },
    { short: 'ACME', full: 'Acme, Inc.' }
  ];
  const events = [
    {
      eventId: 'e-cancelled', summary: '阿里云取消会', status: 'cancelled',
      start: { dateTime: '2026-10-09T02:00:00Z' }
    },
    {
      eventId: 'e-meeting', summary: '阿里云周会', status: 'confirmed',
      start: { dateTime: '2026-10-08T02:00:00Z', timeZone: 'Asia/Shanghai' },
      end: { dateTime: '2026-10-08T03:00:00Z' }
    },
    { eventId: 'e-allday', summary: 'acme 复盘', start: { date: '2026-10-07' } },
    { eventId: 'e-internal', summary: '内部例会', start: { dateTime: '2026-10-08T04:00:00Z' } },
    {
      eventId: 'e-stale', summary: '阿里云窗口外',
      start: { dateTime: '2026-09-01T00:00:00Z' }, end: { dateTime: '2026-09-01T01:00:00Z' }
    },
    { eventId: 'e-nostart', summary: '阿里云无开始时间' }
  ];

  const normalized = normalizeCalendarEvents(events, {
    customers,
    windowStartMs: Date.parse('2026-10-06T00:00:00Z'),
    windowEndMs: Date.parse('2026-10-10T00:00:00Z')
  });

  assert.deepEqual(JSON.parse(JSON.stringify(normalized)), [
    {
      eventId: 'e-meeting',
      title: '阿里云周会',
      start: '2026-10-08T02:00:00.000Z',
      startMs: Date.parse('2026-10-08T02:00:00Z'),
      endMs: Date.parse('2026-10-08T03:00:00Z'),
      allDay: false,
      custKeys: ['阿里 云']
    },
    {
      eventId: 'e-allday',
      title: 'acme 复盘',
      start: '2026-10-07T00:00:00.000Z',
      startMs: Date.parse('2026-10-07'),
      endMs: Date.parse('2026-10-07'),
      allDay: true,
      custKeys: ['ACME']
    }
  ]);

  assert.deepEqual(normalizeCalendarEvents('not-an-array', { customers }), []);
});

test('report id extraction decodes redirect_url once and rejects short bare ids', () => {
  const { extractReportId } = loadSubject();
  const wrapped = 'dingtalk://dingtalkclient/page/link?url=https%3A%2F%2Fx'
    + '&redirect_url=https%3A%2F%2Flandray.dingtalkapps.com%2Falid%2Fapp%2Freport%2FviewReport_new.html'
    + '%3Fid%3Dabc123def%26corpid%3Dcorp1';

  assert.equal(extractReportId(wrapped), 'abc123def');
  assert.equal(extractReportId('https://example.com/viewReport_new.html?id=deadbeef01'), 'deadbeef01');
  assert.equal(extractReportId('https://example.com/?id=ab1'), '');
  assert.equal(extractReportId(''), '');
});

test('detail command map is one-based keyed by original row order with first duplicate winning', () => {
  const { reportDetailIdByIndex } = loadSubject();
  const map = reportDetailIdByIndex([
    { index: 2, command: 'dws report detail --report-id bbbb2222' },
    { index: 1, command: 'dws report detail --report-id aaaa1111' },
    { index: 1, command: 'dws report detail --report-id cccc3333' },
    { index: 0, command: 'dws report detail --report-id zero00000' },
    { index: 3, command: 'no-report-id-here' }
  ]);

  assert.equal(map.size, 2);
  assert.equal(map.get(1), 'aaaa1111');
  assert.equal(map.get(2), 'bbbb2222');
});

test('customer excerpt keeps the segment naming the customer and falls back to the head', () => {
  const { custExcerpt } = loadSubject();
  const customers = [{ short: '示例软件', full: '示例软件软件' }];
  const text = '一、跟进：- 示例客户丁：TokenHub 需求；- 示例软件：BYOK 推进；- 其他：内部事务';

  assert.equal(custExcerpt(text, '示例软件', customers, []), '- 示例软件：BYOK 推进');
  assert.equal(custExcerpt('内部事项；- 示例客户丁：TokenHub 需求', '示例客户丁', [], ['示例客户丁']), '- 示例客户丁：TokenHub 需求');
  assert.equal(custExcerpt(text, '示例信息', customers, []), '一、跟进：- 示例客户丁：TokenHub 需求');
  assert.equal(custExcerpt('', '示例软件', customers, []), '');

  const longText = '一、同步：' + '背景说明'.repeat(30) + '示例客户丙动力：TokenHub 需求评估推进';
  const long = custExcerpt(longText, '示例客户丙动力', [{ short: '示例客户丙动力', full: '示例客户丙有限公司' }], []);
  assert.ok(long.length <= 120, '摘录不超过 120 字');
  assert.ok(long.endsWith('示例客户丙动力：TokenHub 需求评估推进'), '命中客户名的那段必须完整保留在尾部');
});

test('report normalization filters by window and customer, falls back to detail ids, sorts desc', () => {
  const { normalizeReportRows, reportDetailIdByIndex } = loadSubject();
  const customers = [
    { short: '阿里 云', full: '阿里云（中国）有限公司' },
    { short: 'ACME', full: 'Acme, Inc.' }
  ];
  const rows = [
    {
      发送人: '张三', 标题: '阿里云周报',
      日志内容: '一、目标：- 示例软件：同步部署；- 阿里云：<b>专项</b>推进；- ACME：评审',
      日期: '2026-10-09', 钉钉链接: 'https://e.example.com/viewReport_new.html?id=reportaaaa01'
    },
    { 发送人: '李四', 标题: '项目日报', 日志内容: '无客户进展', 日期: '2026-10-08 09:30:00' },
    { 标题: '阿里云旧日志', 日志内容: 'x', 日期: '2026-09-01' },
    { 标题: '无日期' },
    { 标题: 'ACME日报', 日志内容: '复盘', 日期: '2026-10-07' }
  ];
  const detailIdByIndex = reportDetailIdByIndex([
    { index: 5, command: 'dws report detail --report-id detail55555555' }
  ]);

  const normalized = normalizeReportRows(rows, {
    customers,
    windowStartMs: Date.parse('2026-10-06T00:00:00Z'),
    detailIdByIndex
  });

  assert.deepEqual(JSON.parse(JSON.stringify(normalized)), [
    {
      reportId: 'reportaaaa01',
      title: '阿里云周报',
      sender: '张三',
      atMs: Date.parse('2026-10-09'),
      time: '2026-10-09T00:00:00.000Z',
      excerpt: '一、目标：- 示例软件：同步部署；- 阿里云： 专项 推进；- ACME：评审',
      excerpts: { '阿里 云': '- 阿里云： 专项 推进', ACME: '- ACME：评审' },
      custKeys: ['阿里 云', 'ACME']
    },
    {
      reportId: 'detail55555555',
      title: 'ACME日报',
      sender: '',
      atMs: Date.parse('2026-10-07'),
      time: '2026-10-07T00:00:00.000Z',
      excerpt: '复盘',
      excerpts: { ACME: '复盘' },
      custKeys: ['ACME']
    }
  ]);

  assert.deepEqual(normalizeReportRows([], { customers }), []);
});

test('module import is guarded and exports only testable helpers', () => {
  assert.match(source, /if \(require\.main === module\) main\(\)\.catch/);
  /* convId / convName / isSingleConv / msgTime / msgSender / loadWatch：当日活跃聚合器
     (tools/fetch/dingtalk_today.js) 复用同一取值口径，不另写一套字段猜测 */
  assert.deepEqual(Object.keys(subject).sort(), [
    'assessSourceHealth',
    'buildDwsCommands',
    'calendarEventTimeMs',
    'convId',
    'convLedgerSupplement',
    'convName',
    'custExcerpt',
    'dws',
    'dwsBinCandidates',
    'dwsPageAll',
    'extractCalendarEvents',
    'extractCompleteness',
    'extractGroupCreatedAt',
    'extractItems',
    'extractMessageEntries',
    'extractReportId',
    'extractTodoCards',
    'extractTodoPaging',
    'findDwsBin',
    'hasUsableGroupCatalog',
    'isSingleConv',
    'loadCustomers',
    'loadWatch',
    'mapGroupActivity',
    'matchCustomersForGroup',
    'matchCustomersInText',
    'msgSender',
    'msgTime',
    'normalizeAliases',
    'normalizeCalendarEvents',
    'normalizeReportRows',
    'normalizeTodoTasks',
    'normalizeWatch',
    'pageCursor',
    'reportDetailIdByIndex',
    'shortAliases',
    'sourceResult'
  ]);
});
