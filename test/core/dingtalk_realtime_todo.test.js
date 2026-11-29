'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { spawnSync } = require('node:child_process');

const root = path.join(__dirname, '..', '..');
const subjectPath = path.join(root, 'tools', 'fetch', 'dingtalk_realtime_todo.js');
const packagePath = path.join(root, 'package.json');
const ignorePath = path.join(root, '.gitignore');
const pagePath = path.join(root, 'pages', 'dingtalk.html');
const pageScriptPath = path.join(root, 'assets', 'pages', 'dingtalk.js');
const snapshotExamplePath = path.join(root, 'data', 'dingtalk-todos.json.example');
const FIXED_NOW = '2026-10-12T08:00:00.000Z';

function loadSubject() {
  return require(subjectPath);
}

function makeWorkspace() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-dingtalk-todo-'));
  const eventsDir = path.join(dir, 'events');
  const outputDir = path.join(dir, 'output');
  fs.mkdirSync(eventsDir);
  fs.mkdirSync(outputDir);
  const dingtalkFile = path.join(dir, 'dingtalk.json');
  const stateFile = path.join(dir, 'state.json');
  fs.writeFileSync(dingtalkFile, JSON.stringify({
    groups: [
      { id: 'cid-customer', name: 'ACME 客户群', customerStatus: 'matched', custKeys: ['ACME', 'Acme Inc'] },
      { id: 'cid-pending', name: 'Beta 待确认群', customerStatus: 'pending', custKeys: ['Beta'] },
      { id: 'cid-empty', name: '空客户键群', customerStatus: 'matched', custKeys: [] }
    ]
  }));
  return { dir, eventsDir, outputDir, dingtalkFile, stateFile };
}

function event(overrides = {}) {
  return {
    type: 'user_im_message_receive_group_all',
    event_id: 'event-1',
    timestamp: '2026-10-12T07:30:00.000Z',
    subscribe_id: 'sub-all',
    message_id: 'message-1',
    conversation_id: 'cid-customer',
    sender: '客户张三',
    sender_open_dingtalk_id: 'sender-open-id',
    content: '请跟进生产故障，今天回复处理进度',
    create_time: '2026-10-12T07:29:59.000Z',
    event_time: '2026-10-12T07:30:00.000Z',
    quoted_message: null,
    forward_messages: [],
    ...overrides
  };
}

function writeEvent(eventsDir, name, value) {
  fs.writeFileSync(path.join(eventsDir, name), typeof value === 'string' ? value : JSON.stringify(value));
}

test('customer whitelist accepts only matched groups with real conversation ids and customer keys', () => {
  const { buildCustomerWhitelist } = loadSubject();
  const whitelist = buildCustomerWhitelist({ groups: [
    { id: 'cid-a', name: '同名客户群', customerStatus: 'matched', custKeys: ['客户甲'] },
    { id: 'cid-b', name: '客户甲项目群', customerStatus: 'pending', custKeys: ['客户甲'] },
    { id: '', name: '无 CID', customerStatus: 'matched', custKeys: ['客户乙'] },
    { id: 'cid-c', name: '无客户键', customerStatus: 'matched', custKeys: [] }
  ] });

  assert.deepEqual([...whitelist.keys()], ['cid-a']);
  assert.deepEqual(whitelist.get('cid-a'), {
    conversationId: 'cid-a',
    groupName: '同名客户群',
    customerKeys: ['客户甲']
  });
});

test('scoring is transparent across request, mention, risk, opportunity, due hint and thresholds', () => {
  const { normalizeEvent, scoreEvent } = loadSubject();
  const score = (overrides) => scoreEvent(normalizeEvent(event(overrides)));

  const mention = score({ type: 'user_im_message_receive_at', content: '收到，谢谢' });
  assert.equal(mention.score, 3);
  assert.equal(mention.category, 'mention');
  assert.equal(mention.priority, 'low');
  assert.equal(mention.atMe, true);
  assert.deepEqual(mention.reasons, ['@我 +3']);

  const request = score({ content: '麻烦帮忙确认方案，明天下午回复' });
  assert.equal(request.score, 4);
  assert.equal(request.category, 'request');
  assert.equal(request.priority, 'medium');
  assert.equal(request.dueHint, '明天下午');
  assert.match(request.reasons.join(' '), /强请求词/);
  assert.match(request.reasons.join(' '), /行动词/);
  assert.match(request.reasons.join(' '), /截止时间/);

  const risk = score({ content: '线上故障，请跟进并在10月15日前回复' });
  assert.equal(risk.category, 'risk');
  assert.equal(risk.priority, 'high');
  assert.ok(risk.score >= 6);

  const opportunity = score({ content: 'POC 请评估并同步报价，本周五前给结论' });
  assert.equal(opportunity.category, 'opportunity');
  assert.equal(opportunity.priority, 'high');

  assert.equal(score({ content: '发生故障' }).score, 2);
  assert.equal(score({ content: '有一个 POC' }).score, 2);
});

test('content summary parses JSON strings and redacts quoted sensitive keys', () => {
  const { contentSummary } = loadSubject();
  const jsonSummary = contentSummary('{"password":"hunter2","nested":{"token":"top-secret"},"text":"请跟进"}');
  const plainSummary = contentSummary('请跟进，"password": "quoted-secret"，随后回复');

  assert.equal(jsonSummary, '请跟进');
  assert.match(plainSummary, /请跟进/);
  assert.match(plainSummary, /随后回复/);
  for (const secret of ['hunter2', 'top-secret', 'quoted-secret']) {
    assert.equal(`${jsonSummary} ${plainSummary}`.includes(secret), false, `${secret} must be redacted`);
  }
});

test('content extraction ignores arbitrary object values and fully redacts auth and cookie clauses', () => {
  const { contentSummary, processOnce } = loadSubject();
  const ws = makeWorkspace();
  const sentinels = [
    'ARBITRARY-TEXT-SENTINEL',
    'SESSION-TOKEN-SENTINEL',
    'PRIVATE-KEY-SENTINEL',
    'CREDENTIAL-SENTINEL',
    'BASIC-BASE64-SENTINEL',
    'BEARER-TOKEN-SENTINEL',
    'COOKIE-FIRST-SENTINEL',
    'COOKIE-LATER-SENTINEL',
    'COOKIE-COMMA-SENTINEL',
    'SET-COOKIE-SENTINEL',
    'X-API-KEY-SENTINEL'
  ];
  const opaqueContent = {
    payload: `请确认 ${sentinels[0]}`,
    sessionToken: sentinels[1],
    privateKey: sentinels[2],
    credential: sentinels[3]
  };
  assert.equal(contentSummary(opaqueContent), '');

  const text = [
    '请确认认证信息',
    `Authorization: Basic ${sentinels[4]}`,
    `Authorization: Bearer ${sentinels[5]}`,
    `Cookie: sid=${sentinels[6]}; later=${sentinels[7]}, commaLater=${sentinels[8]}`,
    `Set-Cookie: sid=${sentinels[9]}; HttpOnly`,
    `x-api-key: ${sentinels[10]}`,
    '随后回复'
  ].join('\n');
  const summary = contentSummary({ text, privateKey: sentinels[2] });
  assert.match(summary, /请确认认证信息/);
  assert.match(summary, /随后回复/);
  for (const sentinel of sentinels) {
    assert.equal(summary.includes(sentinel), false, `${sentinel} must be redacted from summary`);
  }

  writeEvent(ws.eventsDir, '01-opaque.json', event({
    event_id: 'opaque-event',
    message_id: 'opaque-message',
    content: opaqueContent
  }));
  writeEvent(ws.eventsDir, '02-headers.json', event({
    event_id: 'header-event',
    message_id: 'header-message',
    content: { text, sessionToken: sentinels[1] }
  }));
  const result = processOnce({ ...ws, now: () => FIXED_NOW });
  assert.equal(result.snapshot.candidates.length, 1);
  const persisted = JSON.stringify({ snapshot: result.snapshot, state: result.state });
  for (const sentinel of sentinels) {
    assert.equal(persisted.includes(sentinel), false, `${sentinel} must not enter public or private candidate data`);
  }
});

