#!/usr/bin/env node
/*
 * Open Workbench · 两阶段 DWS 钉群快照导入
 *
 * 只读取显式 JSON 文件，不调用 dws、不启动 shell：
 *   node tools/fetch/import_dingtalk_snapshot.js \
 *     --groups-file <path> --activity-file <path> [--details-file <path>] [--output-dir <path>]
 */
'use strict';

const fs = require('fs');
const path = require('path');
const {
  assessSourceHealth,
  extractCompleteness,
  extractGroupCreatedAt,
  extractItems,
  loadCustomers,
  mapGroupActivity,
  matchCustomersForGroup
} = require('./fetch_dingtalk.js');

const ROOT = path.join(__dirname, '..', '..');
const DEFAULT_OUTPUT_DIR = path.join(ROOT, 'data');
const GROUP_ACTIVITY_DAYS = 30;
const DAY_MS = 86400000;

function normalizedKey(key) {
  return String(key || '').replace(/[^a-z0-9]/gi, '').toLowerCase();
}

function isSensitiveDiagnosticKey(key) {
  const normalized = normalizedKey(key);
  return normalized === 'stdout' || normalized === 'stderr'
    || normalized.includes('cursor')
    || normalized === 'token' || normalized.endsWith('token')
    || normalized.includes('secret') || normalized.includes('password')
    || normalized.includes('cookie') || normalized.includes('authorization')
    || normalized.includes('apikey');
}

function sanitizeDiagnostic(value) {
  if (Array.isArray(value)) return value.map(sanitizeDiagnostic);
  if (!value || typeof value !== 'object') return value;
  const output = {};
  for (const [key, item] of Object.entries(value)) {
    if (isSensitiveDiagnosticKey(key)) continue;
    output[key] = sanitizeDiagnostic(item);
  }
  return output;
}

function readJsonFile(filePath, label) {
  let text;
  try {
    text = fs.readFileSync(filePath, 'utf8');
  } catch (error) {
    throw new Error(`${label} 无法读取：${error.message}`);
  }
  try {
    return JSON.parse(text);
  } catch (error) {
    throw new Error(`${label} 不是有效 JSON：${error.message}`);
  }
}

function pick(value, keys) {
  for (const key of keys) {
    if (value && value[key] != null && value[key] !== '') return value[key];
  }
  return null;
}

function conversationId(value) {
  return pick(value, ['openConversationId', 'conversationId', 'cid', 'openconversationId']);
}

function conversationName(value) {
  const name = pick(value, ['title', 'name', 'conversationName', 'conversationTitle', 'nick']);
  return name ? String(name) : '';
}

