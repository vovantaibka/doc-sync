#!/usr/bin/env node
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { FAILING, isClean, where, type Report } from './analyze.js';
import { approvalsPath, approveRewriter, isRewriterApproved, revokeRewriter } from './approval.js';
import { isTrust, readConfig, TRUST_LEVELS, type Trust } from './config.js';
import { findRoot, initProject, initRoot, writeAgentSection } from './project.js';
import { ARROW_MODES, buildGraph, LAYOUT_MODES, toHtml, toMermaid, type ArrowMode, type LayoutMode } from './graph.js';
import { readHistory } from './history.js';
import { installHook, runHook, uninstallHook } from './hook.js';
import { accept, check, promote, sync, type Action, type SyncResult } from './sync.js';
import { watch } from './watch.js';

const HELP = `docsync - keep duplicated docs (Markdown + code comments) in sync

Usage:
  docsync init [--trust strict|balanced|auto] [--hook] [--agents]
                                               Set up docsync in this project (like "codegraph init"):
                                               .docsync/config.json, plus the git hook (--hook) and
                                               instructions for AI agents in CLAUDE.md/AGENTS.md (--agents)
  docsync agents                               Add or refresh the AI agent instructions only
  docsync check [--format text|json|github]    Report copies that are out of sync (exit 1 if any)
  docsync sync [--dry-run] [--yes] [--force]   Fix what the trust level allows; --yes approves strict units
  docsync accept <unit> [file[#n]]             Mark derived copies as reviewed against the current source
  docsync promote <unit> <file[#n]>            Make a copy the new source content, then sync the rest
  docsync watch                                Sync on every file change (strict units are only reported)
  docsync hook install|uninstall|run           Git pre-commit hook: sync, stage the fixes, block if still out of sync
  docsync rewriter [allow|revoke]              Show the rewriter command, or approve/revoke it on this machine.
                                               It only runs after "allow", and again after every change to it.
  docsync graph [--format html|mermaid|json] [--out file] [--open]
                [--arrows depends|flow] [--layout layered|force]
                                               Visualize which files share which content.
                                               Arrows: "depends" (default) points copy → unit → source,
                                               "flow" follows the content source → unit → copy.
                                               Layout: initial automatic arrangement of the HTML page.
  docsync log [--limit n]                      What docsync changed, with the text it replaced
  docsync list                                 List units and where they appear

Options:
  --root <dir>      Project root (default: nearest folder with .docsync/, else the git root)
  --trust <level>   Make this run stricter than configured (it can never loosen the configured level)

Trust levels:
  strict    nothing is written without --yes; check also fails when a copy disappears
  balanced  stale exact copies are rewritten; everything else needs a person (default)
  auto      edited copies are promoted, the source wins conflicts, derived copies go through the rewriter

Markers:
  Markdown:  <!-- docsync:unit=install source trust=strict -->  ...  <!-- /docsync -->
  Code:      // docsync:unit=install mode=derived               ...  // /docsync
`;

const LABEL: Record<string, string> = {
  ok: 'OK',
  stale: 'STALE',
  diverged: 'DIVERGED',
  conflict: 'CONFLICT',
  untracked: 'UNTRACKED',
};

const ACTION_LABEL: Record<Action['kind'], string> = {
  update: 'update',
  force: 'overwrite',
  'source-wins': 'source wins',
  'auto-promote': 'promote copy',
  rewrite: 'rewrite',
};

function printText(r: Report): void {
  for (const e of r.parseErrors) console.log(`error  ${e.file}:${e.line}  ${e.message}`);
  for (const u of r.units) {
    const bad = u.errors.length > 0 || u.occurrences.some((o) => FAILING.has(o.status));
    console.log(`${bad ? '✗' : '✓'} ${u.unit}  [${u.trust}]${u.source ? `  source ${where(u.source)}` : ''}`);
    for (const e of u.errors) console.log(`    error      ${e}`);
    for (const w of u.warnings) console.log(`    warning    ${w}`);
    for (const o of u.occurrences) {
      if (o.status === 'ok') continue;
      console.log(`    ${LABEL[o.status].padEnd(10)} ${where(o.block).padEnd(32)} ${o.block.mode.padEnd(8)} ${o.detail}`);
    }
  }
  for (const o of r.orphans) {
    console.log(`${o.trust === 'strict' ? 'error  ' : 'warning'}  ${o.unit}: ${o.key} is in the lock but its marker is gone (run sync to prune)`);
  }
  const outOfSync = r.units.filter((u) => u.errors.length || u.occurrences.some((o) => FAILING.has(o.status))).length;
  console.log(`\n${r.units.length} unit(s), ${outOfSync} need attention${r.parseErrors.length ? `, ${r.parseErrors.length} marker error(s)` : ''}`);
}

