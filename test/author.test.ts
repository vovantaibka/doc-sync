import { strict as assert } from 'node:assert';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { isClean } from '../src/analyze.js';
import { insert, mark, parseLocation } from '../src/author.js';
import { findDupes } from '../src/dupes.js';
import { GUIDE, SKILL, SKILL_PATH } from '../src/guide.js';
import { readLock } from '../src/lock.js';
import { parseFile } from '../src/parse.js';
import { writeAgentInstructions } from '../src/project.js';
import { accept, check, sync } from '../src/sync.js';

const dirs: string[] = [];
afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

function project(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), 'docsync-'));
  dirs.push(root);
  for (const [p, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, p)), { recursive: true });
    writeFileSync(join(root, p), text);
  }
  return root;
}
const read = (root: string, p: string) => readFileSync(join(root, p), 'utf8');

const README = `# Demo

<!-- docsync:unit=install source -->
Requires Node.js 20 or newer.
Run \`npm install\`.
<!-- /docsync -->
`;

describe('parseLocation', () => {
  it('reads file, line and range', () => {
    assert.deepEqual(parseLocation('docs/a.md'), { file: 'docs/a.md' });
    assert.deepEqual(parseLocation('./docs\\a.md:12'), { file: 'docs/a.md', line: 12, end: undefined });
    assert.deepEqual(parseLocation('a.md:3-7'), { file: 'a.md', line: 3, end: 7 });
  });
});

