import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isRewriterApproved } from './approval.js';
import { analyze, keyOf, type OccReport, type Report, type UnitReport } from './analyze.js';
import { readConfig, type Config, type Trust } from './config.js';
import { generatedSources } from './generate.js';
import { appendHistory, type HistoryAction } from './history.js';
import { readLock, setSource, sourceTextOf, writeLock, type Lock, type OccRecord, type UnitRecord } from './lock.js';
import { render, unsafeContent, type Block } from './parse.js';
import { runRewriter } from './rewriter.js';
import { scan } from './scan.js';
import { scanValues } from './values.js';
import { hash } from './util.js';

/** Everything docsync compares: marker blocks, value occurrences and generated sources. */
function analyzeProject(root: string, config: Config, lock: Lock, cliTrust?: Trust): Report {
  const { blocks, errors } = scan(root);
  const values = scanValues(root, config);
  for (const b of blocks) {
    if (values.units.has(b.unit)) {
      errors.push({ file: b.file, line: b.startLine, message: `"${b.unit}" is a value unit (.docsync/config.json), so it takes no markers` });
    }
  }
  const all = [...blocks.filter((b) => !values.units.has(b.unit)), ...values.blocks];
  return analyze(all, [...errors, ...values.errors], lock, config, cliTrust, generatedSources(root, config, lock));
}

export function check(root: string, cliTrust?: Trust): Report {
  return analyzeProject(root, readConfig(root), readLock(root), cliTrust);
}

interface Edit {
  block: Block;
  content: string;
}

/**
 * Replace the lines between each block's markers, and values in place. Values are one line
 * long, so writing them first (right to left) keeps every block's line numbers valid.
 */
function applyEdits(root: string, edits: Edit[]): string[] {
  const byFile = new Map<string, Edit[]>();
  for (const e of edits) byFile.set(e.block.file, [...(byFile.get(e.block.file) ?? []), e]);
  for (const [file, list] of byFile) {
    const path = join(root, file);
    const text = readFileSync(path, 'utf8');
    const eol = text.includes('\r\n') ? '\r\n' : '\n';
    let lf = text.replace(/\r\n/g, '\n');
    for (const e of list.filter((x) => x.block.span).sort((a, b) => b.block.span!.start - a.block.span!.start)) {
      lf = lf.slice(0, e.block.span!.start) + e.content + lf.slice(e.block.span!.end);
    }
    const lines = lf.split('\n');
    for (const e of list.filter((x) => !x.block.span).sort((a, b) => b.block.startLine - a.block.startLine)) {
      const { startLine, endLine } = e.block;
      lines.splice(startLine, endLine - startLine - 1, ...render(e.content, e.block));
    }
    writeFileSync(path, lines.join(eol));
  }
  return [...byFile.keys()];
}

export interface SyncOptions {
  dryRun?: boolean;
  /** Overwrite exact copies that diverged or conflict (non-auto units). */
  force?: boolean;
  /** Approve writes for strict units. */
  yes?: boolean;
  /** Trust level from the command line (cannot loosen a unit pinned in a marker or config.units). */
  trust?: Trust;
}

export interface Action {
  kind: Exclude<HistoryAction, 'promote' | 'accept'>;
  unit: string;
  trust: Trust;
  block: Block;
  before: string;
  /** New content; undefined for a rewrite that has not run yet (dry run / strict plan). */
  after?: string;
}

export interface Attention {
  occ: OccReport;
  reason: string;
}

export interface SyncResult {
  report: Report;
  applied: Action[];
  /** Planned but not written: strict units without --yes, or --dry-run. */
  pending: Action[];
  needsAttention: Attention[];
  prunedOrphans: number;
  changedFiles: string[];
}

interface UnitPlan {
  target: string;
  actions: Action[];
  attention: Attention[];
  records: Record<string, OccRecord>;
}

