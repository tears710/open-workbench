'use strict';
/* 高频数据集的单一契约：快照文件 → 全局变量 → JSON Schema。
 * 供 npm run validate:data、test/datasets_contract.test.js 与后续数据市场复用。
 * 零依赖：内置 JSON Schema 子集校验器（type/required/properties/items/enum/const/
 * minimum/maximum/minLength/maxLength/pattern/minItems/maxItems/allOf/anyOf/oneOf/not）。 */

const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');

const DATASETS = [
  {
    id: 'health',
    title: '三类健康快照',
    file: 'data/health.js',
    example: 'data/health.js.example',
    global: '__SA_HEALTH__',
    group: 'data',
    producer: 'scripts/lib/health.js',
    page: 'pages/health.html',
    schema: 'schemas/datasets/health.schema.json',
    description: 'Chrome / CLI / MCP / Cookie 三类健康与计数；只含状态，不含凭据。'
  },
  {
    id: 'data',
    title: '探针聚合快照',
    file: 'data/data.js',
    example: 'data/data.js.example',
    global: '__SA_DATA__',
    group: 'data',
    producer: 'scripts/refresh.js',
    page: 'pages/index.html',
    schema: 'schemas/datasets/data.schema.json',
    description: '驾驶舱首屏的探针结果与系统健康摘要。'
  },
  {
    id: 'sysstatus',
    title: '系统健康状态',
    file: 'data/sysstatus.js',
    example: 'data/sysstatus.js.example',
    global: '__SYS_STATUS__',
    group: 'data',
    producer: 'tools/fetch/gen_sysstatus.py',
    page: 'pages/health.html',
    schema: 'schemas/datasets/sysstatus.schema.json',
    description: '本机进程 / 服务 / 数据新鲜度的状态快照。'
  },
  {
    id: 'okr',
    title: 'OKR 目标',
    file: 'data/okr.js',
    example: 'data/okr.js.example',
    global: '__OKR__',
    group: 'okr',
    producer: 'tools/fetch/fetch_okr.py',
    page: 'pages/okr.html',
    schema: 'schemas/datasets/okr.schema.json',
    description: 'CRD 目标与 KR 原值；述职挂载证据另见页面。'
  },
  {
    id: 'team',
    title: '团队周报',
    file: 'data/team.js',
    example: 'data/team.js.example',
    global: '__TEAM__',
    group: 'team',
    producer: 'scripts/refresh.js',
    page: 'pages/team.html',
    schema: 'schemas/datasets/team.schema.json',
    description: '钉钉日志收件箱归一后的成员进展与 AI 判断。'
  },
  {
    id: 'dingtalk',
    title: '钉钉办公',
    file: 'data/dingtalk.js',
    example: 'data/dingtalk.js.example',
    global: '__DINGTALK__',
    group: 'dingtalk',
    producer: 'tools/fetch_dingtalk.js',
    page: 'pages/dingtalk.html',
    schema: 'schemas/datasets/dingtalk.schema.json',
    description: '会话 / 日历 / 日志 / 待办提取；消息正文不入快照。'
  },
  {
    id: 'todo',
    title: '待办汇总',
    file: 'data/todo.js',
    example: 'data/todo.js.example',
    global: '__TODO__',
    group: 'todo',
    producer: 'scripts/lib/todo/index.js',
    page: 'pages/todo.html',
    schema: 'schemas/datasets/todo.schema.json',
    description: '@我 / 待回复 / 聊天任务 / 审批 / 任务 / 日历的汇总快照。'
  },
  {
    id: 'cust_usage',
    title: '客户云资源用量',
    file: 'data/cust_usage.js',
    example: 'data/cust_usage.js.example',
    global: '__CUST_USAGE__',
    group: 'custusage',
    producer: 'tools/fetch/cust_usage_fetch.py',
    page: 'pages/lifecycle.html',
    schema: 'schemas/datasets/cust_usage.schema.json',
    description: '七大件保有量按客户明细与同比 / 环比 / 趋势。'
  },
  {
    id: 'cases',
    title: '解决方案案例库',
    file: 'data/cases.js',
    example: 'data/cases.js.example',
    global: '__CASES__',
    group: 'cases',
    producer: 'scripts/refresh.js',
    page: 'pages/cases.html',
    schema: 'schemas/datasets/cases.schema.json',
    description: 'Code / OSS / 本地视频案例合并后的统一卡片数据。'
  },
  {
    id: 'worklog',
    title: '历史工作分类',
    file: 'data/worklog.js',
    example: 'data/worklog.js.example',
    global: '__WORKLOG__',
    group: 'worklog',
    producer: 'scripts/refresh.js',
    page: 'pages/worklog.html',
    schema: 'schemas/datasets/worklog.schema.json',
    description: '历史工作全生命周期的分类、阶段与客户分布。'
  }
];