test('authorization and cookie fields discard every scheme and all remaining line content', () => {
  const { contentSummary } = loadSubject();
  const sentinels = [
    'TOKEN-SECRET-SENTINEL',
    'DIGEST-SECRET-SENTINEL',
    'AWS-SECRET-SENTINEL',
    'AUTH-TRAILING-SENTINEL',
    'COOKIE-SESSION-SENTINEL',
    'COOKIE-REFRESH-SENTINEL',
    'SET-COOKIE-SENTINEL',
    'COOKIE-TRAILING-SENTINEL',
    'PRIVATE-KEY-BODY-SENTINEL'
  ];
  const summary = contentSummary({ text: [
    '请确认认证字段',
    `Authorization: Token ${sentinels[0]} trailing=${sentinels[3]}`,
    `Authorization: Digest username="user", response="${sentinels[1]}"`,
    `authorization=AWS4-HMAC-SHA256 Credential=${sentinels[2]}, Signature=${sentinels[3]}`,
    `cookie=session=${sentinels[4]}; refresh=${sentinels[5]}; note=${sentinels[7]}`,
    `Set-Cookie: session=${sentinels[6]}; Path=/; note=${sentinels[7]}`,
    `private_key=-----BEGIN PRIVATE KEY-----\n${sentinels[8]}\n-----END PRIVATE KEY-----`,
    '随后回复'
  ].join('\n') });

  assert.match(summary, /请确认认证字段/);
  assert.match(summary, /随后回复/);
  for (const sentinel of sentinels) {
    assert.equal(summary.includes(sentinel), false, `${sentinel} must be discarded with its field`);
  }
});

test('ordinary messages require request intent and suppress negative or completed clauses', () => {
  const { normalizeEvent, scoreEvent, processEventBatch } = loadSubject();
  const whitelist = new Map([['cid-customer', {
    conversationId: 'cid-customer', groupName: 'ACME 客户群', customerKeys: ['ACME']
  }]]);
  const score = content => scoreEvent(normalizeEvent(event({ content })));

  assert.equal(score('故障，今天').eligible, false);
  assert.equal(score('故障已解决').eligible, false);
  assert.equal(score('不需要跟进，故障今天已恢复').eligible, false);
  assert.equal(score('无需处理，POC 已关闭').eligible, false);
  const confirmation = score('故障已解决，请确认');
  assert.equal(confirmation.eligible, true);
  assert.equal(confirmation.category, 'request');
  assert.doesNotMatch(confirmation.reasons.join(' '), /风险词/);

  const result = processEventBatch({
    whitelist,
    events: [
      event({ message_id: 'message-risk-date', event_id: 'event-risk-date', content: '故障，今天' }),
      event({ message_id: 'message-solved', event_id: 'event-solved', content: '故障已解决' }),
      event({ message_id: 'message-confirm', event_id: 'event-confirm', content: '故障已解决，请确认' })
    ]
  });
  assert.deepEqual(result.candidates.map(candidate => candidate.messageId), ['message-confirm']);
});

test('negative action fragments and completed Chinese clauses do not create ordinary candidates', () => {
  const { normalizeEvent, scoreEvent } = loadSubject();
  const score = content => scoreEvent(normalizeEvent(event({ content })));
  const suppressed = [
    '不需要回复',
    '不需要处理',
    '请勿跟进',
    '无需确认',
    '无需同步',
    '不用发送',
    '不用提供',
    '已处理完毕',
    '问题已解决',
    '问题已恢复',
    '问题已关闭',
    '请勿跟进，问题已解决。无需同步'
  ];

  for (const content of suppressed) {
    const analysis = score(content);
    assert.equal(analysis.eligible, false, `${content} must be suppressed`);
    assert.equal(analysis.score, 0, `${content} must contribute no score`);
  }

  const confirmation = score('故障已解决，请确认');
  assert.equal(confirmation.eligible, true);
  assert.equal(confirmation.category, 'request');
  assert.deepEqual(new Set(confirmation.evidence.requestMatches), new Set(['请确认', '请']));
  assert.deepEqual(confirmation.evidence.actionMatches, ['确认']);
  assert.deepEqual(confirmation.evidence.riskMatches, []);

  const remainingOpportunity = score('问题已关闭。POC 请评估报价');
  assert.equal(remainingOpportunity.eligible, true);
  assert.equal(remainingOpportunity.category, 'opportunity');
  assert.deepEqual(remainingOpportunity.evidence.riskMatches, []);
});

test('negative action clauses are discarded for every supported action and prefix', () => {
  const { normalizeEvent, scoreEvent, processEventBatch } = loadSubject();
  const score = content => scoreEvent(normalizeEvent(event({ content })));
  const actions = ['跟进', '回复', '处理', '同步', '确认', '发送', '提供', '评估', '排期', '推动', '验证'];

  for (const action of actions) {
    const analysis = score(`请不要${action}生产故障`);
    assert.equal(analysis.eligible, false, `请不要${action} must be suppressed`);
    assert.equal(analysis.score, 0, `请不要${action} must discard the whole clause`);
  }
  for (const content of ['不用再跟进故障', '不必再回复故障', '暂不处理故障', '先不用同步故障']) {
    const analysis = score(content);
    assert.equal(analysis.eligible, false, `${content} must be suppressed`);
    assert.equal(analysis.score, 0, `${content} must discard the whole clause`);
  }

  const fullyNegative = score('请不要跟进生产故障，今天无需回复');
  assert.equal(fullyNegative.eligible, false);
  assert.equal(fullyNegative.score, 0);
  assert.deepEqual(fullyNegative.evidence.riskMatches, []);

  const whitelist = new Map([['cid-customer', {
    conversationId: 'cid-customer', groupName: 'ACME 客户群', customerKeys: ['ACME']
  }]]);
  const result = processEventBatch({
    whitelist,
    events: [event({ content: '故障已解决，请确认复盘材料' })]
  });
  assert.equal(result.candidates.length, 1);
  assert.equal(result.candidates[0].category, 'request');
  assert.deepEqual(result.candidates[0].evidence.riskMatches, []);
  assert.doesNotMatch(result.candidates[0].reasons.join(' '), /风险词/);
});

test('at-me and all-group copies merge by message id without losing stronger evidence in either order', () => {
  const { processEventBatch } = loadSubject();
  const whitelist = new Map([['cid-customer', {
    conversationId: 'cid-customer', groupName: 'ACME 客户群', customerKeys: ['ACME']
  }]]);
  const all = event({ content: '请处理线上故障' });
  const at = event({ type: 'user_im_message_receive_at', event_id: 'event-at', subscribe_id: 'sub-at', content: '例行消息' });

  for (const events of [[all, at], [at, all]]) {
    const result = processEventBatch({ events, whitelist, existingCandidates: [] });
    assert.equal(result.candidates.length, 1);
    assert.equal(result.counters.duplicates, 1);
    assert.equal(result.candidates[0].atMe, true);
    assert.equal(result.candidates[0].score, 8);
    assert.equal(result.candidates[0].category, 'risk');
    assert.equal(result.candidates[0].priority, 'high');
    assert.match(result.candidates[0].reasons.join(' '), /@我/);
    assert.match(result.candidates[0].reasons.join(' '), /风险词/);
  }
});

test('dual event-key evidence merges dimension unions once and is order independent', () => {
  const { processEventBatch } = loadSubject();
  const whitelist = new Map([['cid-customer', {
    conversationId: 'cid-customer', groupName: 'ACME 客户群', customerKeys: ['ACME']
  }]]);
  const all = event({
    event_id: 'event-all',
    content: '线上故障，今天请跟进'
  });
  const at = event({
    type: 'user_im_message_receive_at',
    event_id: 'event-at',
    content: 'POC 需要评估报价，明天请确认'
  });

  const forward = processEventBatch({ events: [all, at], whitelist }).candidates[0];
  const reverse = processEventBatch({ events: [at, all], whitelist }).candidates[0];
  for (const candidate of [forward, reverse]) {
    assert.equal(candidate.score, 11);
    assert.equal(candidate.category, 'risk');
    assert.equal(candidate.atMe, true);
    assert.equal(candidate.reasons.filter(reason => reason.startsWith('@我')).length, 1);
    assert.equal(candidate.reasons.filter(reason => reason.startsWith('强请求词')).length, 1);
    assert.equal(candidate.reasons.filter(reason => reason.startsWith('行动词')).length, 1);
    assert.equal(candidate.reasons.filter(reason => reason.startsWith('截止时间')).length, 1);
    assert.equal(candidate.reasons.filter(reason => reason.startsWith('风险词')).length, 1);
    assert.equal(candidate.reasons.filter(reason => reason.startsWith('机会词')).length, 1);
    assert.deepEqual(new Set(candidate.eventTypes), new Set([
      'user_im_message_receive_group_all',
      'user_im_message_receive_at'
    ]));
    assert.deepEqual(new Set(candidate.eventIds), new Set(['event-all', 'event-at']));
  }
  assert.deepEqual(
    {
      score: forward.score,
      category: forward.category,
      reasons: forward.reasons,
      dueHint: forward.dueHint
    },
    {
      score: reverse.score,
      category: reverse.category,
      reasons: reverse.reasons,
      dueHint: reverse.dueHint
    }
  );
});

