import { strict as assert } from 'node:assert';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { isClean } from '../src/analyze.js';
import { insert } from '../src/author.js';
import { writeConfig, type Config } from '../src/config.js';
import { readHistory } from '../src/history.js';
import { check, promote, sync } from '../src/sync.js';

const dirs: string[] = [];
afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

const PKG = (v: string) => `{\n  "name": "x",\n  "engines": { "node": ">=${v}" }\n}\n`;
const README = (v: string) => `# X\n\nCần **Node.js ${v} trở lên**.\n\nRequires Node.js ${v} or newer, see below.\n`;
const CI = (v: string) => `jobs:\n  test:\n    strategy:\n      matrix:\n        include:\n          - { os: ubuntu-latest, node: ${v} }\n          - { os: ubuntu-latest, node: 22 }\n`;

const VALUE: Config['units'] = {
  'node-min': {
    value: {
      source: { file: 'package.json', pattern: '"node": ">=(\\d+)"' },
      uses: [
        { file: 'README.md', pattern: 'Node\\.js (\\d+)' },
        // Only the first matrix entry is the minimum version.
        { file: '.github/ci.yml', pattern: 'include:\\s*- \\{ os: [\\w-]+, node: (\\d+) \\}' },
      ],
    },
  },
};

function project(files: Record<string, string>, units: Config['units'] = VALUE, trust: Config['trust'] = 'balanced'): string {
  const root = mkdtempSync(join(tmpdir(), 'docsync-'));
  dirs.push(root);
  for (const [p, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, p)), { recursive: true });
    writeFileSync(join(root, p), text);
  }
  writeConfig(root, { trust, units });
  return root;
}
const read = (root: string, p: string) => readFileSync(join(root, p), 'utf8');
const statuses = (root: string) => check(root).units.find((u) => u.unit === 'node-min')!.occurrences.map((o) => `${o.key}:${o.status}`).sort();

