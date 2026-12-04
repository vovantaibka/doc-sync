import { strict as assert } from 'node:assert';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { isClean, type Report } from '../src/analyze.js';
import { approveRewriter, isRewriterApproved, revokeRewriter } from '../src/approval.js';
import { writeConfig } from '../src/config.js';
import { buildGraph, toHtml, toMermaid } from '../src/graph.js';
import { readHistory } from '../src/history.js';
import { installHook, runHook } from '../src/hook.js';
import { accept, check, sync } from '../src/sync.js';

const dirs: string[] = [];
// Keep rewriter approvals of this test run away from the real ~/.docsync.
const home = mkdtempSync(join(tmpdir(), 'docsync-home-'));
process.env.DOCSYNC_HOME = home;
process.on('exit', () => rmSync(home, { recursive: true, force: true }));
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
const read = (root: string, p: string) => readFileSync(join(root, p), 'utf8');
const statuses = (r: Report) =>
  Object.fromEntries(r.units.flatMap((u) => u.occurrences.map((o) => [`${u.unit}@${o.key}`, o.status])));

const block = (attrs: string, text: string) => `<!-- docsync:${attrs} -->\n${text}\n<!-- /docsync -->\n`;
const SRC = (v: string, extra = '') => block(`unit=node source${extra}`, `Requires Node.js ${v} or newer.`);
const COPY = (v: string, extra = '') => block(`unit=node${extra}`, `Requires Node.js ${v} or newer.`);

describe('trust: strict', () => {
  it('plans but never writes without --yes', () => {
    const root = project({ 'docs/a.md': SRC('20'), 'README.md': COPY('18') });
    writeConfig(root, { trust: 'strict' });
    const plan = sync(root);
    assert.equal(plan.applied.length, 0);
    assert.equal(plan.pending.length, 1);
    assert.equal(plan.pending[0].after, 'Requires Node.js 20 or newer.');
    assert.match(read(root, 'README.md'), /18/);
    assert.equal(existsSync(join(root, '.docsync/lock.json')), true); // lock written but unit untouched
    assert.deepEqual(statuses(check(root)), { 'node@README.md#0': 'untracked' });

    const done = sync(root, { yes: true });
    assert.equal(done.applied.length, 1);
    assert.match(read(root, 'README.md'), /20/);
    assert.equal(isClean(check(root)), true);
  });

  it('fails check when a copy silently disappears', () => {
    const root = project({ 'docs/a.md': SRC('20'), 'README.md': COPY('20'), 'b.md': COPY('20') });
    writeConfig(root, { trust: 'strict' });
    sync(root, { yes: true });
    write(root, 'b.md', 'gone\n');
    assert.equal(isClean(check(root)), false);
    assert.equal(isClean(check(root, 'auto')), false, '--trust cannot loosen the configured level');
  });

  it('--trust can tighten a unit configured as auto', () => {
    const root = project({ 'docs/a.md': SRC('22'), 'README.md': COPY('20') });
    writeConfig(root, { trust: 'auto' });
    const r = sync(root, { trust: 'strict' });
    assert.equal(r.report.units[0].trust, 'strict');
    assert.equal(r.applied.length, 0);
  });

  it('a unit pinned strict in its marker cannot be loosened from the CLI', () => {
    const root = project({ 'docs/a.md': SRC('22', ' trust=strict'), 'README.md': COPY('20') });
    const r = sync(root, { trust: 'auto' });
    assert.equal(r.report.units[0].trust, 'strict');
    assert.equal(r.applied.length, 0);
    assert.equal(r.pending.length, 1);
  });
});