test('missing or invalid customer-group snapshot never archives valid events', () => {
  const { processOnce } = loadSubject();
  for (const snapshot of ['{broken json', JSON.stringify({ conversations: [] }), JSON.stringify({ groups: [] })]) {
    const ws = makeWorkspace();
    writeEvent(ws.eventsDir, '01-event.json', event({ content: '请确认客户方案' }));
    fs.writeFileSync(ws.dingtalkFile, snapshot);
    const oldSnapshot = { version: 1, updatedAt: 'old', listener: {}, stats: {}, candidates: [] };
    fs.writeFileSync(path.join(ws.outputDir, 'dingtalk-todos.json'), JSON.stringify(oldSnapshot));
    fs.writeFileSync(path.join(ws.outputDir, 'dingtalk-todos.js'), 'window.__DINGTALK_TODOS__ = {"version":1};\n');

    assert.throws(
      () => processOnce({ ...ws, now: () => FIXED_NOW }),
      /dingtalk_snapshot_unavailable/
    );
    assert.equal(fs.existsSync(path.join(ws.eventsDir, '01-event.json')), true);
    assert.equal(fs.existsSync(path.join(ws.eventsDir, 'processed', '01-event.json')), false);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(ws.outputDir, 'dingtalk-todos.json'), 'utf8')), oldSnapshot);
  }
});

test('watch startup with unavailable customer snapshot preserves old state and snapshots', () => {
  const { watch } = loadSubject();
  const ws = makeWorkspace();
  fs.writeFileSync(ws.dingtalkFile, '{broken json');
  const oldState = { version: 1, listenerStatus: 'windowed', privateCandidates: [{ id: 'private-old' }] };
  const oldJson = { version: 1, updatedAt: 'old', listener: { status: 'windowed' }, stats: {}, candidates: [{ id: 'public-old' }] };
  const oldJs = 'window.__DINGTALK_TODOS__ = {"version":1,"candidates":[{"id":"public-old"}]};\n';
  fs.writeFileSync(ws.stateFile, JSON.stringify(oldState));
  fs.writeFileSync(path.join(ws.outputDir, 'dingtalk-todos.json'), JSON.stringify(oldJson));
  fs.writeFileSync(path.join(ws.outputDir, 'dingtalk-todos.js'), oldJs);
  let closed = false;

  assert.throws(() => watch({
    ...ws,
    fsWatch() { return { on() { return this; }, close() { closed = true; } }; },
    signalProcess: { once() {}, removeListener() {} },
    statusWriter() {},
    onProcessError() {}
  }), /dingtalk_snapshot_unavailable/);

  assert.equal(closed, true);
  assert.deepEqual(JSON.parse(fs.readFileSync(ws.stateFile, 'utf8')), oldState);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(ws.outputDir, 'dingtalk-todos.json'), 'utf8')), oldJson);
  assert.equal(fs.readFileSync(path.join(ws.outputDir, 'dingtalk-todos.js'), 'utf8'), oldJs);
});

test('partial event files remain retryable and read errors are deduplicated per file', () => {
  const { processOnce } = loadSubject();
  const ws = makeWorkspace();
  const file = '01-partial.json';
  writeEvent(ws.eventsDir, file, '{"type":"user_im_message_receive_group_all"');
  const options = { ...ws, now: () => FIXED_NOW };

  const first = processOnce(options);
  assert.equal(first.processedFiles, 0);
  assert.equal(first.state.processedFiles.includes(file), false);
  assert.equal(fs.existsSync(path.join(ws.eventsDir, file)), true);
  assert.equal(first.state.counters.errors, 1);
  assert.equal(first.state.ledger.filter(item => item.file === file && item.kind === 'read_error').length, 1);

  const second = processOnce(options);
  assert.equal(second.state.counters.errors, 1);
  assert.equal(second.state.ledger.filter(item => item.file === file && item.kind === 'read_error').length, 1);

  writeEvent(ws.eventsDir, file, event({ content: '请确认修复结果' }));
  const third = processOnce(options);
  assert.equal(third.snapshot.candidates.length, 1);
  assert.equal(third.state.processedFiles.includes(file), true);
});

test('bad event files do not consume maxEvents success capacity', () => {
  const { processOnce } = loadSubject();
  const ws = makeWorkspace();
  writeEvent(ws.eventsDir, '00-broken.json', '{not valid json');
  writeEvent(ws.eventsDir, '01-valid.json', event({ content: '请确认坏文件后仍处理' }));

  const result = processOnce({ ...ws, now: () => FIXED_NOW, maxEvents: 1 });

  assert.equal(result.processedFiles, 1);
  assert.equal(result.snapshot.candidates.length, 1);
  assert.equal(fs.existsSync(path.join(ws.eventsDir, '00-broken.json')), true);
  assert.equal(fs.existsSync(path.join(ws.eventsDir, '01-valid.json')), false);
  assert.equal(fs.existsSync(path.join(ws.eventsDir, 'processed', '01-valid.json')), true);
  assert.equal(result.state.ledger.some(item => item.file === '00-broken.json' && item.kind === 'read_error'), true);
});

test('successful files are archived and root files are processed even after audit FIFO eviction', () => {
  const { processOnce } = loadSubject();
  const ws = makeWorkspace();
  fs.writeFileSync(ws.stateFile, JSON.stringify({ processedFiles: ['01-reused.json', 'old.json'] }));
  writeEvent(ws.eventsDir, '01-reused.json', event({ content: '请确认归档结果' }));

  const result = processOnce({ ...ws, now: () => FIXED_NOW, stateLimit: 1 });

  assert.equal(result.snapshot.candidates.length, 1);
  assert.equal(fs.existsSync(path.join(ws.eventsDir, '01-reused.json')), false);
  assert.equal(fs.existsSync(path.join(ws.eventsDir, 'processed', '01-reused.json')), true);
  assert.deepEqual(fs.readdirSync(ws.eventsDir), ['processed']);
  assert.deepEqual(result.state.processedFiles, ['01-reused.json']);
});

test('archive failure keeps the root event retryable without persisting successful state', () => {
  const { processOnce } = loadSubject();
  const ws = makeWorkspace();
  writeEvent(ws.eventsDir, '01-event.json', event({ content: '请确认归档结果' }));

  const result = processOnce({
    ...ws,
    now: () => FIXED_NOW,
    archiveFile: () => { throw new Error('EXDEV'); }
  });

  assert.equal(result.processedFiles, 0);
  assert.equal(fs.existsSync(path.join(ws.eventsDir, '01-event.json')), true);
  assert.deepEqual(result.state.processedFiles, []);
  assert.deepEqual(result.state.dedupeKeys, []);
  assert.equal(result.snapshot.candidates.length, 0);
  assert.equal(result.state.ledger.some(item => item.kind === 'archive_error'), true);
});