describe('value units', () => {
  it('finds the value in JSON, prose and YAML, and rewrites only the value when the source changes', () => {
    const root = project({ 'package.json': PKG('20'), 'README.md': README('20').replace(/\n/g, '\r\n'), '.github/ci.yml': CI('20') });
    const r = check(root);
    assert.ok(isClean(r), JSON.stringify(r.parseErrors));
    assert.deepEqual(statuses(root), ['.github/ci.yml#0:ok', 'README.md#0:ok', 'README.md#1:ok']);
    assert.equal(r.units[0].source!.startLine, 3);
    sync(root);

    writeFileSync(join(root, 'package.json'), PKG('22'));
    assert.deepEqual(statuses(root), ['.github/ci.yml#0:stale', 'README.md#0:stale', 'README.md#1:stale']);
    const res = sync(root);
    assert.equal(res.applied.length, 3);
    assert.equal(read(root, 'README.md'), README('22').replace(/\n/g, '\r\n'), 'only the numbers change; CRLF is kept');
    assert.equal(read(root, '.github/ci.yml'), CI('22'), 'the second matrix entry is not a use');
    assert.deepEqual(
      readHistory(root).map((h) => `${h.file}:${h.line} ${h.before}->${h.after}`).sort(),
      ['.github/ci.yml:6 20->22', 'README.md:3 20->22', 'README.md:5 20->22'],
    );
    assert.ok(isClean(check(root)));
  });

  it('a use edited by hand is diverged: a person decides at balanced, auto promotes it into the source file', () => {
    const files = { 'package.json': PKG('20'), 'README.md': README('20'), '.github/ci.yml': CI('20') };
    const balanced = project(files);
    sync(balanced);
    writeFileSync(join(balanced, '.github/ci.yml'), CI('18'));
    assert.deepEqual(statuses(balanced), ['.github/ci.yml#0:diverged', 'README.md#0:ok', 'README.md#1:ok']);
    assert.equal(sync(balanced).applied.length, 0);
    promote(balanced, 'node-min', '.github/ci.yml');
    assert.equal(read(balanced, 'package.json'), PKG('18'));
    assert.equal(read(balanced, 'README.md'), README('18'));

    const auto = project(files, VALUE, 'auto');
    sync(auto);
    writeFileSync(join(auto, 'README.md'), README('20').replace('Node.js 20 or', 'Node.js 24 or'));
    assert.deepEqual(sync(auto).applied.map((a) => a.kind).sort(), ['auto-promote', 'update', 'update']);
    assert.equal(read(auto, 'package.json'), PKG('24'));
    assert.equal(read(auto, 'README.md'), README('24'));
  });

  it('refuses a value the pattern would not find again, and reports a reworded sentence', () => {
    const root = project({ 'package.json': PKG('20'), 'README.md': README('20'), '.github/ci.yml': CI('20') });
    sync(root);
    // The source now allows dots ("22.1"), but the README sentence only takes whole numbers.
    writeFileSync(join(root, 'package.json'), PKG('22.1'));
    writeConfig(root, {
      trust: 'balanced',
      units: { v: { value: { source: { file: 'package.json', pattern: '"node": ">=([\\d.]+)"' }, uses: [{ file: 'README.md', pattern: 'Node\\.js (\\d+) trở' }] } } },
    });
    const r = sync(root);
    assert.equal(r.applied.length, 0);
    assert.match(r.needsAttention[0].reason, /pattern would no longer match "22\.1"/);
    assert.equal(read(root, 'README.md'), README('20'), 'nothing written');

    writeFileSync(join(root, 'README.md'), '# X\n\nNeeds a recent Node.\n');
    const c = check(root);
    assert.equal(isClean(c), false);
    assert.match(c.parseErrors[0].message, /matches nothing in README\.md; was the sentence reworded\?/);
  });

  it('reports bad configs and markers on a value unit', () => {
    const cases: [Config['units'], RegExp][] = [
      [{ v: { value: { source: { file: 'package.json', pattern: '"node"' }, uses: [] } } }, /needs a capture group/],
      [{ v: { value: { source: { file: 'package.json', pattern: '(' }, uses: [] } } }, /invalid pattern/],
      [{ v: { value: { source: { file: 'package.json', pattern: '(\\d+)' }, uses: [] } } }, /source pattern matches 2 places/],
      [{ v: { value: { source: { file: 'missing.json', pattern: '(\\d+)' }, uses: [] } } }, /missing\.json .* does not exist/],
    ];
    for (const [units, err] of cases) {
      const root = project({ 'package.json': '{ "a": 1, "b": 2 }\n' }, units);
      assert.match(check(root).parseErrors.map((e) => e.message).join('\n'), err);
    }
    const root = project({ 'package.json': PKG('20'), 'README.md': README('20') + '\n<!-- docsync:unit=node-min -->\n20\n<!-- /docsync -->\n', '.github/ci.yml': CI('20') });
    assert.match(check(root).parseErrors.map((e) => e.message).join('\n'), /"node-min" is a value unit/);
    assert.throws(() => insert(root, 'node-min', 'docs/x.md'), /is a value unit/);
  });

  it('a value and a marker block in the same file are both written', () => {
    const root = project(
      {
        'package.json': PKG('20'),
        'README.md': README('20') + '\n<!-- docsync:unit=intro -->\nold\nlines\n<!-- /docsync -->\n',
        'docs/a.md': '<!-- docsync:unit=intro source -->\nnew text\n<!-- /docsync -->\n',
        '.github/ci.yml': CI('20'),
      },
      { 'node-min': { value: { source: VALUE['node-min'].value!.source, uses: [{ file: 'README.md', pattern: 'Node\\.js (\\d+)' }] } } },
    );
    sync(root);
    writeFileSync(join(root, 'package.json'), PKG('22'));
    sync(root);
    assert.equal(read(root, 'README.md'), README('22') + '\n<!-- docsync:unit=intro -->\nnew text\n<!-- /docsync -->\n');
    assert.ok(isClean(check(root)));
  });
});