function finiteNumber(value) {
  if (value == null || value === '') return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function paginationInfo(payload) {
  const meta = payload && payload.meta;
  const pagination = meta && meta.pagination;
  return pagination && typeof pagination === 'object' ? pagination : {};
}

function hasFailureRows(completeness) {
  return Array.isArray(completeness.failures) && completeness.failures.length > 0;
}

function hasIncompleteSignal(completeness) {
  return completeness.complete === false
    || completeness.hasMore === true
    || completeness.partial === true
    || completeness.truncated === true
    || completeness.truncatedByPageLimit === true
    || completeness.truncatedByResultLimit === true
    || (+completeness.failedCount || 0) > 0
    || hasFailureRows(completeness)
    || (completeness.stopReason
      && !['complete', 'completed', 'source_complete', 'exhausted', 'endpoint_exhausted'].includes(completeness.stopReason));
}

function sourceIsComplete(payload, kind) {
  const completeness = extractCompleteness(payload || {});
  if (hasIncompleteSignal(completeness)) return false;
  if (completeness.complete === true) return true;
  if (kind === 'activity') {
    const pagination = paginationInfo(payload);
    if (pagination.endpoint_exhausted === true) return true;
    const outcome = String((payload && payload.outcome) || '').toLowerCase();
    if (payload && payload.ok === true && outcome !== 'partial_failure'
      && pagination.endpoint_exhausted !== false
      && pagination.next_token == null && pagination.nextToken == null) return true;
  }
  return false;
}

function sourceDescriptor(source, payload, itemCount, kind) {
  const completeness = extractCompleteness(payload || {});
  const complete = sourceIsComplete(payload, kind);
  const descriptor = {
    source,
    ok: kind === 'groups' ? itemCount > 0 : true,
    itemCount,
    complete
  };
  for (const key of [
    'hasMore', 'partial', 'truncated', 'truncatedByPageLimit', 'truncatedByResultLimit'
  ]) {
    if (completeness[key] === true) descriptor[key] = true;
  }
  if ((+completeness.failedCount || 0) > 0) descriptor.failedCount = +completeness.failedCount;
  if ((+completeness.pagesFetched || 0) > 0) descriptor.pagesFetched = +completeness.pagesFetched;
  if (completeness.endpoint_exhausted === false) descriptor.endpoint_exhausted = false;
  if (!complete && completeness.stopReason) descriptor.stopReason = String(completeness.stopReason);
  if (hasFailureRows(completeness)) descriptor.failures = sanitizeDiagnostic(completeness.failures);
  return descriptor;
}

function detailsDescriptor(payload, itemCount) {
  if (!payload) {
    return {
      source: 'groupCreationDetails',
      ok: true,
      itemCount: 0,
      complete: false,
      stopReason: 'partial_details'
    };
  }
  const descriptor = sourceDescriptor('groupCreationDetails', payload, itemCount, 'details');
  descriptor.ok = true;
  if (!descriptor.complete) descriptor.stopReason = 'partial_details';
  return descriptor;
}

function normalizedGroup(item) {
  const id = conversationId(item);
  if (!id) return null;
  const memberCount = finiteNumber(pick(item, ['memberCount', 'member_count', 'userCount', 'memberTotal']));
  return Object.assign({
    id: String(id),
    name: conversationName(item) || '未知',
    custKeys: [],
    customerStatus: 'pending',
    memberCount,
    myRole: pick(item, ['myRole', 'role', 'memberRole', 'userRole']) || null,
    groupType: pick(item, ['groupType', 'type', 'chatType']) || null
  }, extractGroupCreatedAt(item));
}

function mergeGroupFields(target, item, preferDetails) {
  const name = conversationName(item);
  const memberCount = finiteNumber(pick(item, ['memberCount', 'member_count', 'userCount', 'memberTotal']));
  const myRole = pick(item, ['myRole', 'role', 'memberRole', 'userRole']);
  const groupType = pick(item, ['groupType', 'type', 'chatType']);
  const creation = extractGroupCreatedAt(item);
  if (name && (preferDetails || target.name === '未知')) target.name = name;
  if (memberCount != null && (preferDetails || target.memberCount == null)) target.memberCount = memberCount;
  if (myRole != null && myRole !== '' && (preferDetails || !target.myRole)) target.myRole = myRole;
  if (groupType != null && groupType !== '' && (preferDetails || !target.groupType)) target.groupType = groupType;
  if (creation.createdKnown && (preferDetails || !target.createdKnown)) Object.assign(target, creation);
  return target;
}

function buildGroups(groupsPayload, detailsPayload, customers) {
  const groupItems = extractItems(groupsPayload);
  const groupMap = new Map();
  for (const item of groupItems) {
    const group = normalizedGroup(item);
    if (!group) continue;
    const previous = groupMap.get(group.id);
    if (previous) mergeGroupFields(previous, item, false);
    else groupMap.set(group.id, group);
  }
  if (!groupMap.size) throw new Error('groups-file 没有有效群（零有效群），停止导入且不覆盖旧快照');

  const detailItems = detailsPayload ? extractItems(detailsPayload) : [];
  for (const item of detailItems) {
    const id = conversationId(item);
    if (!id) continue;
    const group = groupMap.get(String(id));
    if (group) mergeGroupFields(group, item, true);
  }

  const groups = Array.from(groupMap.values()).map(group => Object.assign(
    group,
    matchCustomersForGroup(group.name, customers)
  ));
  return { groups, groupItems, detailItems };
}

function zeroConversationStats() {
  return {
    total: 0,
    groups: 0,
    singles: 0,
    customerConvs: 0,
    kaConvs: 0,
    bteConvs: 0,
    recentActive: 0,
    todos: 0
  };
}

function isHardFailurePayload(payload) {
  const outcome = String((payload && payload.outcome) || '').toLowerCase();
  if (['error', 'failure', 'failed'].includes(outcome)) return true;
  return payload && payload.ok === false && outcome !== 'partial_failure' && outcome !== 'partial';
}

function buildSnapshot(options) {
  const opts = options || {};
  if (!opts.groupsPayload || typeof opts.groupsPayload !== 'object') {
    throw new Error('groups-file 缺失或内容无效');
  }
  if (isHardFailurePayload(opts.groupsPayload)) {
    throw new Error('groups-file 是硬失败结果，停止导入且不覆盖旧快照');
  }
  if (!opts.activityPayload || typeof opts.activityPayload !== 'object') {
    throw new Error('activity-file 缺失或内容无效');
  }
  const nowMs = Number.isFinite(Number(opts.nowMs)) ? Number(opts.nowMs) : Date.now();
  const customers = Array.isArray(opts.customers) ? opts.customers : [];
  const activityStartMs = nowMs - GROUP_ACTIVITY_DAYS * DAY_MS;
  const built = buildGroups(opts.groupsPayload, opts.detailsPayload, customers);
  const activityItems = extractItems(opts.activityPayload);

  const groupSource = sourceDescriptor('groups', opts.groupsPayload, built.groupItems.length, 'groups');
  const detailsSource = detailsDescriptor(opts.detailsPayload, built.detailItems.length);
  const activitySource = sourceDescriptor('activity90', opts.activityPayload, activityItems.length, 'activity');
  const groups = mapGroupActivity(
    built.groups,
    activityItems,
    activityStartMs,
    nowMs,
    activitySource.complete
  );

  const ledgerSources = [groupSource, detailsSource, activitySource];
  const groupLedgerHealth = assessSourceHealth(ledgerSources);
  const conversationSource = {
    source: 'conversationAnalysis',
    ok: true,
    itemCount: 0,
    complete: false,
    stopReason: 'not_collected'
  };
  const allSources = ledgerSources.concat(conversationSource);
  const sourceHealth = assessSourceHealth(allSources);

  const customerMatchedGroups = groups.filter(group => group.customerStatus === 'matched').length;
  const pendingCustomerGroups = groups.filter(group => group.customerStatus === 'pending').length;
  const activeGroups90 = groups.filter(group => group.active90 === true).length;
  const activityUnknownGroups = groups.filter(group => group.activityKnown !== true).length;
  const knownCreatedGroups = groups.filter(group => group.createdKnown === true).length;
  const stats = Object.assign({
    totalGroups: groups.length,
    customerMatchedGroups,
    pendingCustomerGroups,
    activeGroups90,
    activityUnknownGroups,
    knownCreatedGroups,
    groupActivityDays: GROUP_ACTIVITY_DAYS
  }, zeroConversationStats());
  const fetchedAt = new Date(nowMs).toISOString();

  return {
    _fetchedAt: fetchedAt,
    generatedBy: 'tools/fetch/import_dingtalk_snapshot.js · 离线 DWS JSON 导入（不调用 dws）',
    status: sourceHealth.status,
    degraded: sourceHealth.degraded,
    sourceFailures: sanitizeDiagnostic(sourceHealth.sourceFailures),
    groupLedgerStatus: groupLedgerHealth.status,
    groupLedgerFailures: sanitizeDiagnostic(groupLedgerHealth.sourceFailures),
    conversationAnalysisStatus: 'not_collected',
    note: '短窗口会话、消息与待办未采集；仅导入群目录、创建详情和近 30 天活跃结果。',
    window: {
      days: 0,
      start: '',
      end: '',
      recentActiveDays: 0,
      groupActivityDays: GROUP_ACTIVITY_DAYS,
      groupActivityStart: new Date(activityStartMs).toISOString()
    },
    scan: {
      totalGroups: groups.length,
      groupActivityDays: GROUP_ACTIVITY_DAYS,
      activityItems: activityItems.length,
      detailItems: built.detailItems.length,
      conversations: 0,
      sourceIntegrity: sanitizeDiagnostic(allSources),
      groupCatalog: 'groups-file 权威群目录；details-file 可选创建详情；activity-file 近 30 天活跃结果',
      conversationAnalysis: 'not_collected'
    },
    custSeg: {},
    btes: [],
    stats,
    groups,
    conversations: [],
    todos: [],
    contextMsgs: [],
    calendarEvents: [],
    reportEvents: []
  };
}

function atomicWrite(filePath, content) {
  const temporaryPath = `${filePath}.tmp`;
  fs.writeFileSync(temporaryPath, content, 'utf8');
  fs.renameSync(temporaryPath, filePath);
}

function writeSnapshot(snapshot, outputDir) {
  fs.mkdirSync(outputDir, { recursive: true });
  const jsonPath = path.join(outputDir, 'dingtalk.json');
  const jsPath = path.join(outputDir, 'dingtalk.js');
  const fetchedAtMs = Date.parse(snapshot._fetchedAt) || Date.now();
  atomicWrite(jsonPath, JSON.stringify(snapshot, null, 2));
  atomicWrite(jsPath,
    'window.__DINGTALK__ = ' + JSON.stringify(snapshot) + ';\n'
    + 'window.__DINGTALK_FETCHED_AT__ = ' + fetchedAtMs + ';\n');
  return { jsonPath, jsPath };
}

function parseArgs(argv) {
  const options = {};
  const valueArgs = new Set(['--groups-file', '--activity-file', '--details-file', '--output-dir', '--now']);
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index];
    if (!valueArgs.has(arg)) throw new Error(`未知参数：${arg}`);
    const value = argv[index + 1];
    if (!value || value.startsWith('--')) throw new Error(`参数 ${arg} 缺少值`);
    options[arg.slice(2).replace(/-([a-z])/g, (_, letter) => letter.toUpperCase())] = value;
    index++;
  }
  if (!options.groupsFile || !options.activityFile) {
    throw new Error('用法：node tools/fetch/import_dingtalk_snapshot.js --groups-file <path> --activity-file <path> [--details-file <path>] [--output-dir <path>]');
  }
  return options;
}