test('post-archive snapshot preparation failures restore the event and all prior files', async t => {
  const { processOnce } = loadSubject();
  for (const failure of [
    { name: 'build snapshot', option: 'buildSnapshotFn' },
    { name: 'capture backups', option: 'captureFilesFn' }
  ]) {
    await t.test(failure.name, () => {
      const ws = makeWorkspace();
      const file = `01-${failure.option}.json`;
      const jsonPath = path.join(ws.outputDir, 'dingtalk-todos.json');
      const jsPath = path.join(ws.outputDir, 'dingtalk-todos.js');
      const oldJson = '{"sentinel":"old-json","candidates":[]}\n';
      const oldJs = 'window.__DINGTALK_TODOS__ = {"sentinel":"old-js","candidates":[]};\n';
      const oldState = '{"listenerStatus":"stopped","sentinel":"old-state"}\n';
      fs.writeFileSync(jsonPath, oldJson);
      fs.writeFileSync(jsPath, oldJs);
      fs.writeFileSync(ws.stateFile, oldState);
      writeEvent(ws.eventsDir, file, event({ content: '请确认准备阶段事务回滚' }));

      assert.throws(
        () => processOnce({
          ...ws,
          now: () => FIXED_NOW,
          [failure.option]() { throw new Error(`${failure.name} failed`); }
        }),
        error => error && error.code === 'transaction_commit_failed'
      );

      assert.equal(fs.existsSync(path.join(ws.eventsDir, file)), true);
      assert.equal(fs.existsSync(path.join(ws.eventsDir, 'processed', file)), false);
      assert.equal(fs.readFileSync(jsonPath, 'utf8'), oldJson);
      assert.equal(fs.readFileSync(jsPath, 'utf8'), oldJs);
      assert.equal(fs.readFileSync(ws.stateFile, 'utf8'), oldState);
    });
  }
});

test('snapshot commit failure rolls an archived event back so a later run can retry it', () => {
  const { processOnce } = loadSubject();
  const ws = makeWorkspace();
  const file = '01-snapshot-failure.json';
  writeEvent(ws.eventsDir, file, event({ content: '请确认快照事务回滚' }));

  assert.throws(
    () => processOnce({
      ...ws,
      now: () => FIXED_NOW,
      writeSnapshotFn() { throw new Error('snapshot disk full'); }
    }),
    error => error && error.code === 'transaction_commit_failed'
  );
  assert.equal(fs.existsSync(path.join(ws.eventsDir, file)), true);
  assert.equal(fs.existsSync(path.join(ws.eventsDir, 'processed', file)), false);
  assert.equal(fs.existsSync(ws.stateFile), false);

  const retried = processOnce({ ...ws, now: () => FIXED_NOW });
  assert.equal(retried.processedFiles, 1);
  assert.equal(retried.snapshot.candidates.length, 1);
});

test('state commit failure restores snapshots and the archived event before retry', () => {
  const { processOnce } = loadSubject();
  const ws = makeWorkspace();
  const file = '01-state-failure.json';
  writeEvent(ws.eventsDir, file, event({ content: '请确认状态事务回滚' }));

  assert.throws(
    () => processOnce({
      ...ws,
      now: () => FIXED_NOW,
      writeStateFn() { throw new Error('state disk full'); }
    }),
    error => error && error.code === 'transaction_commit_failed'
  );
  assert.equal(fs.existsSync(path.join(ws.eventsDir, file)), true);
  assert.equal(fs.existsSync(path.join(ws.eventsDir, 'processed', file)), false);
  assert.equal(fs.existsSync(path.join(ws.outputDir, 'dingtalk-todos.json')), false);
  assert.equal(fs.existsSync(path.join(ws.outputDir, 'dingtalk-todos.js')), false);
  assert.equal(fs.existsSync(ws.stateFile), false);

  const retried = processOnce({ ...ws, now: () => FIXED_NOW });
  assert.equal(retried.processedFiles, 1);
  assert.equal(retried.snapshot.candidates.length, 1);
});

test('archive rollback failure is fatal and never reports transaction success', () => {
  const { processOnce } = loadSubject();
  const ws = makeWorkspace();
  const file = '01-fatal-rollback.json';
  writeEvent(ws.eventsDir, file, event({ content: '请确认致命回滚' }));

  assert.throws(
    () => processOnce({
      ...ws,
      now: () => FIXED_NOW,
      writeSnapshotFn() { throw new Error('snapshot disk full'); },
      rollbackArchiveFile() { throw new Error('rollback rename failed'); }
    }),
    error => error
      && error.code === 'fatal_transaction_rollback_failed'
      && error.fatal === true
      && /rollback rename failed/.test(error.message)
  );
  assert.equal(fs.existsSync(path.join(ws.eventsDir, file)), false);
  assert.equal(fs.existsSync(path.join(ws.eventsDir, 'processed', file)), true);
});

test('process ignores non-customer and malformed events, records read errors, and rescans idempotently', () => {
  const { processOnce } = loadSubject();
  const ws = makeWorkspace();
  writeEvent(ws.eventsDir, '01-all.json', event({ content: '例行消息' }));
  writeEvent(ws.eventsDir, '02-at.json', event({ type: 'user_im_message_receive_at', event_id: 'event-at', content: '例行消息' }));
  writeEvent(ws.eventsDir, '03-non-customer.json', event({ message_id: 'message-2', event_id: 'event-2', conversation_id: 'cid-pending' }));
  writeEvent(ws.eventsDir, '04-missing.json', event({ message_id: '', event_id: 'event-3' }));
  writeEvent(ws.eventsDir, '05-broken.json', '{not valid json');

  const options = { ...ws, now: () => FIXED_NOW };
  const first = processOnce(options);
  assert.equal(first.snapshot.candidates.length, 1);
  assert.equal(first.snapshot.candidates[0].atMe, true);
  assert.deepEqual(first.snapshot.stats, {
    candidates: 1,
    high: 0,
    medium: 0,
    low: 1,
    ignored: 2,
    duplicates: 1,
    errors: 1
  });
  assert.equal(first.state.ledger.some(item => item.kind === 'read_error' && item.file === '05-broken.json'), true);

  const second = processOnce(options);
  assert.deepEqual(second.snapshot.stats, first.snapshot.stats);
  assert.deepEqual(second.snapshot.candidates, first.snapshot.candidates);
  assert.equal(second.state.processedFiles.length, 4);
  assert.equal(fs.existsSync(path.join(ws.eventsDir, '05-broken.json')), true);
  assert.equal(second.state.ledger.filter(item => item.file === '05-broken.json').length, 1);
});

test('unique process locks reject two live consumers, reclaim a legacy dead lock, and release only self', () => {
  const { processOnce } = loadSubject();
  const live = makeWorkspace();
  const livePrefix = `${live.stateFile}.lock`;
  const liveLocks = [
    `${livePrefix}.${process.pid}-active-a`,
    `${livePrefix}.${process.pid}-active-b`
  ];
  for (const lock of liveLocks) {
    fs.writeFileSync(lock, JSON.stringify({ pid: process.pid, timestamp: FIXED_NOW }));
  }
  assert.throws(
    () => processOnce({ ...live, now: () => FIXED_NOW }),
    error => error && error.code === 'consumer_locked' && error.message === 'consumer_locked'
  );
  assert.deepEqual(liveLocks.map(lock => fs.existsSync(lock)), [true, true]);
  assert.deepEqual(
    fs.readdirSync(live.dir).filter(name => name.startsWith('state.json.lock')).sort(),
    liveLocks.map(lock => path.basename(lock)).sort()
  );

  const stale = makeWorkspace();
  const legacyDeadLock = `${stale.stateFile}.lock`;
  fs.writeFileSync(legacyDeadLock, JSON.stringify({ pid: 999999, timestamp: '2020-01-01T00:00:00.000Z' }));
  writeEvent(stale.eventsDir, '01-event.json', event({ content: '请确认锁回收' }));
  const result = processOnce({ ...stale, now: () => FIXED_NOW });
  assert.equal(result.snapshot.candidates.length, 1);
  assert.equal(fs.existsSync(legacyDeadLock), false);
  assert.deepEqual(fs.readdirSync(stale.dir).filter(name => name.startsWith('state.json.lock')), []);
  assert.deepEqual(fs.readdirSync(stale.outputDir).filter(name => name.includes('.tmp')), []);

  const source = fs.readFileSync(subjectPath, 'utf8');
  assert.match(source, /process\.pid/);
  assert.match(source, /randomBytes/);
  assert.doesNotMatch(source, /unlinkSync\(lockFile\)[\s\S]{0,120}create\(\)/);
});