function schemaOf(spec, root) {
  const fp = path.join(root || ROOT, spec.schema);
  return JSON.parse(fs.readFileSync(fp, 'utf8'));
}

function schemaFor(id, root) {
  const spec = DATASETS.find(d => d.id === id);
  return spec ? schemaOf(spec, root) : null;
}

function escapeRe(s) { return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }

/* 从 window.__X__ = {...}; 中取出纯 JSON 值，不执行快照里的任何代码。 */
function parseSnapshot(text, globalName) {
  const src = String(text || '');
  const re = new RegExp('(?:window\\.)?' + escapeRe(globalName) + '\\s*=\\s*');
  const m = re.exec(src);
  if (!m) throw new Error('未找到全局变量 ' + globalName);
  let i = m.index + m[0].length;
  while (i < src.length && /\s/.test(src[i])) i++;
  const open = src[i];
  if (open !== '{' && open !== '[') throw new Error(globalName + ' 的值必须是对象或数组');
  const close = open === '{' ? '}' : ']';
  const start = i;
  let depth = 0, inStr = false, esc = false;
  for (; i < src.length; i++) {
    const ch = src[i];
    if (inStr) {
      if (esc) esc = false;
      else if (ch === '\\') esc = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') { inStr = true; continue; }
    if (ch === open) depth++;
    else if (ch === close) {
      depth--;
      if (depth === 0) { i++; break; }
    }
  }
  if (depth !== 0) throw new Error(globalName + ' 的 JSON 值未闭合');
  return JSON.parse(src.slice(start, i));
}

function readSnapshot(spec, file, root) {
  const fp = path.join(root || ROOT, file);
  const text = fs.readFileSync(fp, 'utf8');
  if (file.endsWith('.json')) return JSON.parse(text);
  return parseSnapshot(text, spec.global);
}

function kind(v) {
  if (v === null) return 'null';
  if (Array.isArray(v)) return 'array';
  if (Number.isInteger(v)) return 'integer';
  return typeof v;
}

function matchesType(value, t) {
  if (t === 'any') return true;
  if (t === 'integer') return Number.isInteger(value);
  if (t === 'number') return typeof value === 'number' && Number.isFinite(value);
  if (t === 'object') return value !== null && typeof value === 'object' && !Array.isArray(value);
  return kind(value) === t;
}

function deepEqual(a, b) {
  if (a === b) return true;
  if (typeof a !== typeof b) return false;
  if (a === null || b === null) return false;
  if (Array.isArray(a)) {
    if (!Array.isArray(b) || a.length !== b.length) return false;
    return a.every((v, i) => deepEqual(v, b[i]));
  }
  if (typeof a === 'object') {
    const ka = Object.keys(a).sort(), kb = Object.keys(b).sort();
    if (ka.length !== kb.length) return false;
    return ka.every((k, i) => k === kb[i] && deepEqual(a[k], b[k]));
  }
  return false;
}

function add(errors, pathStr, message) {
  errors.push({ path: pathStr || '$', message });
}

function subErrors(schema, value, p) {
  const out = [];
  validateNode(schema, value, p, out);
  return out;
}

function validateNode(schema, value, p, errors) {
  if (schema === undefined || schema === null || schema === true) return;
  if (schema === false) { add(errors, p, '不允许任何值'); return; }
  if (typeof schema !== 'object') return;

  if (schema.type) {
    const types = Array.isArray(schema.type) ? schema.type : [schema.type];
    if (!types.some(t => matchesType(value, t))) {
      add(errors, p, '期望类型 ' + types.join('|') + '，实际 ' + kind(value));
      return;
    }
  }
  if (Object.prototype.hasOwnProperty.call(schema, 'const') && !deepEqual(value, schema.const)) {
    add(errors, p, '必须等于 ' + JSON.stringify(schema.const));
  }
  if (Array.isArray(schema.enum) && !schema.enum.some(v => deepEqual(value, v))) {
    add(errors, p, '必须是枚举值之一：' + schema.enum.map(v => JSON.stringify(v)).join(', '));
  }
  if (typeof value === 'number') {
    if (typeof schema.minimum === 'number' && value < schema.minimum) add(errors, p, '不得小于 ' + schema.minimum);
    if (typeof schema.maximum === 'number' && value > schema.maximum) add(errors, p, '不得大于 ' + schema.maximum);
  }
  if (typeof value === 'string') {
    if (typeof schema.minLength === 'number' && value.length < schema.minLength) add(errors, p, '长度不得小于 ' + schema.minLength);
    if (typeof schema.maxLength === 'number' && value.length > schema.maxLength) add(errors, p, '长度不得大于 ' + schema.maxLength);
    if (schema.pattern) {
      let re;
      try { re = new RegExp(schema.pattern); } catch (_) { re = null; }
      if (re && !re.test(value)) add(errors, p, '不匹配模式 ' + schema.pattern);
    }
  }
  if (Array.isArray(value)) {
    if (typeof schema.minItems === 'number' && value.length < schema.minItems) add(errors, p, '至少 ' + schema.minItems + ' 项');
    if (typeof schema.maxItems === 'number' && value.length > schema.maxItems) add(errors, p, '至多 ' + schema.maxItems + ' 项');
    if (schema.items) {
      if (Array.isArray(schema.items)) {
        schema.items.forEach((s, i) => { if (i < value.length) validateNode(s, value[i], p + '/' + i, errors); });
      } else {
        value.forEach((v, i) => validateNode(schema.items, v, p + '/' + i, errors));
      }
    }
  } else if (value !== null && typeof value === 'object') {
    const props = schema.properties || {};
    if (Array.isArray(schema.required)) {
      for (const k of schema.required) {
        if (!Object.prototype.hasOwnProperty.call(value, k)) add(errors, p + '/' + k, '缺少必填字段');
      }
    }
    for (const [k, v] of Object.entries(value)) {
      if (Object.prototype.hasOwnProperty.call(props, k)) {
        validateNode(props[k], v, p + '/' + k, errors);
      } else if (schema.additionalProperties === false) {
        add(errors, p + '/' + k, '不允许的字段');
      } else if (schema.additionalProperties && typeof schema.additionalProperties === 'object') {
        validateNode(schema.additionalProperties, v, p + '/' + k, errors);
      }
    }
  }

  if (Array.isArray(schema.allOf)) {
    schema.allOf.forEach((s, i) => validateNode(s, value, p, errors));
  }
  if (Array.isArray(schema.anyOf)) {
    if (!schema.anyOf.some(s => subErrors(s, value, p).length === 0)) {
      add(errors, p, '不满足 anyOf 中任一分支');
    }
  }
  if (Array.isArray(schema.oneOf)) {
    const n = schema.oneOf.filter(s => subErrors(s, value, p).length === 0).length;
    if (n !== 1) add(errors, p, 'oneOf 需恰好命中一个分支，实际 ' + n);
  }
  if (schema.not && subErrors(schema.not, value, p).length === 0) {
    add(errors, p, '不得满足 not 分支');
  }
}

function validateValue(schema, value) {
  const errors = [];
  validateNode(schema, value, '$', errors);
  return errors;
}

function validateFile(spec, file, root) {
  const value = readSnapshot(spec, file, root);
  return { value, errors: validateValue(schemaOf(spec, root), value) };
}

function validateAll(opts) {
  const root = (opts && opts.root) || ROOT;
  const real = !(opts && opts.examplesOnly);
  const rows = [];
  for (const spec of DATASETS) {
    const exampleFile = path.join(root, spec.example);
    if (!fs.existsSync(exampleFile)) {
      rows.push({ id: spec.id, target: spec.example, ok: false, skipped: false, errors: [{ path: '$', message: '模板文件不存在' }] });
    } else {
      try {
        const r = validateFile(spec, spec.example, root);
        rows.push({ id: spec.id, target: spec.example, ok: r.errors.length === 0, errors: r.errors });
      } catch (e) {
        rows.push({ id: spec.id, target: spec.example, ok: false, errors: [{ path: '$', message: e.message }] });
      }
    }
    if (!real) continue;
    const realFile = path.join(root, spec.file);
    if (!fs.existsSync(realFile)) {
      rows.push({ id: spec.id, target: spec.file, ok: true, skipped: true, errors: [] });
      continue;
    }
    try {
      const r = validateFile(spec, spec.file, root);
      rows.push({ id: spec.id, target: spec.file, ok: r.errors.length === 0, errors: r.errors });
    } catch (e) {
      rows.push({ id: spec.id, target: spec.file, ok: false, errors: [{ path: '$', message: e.message }] });
    }
  }
  return rows;
}

function formatRows(rows) {
  return rows.map(r => {
    const tag = r.skipped ? 'SKIP' : r.ok ? 'OK  ' : 'FAIL';
    const head = tag + ' ' + r.id + ' · ' + r.target;
    if (!r.errors.length) return head;
    return head + '\n' + r.errors.map(e => '     ' + e.path + ' ' + e.message).join('\n');
  }).join('\n');
}

module.exports = {
  ROOT,
  DATASETS,
  schemaFor,
  parseSnapshot,
  validateValue,
  validateFile,
  validateAll,
  formatRows
};
