import { strict as assert } from 'node:assert';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { isClean, type Report } from '../src/analyze.js';
import { parseFile } from '../src/parse.js';
import { accept, check, promote, sync } from '../src/sync.js';

const dirs: string[] = [];
afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

function project(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), 'docsync-'));
  dirs.push(root);
  for (const [p, text] of Object.entries(files)) write(root, p, text);
  return root;
}
function write(root: string, p: string, text: string): void {
  mkdirSync(dirname(join(root, p)), { recursive: true });
  writeFileSync(join(root, p), text);
}
function read(root: string, p: string): string {
  return readFileSync(join(root, p), 'utf8');
}
function statuses(r: Report): Record<string, string> {
  return Object.fromEntries(r.units.flatMap((u) => u.occurrences.map((o) => [`${u.unit}@${o.key}`, o.status])));
}

const SOURCE_MD = `# Setup

<!-- docsync:unit=node-version source -->
Requires Node.js 20 or newer.
<!-- /docsync -->
`;

describe('parseFile', () => {
  it('parses markdown markers and ignores fenced examples', () => {
    const text = [
      '```md',
      '<!-- docsync:unit=example source -->',
      '<!-- /docsync -->',
      '```',
      '<!-- docsync:unit=a source mode=derived -->',
      '',
      'Hello  ',
      '<!-- /docsync -->',
    ].join('\n');
    const { blocks, errors } = parseFile('README.md', text);
    assert.deepEqual(errors, []);
    assert.equal(blocks.length, 1);
    assert.equal(blocks[0].unit, 'a');
    assert.equal(blocks[0].mode, 'derived');
    assert.equal(blocks[0].isSource, true);
    assert.equal(blocks[0].content, 'Hello');
    assert.equal(blocks[0].padTop, 1);
  });

  it('strips // and JSDoc comment leaders', () => {
    const ts = [
      '  // docsync:unit=a',
      '  // line one',
      '  //',
      '  // line two',
      '  // /docsync',
      '/**',
      ' * docsync:unit=b',
      ' * jsdoc text',
      ' * /docsync',
      ' */',
    ].join('\n');
    const { blocks, errors } = parseFile('src/x.ts', ts);
    assert.deepEqual(errors, []);
    assert.equal(blocks[0].content, 'line one\n\nline two');
    assert.equal(blocks[0].prefix, '  // ');
    assert.equal(blocks[1].content, 'jsdoc text');
    assert.equal(blocks[1].prefix, ' * ');
  });

  it('reports unclosed, nested and invalid markers', () => {
    const { errors } = parseFile(
      'a.md',
      ['<!-- docsync:unit=a -->', '<!-- docsync:unit=b -->', '<!-- docsync:unit=bad! -->', '<!-- docsync:unit=c colour=red -->'].join('\n'),
    );
    assert.equal(errors.length, 4);
  });
});