test('consumer lock metadata write failure closes and removes only its own unique lock', () => {
  const { processOnce } = loadSubject();
  const ws = makeWorkspace();
  const originalWriteFileSync = fs.writeFileSync;
  fs.writeFileSync = function (target, ...args) {
    if (typeof target === 'number') throw new Error('lock metadata write failed');
    return originalWriteFileSync.call(fs, target, ...args);
  };
  try {
    assert.throws(() => processOnce({ ...ws, now: () => FIXED_NOW }), /lock metadata write failed/);
  } finally {
    fs.writeFileSync = originalWriteFileSync;
  }

  assert.deepEqual(fs.readdirSync(ws.dir).filter(name => name.startsWith('state.json.lock')), []);
});

test('empty stale unique locks are reclaimed only when their filename proves a dead pid', () => {
  const { processOnce } = loadSubject();
  const reclaimable = makeWorkspace();
  const staleUniqueLock = `${reclaimable.stateFile}.lock.999999-empty`;
  fs.writeFileSync(staleUniqueLock, '');
  fs.utimesSync(staleUniqueLock, new Date('2020-01-01T00:00:00.000Z'), new Date('2020-01-01T00:00:00.000Z'));
  assert.doesNotThrow(() => processOnce({ ...reclaimable, now: () => FIXED_NOW }));
  assert.equal(fs.existsSync(staleUniqueLock), false);

  const undecidable = makeWorkspace();
  const opaqueLock = `${undecidable.stateFile}.lock.opaque-owner`;
  fs.writeFileSync(opaqueLock, '');
  fs.utimesSync(opaqueLock, new Date('2020-01-01T00:00:00.000Z'), new Date('2020-01-01T00:00:00.000Z'));
  assert.throws(
    () => processOnce({ ...undecidable, now: () => FIXED_NOW }),
    error => error && error.code === 'consumer_locked'
  );
  assert.equal(fs.existsSync(opaqueLock), true);
});

test('legacy stale-lock cleanup never deletes a live replacement at the same path', () => {
  const { processOnce } = loadSubject();
  const ws = makeWorkspace();
  const legacyLock = `${ws.stateFile}.lock`;
  fs.writeFileSync(legacyLock, JSON.stringify({ pid: 999999, timestamp: '2020-01-01T00:00:00.000Z' }));

  const originalRenameSync = fs.renameSync;
  let replacedDuringCleanup = false;
  fs.renameSync = function (source, destination) {
    if (source === legacyLock && !replacedDuringCleanup) {
      replacedDuringCleanup = true;
      fs.writeFileSync(legacyLock, JSON.stringify({ pid: process.pid, timestamp: FIXED_NOW }));
    }
    return originalRenameSync.call(fs, source, destination);
  };
  try {
    assert.throws(
      () => processOnce({ ...ws, now: () => FIXED_NOW }),
      error => error && error.code === 'consumer_locked'
    );
  } finally {
    fs.renameSync = originalRenameSync;
  }

  assert.equal(replacedDuringCleanup, true);
  const survivingLocks = fs.readdirSync(ws.dir)
    .filter(name => name.startsWith('state.json.lock'))
    .map(name => JSON.parse(fs.readFileSync(path.join(ws.dir, name), 'utf8')));
  assert.equal(survivingLocks.some(lock => lock.pid === process.pid), true);
});

test('state keeps private candidate identifiers while public snapshots expose only safe fields', () => {
  const { processOnce } = loadSubject();
  const ws = makeWorkspace();
  writeEvent(ws.eventsDir, '01-private.json', event({
    event_id: 'SENTINEL-EVENT-ID',
    message_id: 'SENTINEL-MESSAGE-ID',
    conversation_id: 'cid-customer',
    sender_open_dingtalk_id: 'SENTINEL-SENDER-ID',
    content: '请确认私有公开字段分离'
  }));

  const result = processOnce({ ...ws, now: () => FIXED_NOW });
  assert.equal(result.state.privateCandidates.length, 1);
  assert.equal(result.state.privateCandidates[0].messageId, 'SENTINEL-MESSAGE-ID');
  assert.equal(result.state.privateCandidates[0].eventId, 'SENTINEL-EVENT-ID');
  assert.equal(result.state.privateCandidates[0].conversationId, 'cid-customer');
  assert.equal(result.state.privateCandidates[0].senderOpenDingTalkId, 'SENTINEL-SENDER-ID');

  const serialized = JSON.stringify(result.snapshot);
  for (const forbidden of [
    'SENTINEL-MESSAGE-ID',
    'SENTINEL-EVENT-ID',
    'SENTINEL-SENDER-ID',
    'cid-customer',
    ws.eventsDir,
    'dedupeKey',
    'messageId',
    'eventId',
    'eventIds',
    'eventTypes',
    'conversationId',
    'senderOpenDingTalkId',
    'evidence',
    'eligible'
  ]) {
    assert.equal(serialized.includes(forbidden), false, `${forbidden} must stay private`);
  }
  assert.match(result.snapshot.candidates[0].id, /^dt-[a-f0-9]{20}$/);
});

test('legacy public candidates migrate into private state before safe snapshot rewrite', () => {
  const { processOnce } = loadSubject();
  const ws = makeWorkspace();
  const legacy = {
    id: 'dt-safe-id',
    dedupeKey: 'message:legacy-secret-message',
    messageId: 'legacy-secret-message',
    eventId: 'legacy-secret-event',
    conversationId: 'legacy-secret-conversation',
    senderOpenDingTalkId: 'legacy-secret-sender',
    groupName: 'ACME 客户群',
    customerKeys: ['ACME'],
    customer: 'ACME',
    title: '[ACME] 请确认迁移',
    category: 'request',
    priority: 'medium',
    score: 3,
    reasons: ['强请求词（请确认） +2', '行动词（确认） +1'],
    sender: '客户张三',
    contentSummary: '请确认迁移',
    dueHint: '',
    sourceAt: '2026-10-12T07:30:00.000Z',
    atMe: false,
    status: 'candidate',
    createdAt: '2026-10-12T07:30:00.000Z'
  };
  fs.writeFileSync(path.join(ws.outputDir, 'dingtalk-todos.json'), JSON.stringify({ candidates: [legacy] }));

  const result = processOnce({ ...ws, now: () => FIXED_NOW });
  assert.equal(result.state.privateCandidates[0].dedupeKey, legacy.dedupeKey);
  assert.equal(result.snapshot.candidates[0].contentSummary, '请确认迁移');
  assert.equal(JSON.stringify(result.snapshot).includes('legacy-secret'), false);
});

test('snapshots redact sensitive material, cap summaries, preserve user status, and write matching JSON and JS atomically', () => {
  const { processOnce } = loadSubject();
  const ws = makeWorkspace();
  writeEvent(ws.eventsDir, '01-sensitive.json', event({
    content: JSON.stringify({
      text: '请跟进并回复 ' + 'A'.repeat(550) + ' token=top-secret authorization=Bearer-abc',
      password: 'hunter2',
      token: 'nested-secret',
      clientSecret: 'nested-client-secret',
      stdout: 'nested-stdout'
    })
  }));

  const first = processOnce({ ...ws, now: () => FIXED_NOW });
  const candidate = first.snapshot.candidates[0];
  assert.ok(candidate.contentSummary.length <= 500);
  const serialized = JSON.stringify(first.snapshot);
  for (const secret of ['top-secret', 'hunter2', 'Bearer-abc', 'nested-secret', 'nested-client-secret', 'nested-stdout']) {
    assert.equal(serialized.includes(secret), false, `${secret} must not enter the snapshot`);
  }
  candidate.status = 'confirmed';
  candidate.userNote = '人工已确认';
  fs.writeFileSync(path.join(ws.outputDir, 'dingtalk-todos.json'), JSON.stringify(first.snapshot));
  writeEvent(ws.eventsDir, '02-at.json', event({ type: 'user_im_message_receive_at', event_id: 'event-at' }));

  const second = processOnce({ ...ws, now: () => FIXED_NOW });
  assert.equal(second.snapshot.candidates[0].status, 'confirmed');
  assert.equal(second.snapshot.candidates[0].userNote, '人工已确认');
  const jsonPath = path.join(ws.outputDir, 'dingtalk-todos.json');
  const jsPath = path.join(ws.outputDir, 'dingtalk-todos.js');
  const jsonSnapshot = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
  const jsSource = fs.readFileSync(jsPath, 'utf8');
  assert.match(jsSource, /^window\.__DINGTALK_TODOS__ = /);
  assert.deepEqual(JSON.parse(jsSource.replace(/^window\.__DINGTALK_TODOS__ = /, '').replace(/;\s*$/, '')), jsonSnapshot);
  assert.equal(fs.existsSync(jsonPath + '.tmp'), false);
  assert.equal(fs.existsSync(jsPath + '.tmp'), false);
});

