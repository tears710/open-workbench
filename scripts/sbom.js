#!/usr/bin/env node
'use strict';
/* CycloneDX 1.5 SBOM（零依赖）
 *
 * 本项目承诺无运行时依赖，所以 SBOM 只描述自身、许可证与 Node 引擎要求；
 * 一旦 package.json 出现 dependencies，这里直接失败，充当「零依赖红线」的守门。
 *
 * 用法：npm run sbom [-- --out dist/ow-sbom.json | --stdout]
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = path.join(__dirname, '..');
const DEFAULT_OUT = path.join(ROOT, 'dist', 'open-workbench-sbom.cdx.json');

function build(root) {
  const dir = root || ROOT;
  const pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
  const deps = Object.keys(pkg.dependencies || {}).sort();
  if (deps.length) throw new Error('运行时依赖应为空（零依赖红线），实际：' + deps.join('、'));
  const ref = 'pkg:npm/' + encodeURIComponent(String(pkg.name || 'open-workbench')) + '@' + pkg.version;
  return {
    bomFormat: 'CycloneDX',
    specVersion: '1.5',
    serialNumber: 'urn:uuid:' + crypto.randomUUID(),
    version: 1,
    metadata: {
      timestamp: new Date().toISOString(),
      tools: [{ vendor: 'open-workbench', name: 'scripts/sbom.js', version: String(pkg.version || '') }],
      component: {
        type: 'application',
        'bom-ref': ref,
        name: pkg.name,
        version: pkg.version,
        licenses: pkg.license ? [{ license: { id: pkg.license } }] : [],
        properties: [
          { name: 'open-workbench:runtime', value: 'node' },
          { name: 'open-workbench:engines.node', value: String((pkg.engines || {}).node || '') }
        ]
      }
    },
    components: []
  };
}

function parseArgs(argv) {
  const out = { stdout: false, out: DEFAULT_OUT, help: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--stdout') out.stdout = true;
    else if (a === '--out') out.out = path.resolve(argv[++i] || '');
    else if (a === '-h' || a === '--help') out.help = true;
    else throw new Error('未知参数：' + a);
  }
  return out;
}

function main() {
  let opts;
  try { opts = parseArgs(process.argv.slice(2)); }
  catch (e) { console.error(e.message); return 2; }
  if (opts.help) {
    console.log('用法：npm run sbom [-- --out <file> | --stdout]');
    console.log('生成 CycloneDX 1.5 SBOM；默认写入 dist/open-workbench-sbom.cdx.json（已 gitignore）。');
    return 0;
  }
  const text = JSON.stringify(build(), null, 2) + '\n';
  if (opts.stdout) { process.stdout.write(text); return 0; }
  fs.mkdirSync(path.dirname(opts.out), { recursive: true });
  fs.writeFileSync(opts.out, text, 'utf8');
  console.log('saved ' + opts.out);
  return 0;
}

if (require.main === module) process.exitCode = main();

module.exports = { build, parseArgs };