describe('check and sync', () => {
  it('syncs an exact copy from markdown into a code comment', () => {
    const root = project({
      'docs/setup.md': SOURCE_MD,
      'src/env.ts': ['export function checkNode() {', '  // docsync:unit=node-version', '  // TODO', '  // /docsync', '}', ''].join('\n'),
    });
    let r = check(root);
    assert.equal(isClean(r), false);
    assert.deepEqual(statuses(r), { 'node-version@src/env.ts#0': 'untracked' });

    const res = sync(root);
    assert.equal(res.applied.length, 1);
    assert.match(read(root, 'src/env.ts'), /\n {2}\/\/ Requires Node\.js 20 or newer\.\n {2}\/\/ \/docsync/);
    r = check(root);
    assert.equal(isClean(r), true);
  });

  it('marks copies stale when the source changes, and sync fixes them', () => {
    const root = project({
      'docs/setup.md': SOURCE_MD,
      'README.md': '<!-- docsync:unit=node-version -->\nRequires Node.js 20 or newer.\n<!-- /docsync -->\n',
    });
    sync(root);
    write(root, 'docs/setup.md', SOURCE_MD.replace('20', '22'));
    assert.deepEqual(statuses(check(root)), { 'node-version@README.md#0': 'stale' });
    sync(root);
    assert.match(read(root, 'README.md'), /Node\.js 22/);
    assert.equal(isClean(check(root)), true);
  });

  it('detects diverged and conflicting copies and leaves them alone without --force', () => {
    const root = project({
      'docs/setup.md': SOURCE_MD,
      'README.md': '<!-- docsync:unit=node-version -->\nRequires Node.js 20 or newer.\n<!-- /docsync -->\n',
    });
    sync(root);
    write(root, 'README.md', read(root, 'README.md').replace('20', '18'));
    assert.deepEqual(statuses(check(root)), { 'node-version@README.md#0': 'diverged' });

    write(root, 'docs/setup.md', SOURCE_MD.replace('20', '22'));
    assert.deepEqual(statuses(check(root)), { 'node-version@README.md#0': 'conflict' });
    const res = sync(root);
    assert.equal(res.applied.length, 0);
    assert.equal(res.needsAttention.length, 1);
    assert.match(read(root, 'README.md'), /Node\.js 18/);

    sync(root, { force: true });
    assert.match(read(root, 'README.md'), /Node\.js 22/);
    assert.equal(isClean(check(root)), true);
  });

  it('never rewrites derived copies; accept records the review', () => {
    const root = project({
      'docs/setup.md': SOURCE_MD,
      'README.md': '<!-- docsync:unit=node-version mode=derived -->\nNeeds Node 20+.\n<!-- /docsync -->\n',
    });
    assert.deepEqual(statuses(check(root)), { 'node-version@README.md#0': 'untracked' });
    accept(root, 'node-version', 'README.md');
    assert.equal(isClean(check(root)), true);

    write(root, 'docs/setup.md', SOURCE_MD.replace('20', '22'));
    sync(root);
    assert.match(read(root, 'README.md'), /Node 20\+/); // untouched
    assert.deepEqual(statuses(check(root)), { 'node-version@README.md#0': 'stale' });

    write(root, 'README.md', read(root, 'README.md').replace('20', '22'));
    accept(root, 'node-version', 'README.md');
    assert.equal(isClean(check(root)), true);
  });

  it('promote makes a copy the new source and syncs the other copies', () => {
    const root = project({
      'docs/setup.md': SOURCE_MD,
      'README.md': '<!-- docsync:unit=node-version -->\nRequires Node.js 20 or newer.\n<!-- /docsync -->\n',
      'src/env.ts': '// docsync:unit=node-version\n// Requires Node.js 20 or newer.\n// /docsync\n',
    });
    sync(root);
    write(root, 'src/env.ts', '// docsync:unit=node-version\n// Requires Node.js 24 or newer.\n// /docsync\n');
    promote(root, 'node-version', 'src/env.ts');
    assert.match(read(root, 'docs/setup.md'), /Node\.js 24/);
    assert.match(read(root, 'README.md'), /Node\.js 24/);
    assert.equal(isClean(check(root)), true);
  });

  it('flags units without a source or with two sources, and prunes orphans', () => {
    const root = project({
      'a.md': '<!-- docsync:unit=x -->\nA\n<!-- /docsync -->\n',
      'b.md': '<!-- docsync:unit=y source -->\nB\n<!-- /docsync -->\n<!-- docsync:unit=y source -->\nB\n<!-- /docsync -->\n',
      'c.md': SOURCE_MD,
      'd.md': '<!-- docsync:unit=node-version -->\nRequires Node.js 20 or newer.\n<!-- /docsync -->\n',
    });
    const r = check(root);
    assert.match(r.units.find((u) => u.unit === 'x')!.errors[0], /no occurrence/);
    assert.match(r.units.find((u) => u.unit === 'y')!.errors[0], /more than one source/);

    sync(root);
    write(root, 'd.md', 'marker removed\n');
    assert.equal(check(root).orphans.length, 1);
    assert.equal(sync(root).prunedOrphans, 1);
    assert.equal(check(root).orphans.length, 0);
  });

  it('keeps CRLF line endings and padding when rewriting', () => {
    const root = project({
      'docs/setup.md': SOURCE_MD,
      'README.md': '<!-- docsync:unit=node-version -->\r\n\r\nold\r\n\r\n<!-- /docsync -->\r\n',
    });
    sync(root);
    assert.equal(read(root, 'README.md'), '<!-- docsync:unit=node-version -->\r\n\r\nRequires Node.js 20 or newer.\r\n\r\n<!-- /docsync -->\r\n');
  });
});

describe('safe writes', () => {
  const GLOB_MD = '<!-- docsync:unit=glob source -->\nMatch `src/**/*.ts` files.\n<!-- /docsync -->\n';
  const JSDOC = '/**\n * docsync:unit=glob\n * old\n * /docsync\n */\nexport const x = 1;\n';

  it('never writes "*/" into a block comment, but still updates line comments', () => {
    const root = project({ 'docs/a.md': GLOB_MD, 'src/a.ts': JSDOC, 'tool.py': '# docsync:unit=glob\n# old\n# /docsync\n' });
    const r = sync(root);
    assert.equal(read(root, 'src/a.ts'), JSDOC);
    assert.equal(r.needsAttention.length, 1);
    assert.match(r.needsAttention[0].reason, /"\*\/"/);
    assert.match(read(root, 'tool.py'), /# Match `src\/\*\*\/\*\.ts` files\./);
    assert.equal(isClean(check(root)), false); // the blocked copy stays visible
  });

  it('refuses --force and promote when they would break a block comment', () => {
    const root = project({ 'src/a.ts': '/**\n * docsync:unit=glob source\n * Match ts files.\n * /docsync\n */\n', 'README.md': GLOB_MD.replace(' source', '') });
    sync(root, { force: true });
    assert.match(read(root, 'README.md'), /Match ts files\./);
    write(root, 'README.md', GLOB_MD.replace(' source', ''));
    assert.equal(sync(root, { force: true }).applied.length, 1); // reverting the markdown copy is safe
    write(root, 'README.md', GLOB_MD.replace(' source', ''));
    assert.throws(() => promote(root, 'glob', 'README.md'), /"\*\/"/);
    assert.match(read(root, 'src/a.ts'), /Match ts files\./);
  });

  it('does not write text that would not read back the same (unclosed fence)', () => {
    const root = project({
      'src/a.ts': '// docsync:unit=f source\n// ```js\n// const a = 1;\n// /docsync\n',
      'README.md': '<!-- docsync:unit=f -->\nold\n<!-- /docsync -->\n',
    });
    const r = sync(root);
    assert.equal(r.applied.length, 0);
    assert.match(r.needsAttention[0].reason, /read back/);
    assert.equal(read(root, 'README.md'), '<!-- docsync:unit=f -->\nold\n<!-- /docsync -->\n');
  });
});