test('candidate and state retention use descending source time and FIFO caps', () => {
  const { capCandidates, capStateList } = loadSubject();
  const candidates = Array.from({ length: 520 }, (_, index) => ({
    id: `candidate-${index}`,
    sourceAt: new Date(Date.parse(FIXED_NOW) + index * 1000).toISOString()
  }));
  const values = Array.from({ length: 5020 }, (_, index) => `value-${index}`);

  const cappedCandidates = capCandidates(candidates);
  assert.equal(cappedCandidates.length, 500);
  assert.equal(cappedCandidates[0].id, 'candidate-519');
  assert.equal(cappedCandidates.at(-1).id, 'candidate-20');
  const cappedState = capStateList(values);
  assert.equal(cappedState.length, 5000);
  assert.equal(cappedState[0], 'value-20');
  assert.equal(cappedState.at(-1), 'value-5019');
});

test('process supports explicit windowed listener status without overwriting status by default', () => {
  const { parseArgs, processOnce, statusSummary } = loadSubject();
  const ws = makeWorkspace();
  fs.writeFileSync(ws.stateFile, JSON.stringify({ listenerStatus: 'listening' }));

  const unchanged = processOnce({ ...ws, now: () => FIXED_NOW });
  assert.equal(unchanged.state.listenerStatus, 'listening');
  assert.equal(unchanged.snapshot.listener.status, 'listening');

  const args = parseArgs(['--listener-status', 'windowed']);
  assert.equal(args.listenerStatus, 'windowed');
  const windowed = processOnce({ ...ws, ...args, now: () => FIXED_NOW });
  assert.equal(windowed.state.listenerStatus, 'windowed');
  assert.equal(windowed.snapshot.listener.status, 'windowed');
  assert.equal(statusSummary(ws).listenerStatus, 'windowed');
});

test('listener status updates share the consumer lock and cannot overwrite private candidates', () => {
  const { updateListenerStatus } = loadSubject();
  const ws = makeWorkspace();
  const original = {
    listenerStatus: 'listening',
    privateCandidates: [{
      id: 'dt-private',
      dedupeKey: 'message:PRIVATE-SENTINEL',
      contentSummary: '请确认保留私有候选',
      sourceAt: FIXED_NOW
    }]
  };
  fs.writeFileSync(ws.stateFile, `${JSON.stringify(original, null, 2)}\n`);
  const before = fs.readFileSync(ws.stateFile, 'utf8');
  const activeLock = `${ws.stateFile}.lock.${process.pid}-status-owner`;
  fs.writeFileSync(activeLock, JSON.stringify({ pid: process.pid, timestamp: FIXED_NOW }));

  assert.throws(
    () => updateListenerStatus({ ...ws, now: () => FIXED_NOW }, 'stopped'),
    error => error && error.code === 'consumer_locked'
  );
  assert.equal(fs.readFileSync(ws.stateFile, 'utf8'), before);
  assert.equal(fs.existsSync(activeLock), true);
  assert.deepEqual(
    fs.readdirSync(ws.dir).filter(name => name.startsWith('state.json.lock')).sort(),
    [path.basename(activeLock)]
  );
});