describe('insert', () => {
  it('writes an exact copy in each file type syntax, already in sync', () => {
    const root = project({
      'README.md': README,
      'src/app.ts': 'export function main() {\n  return 1;\n}\n',
      'tool.py': 'def run():\n    pass\n',
      'q.sql': 'select 1;\n',
      'site.css': 'body { margin: 0; }\n',
    });
    insert(root, 'install', 'src/app.ts:2');
    insert(root, 'install', 'tool.py:2');
    insert(root, 'install', 'q.sql');
    insert(root, 'install', 'site.css');
    assert.equal(
      read(root, 'src/app.ts'),
      'export function main() {\n  // docsync:unit=install\n  // Requires Node.js 20 or newer.\n  // Run `npm install`.\n  // /docsync\n  return 1;\n}\n',
    );
    assert.match(read(root, 'tool.py'), /^def run\(\):\n    # docsync:unit=install\n    # Requires Node\.js 20 or newer\.\n/);
    assert.match(read(root, 'q.sql'), /select 1;\n-- docsync:unit=install\n-- Requires/);
    assert.match(read(root, 'site.css'), /\/\* docsync:unit=install\n \* Requires Node\.js 20 or newer\.\n \* Run `npm install`\.\n \* \/docsync \*\/\n$/);
    const r = check(root);
    assert.equal(r.units[0].occurrences.length, 4);
    assert.ok(isClean(r), 'exact copies equal the source');
  });

  it('pads Markdown with blank lines and creates missing files', () => {
    const root = project({ 'README.md': README, 'docs/a.md': '# A\nText right after.\n' });
    const res = insert(root, 'install', 'docs/a.md:2');
    assert.equal(res.block.startLine, 3);
    assert.equal(
      read(root, 'docs/a.md'),
      '# A\n\n<!-- docsync:unit=install -->\nRequires Node.js 20 or newer.\nRun `npm install`.\n<!-- /docsync -->\n\nText right after.\n',
    );
    insert(root, 'install', 'docs/new/b.md');
    assert.match(read(root, 'docs/new/b.md'), /^<!-- docsync:unit=install -->\n/);
    assert.ok(isClean(check(root)));
  });

  it('keeps CRLF line endings', () => {
    const root = project({ 'README.md': README, 'b.md': '# B\r\n\r\nEnd\r\n' });
    insert(root, 'install', 'b.md:3');
    const text = read(root, 'b.md');
    assert.equal(text.replace(/\r\n/g, ''), text.replace(/\r\n/g, '').replace(/\n/g, ''), 'no bare LF');
    assert.match(text, /<!-- \/docsync -->\r\n\r\nEnd\r\n$/);
  });

  it('a derived copy waits for accept', () => {
    const root = project({ 'README.md': README, 'src/a.ts': 'const a = 1;\n' });
    const res = insert(root, 'install', 'src/a.ts:1', { mode: 'derived' });
    assert.equal(res.occurrence?.status, 'untracked');
    assert.match(read(root, 'src/a.ts'), /^\/\/ docsync:unit=install mode=derived\n/);
    writeFileSync(join(root, 'src/a.ts'), read(root, 'src/a.ts').replace(/Requires.*\n.*Run.*\n/, '// Needs Node 20; run npm install.\n'));
    accept(root, 'install', 'src/a.ts');
    assert.ok(isClean(check(root)));
  });

  it('refuses writes that would not read back', () => {
    const root = project({ 'README.md': README + '\n```md\nexample\n```\n', 'x.vue': '<template/>\n' });
    assert.throws(() => insert(root, 'install', 'README.md:4'), /nested marker/);
    assert.throws(() => insert(root, 'install', 'README.md:10'), /read back cleanly/, 'inside a code fence');
    assert.throws(() => insert(root, 'install', 'x.vue'), /--comment/);
    assert.throws(() => insert(root, 'nope', 'a.md'), /not found/);
    assert.throws(() => insert(root, 'install', 'README.md:99'), /line must be/);
    assert.equal(read(root, 'README.md'), README + '\n```md\nexample\n```\n', 'nothing written');

    const glob = project({ 'README.md': '<!-- docsync:unit=g source -->\nScans src/**/*.ts\n<!-- /docsync -->\n', 's.css': '' });
    assert.throws(() => insert(glob, 'g', 's.css'), /\*\//);
    insert(glob, 'g', 's.css', { comment: '//' });
    assert.match(read(glob, 's.css'), /^\/\/ docsync:unit=g\n/);
  });

  it('shifts lock keys of later copies in the same file', () => {
    const root = project({ 'README.md': README, 'b.md': '# B\n\n<!-- docsync:unit=install -->\nold\n<!-- /docsync -->\n' });
    sync(root);
    assert.ok(readLock(root).units.install.occurrences['b.md#0']);
    insert(root, 'install', 'b.md:2');
    const occ = readLock(root).units.install.occurrences;
    assert.deepEqual(Object.keys(occ), ['b.md#0', 'b.md#1'], 'the old copy moved to #1, the new one is recorded as #0');
    // Editing the source must still report the old copy as stale, not as untracked.
    writeFileSync(join(root, 'README.md'), README.replace('20', '22'));
    const statuses = check(root).units[0].occurrences.map((o) => `${o.key}:${o.status}`);
    assert.deepEqual(statuses, ['b.md#0:stale', 'b.md#1:stale']);
  });
});

describe('mark', () => {
  it('turns existing text into a source and links a repeated passage', () => {
    const root = project({
      'README.md': '# Demo\n\nRequires Node.js 20.\nRun npm install.\n\nMore.\n',
      'src/a.ts': '/**\n * Setup:\n * Requires Node.js 20.\n * Run npm install.\n */\nexport const a = 1;\n',
      'b.py': '# Requires Node.js 20.\n# Run npm install.\nx = 1\n',
    });
    mark(root, 'install', 'README.md:3-4', { source: true });
    assert.equal(read(root, 'README.md'), '# Demo\n\n<!-- docsync:unit=install source -->\nRequires Node.js 20.\nRun npm install.\n<!-- /docsync -->\n\nMore.\n');
    mark(root, 'install', 'src/a.ts:3-4');
    assert.equal(
      read(root, 'src/a.ts'),
      '/**\n * Setup:\n * docsync:unit=install\n * Requires Node.js 20.\n * Run npm install.\n * /docsync\n */\nexport const a = 1;\n',
    );
    mark(root, 'install', 'b.py:1-2');
    assert.match(read(root, 'b.py'), /^# docsync:unit=install\n# Requires Node\.js 20\.\n# Run npm install\.\n# \/docsync\nx = 1\n$/);
    assert.ok(isClean(check(root)));
    assert.throws(() => mark(root, 'install', 'README.md:8', { source: true }), /already has a source/);
    assert.throws(() => mark(root, 'other', 'README.md:8'), /does not exist yet/);
    assert.throws(() => mark(root, 'bad id', 'README.md:8', { source: true }), /invalid unit id/);
  });

  it('a different exact copy is reported, and sync replaces it', () => {
    const root = project({ 'README.md': README, 'b.md': 'Requires Node 18.\n' });
    const res = mark(root, 'install', 'b.md:1');
    assert.equal(res.occurrence?.status, 'untracked');
    sync(root);
    assert.match(read(root, 'b.md'), /Requires Node\.js 20 or newer\./);
  });
});

describe('dupes', () => {
  const para = 'Requires Node.js 20 or newer on every machine.\nRun npm install in the project folder.\nThen run npm test to check it works.';
  it('finds a Markdown passage copied into a code comment, ignoring leaders and spacing', () => {
    const root = project({
      'README.md': `# Demo\n\n${para}\n\nOther.\n`,
      'src/a.ts': `// ${para.split('\n').join('\n//   ')}\nexport const a = 1;\n`,
      'docs/x.md': `Intro.\n\n${para.split('\n').slice(0, 2).join('\n')}\n`,
    });
    const groups = findDupes(root);
    assert.equal(groups.length, 1);
    assert.deepEqual(groups[0].spans, [
      { file: 'README.md', startLine: 3, endLine: 5 },
      { file: 'src/a.ts', startLine: 1, endLine: 3 },
    ]);
    assert.equal(findDupes(root, { minLines: 2 })[0].spans.length, 3, 'two shared lines are enough with --min-lines 2');
    assert.equal(findDupes(root, { files: ['docs/x.md'] }).length, 0, 'filtered to groups touching the file');
    assert.equal(findDupes(root, { files: ['src/a.ts'] }).length, 1);
  });

  it('code fences: a whole shared fence is widened to its fence lines, a partial one is flagged', () => {
    const cmds = 'git clone https://example.com/tool.git && cd tool\nnpm install && npm pack\nnpm install -g ./tool-0.1.0.tgz';
    const root = project({
      'a.md': `# A\n\n\`\`\`sh\n${cmds}\n\`\`\`\n`,
      'b.md': `# B\n\n\`\`\`sh\nbrew install node\n\n${cmds}\n\`\`\`\n`,
    });
    const [g] = findDupes(root);
    assert.deepEqual(g.spans, [
      { file: 'a.md', startLine: 3, endLine: 7 },
      { file: 'b.md', startLine: 6, endLine: 8, fence: { startLine: 3, endLine: 9 } },
    ]);
    // The widened span can be marked as reported; the partial one explains how to fix it.
    mark(root, 'build', 'a.md:3-7', { source: true });
    assert.throws(() => mark(root, 'build', 'b.md:6-8'), /cut through the code fence at b\.md:3-9.*split it/);
    assert.match(read(root, 'b.md'), /^# B\n\n```sh\nbrew/, 'nothing written');
  });

  it('ignores text inside markers, code and C preprocessor lines', () => {
    const root = project({
      'README.md': `<!-- docsync:unit=p source -->\n${para}\n<!-- /docsync -->\n`,
      'b.md': `<!-- docsync:unit=p -->\n${para}\n<!-- /docsync -->\n`,
      'x.c': '#include <stdio.h>\n#include <stdlib.h>\n#include <string.h>\n',
      'y.c': '#include <stdio.h>\n#include <stdlib.h>\n#include <string.h>\n',
      'p.ts': 'const longVariableName = computeSomething(1, 2, 3);\nconst other = computeSomething(4, 5, 6);\nexport { other };\n',
      'q.ts': 'const longVariableName = computeSomething(1, 2, 3);\nconst other = computeSomething(4, 5, 6);\nexport { other };\n',
    });
    assert.deepEqual(findDupes(root), []);
  });
});

describe('agent instructions', () => {
  it('writes the CLAUDE.md section and the skill, and the guide has no live markers', () => {
    const root = project({});
    const done = writeAgentInstructions(root);
    assert.deepEqual(done, ['created docsync section in CLAUDE.md', `created Claude Code skill ${SKILL_PATH}`]);
    assert.equal(read(root, SKILL_PATH), SKILL);
    assert.match(read(root, 'CLAUDE.md'), /docsync guide/);
    assert.deepEqual(writeAgentInstructions(root), ['updated docsync section in CLAUDE.md', `updated Claude Code skill ${SKILL_PATH}`]);
    const parsed = parseFile('SKILL.md', SKILL);
    assert.deepEqual([parsed.blocks.length, parsed.errors.length], [0, 0]);
    assert.ok(isClean(check(root)));
  });

  it('only AGENTS.md: no skill unless the project uses Claude Code', () => {
    const root = project({ 'AGENTS.md': '# Agents\n' });
    assert.deepEqual(writeAgentInstructions(root), ['added docsync section in AGENTS.md']);
    assert.equal(existsSync(join(root, SKILL_PATH)), false);
    mkdirSync(join(root, '.claude'));
    assert.equal(writeAgentInstructions(root).length, 2);
  });

  it('the examples in the guide source file are not read as markers', () => {
    const src = readFileSync(join(process.cwd(), 'src/guide.ts'), 'utf8');
    const parsed = parseFile('src/guide.ts', src);
    assert.deepEqual([parsed.blocks.length, parsed.errors.length], [0, 0]);
    assert.match(GUIDE, /^\/\/ docsync:unit=install$/m, 'the rendered guide still shows the code example');
  });

  it('the guide names every command it tells agents to run', () => {
    for (const cmd of ['list --format json', 'show', 'insert', 'mark', 'dupes', 'accept', 'check']) {
      assert.ok(GUIDE.includes(`docsync ${cmd}`), cmd);
    }
  });
});
