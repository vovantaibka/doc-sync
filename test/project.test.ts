import { strict as assert } from 'node:assert';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { findRoot, initProject, writeAgentSection } from '../src/project.js';
import { check } from '../src/sync.js';

const dirs: string[] = [];
afterEach(() => {
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});
const tmp = () => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), 'docsync-')));
  dirs.push(d);
  return d;
};
const same = (a: string, b: string) => assert.equal(realpathSync(a).toLowerCase(), realpathSync(b).toLowerCase());

describe('project setup', () => {
  it('finds the nearest folder with .docsync from a subfolder', () => {
    const root = tmp();
    mkdirSync(join(root, '.docsync'));
    mkdirSync(join(root, 'src/deep'), { recursive: true });
    same(findRoot(join(root, 'src/deep')), root);
  });

  it('falls back to the git root', () => {
    const root = tmp();
    execFileSync('git', ['init', '-q'], { cwd: root });
    mkdirSync(join(root, 'a/b'), { recursive: true });
    same(findRoot(join(root, 'a/b')), root);
  });

  it('init writes config, gitignore, hook and agent instructions', () => {
    const root = tmp();
    execFileSync('git', ['init', '-q'], { cwd: root });
    writeFileSync(join(root, 'AGENTS.md'), '# Agents\n\nExisting text.\n');
    const done = initProject(root, { trust: 'strict', hook: true });
    assert.equal(done.length, 4);
    assert.match(readFileSync(join(root, '.docsync/config.json'), 'utf8'), /"trust": "strict"/);
    assert.match(readFileSync(join(root, '.docsync/.gitignore'), 'utf8'), /graph\.html/);
    assert.equal(existsSync(join(root, '.git/hooks/pre-commit')), true);
    const agents = readFileSync(join(root, 'AGENTS.md'), 'utf8');
    assert.match(agents, /^# Agents\n\nExisting text\.\n\n<!-- BEGIN docsync instructions -->/);
    assert.equal(existsSync(join(root, 'CLAUDE.md')), false, 'uses the existing AGENTS.md instead of creating CLAUDE.md');
    assert.throws(() => initProject(root, { trust: 'auto' }), /already exists/);
  });

  it('init installs the AI agent instructions by default, and skips them with agents: false', () => {
    const root = tmp();
    const done = initProject(root, { trust: 'balanced' });
    assert.ok(done.includes('created docsync section in CLAUDE.md'));
    assert.ok(done.includes('created Claude Code skill .claude/skills/docsync/SKILL.md'));
    assert.ok(existsSync(join(root, '.claude/skills/docsync/SKILL.md')));

    const bare = tmp();
    assert.equal(initProject(bare, { trust: 'balanced', agents: false }).length, 2);
    assert.equal(existsSync(join(bare, 'CLAUDE.md')), false);
    assert.equal(existsSync(join(bare, '.claude')), false);
  });

  it('the agent section is idempotent and is not mistaken for markers', () => {
    const root = tmp();
    const p = join(root, 'CLAUDE.md');
    assert.equal(writeAgentSection(p), 'created');
    writeFileSync(p, readFileSync(p, 'utf8') + '\n## Other\n');
    assert.equal(writeAgentSection(p), 'updated');
    const text = readFileSync(p, 'utf8');
    assert.equal(text.split('BEGIN docsync instructions').length, 2);
    assert.match(text, /## Other/);
    const r = check(root);
    assert.deepEqual(r.parseErrors, []);
    assert.equal(r.units.length, 0);
  });
});
