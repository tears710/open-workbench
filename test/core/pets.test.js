'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const pets = require('../../scripts/lib/pets');

function fixture() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-pets-'));
  const a = path.join(base, 'petdex'), b = path.join(base, 'codex'), outside = path.join(base, 'outside');
  [a, b, outside].forEach(d => fs.mkdirSync(d));
  const pack = (root, slug, meta, files) => {
    const d = path.join(root, slug);
    fs.mkdirSync(d);
    if (meta !== null) fs.writeFileSync(path.join(d, 'pet.json'), typeof meta === 'string' ? meta : JSON.stringify(meta));
    (files || ['spritesheet.webp']).forEach(f => fs.writeFileSync(path.join(d, f), 'RIFF'));
  };
  pack(a, 'cat', { displayName: '小猫', description: 'meow' });
  pack(a, 'dup', { displayName: 'A版' });
  pack(b, 'dup', { displayName: 'B版' });
  pack(b, 'fox', { name: 'Fox' }, ['spritesheet.png']);
  pack(a, 'two-sheets', {}, ['spritesheet.webp', 'spritesheet.png']);
  pack(a, 'no-sheet', {}, []);
  pack(a, 'no-json', null);
  pack(a, 'bad-json', '{oops');
  pack(outside, 'evil', { displayName: 'evil' });
  fs.symlinkSync(path.join(outside, 'evil'), path.join(a, 'linked'));
  return { base, roots: [{ dir: a, source: 'petdex' }, { dir: b, source: 'codex' }, { dir: path.join(base, 'missing'), source: 'x' }] };
}

test('pets.list：合法包入列，petdex 优先去重，坏包/双图/缺图/symlink 逃逸全跳过', () => {
  const { roots } = fixture();
  const ls = pets.list(roots);
  assert.deepStrictEqual(ls.map(p => p.slug), ['cat', 'dup', 'fox']);
  assert.strictEqual(ls[0].name, '小猫');
  assert.strictEqual(ls[1].name, 'A版');
  assert.strictEqual(ls[2].source, 'codex');
  assert.ok(ls.every(p => !('abs' in p)), '列表不暴露本机绝对路径');
});

test('pets.sheet：按 slug 取图并给出类型；非法 slug 与目录穿越一律 null', () => {
  const { roots } = fixture();
  assert.strictEqual(pets.sheet('fox', roots).type, 'image/png');
  assert.strictEqual(pets.sheet('cat', roots).type, 'image/webp');
  ['../outside/evil', 'linked', '.hidden', '', 'a/b', null].forEach(s => assert.strictEqual(pets.sheet(s, roots), null, String(s)));
});