/** Decide what should happen to every copy of a unit, according to its trust level. */
function planUnit(
  u: UnitReport,
  config: Config,
  lockRec: UnitRecord | undefined,
  opts: SyncOptions,
  rewriterApproved: boolean,
): UnitPlan {
  const source = u.source!;
  const T = u.trust;
  const S = u.sourceHash!;
  const sourceChanged = lockRec ? lockRec.sourceHash !== S : false;
  const old = lockRec?.occurrences ?? {};
  const actions: Action[] = [];
  const attention: Attention[] = [];
  const records: Record<string, OccRecord> = {};
  const act = (kind: Action['kind'], block: Block, before: string, after?: string) =>
    actions.push({ kind, unit: u.unit, trust: T, block, before, after });

  // auto: a copy edited while the source stayed the same is taken as the new truth.
  let target = source.content;
  const diverged = u.occurrences.filter((o) => o.block.mode === 'exact' && o.status === 'diverged');
  let splitBrain = false;
  let promoteBlocked: string | undefined;
  // A generated source is never written: its text comes from a command.
  const generated = source.command !== undefined;
  if (T === 'auto' && !sourceChanged && diverged.length && !generated) {
    const versions = new Set(diverged.map((o) => o.block.content));
    if (versions.size === 1) {
      promoteBlocked = unsafeContent(diverged[0].block.content, source);
      if (!promoteBlocked) {
        target = diverged[0].block.content;
        act('auto-promote', source, source.content, target);
      }
    } else {
      splitBrain = true;
    }
  }
  const targetHash = hash(target);
  const targetMoved = target !== source.content;

  for (const o of u.occurrences) {
    const b = o.block;
    const H = hash(b.content);
    const keep = (reason: string) => {
      attention.push({ occ: o, reason });
      if (old[o.key]) records[o.key] = old[o.key];
    };

    if (b.mode === 'exact') {
      if (H === targetHash) {
        records[o.key] = { hash: H, syncedWith: targetHash };
        continue;
      }
      let write: Action['kind'] | undefined;
      if (o.status === 'diverged' && promoteBlocked) {
        keep(`cannot make this copy the new source: ${promoteBlocked}`);
      } else if (o.status === 'stale' || o.status === 'untracked' || (o.status === 'ok' && targetMoved)) {
        write = 'update';
      } else if (o.status === 'diverged' && splitBrain) {
        keep('several copies were edited in different ways; pick one with "docsync promote"');
      } else if ((o.status === 'conflict' || (o.status === 'diverged' && generated)) && T === 'auto') {
        write = 'source-wins';
      } else if ((o.status === 'diverged' || o.status === 'conflict') && opts.force) {
        write = 'force';
      } else {
        keep(
          o.status === 'diverged'
            ? generated
              ? `copy edited by hand, but its text comes from "${source.command}": change what that prints, or "--force" to revert`
              : 'copy edited by hand; "docsync promote" to keep it, "--force" to revert'
            : 'source and copy both changed; choose one',
        );
      }
      if (write) {
        const unsafe = unsafeContent(target, b);
        if (unsafe) keep(`not written: ${unsafe}`);
        else act(write, b, b.content, target);
      }
      continue;
    }

    // derived
    if (o.status === 'ok' && !targetMoved) {
      records[o.key] = { hash: H, syncedWith: targetHash };
    } else if (T === 'auto' && config.rewriter && rewriterApproved) {
      act('rewrite', b, b.content);
    } else if (T === 'auto' && config.rewriter) {
      keep('the rewriter command in .docsync/config.json is not approved on this machine; check it, then run "docsync rewriter allow"');
    } else {
      keep(
        T === 'auto'
          ? 'derived copy needs a rewrite; configure "rewriter" in .docsync/config.json to automate it'
          : 'derived copy: edit it by hand, then "docsync accept"',
      );
    }
  }
  return { target, actions, attention, records };
}

export function sync(root: string, opts: SyncOptions = {}): SyncResult {
  const config = readConfig(root);
  const lock = readLock(root);
  const report = analyzeProject(root, config, lock, opts.trust);
  const applied: Action[] = [];
  const pending: Action[] = [];
  const needsAttention: Attention[] = [];
  const edits: Edit[] = [];
  const rewriterApproved = config.rewriter !== undefined && isRewriterApproved(root, config.rewriter.command);

  const liveUnits = new Set(report.units.map((u) => u.unit));
  for (const u of report.units) {
    if (!u.source || u.errors.length) continue; // leave its lock record untouched
    const plan = planUnit(u, config, lock.units[u.unit], opts, rewriterApproved);
    needsAttention.push(...plan.attention);
    const canApply = !opts.dryRun && (u.trust !== 'strict' || opts.yes === true);
    if (!canApply) {
      pending.push(...plan.actions);
      continue;
    }
    const prev = lock.units[u.unit];
    const targetHash = hash(plan.target);
    for (const a of plan.actions) {
      if (a.kind === 'rewrite') {
        const r = runRewriter(root, config.rewriter!, {
          unit: u.unit,
          file: a.block.file,
          line: a.block.startLine,
          // The source this copy was last in line with, which may be older than the last sync.
          previousSource: sourceTextOf(prev, prev?.occurrences[keyOf(a.block)]?.syncedWith) ?? prev?.sourceText,
          source: plan.target,
          copy: a.block.content,
        });
        const unsafe = r.ok ? unsafeContent(r.text, a.block) : undefined;
        if (!r.ok || unsafe) {
          const occ = u.occurrences.find((o) => o.block === a.block)!;
          needsAttention.push({ occ, reason: r.ok ? `rewriter output not written: ${unsafe}` : `rewriter failed: ${r.error}` });
          const oldRec = prev?.occurrences[occ.key];
          if (oldRec) plan.records[occ.key] = oldRec;
          continue;
        }
        a.after = r.text;
        plan.records[keyOf(a.block)] = { hash: hash(r.text), syncedWith: targetHash };
      } else if (a.block !== u.source) {
        plan.records[keyOf(a.block)] = { hash: targetHash, syncedWith: targetHash };
      }
      edits.push({ block: a.block, content: a.after! });
      applied.push(a);
    }
    const rec: UnitRecord = {
      source: keyOf(u.source),
      sourceHash: prev?.sourceHash ?? targetHash,
      sourceText: prev?.sourceText,
      sourceTexts: prev?.sourceTexts,
      occurrences: plan.records,
    };
    setSource(rec, targetHash, plan.target);
    lock.units[u.unit] = rec;
  }

  let prunedOrphans = 0;
  if (!opts.dryRun) {
    prunedOrphans = report.orphans.filter((o) => !liveUnits.has(o.unit) || lock.units[o.unit]?.occurrences[o.key] === undefined).length;
    for (const id of Object.keys(lock.units)) if (!liveUnits.has(id)) delete lock.units[id];
  }

  let changedFiles: string[] = [];
  if (!opts.dryRun) {
    changedFiles = applyEdits(root, edits);
    writeLock(root, lock);
    appendHistory(
      root,
      applied.map((a) => ({
        action: a.kind,
        unit: a.unit,
        file: a.block.file,
        line: a.block.startLine,
        trust: a.trust,
        before: a.before,
        after: a.after,
      })),
    );
  }
  return { report, applied, pending, needsAttention, prunedOrphans, changedFiles };
}