function esc(s: string): string {
  return s.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
}

function printGithub(r: Report): void {
  for (const e of r.parseErrors) console.log(`::error file=${e.file},line=${e.line}::${esc(`[docsync] ${e.message}`)}`);
  for (const u of r.units) {
    for (const e of u.errors) console.log(`::error::${esc(`[docsync] ${u.unit}: ${e}`)}`);
    for (const o of u.occurrences) {
      if (!FAILING.has(o.status)) continue;
      const src = u.source ? ` (source: ${where(u.source)})` : '';
      console.log(`::error file=${o.block.file},line=${o.block.startLine}::${esc(`[docsync] ${u.unit} ${LABEL[o.status]}: ${o.detail}${src}`)}`);
    }
  }
  for (const o of r.orphans) {
    if (o.trust === 'strict') console.log(`::error::${esc(`[docsync] ${o.unit}: copy ${o.key} disappeared`)}`);
  }
}

function toJson(r: Report): unknown {
  return {
    clean: isClean(r),
    parseErrors: r.parseErrors,
    orphans: r.orphans,
    units: r.units.map((u) => ({
      unit: u.unit,
      trust: u.trust,
      source: u.source && where(u.source),
      errors: u.errors,
      warnings: u.warnings,
      occurrences: u.occurrences.map((o) => ({ location: where(o.block), key: o.key, mode: o.block.mode, status: o.status, detail: o.detail })),
    })),
  };
}

/** Old/new lines of a planned change, for strict review. */
function printDiff(a: Action): void {
  for (const l of a.before.split('\n')) console.log(`      - ${l}`);
  if (a.after === undefined) console.log('      + (text produced by the rewriter)');
  else for (const l of a.after.split('\n')) console.log(`      + ${l}`);
}

function printSync(res: SyncResult, dryRun: boolean): void {
  for (const e of res.report.parseErrors) console.log(`error     ${e.file}:${e.line}  ${e.message}`);
  for (const u of res.report.units) for (const e of u.errors) console.log(`error     ${u.unit}: ${e}`);
  for (const a of res.applied) console.log(`done      ${a.unit}  ${where(a.block)}  ${ACTION_LABEL[a.kind]}`);
  for (const a of res.pending) {
    console.log(`planned   ${a.unit}  ${where(a.block)}  ${ACTION_LABEL[a.kind]}  [${a.trust}]`);
    printDiff(a);
  }
  for (const x of res.needsAttention) console.log(`manual    ${x.occ.block.unit}  ${where(x.occ.block)}  ${LABEL[x.occ.status]}: ${x.reason}`);
  if (res.prunedOrphans) console.log(`pruned    ${res.prunedOrphans} lock entr${res.prunedOrphans === 1 ? 'y' : 'ies'} for removed copies`);
  console.log(
    `\n${res.applied.length} change(s) applied, ${res.pending.length} planned${dryRun ? ' (dry run)' : ''}, ${res.needsAttention.length} need a person`,
  );
  if (res.pending.length && !dryRun) console.log('Strict units: review the plan above, then run "docsync sync --yes".');
}

/**
 * Open a file with the default app. No shell is involved (on Windows, going through
 * "cmd /c start" would let characters like & in the path run as commands).
 */
function openFile(path: string): void {
  const cmd = process.platform === 'win32' ? 'explorer.exe' : process.platform === 'darwin' ? 'open' : 'xdg-open';
  const child = spawn(cmd, [path], { detached: true, stdio: 'ignore' });
  child.on('error', () => console.error(`could not run ${cmd}; open ${path} in a browser yourself`));
  child.unref();
}