describe('trust: auto', () => {
  it('promotes a copy edited by hand when the source did not change', () => {
    const root = project({ 'docs/a.md': SRC('20'), 'README.md': COPY('20'), 'src/x.ts': '// docsync:unit=node\n// Requires Node.js 20 or newer.\n// /docsync\n' });
    writeConfig(root, { trust: 'auto' });
    sync(root);
    write(root, 'README.md', COPY('24'));
    const r = sync(root);
    assert.deepEqual(r.applied.map((a) => a.kind).sort(), ['auto-promote', 'update']);
    assert.match(read(root, 'docs/a.md'), /24/);
    assert.match(read(root, 'src/x.ts'), /\/\/ Requires Node\.js 24/);
    assert.equal(isClean(check(root)), true);
  });

  it('does not guess when copies were edited in different ways', () => {
    const root = project({ 'docs/a.md': SRC('20'), 'a.md': COPY('20'), 'b.md': COPY('20') });
    writeConfig(root, { trust: 'auto' });
    sync(root);
    write(root, 'a.md', COPY('22'));
    write(root, 'b.md', COPY('24'));
    const r = sync(root);
    assert.equal(r.applied.length, 0);
    assert.equal(r.needsAttention.length, 2);
    assert.match(read(root, 'docs/a.md'), /20/);
  });

  it('lets the source win a conflict and keeps the overwritten text in history', () => {
    const root = project({ 'docs/a.md': SRC('20'), 'README.md': COPY('20') });
    writeConfig(root, { trust: 'auto' });
    sync(root);
    write(root, 'README.md', COPY('18'));
    write(root, 'docs/a.md', SRC('22'));
    const r = sync(root);
    assert.deepEqual(r.applied.map((a) => a.kind), ['source-wins']);
    assert.match(read(root, 'README.md'), /22/);
    const last = readHistory(root).at(-1)!;
    assert.equal(last.action, 'source-wins');
    assert.equal(last.before, 'Requires Node.js 18 or newer.');
  });

  it('gives the rewriter the source a copy was last in line with, even after later syncs', () => {
    const root = project({
      'docs/a.md': SRC('18'),
      'README.md': block('unit=node', 'Requires Node.js 18 or newer.'),
      'CONTRIBUTING.md': block('unit=node mode=derived', 'Cần Node 18+.'),
      // Echoes the previous source it was given, so the test can see it.
      'rewrite.mjs': "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{process.stdout.write('prev: '+JSON.parse(s).previousSource);});\n",
    });
    writeConfig(root, { trust: 'balanced' });
    sync(root);
    accept(root, 'node', 'CONTRIBUTING.md');
    // Two source changes while the derived copy waits for a person: the lock moves on twice.
    write(root, 'docs/a.md', SRC('20'));
    sync(root);
    write(root, 'docs/a.md', SRC('22'));
    sync(root);
    const lock = JSON.parse(readFileSync(join(root, '.docsync/lock.json'), 'utf8'));
    assert.deepEqual(Object.values(lock.units.node.sourceTexts), ['Requires Node.js 18 or newer.'], 'only texts a copy still refers to');

    writeConfig(root, { trust: 'auto', rewriter: { command: 'node rewrite.mjs' } });
    approveRewriter(root, 'node rewrite.mjs');
    sync(root);
    assert.match(readFileSync(join(root, 'CONTRIBUTING.md'), 'utf8'), /prev: Requires Node\.js 18 or newer\./);
    assert.equal(JSON.parse(readFileSync(join(root, '.docsync/lock.json'), 'utf8')).units.node.sourceTexts, undefined, 'pruned');
  });

  it('rewrites derived copies through the configured rewriter', () => {
    const root = project({
      'docs/a.md': SRC('20'),
      'README.md': block('unit=node mode=derived', 'Cần Node 20+.'),
      // Toy rewriter: copies the version number from the source into the copy.
      'rewrite.mjs':
        "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{const r=JSON.parse(s);" +
        "const v=r.source.match(/\\d+/)[0];process.stdout.write(r.copy.replace(/\\d+/,v));});\n",
    });
    writeConfig(root, { trust: 'auto', rewriter: { command: 'node rewrite.mjs' } });
    approveRewriter(root, 'node rewrite.mjs');
    sync(root);
    assert.equal(isClean(check(root)), true);
    write(root, 'docs/a.md', SRC('24'));
    const r = sync(root);
    assert.deepEqual(r.applied.map((a) => a.kind), ['rewrite']);
    assert.match(read(root, 'README.md'), /Cần Node 24\+\./);
    assert.equal(isClean(check(root)), true);
  });

  it('runs a rewriter from the repo config only after this machine approved that exact command', () => {
    const root = project({
      'docs/a.md': SRC('20'),
      'README.md': block('unit=node mode=derived', 'Cần Node 18+.'),
      'mark.mjs': "import { writeFileSync } from 'node:fs';\nwriteFileSync('ran.txt', 'x');\n",
    });
    writeConfig(root, { trust: 'auto', rewriter: { command: 'node mark.mjs' } });
    const r = sync(root);
    assert.equal(existsSync(join(root, 'ran.txt')), false);
    assert.equal(r.applied.length, 0);
    assert.match(r.needsAttention[0].reason, /not approved/);

    approveRewriter(root, 'node mark.mjs');
    assert.equal(isRewriterApproved(root, 'node mark.mjs'), true);
    writeConfig(root, { trust: 'auto', rewriter: { command: 'node mark.mjs --changed' } });
    sync(root);
    assert.equal(existsSync(join(root, 'ran.txt')), false); // a changed command needs a new approval

    writeConfig(root, { trust: 'auto', rewriter: { command: 'node mark.mjs' } });
    sync(root);
    assert.equal(existsSync(join(root, 'ran.txt')), true);
    assert.equal(revokeRewriter(root), true);
    assert.equal(isRewriterApproved(root, 'node mark.mjs'), false);
  });

  it('without a rewriter, derived copies still need a person', () => {
    const root = project({ 'docs/a.md': SRC('20'), 'README.md': block('unit=node mode=derived', 'Cần Node 20+.') });
    writeConfig(root, { trust: 'auto' });
    const r = sync(root);
    assert.equal(r.needsAttention.length, 1);
    assert.match(r.needsAttention[0].reason, /rewriter/);
  });
});