/** Parse "path" or "path#n" into a matcher for occurrences. */
function matcher(spec?: string): (b: Block) => boolean {
  if (!spec) return () => true;
  const m = /^(.*)#(\d+)$/.exec(spec);
  const file = (m ? m[1] : spec).replace(/\\/g, '/').replace(/^\.\//, '');
  const index = m ? Number(m[2]) : undefined;
  // Windows and macOS file systems ignore case, so "readme.md" names README.md there.
  const fold = process.platform === 'win32' || process.platform === 'darwin' ? (s: string) => s.toLowerCase() : (s: string) => s;
  return (b) => fold(b.file) === fold(file) && (index === undefined || b.index === index);
}

function findUnit(report: Report, unit: string): UnitReport {
  const u = report.units.find((x) => x.unit === unit);
  if (!u) throw new Error(`unit "${unit}" not found`);
  if (!u.source || u.errors.length) throw new Error(`unit "${unit}": ${u.errors.join('; ')}`);
  return u;
}

/**
 * Record derived copies as up to date with the current source, after a person
 * has checked or rewritten them by hand.
 */
export function accept(root: string, unit: string, spec?: string): OccReport[] {
  const u = findUnit(check(root), unit);
  const match = matcher(spec);
  const picked = u.occurrences.filter((o) => match(o.block));
  if (picked.length === 0) throw new Error(`no copy of "${unit}" matches ${spec}`);
  const exact = picked.filter((o) => o.block.mode === 'exact' && o.status !== 'ok');
  if (exact.length) {
    throw new Error(
      `exact copies cannot be accepted while they differ from the source (${exact.map((o) => o.key).join(', ')}); ` +
        'run "docsync sync" or "docsync promote"',
    );
  }
  const lock = readLock(root);
  const rec = (lock.units[unit] ??= { source: keyOf(u.source!), sourceHash: u.sourceHash!, occurrences: {} });
  rec.source = keyOf(u.source!);
  for (const o of picked) rec.occurrences[o.key] = { hash: hash(o.block.content), syncedWith: u.sourceHash! };
  setSource(rec, u.sourceHash!, u.source!.content);
  writeLock(root, lock);
  appendHistory(
    root,
    picked.map((o) => ({ action: 'accept' as const, unit, file: o.block.file, line: o.block.startLine, trust: u.trust })),
  );
  return picked;
}

/**
 * Make a copy's content the new source content, then sync every other copy.
 * Running promote is itself the approval, so strict units are synced too.
 */
export function promote(root: string, unit: string, spec: string, opts: SyncOptions = {}): SyncResult {
  const u = findUnit(check(root, opts.trust), unit);
  const match = matcher(spec);
  const picked = u.occurrences.filter((o) => match(o.block));
  if (picked.length !== 1) {
    throw new Error(
      picked.length === 0 ? `no copy of "${unit}" matches ${spec}` : `${spec} has several copies of "${unit}"; use path#n`,
    );
  }
  const occ = picked[0];
  if (u.source!.command !== undefined) {
    throw new Error(`"${unit}" is generated by "${u.source!.command}"; change what that command prints instead`);
  }
  const unsafe = unsafeContent(occ.block.content, u.source!);
  if (unsafe) throw new Error(`cannot promote ${occ.key}: ${unsafe}`);
  applyEdits(root, [{ block: u.source!, content: occ.block.content }]);
  appendHistory(root, [
    { action: 'promote', unit, file: u.source!.file, line: u.source!.startLine, trust: u.trust, before: u.source!.content, after: occ.block.content },
  ]);
  const result = sync(root, { ...opts, yes: true });
  if (occ.block.mode === 'derived') accept(root, unit, occ.key);
  return result;
}