function main(argv: string[]): number | 'keep-alive' {
  const args: string[] = [];
  const flags = new Map<string, string | true>();
  const valued = new Set(['root', 'format', 'trust', 'out', 'limit', 'arrows', 'layout']);
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--') && valued.has(a.slice(2))) flags.set(a.slice(2), argv[++i] ?? '');
    else if (a.startsWith('--')) flags.set(a.slice(2), true);
    else if (a === '-h') flags.set('help', true);
    else args.push(a);
  }
  const str = (k: string) => (typeof flags.get(k) === 'string' ? (flags.get(k) as string) : undefined);
  const [cmd, ...rest] = args;
  const root = str('root') !== undefined ? resolve(str('root')!) : cmd === 'init' ? initRoot('.') : findRoot('.');
  const trustFlag = str('trust');
  if (trustFlag !== undefined && !isTrust(trustFlag)) throw new Error(`--trust must be one of ${TRUST_LEVELS.join(', ')}`);
  const trust = trustFlag as Trust | undefined;

  if (!cmd || flags.has('help') || cmd === 'help') {
    console.log(HELP);
    return cmd ? 0 : 1;
  }

  switch (cmd) {
    case 'init': {
      const done = initProject(root, {
        trust: trust ?? 'balanced',
        hook: flags.has('hook'),
        agents: flags.has('agents'),
        force: flags.has('force'),
      });
      console.log(`docsync initialised in ${root}`);
      for (const d of done) console.log(`  ${d}`);
      console.log('\nNext: wrap shared content in markers (see "docsync help"), then run "docsync sync".');
      return 0;
    }
    case 'agents': {
      // Add or refresh only the AI agent instructions in an already initialised project.
      const targets = ['CLAUDE.md', 'AGENTS.md'].filter((f) => existsSync(resolve(root, f)));
      for (const f of targets.length ? targets : ['CLAUDE.md']) {
        console.log(`${writeAgentSection(resolve(root, f))} docsync section in ${f}`);
      }
      return 0;
    }
    case 'check': {
      const r = check(root, trust);
      const fmt = str('format') ?? 'text';
      if (fmt === 'json') console.log(JSON.stringify(toJson(r), null, 2));
      else if (fmt === 'github') printGithub(r);
      else printText(r);
      return isClean(r) ? 0 : 1;
    }
    case 'sync': {
      const dryRun = flags.has('dry-run');
      const res = sync(root, { dryRun, force: flags.has('force'), yes: flags.has('yes'), trust });
      printSync(res, dryRun);
      const failed = res.report.parseErrors.length > 0 || res.report.units.some((u) => u.errors.length > 0);
      return failed || res.needsAttention.length || res.pending.length ? 1 : 0;
    }
    case 'accept': {
      const [unit, spec] = rest;
      if (!unit) throw new Error('usage: docsync accept <unit> [file[#n]]');
      for (const o of accept(root, unit, spec)) console.log(`accepted  ${unit}  ${where(o.block)}`);
      return 0;
    }
    case 'promote': {
      const [unit, spec] = rest;
      if (!unit || !spec) throw new Error('usage: docsync promote <unit> <file[#n]>');
      const res = promote(root, unit, spec, { trust });
      console.log(`promoted ${spec} to the source of "${unit}"`);
      printSync(res, false);
      return 0;
    }
    case 'watch': {
      const cfg = readConfig(root);
      console.log(`watching ${root} (trust: ${trust ?? cfg.trust}). Ctrl+C to stop.`);
      let lastOpen = '';
      watch(root, { trust }, (res) => {
        // Only repeat the open items when they change, so the log stays readable.
        const open = JSON.stringify([
          res.pending.map((a) => [a.unit, a.block.file, a.block.startLine, a.kind]),
          res.needsAttention.map((x) => [x.occ.key, x.occ.status]),
        ]);
        if (!res.applied.length && open === lastOpen) return;
        console.log(`\n[${new Date().toLocaleTimeString()}]`);
        if (open === lastOpen) for (const a of res.applied) console.log(`done      ${a.unit}  ${where(a.block)}  ${ACTION_LABEL[a.kind]}`);
        else printSync(res, false);
        lastOpen = open;
      });
      return 'keep-alive';
    }
    case 'hook': {
      const sub = rest[0];
      if (sub === 'install') {
        console.log(`installed ${installHook(root, flags.has('force'))}`);
        return 0;
      }
      if (sub === 'uninstall') {
        const p = uninstallHook(root);
        console.log(p ? `removed ${p}` : 'no docsync hook installed');
        return 0;
      }
      if (sub === 'run') {
        const { sync: res, report, clean } = runHook(root);
        if (res.applied.length) {
          console.log('docsync fixed and staged:');
          for (const a of res.applied) console.log(`  ${a.unit}  ${where(a.block)}  ${ACTION_LABEL[a.kind]}`);
        }
        if (!clean) {
          console.log('docsync: documentation is out of sync, commit blocked.\n');
          printText(report);
          if (res.pending.length) console.log('Strict units: run "docsync sync" to review, then "docsync sync --yes".');
        }
        return clean ? 0 : 1;
      }
      throw new Error('usage: docsync hook install|uninstall|run');
    }
    case 'rewriter': {
      const sub = rest[0];
      if (sub === 'revoke') {
        console.log(revokeRewriter(root) ? `revoked the rewriter approval for ${root}` : 'no rewriter approval for this project');
        return 0;
      }
      if (sub !== undefined && sub !== 'allow') throw new Error('usage: docsync rewriter [allow|revoke]');
      const command = readConfig(root).rewriter?.command;
      if (command === undefined) {
        console.log('no rewriter configured in .docsync/config.json');
        return sub === 'allow' ? 1 : 0;
      }
      if (sub === 'allow') {
        approveRewriter(root, command);
        console.log(`approved on this machine (stored in ${approvalsPath()}):\n  ${command}`);
        console.log('It runs with your permissions. If the command changes, docsync asks for approval again.');
        return 0;
      }
      const ok = isRewriterApproved(root, command);
      console.log(`rewriter: ${command}\nstatus:   ${ok ? 'approved on this machine' : 'NOT approved; read the command, then run "docsync rewriter allow"'}`);
      return 0;
    }
    case 'graph': {
      const arrows = str('arrows');
      const layout = str('layout');
      if (arrows !== undefined && !(ARROW_MODES as readonly string[]).includes(arrows)) {
        throw new Error(`--arrows must be one of ${ARROW_MODES.join(', ')}`);
      }
      if (layout !== undefined && !(LAYOUT_MODES as readonly string[]).includes(layout)) {
        throw new Error(`--layout must be one of ${LAYOUT_MODES.join(', ')}`);
      }
      const g = buildGraph(check(root, trust));
      const fmt = str('format') ?? 'html';
      const text =
        fmt === 'mermaid'
          ? toMermaid(g, (arrows as ArrowMode | undefined) ?? 'depends')
          : fmt === 'json'
            ? JSON.stringify(g, null, 2) + '\n'
            : toHtml(g, { arrows: arrows as ArrowMode | undefined, layout: layout as LayoutMode | undefined });
      const out = str('out') ?? (fmt === 'html' ? '.docsync/graph.html' : undefined);
      if (!out) {
        process.stdout.write(text);
        return 0;
      }
      const p = resolve(root, out);
      mkdirSync(dirname(p), { recursive: true });
      writeFileSync(p, text);
      console.log(`wrote ${p}`);
      if (flags.has('open')) openFile(p);
      return 0;
    }
    case 'log': {
      const limit = Number(str('limit') ?? 20);
      const entries = readHistory(root).slice(-limit);
      if (!entries.length) console.log('no history yet');
      for (const e of entries) {
        console.log(`${e.time}  ${e.action.padEnd(12)} ${e.unit}  ${e.file}:${e.line}  [${e.trust}]`);
        if (e.before !== undefined && flags.has('verbose')) printDiff({ before: e.before, after: e.after } as Action);
      }
      return 0;
    }
    case 'list': {
      const r = check(root, trust);
      for (const u of r.units) {
        console.log(`${u.unit}  [${u.trust}]`);
        if (u.source) console.log(`    source   ${where(u.source)}`);
        for (const o of u.occurrences) console.log(`    ${o.block.mode.padEnd(8)} ${where(o.block)}`);
      }
      return 0;
    }
    default:
      console.error(`unknown command "${cmd}"\n`);
      console.log(HELP);
      return 1;
  }
}

try {
  const code = main(process.argv.slice(2));
  if (code !== 'keep-alive') process.exitCode = code;
} catch (e) {
  console.error(`docsync: ${(e as Error).message}`);
  process.exitCode = 2;
}