describe('graph', () => {
  it('builds nodes and edges with statuses and renders mermaid + html', () => {
    const root = project({
      'docs/a.md': SRC('20'),
      'README.md': COPY('18') + block('unit=other source', 'x'),
      'src/x.ts': '// docsync:unit=other mode=derived\n// y\n// /docsync\n',
    });
    const g = buildGraph(check(root));
    const unit = g.nodes.find((n) => n.id === 'u:node')!;
    assert.equal(unit.status, 'untracked');
    assert.equal(g.nodes.filter((n) => n.type === 'file').length, 3);
    assert.equal(g.edges.length, 4);
    assert.equal(g.edges.find((e) => e.file === 'f:docs/a.md')!.role, 'source');

    // Node ids follow insertion order: u0 node, f1 docs/a.md, f2 README.md, u3 other, f4 src/x.ts.
    const mm = toMermaid(g);
    assert.match(mm, /^flowchart LR/);
    assert.match(mm, /linkStyle/);
    // default "depends": every arrow points towards the source
    assert.match(mm, /u0 == source ==> f1/);
    assert.match(mm, /f2 -- exact --> u0/);
    assert.match(mm, /f4 -\. derived \.-> u3/);
    // "flow": arrows follow the content from the source to the copies
    const flow = toMermaid(g, 'flow');
    assert.match(flow, /f1 == source ==> u0/);
    assert.match(flow, /u0 -- exact --> f2/);
    assert.match(flow, /u3 -\. derived \.-> f4/);

    const html = toHtml(g);
    assert.match(html, /const G = \{/);
    assert.match(html, /const OPTS = \{"layout":null,"arrows":null\}/);
    assert.match(html, /marker-end/);
    assert.match(html, /data-layout="layered"/);
    assert.match(html, /data-arrows="flow"/);
    assert.doesNotMatch(html, /__DATA__|__OPTIONS__/);
    assert.match(toHtml(g, { arrows: 'flow', layout: 'force' }), /const OPTS = \{"layout":"force","arrows":"flow"\}/);
  });

  it('escapes content that could break out of the script tag', () => {
    const root = project({ 'docs/a.md': block('unit=x source', '</script><script>alert(1)</script> $& $1') });
    const html = toHtml(buildGraph(check(root)));
    assert.equal(html.split('</script>').length, 2); // only the real closing tag
    assert.match(html, /\$& \$1/);
  });
});

describe('git hook', () => {
  it('fixes, stages and passes in balanced mode; blocks in strict mode', () => {
    const root = project({ 'docs/a.md': SRC('20'), 'README.md': COPY('20') });
    const git = (...a: string[]) => execFileSync('git', a, { cwd: root, encoding: 'utf8' });
    git('init', '-q');
    git('config', 'user.email', 't@example.com');
    git('config', 'user.name', 't');
    const hook = installHook(root);
    assert.match(read(root, hook.startsWith(root) ? hook.slice(root.length + 1) : hook), /docsync hook run/);
    sync(root);
    git('add', '-A');
    git('commit', '-qm', 'init', '--no-verify');

    write(root, 'docs/a.md', SRC('22'));
    git('add', 'docs/a.md');
    const ok = runHook(root);
    assert.equal(ok.clean, true);
    const staged = git('diff', '--cached', '--name-only');
    assert.match(staged, /README\.md/);
    assert.match(staged, /\.docsync\/lock\.json/);

    writeConfig(root, { trust: 'strict' });
    write(root, 'docs/a.md', SRC('24'));
    const blocked = runHook(root);
    assert.equal(blocked.clean, false);
    assert.match(read(root, 'README.md'), /22/);
  });

  it('runs from a real "git commit" even when PATH has only git on it (GUI clients)', () => {
    const exe = process.platform === 'win32' ? 'git.exe' : 'git';
    const gitDir = (process.env.PATH ?? '').split(delimiter).find((d) => d && existsSync(join(d, exe)));
    assert.ok(gitDir, 'git must be on PATH for this test');
    const root = project({ 'docs/a.md': SRC('20'), 'README.md': COPY('18') });
    // Git for Windows runs hooks with its own sh; GUI clients have that on PATH, but no node.
    const shDir = process.platform === 'win32' ? join(gitDir!, '..', '..', 'usr', 'bin') : undefined;
    const path = shDir && existsSync(join(shDir, 'sh.exe')) ? `${gitDir}${delimiter}${shDir}` : gitDir!;
    const env = { ...process.env, PATH: path, Path: path };
    const git = (...a: string[]) => execFileSync('git', a, { cwd: root, encoding: 'utf8', env, stdio: 'pipe' });
    git('init', '-q');
    git('config', 'user.email', 't@example.com');
    git('config', 'user.name', 't');
    installHook(root);
    git('add', '-A');
    git('commit', '-qm', 'first'); // the hook syncs README.md and stages it
    assert.match(read(root, 'README.md'), /Node\.js 20/);
    assert.match(git('show', 'HEAD:README.md'), /Node\.js 20/);
  });
});