test('watch registers before initial scan, rescans periodically, catches failures, and stops on errors or signals', () => {
  const source = fs.readFileSync(subjectPath, 'utf8');
  const watchStart = source.indexOf('function watch(options');
  const watchSource = source.slice(watchStart, source.indexOf('function printHelp', watchStart));
  assert.ok(watchSource.indexOf('watcher = fsWatch(') < watchSource.indexOf('const initialSucceeded = consume();'));
  assert.match(watchSource, /setIntervalFn/);
  assert.match(watchSource, /watcher\.on\('error'/);

  const { watch } = loadSubject();
  const ws = makeWorkspace();
  const calls = [];
  const failures = [];
  const fatals = [];
  const signals = {};
  let watchCallback;
  let watcherError;
  let intervalCallback;
  let failScans = false;
  const fakeWatcher = {
    on(name, callback) { if (name === 'error') watcherError = callback; return this; },
    close() { calls.push('close'); }
  };
  const signalProcess = {
    once(name, callback) { signals[name] = callback; },
    removeListener(name, callback) { if (signals[name] === callback) delete signals[name]; }
  };
  const options = {
    ...ws,
    scanIntervalMs: 1234,
    fsWatch(dir, callback) { calls.push('watch'); watchCallback = callback; return fakeWatcher; },
    processOnceFn() { calls.push('scan'); if (failScans) throw new Error('scan failed'); },
    updateListenerStatusFn(opts, status) { calls.push(`status:${status}`); return { snapshot: { stats: {} } }; },
    setTimeoutFn(callback) { callback(); return 1; },
    clearTimeoutFn() {},
    setIntervalFn(callback, delay) { calls.push(`interval:${delay}`); if (delay === 1234) intervalCallback = callback; return 2; },
    clearIntervalFn() { calls.push('clear-interval'); },
    signalProcess,
    statusWriter() {},
    onProcessError(error) { failures.push(error.message); },
    onFatal(error) { fatals.push(error); }
  };

  watch(options);
  assert.deepEqual(calls.slice(0, 4), ['watch', 'scan', 'status:listening', 'interval:1234']);
  failScans = true;
  assert.doesNotThrow(() => watchCallback());
  assert.doesNotThrow(() => intervalCallback());
  assert.deepEqual(failures, ['scan failed', 'scan failed']);
  watcherError(new Error('watch failed'));
  assert.equal(calls.includes('status:stopped'), true);
  assert.equal(calls.includes('close'), true);
  assert.equal(fatals.length, 1);
  assert.equal(fatals[0].message, 'watch failed');

  const signalCalls = [];
  const signalWatcher = { on() { return this; }, close() { signalCalls.push('close'); } };
  const signalHandlers = {};
  watch({
    ...ws,
    fsWatch() { return signalWatcher; },
    processOnceFn() {},
    updateListenerStatusFn(opts, status) { signalCalls.push(status); return { snapshot: { stats: {} } }; },
    setIntervalFn() { return 3; },
    clearIntervalFn() {},
    signalProcess: {
      once(name, callback) { signalHandlers[name] = callback; },
      removeListener() {}
    },
    statusWriter() {}
  });
  signalHandlers.SIGTERM();
  assert.deepEqual(signalCalls, ['listening', 'close', 'stopped']);
});

test('watch startup failures stop cleanly without publishing listening or leaking locks', () => {
  const { watch } = loadSubject();

  const initial = makeWorkspace();
  const initialCalls = [];
  const initialErrors = [];
  const initialWatcher = {
    on() { return this; },
    close() { initialCalls.push('close'); }
  };
  assert.throws(() => watch({
    ...initial,
    fsWatch() { initialCalls.push('watch'); return initialWatcher; },
    processOnceFn() { initialCalls.push('scan'); throw new Error('initial scan failed'); },
    updateListenerStatusFn(opts, status) { initialCalls.push(`status:${status}`); return { snapshot: { stats: {} } }; },
    setIntervalFn() { initialCalls.push('interval'); return 1; },
    clearIntervalFn() { initialCalls.push('clear-interval'); },
    signalProcess: { once() {}, removeListener() {} },
    statusWriter() {},
    onProcessError(error) { initialErrors.push(error.message); }
  }), /initial scan failed/);
  assert.deepEqual(initialCalls, ['watch', 'scan', 'close', 'status:stopped']);
  assert.deepEqual(initialErrors, ['initial scan failed']);
  assert.deepEqual(fs.readdirSync(initial.dir).filter(name => name.startsWith('state.json.lock')), []);

  const status = makeWorkspace();
  const statusCalls = [];
  const statusWatcher = { on() { return this; }, close() { statusCalls.push('close'); } };
  assert.throws(() => watch({
    ...status,
    fsWatch() { statusCalls.push('watch'); return statusWatcher; },
    processOnceFn() { statusCalls.push('scan'); },
    updateListenerStatusFn(opts, listenerStatus) {
      statusCalls.push(`status:${listenerStatus}`);
      if (listenerStatus === 'listening') throw new Error('initial status failed');
      return { snapshot: { stats: {} } };
    },
    signalProcess: { once() {}, removeListener() {} },
    statusWriter() {},
    onProcessError() {}
  }), /initial status failed/);
  assert.deepEqual(statusCalls, ['watch', 'scan', 'status:listening', 'close', 'status:stopped']);
  assert.deepEqual(fs.readdirSync(status.dir).filter(name => name.startsWith('state.json.lock')), []);

  const watching = makeWorkspace();
  const watchingCalls = [];
  assert.throws(() => watch({
    ...watching,
    fsWatch() { watchingCalls.push('watch'); throw new Error('fs watch failed'); },
    updateListenerStatusFn(opts, listenerStatus) {
      watchingCalls.push(`status:${listenerStatus}`);
      return { snapshot: { stats: {} } };
    },
    signalProcess: { once() {}, removeListener() {} },
    statusWriter() {},
    onProcessError() {}
  }), /fs watch failed/);
  assert.deepEqual(watchingCalls, ['watch', 'status:stopped']);
  assert.deepEqual(fs.readdirSync(watching.dir).filter(name => name.startsWith('state.json.lock')), []);
});

test('fatal transaction rollback failures stop a running watcher and reach the main fatal channel', () => {
  const { watch } = loadSubject();
  const ws = makeWorkspace();
  const calls = [];
  const fatals = [];
  let intervalCallback;
  let shouldFail = false;
  const fatal = Object.assign(new Error('rollback could not restore event'), {
    code: 'fatal_transaction_rollback_failed',
    fatal: true
  });

  watch({
    ...ws,
    fsWatch() {
      return { on() { return this; }, close() { calls.push('close'); } };
    },
    processOnceFn() {
      calls.push('scan');
      if (shouldFail) throw fatal;
    },
    updateListenerStatusFn(opts, status) {
      calls.push(`status:${status}`);
      return { snapshot: { stats: {} } };
    },
    setIntervalFn(callback, delay) { if (delay === 600000) return 2; intervalCallback = callback; return 1; },
    clearIntervalFn() { calls.push('clear-interval'); },
    signalProcess: { once() {}, removeListener() {} },
    statusWriter() {},
    onProcessError(error) { calls.push(`error:${error.code}`); },
    onFatal(error) { fatals.push(error); }
  });
  shouldFail = true;
  assert.doesNotThrow(() => intervalCallback());

  assert.deepEqual(fatals, [fatal]);
  assert.equal(calls.includes('close'), true);
  assert.equal(calls.includes('status:stopped'), true);
  assert.equal(calls.filter(call => call === 'scan').length, 2);
});

test('CLI watch exits nonzero when its initial consume fails and persists stopped status', () => {
  const ws = makeWorkspace();
  const jsonTarget = path.join(ws.outputDir, 'dingtalk-todos.json');
  fs.mkdirSync(jsonTarget);
  writeEvent(ws.eventsDir, '01-event.json', event({ content: '请确认 CLI 初始失败' }));

  const child = spawnSync(process.execPath, [
    subjectPath,
    'watch',
    '--events-dir', ws.eventsDir,
    '--dingtalk-file', ws.dingtalkFile,
    '--output-dir', ws.outputDir,
    '--state-file', ws.stateFile
  ], { encoding: 'utf8', timeout: 5000 });

  assert.equal(child.status, 1, `stdout=${child.stdout}\nstderr=${child.stderr}`);
  assert.equal(child.signal, null);
  assert.equal(JSON.parse(fs.readFileSync(ws.stateFile, 'utf8')).listenerStatus, 'stopped');
});

test('realtime page labels windowed and stale states and escapes every candidate field', () => {
  const source = fs.readFileSync(pageScriptPath, 'utf8');
  let boot;
  const elements = new Map();
  const makeElement = id => ({
    id,
    innerHTML: '',
    textContent: '',
    value: id === 'dt-rt-filter' ? 'all' : '',
    addEventListener() {},
    querySelectorAll() { return []; }
  });
  const document = {
    getElementById(id) {
      if (!elements.has(id)) elements.set(id, makeElement(id));
      return elements.get(id);
    }
  };
  const escapeHtml = value => String(value == null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
  const malicious = '<img src=x onerror="globalThis.__xss=1">';
  const now = Date.parse(FIXED_NOW);
  const window = {
    __SA_TEST__: true,
    __DINGTALK_TODOS__: {
      listener: {
        status: 'windowed',
        lastEventAt: FIXED_NOW,
        lastProcessedAt: new Date(now - 60_000).toISOString(),
        matchedCustomerGroups: 1
      },
      stats: { candidates: 1, high: 0 },
      candidates: [{
        id: 'dt-safe',
        customer: malicious,
        customerKeys: [malicious],
        groupName: malicious,
        sender: malicious,
        title: malicious,
        contentSummary: malicious,
        category: malicious,
        priority: malicious,
        reasons: [malicious],
        dueHint: malicious,
        sourceAt: FIXED_NOW,
        atMe: false
      }]
    },
    SA: {
      esc: escapeHtml,
      boot(callback) { boot = callback; },
      relAge() { return { text: '刚刚' }; },
      relAgeMs() { return { text: '刚刚' }; },
      openCust() {},
      CUST_META: {},
      /* 客户 chip 现在走原子组件；vm 沙箱只喂页面用到的契约 */
      atom: { custChip(key, o) { o = o || {}; return '<button class="cchip' + (o.cls ? ' ' + o.cls : '') + '" data-cust="' + escapeHtml(key) + '">' + escapeHtml(o.label || key) + '</button>'; } }
    }
  };
  const context = { window, document, Date: class extends Date {
    static now() { return now; }
  } };
  vm.runInNewContext(source, context);
  assert.equal(typeof window.__DINGTALK_PAGE_TEST__.renderRealtimeTodos, 'function');
  window.__DINGTALK_PAGE_TEST__.renderRealtimeTodos();
  assert.equal(elements.get('dt-rt-status').textContent, '窗口采集');
  const html = elements.get('dt-rt-list').innerHTML;
  assert.equal(html.includes(malicious), false);
  assert.match(html, /&lt;img/);

  window.__DINGTALK_TODOS__.listener.status = 'listening';
  window.__DINGTALK_TODOS__.listener.lastProcessedAt = new Date(now - 6 * 60_000).toISOString();
  window.__DINGTALK_PAGE_TEST__.renderRealtimeTodos();
  assert.equal(elements.get('dt-rt-status').textContent, '监听陈旧');
  assert.equal(typeof boot, 'function');
});

test('page contract loads the candidate snapshot and exposes read-only realtime filters without internal ids', () => {
  const html = fs.readFileSync(pagePath, 'utf8');
  const script = fs.readFileSync(pageScriptPath, 'utf8');
  const realtimeHeading = html.indexOf('<h3>实时待办候选');
  const ledgerHeading = html.indexOf('id="dt-group-body"');
  const oldAnalysisHeading = html.indexOf('客户与协作会话');

  assert.match(html, /\.\.\/data\/dingtalk-todos\.js[^>]+__DINGTALK_TODOS_ERR__/);
  assert.ok(ledgerHeading >= 0 && realtimeHeading > ledgerHeading && realtimeHeading < oldAnalysisHeading);
  for (const id of ['dt-rt-status', 'dt-rt-last-event', 'dt-rt-groups', 'dt-rt-candidates', 'dt-rt-high', 'dt-rt-filter', 'dt-rt-q', 'dt-rt-list']) {
    assert.match(html, new RegExp(`id="${id}"`));
  }
  for (const label of ['全部', '高优先', '风险', '机会', '@我']) assert.match(html, new RegExp(label));
  assert.match(script, /候选需人工确认/);
  assert.match(script, /all-group \+ at-me/);
  assert.match(script, /CID/);
  assert.match(script, /窗口采集/);
  assert.match(script, /否定\/完成/);
  assert.match(script, /候选摘要[^。]*dingtalk-todos\.json[^。]*dingtalk-todos\.js[^。]*私有[^。]*state[^。]*gitignore/);
  assert.doesNotMatch(script, /消息正文仅落本机[^。]*data\/dingtalk\.js/);
  assert.doesNotMatch(html + script, /同步钉钉|创建钉钉待办|dws todo/);
  assert.doesNotMatch(script, /messageId|senderOpenDingTalkId|conversationId/);
});

test('public snapshot example excludes private listener paths and candidate identifiers', () => {
  const example = JSON.parse(fs.readFileSync(snapshotExamplePath, 'utf8'));
  assert.equal(Object.hasOwn(example.listener, 'eventsDir'), false);
  const serialized = JSON.stringify(example);
  for (const key of ['dedupeKey', 'messageId', 'eventId', 'conversationId', 'senderOpenDingTalkId']) {
    assert.equal(serialized.includes(key), false);
  }
});

test('gitignore excludes dingtalk atomic temp files and state lock variants', () => {
  const ignore = fs.readFileSync(ignorePath, 'utf8');
  /* data/ 白名单模式：tmp 与 lock 变体统一由 /data/* 覆盖，模板经 !*.example 放行 */
  assert.match(ignore, /^\/data\/\*$/m);
  assert.match(ignore, /^!\/data\/\*\.example$/m);
});

test('package scripts run only the local Node consumer and never dws', () => {
  const packageJson = JSON.parse(fs.readFileSync(packagePath, 'utf8'));
  assert.equal(packageJson.scripts['dingtalk:todo:process'], 'node tools/fetch/dingtalk_realtime_todo.js process');
  assert.equal(packageJson.scripts['dingtalk:todo:watch'], 'node tools/fetch/dingtalk_realtime_todo.js watch');
  assert.equal(JSON.stringify(packageJson.scripts).includes('dws'), false);

  const source = fs.readFileSync(subjectPath, 'utf8');
  assert.doesNotMatch(source, /child_process|spawn\(|execFile\(|execSync\(/);
  const ignore = fs.readFileSync(ignorePath, 'utf8');
  assert.match(ignore, /^\/data\/\*$/m);
});

test('pruneArchivedEvents cleans the processed archive by age and count while ignoring dot files and subdirectories', () => {
  const { pruneArchivedEvents } = loadSubject();
  const now = Date.parse(FIXED_NOW);
  const day = 24 * 60 * 60 * 1000;

  const missing = makeWorkspace();
  assert.deepEqual(pruneArchivedEvents(missing.eventsDir, { nowMs: now }), { deleted: 0, remaining: 0, archived: 0 });

  const ws = makeWorkspace();
  writeEvent(ws.eventsDir, '01-live.json', event());
  const archiveDir = path.join(ws.eventsDir, 'processed');
  fs.mkdirSync(archiveDir);
  const write = (name, ageDays) => {
    const file = path.join(archiveDir, name);
    fs.writeFileSync(file, '{}');
    const at = new Date(now - ageDays * day);
    fs.utimesSync(file, at, at);
  };
  write('08-old.json', 8); /* 超过默认 7 天保留 → 删 */
  write('06-fresh.json', 6.5);
  write('03-new.json', 3);
  fs.mkdirSync(path.join(archiveDir, 'subdir'));
  fs.writeFileSync(path.join(archiveDir, '.hidden'), '{}');

  const result = pruneArchivedEvents(ws.eventsDir, { nowMs: now });
  assert.deepEqual(result, { deleted: 1, remaining: 2, archived: 3 });
  assert.equal(fs.existsSync(path.join(archiveDir, '08-old.json')), false);
  assert.equal(fs.existsSync(path.join(archiveDir, '06-fresh.json')), true);
  assert.equal(fs.existsSync(path.join(archiveDir, '03-new.json')), true);
  assert.equal(fs.existsSync(path.join(archiveDir, 'subdir')), true, '子目录不清理');
  assert.equal(fs.existsSync(path.join(archiveDir, '.hidden')), true, '点文件不清理');
  assert.equal(fs.existsSync(path.join(ws.eventsDir, '01-live.json')), true, '输入收件箱永不删除');

  const capped = makeWorkspace();
  const capDir = path.join(capped.eventsDir, 'processed');
  fs.mkdirSync(capDir);
  for (let index = 0; index < 6; index += 1) {
    const file = path.join(capDir, `f-${index}.json`);
    fs.writeFileSync(file, '{}');
    const at = new Date(now - (index + 1) * day); /* f-0 最新 … f-5 最旧，全部未超龄 */
    fs.utimesSync(file, at, at);
  }
  const capResult = pruneArchivedEvents(capped.eventsDir, { nowMs: now, retentionDays: 7, maxArchived: 3 });
  assert.deepEqual(capResult, { deleted: 3, remaining: 3, archived: 6 });
  assert.equal(fs.existsSync(path.join(capDir, 'f-0.json')), true);
  assert.equal(fs.existsSync(path.join(capDir, 'f-2.json')), true);
  assert.equal(fs.existsSync(path.join(capDir, 'f-3.json')), false, '超量按 mtime 降序保新删旧');
  assert.equal(fs.existsSync(path.join(capDir, 'f-5.json')), false);
});

test('watch prunes the archive at startup and every 10 minutes, and stop clears both intervals', () => {
  const { watch } = loadSubject();
  const ws = makeWorkspace();
  const archiveDir = path.join(ws.eventsDir, 'processed');
  fs.mkdirSync(archiveDir);
  const now = Date.now();
  const stale = path.join(archiveDir, 'stale.json');
  fs.writeFileSync(stale, '{}');
  const at = new Date(now - 30 * 24 * 60 * 60 * 1000);
  fs.utimesSync(stale, at, at);

  const intervals = [];
  const cleared = [];
  const writes = [];
  const signals = {};
  watch({
    ...ws,
    fsWatch() { return { on() { return this; }, close() {} }; },
    processOnceFn() {},
    updateListenerStatusFn() { return { snapshot: { stats: {} } }; },
    setIntervalFn(callback, delay) { intervals.push({ callback, delay }); return intervals.length; },
    clearIntervalFn(id) { cleared.push(id); },
    signalProcess: {
      once(name, callback) { signals[name] = callback; },
      removeListener() {}
    },
    statusWriter(text) { writes.push(text); }
  });

  assert.deepEqual(intervals.map(entry => entry.delay), [5000, 600000], 'consume 5s 扫描 + 归档复查 10 分钟');
  assert.equal(fs.existsSync(stale), false, '启动即清一次超龄归档');
  assert.deepEqual(JSON.parse(writes[0]), { ok: true, pruned: 1, remaining: 0 });

  signals.SIGTERM();
  assert.deepEqual(cleared, [1, 2], 'stop 清掉 consume 与 prune 两个 interval');
});

test('CLI process prunes the archive after processing and reports pruned and archivedRemaining', () => {
  const subject = loadSubject();
  const ws = makeWorkspace();
  const archiveDir = path.join(ws.eventsDir, 'processed');
  fs.mkdirSync(archiveDir);
  const now = Date.now();
  const stale = path.join(archiveDir, 'old.json');
  fs.writeFileSync(stale, '{}');
  const staleAt = new Date(now - 10 * 24 * 60 * 60 * 1000);
  fs.utimesSync(stale, staleAt, staleAt);
  const fresh = path.join(archiveDir, 'new.json');
  fs.writeFileSync(fresh, '{}');

  const lines = [];
  const originalWrite = process.stdout.write.bind(process.stdout);
  process.stdout.write = chunk => { lines.push(String(chunk)); return true; };
  try {
    subject.main(['process',
      '--events-dir', ws.eventsDir,
      '--dingtalk-file', ws.dingtalkFile,
      '--output-dir', ws.outputDir,
      '--state-file', ws.stateFile]);
  } finally {
    process.stdout.write = originalWrite;
  }

  const j = JSON.parse(lines.join(''));
  assert.equal(j.ok, true);
  assert.equal(j.pruned, 1);
  assert.equal(j.archivedRemaining, 1);
  assert.equal(fs.existsSync(stale), false);
  assert.equal(fs.existsSync(fresh), true);
});