function importSnapshot(options) {
  const opts = options || {};
  const nowMs = opts.now ? Date.parse(opts.now) : Date.now();
  if (!Number.isFinite(nowMs)) throw new Error('--now 必须是有效时间');
  const snapshot = buildSnapshot({
    groupsPayload: readJsonFile(path.resolve(opts.groupsFile), 'groups-file'),
    activityPayload: readJsonFile(path.resolve(opts.activityFile), 'activity-file'),
    detailsPayload: opts.detailsFile ? readJsonFile(path.resolve(opts.detailsFile), 'details-file') : null,
    customers: loadCustomers(),
    nowMs
  });
  const outputDir = path.resolve(opts.outputDir || DEFAULT_OUTPUT_DIR);
  writeSnapshot(snapshot, outputDir);
  return snapshot;
}

function snapshotStat(snapshot) {
  return Object.assign({
    ok: true,
    status: snapshot.status,
    degraded: snapshot.degraded,
    groupLedgerStatus: snapshot.groupLedgerStatus,
    sourceFailures: snapshot.sourceFailures,
    groupLedgerFailures: snapshot.groupLedgerFailures,
    conversationAnalysisStatus: snapshot.conversationAnalysisStatus,
    stats: snapshot.stats
  }, snapshot.stats);
}

function main() {
  try {
    const options = parseArgs(process.argv.slice(2));
    const snapshot = importSnapshot(options);
    process.stdout.write(JSON.stringify(snapshotStat(snapshot)) + '\n');
  } catch (error) {
    process.stdout.write(JSON.stringify({
      ok: false,
      status: 'error',
      code: 'import_failed',
      message: String(error && error.message ? error.message : error)
    }) + '\n');
    process.exitCode = 1;
  }
}

if (require.main === module) main();

module.exports = {
  buildSnapshot,
  importSnapshot,
  parseArgs,
  sanitizeDiagnostic,
  snapshotStat,
  writeSnapshot
};
