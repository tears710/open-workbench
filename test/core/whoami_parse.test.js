'use strict';
/* 调起 python 侧离线解析用例（test/test_whoami_parse.py）；本机无 python3 时跳过 */
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const root = path.join(__dirname, '..', '..');
const hasPy = spawnSync('python3', ['--version']).status === 0;

test('whoami / manual cookies offline parsing (python unittest)', { skip: !hasPy && 'python3 不可用' }, () => {
  const r = spawnSync('python3', [path.join('test', 'test_whoami_parse.py'), '-v'], { cwd: root, encoding: 'utf8', env: Object.assign({}, process.env, { OW_PROFILE_FILE: '' }) });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stderr, /\nOK/);
});
