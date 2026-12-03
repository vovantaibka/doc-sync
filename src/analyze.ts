import { unitTrust, type Config, type Trust } from './config.js';
import type { Block, ParseError } from './parse.js';
import type { Lock } from './lock.js';
import { hash } from './util.js';

export type Status = 'ok' | 'stale' | 'diverged' | 'conflict' | 'untracked';

export interface OccReport {
  key: string;
  block: Block;
  status: Status;
  detail: string;
}

export interface UnitReport {
  unit: string;
  trust: Trust;
  source?: Block;
  sourceHash?: string;
  occurrences: OccReport[];
  errors: string[];
  warnings: string[];
}

export interface Report {
  units: UnitReport[];
  parseErrors: ParseError[];
  /** Lock entries whose occurrence no longer exists. */
  orphans: { unit: string; key: string; trust: Trust }[];
}

export const FAILING: ReadonlySet<Status> = new Set(['stale', 'diverged', 'conflict', 'untracked']);

export function keyOf(b: Block): string {
  return `${b.file}#${b.index}`;
}

export function where(b: Block): string {
  return `${b.file}:${b.startLine}`;
}

export function analyze(
  blocks: Block[],
  parseErrors: ParseError[],
  lock: Lock,
  config: Config = { trust: 'balanced' },
  cliTrust?: Trust,
): Report {
  const byUnit = new Map<string, Block[]>();
  for (const b of blocks) {
    const list = byUnit.get(b.unit) ?? [];
    list.push(b);
    byUnit.set(b.unit, list);
  }

  const units: UnitReport[] = [];
  for (const [unit, list] of [...byUnit].sort(([a], [b]) => a.localeCompare(b))) {
    const sources = list.filter((b) => b.isSource);
    const trust = unitTrust(config, unit, sources.length === 1 ? sources[0].trust : undefined, cliTrust);
    const report: UnitReport = { unit, trust, occurrences: [], errors: [], warnings: [] };
    units.push(report);
    const pinnedOnCopy = list.filter((b) => !b.isSource && b.trust);
    if (pinnedOnCopy.length) {
      report.warnings.push(`trust= is only read from the source marker; ignored at ${pinnedOnCopy.map(where).join(', ')}`);
    }
    if (sources.length === 0) {
      report.errors.push(`no occurrence is marked "source" (${list.map(where).join(', ')})`);
      continue;
    }
    if (sources.length > 1) {
      report.errors.push(`more than one source: ${sources.map(where).join(', ')}`);
      continue;
    }
    const source = sources[0];
    const S = hash(source.content);
    report.source = source;
    report.sourceHash = S;
    if (list.length === 1) report.warnings.push('only one occurrence; nothing to keep in sync');

    const rec = lock.units[unit];
    for (const b of list) {
      if (b === source) continue;
      const key = keyOf(b);
      const H = hash(b.content);
      const r = rec?.occurrences[key];
      let status: Status;
      let detail = '';
      if (b.mode === 'exact' && H === S) {
        status = 'ok';
      } else if (!r) {
        status = 'untracked';
        detail = b.mode === 'exact' ? 'differs from source and was never synced' : 'derived copy was never accepted';
      } else {
        const sourceChanged = S !== r.syncedWith;
        const occChanged = H !== r.hash;
        if (sourceChanged && occChanged) {
          status = 'conflict';
          detail = 'both the source and this copy changed since the last sync';
        } else if (sourceChanged) {
          status = 'stale';
          detail = 'source changed since the last sync';
        } else if (occChanged) {
          status = 'diverged';
          detail = 'this copy was edited but the source was not';
        } else if (b.mode === 'exact') {
          status = 'stale'; // lock is inconsistent with an exact copy
          detail = 'differs from source';
        } else {
          status = 'ok';
        }
      }
      report.occurrences.push({ key, block: b, status, detail });
    }
  }

  const present = new Set(blocks.map((b) => `${b.unit}\0${keyOf(b)}`));
  const trustOf = new Map(units.map((u) => [u.unit, u.trust]));
  const orphans: Report['orphans'] = [];
  for (const [unit, u] of Object.entries(lock.units)) {
    for (const key of Object.keys(u.occurrences)) {
      if (!present.has(`${unit}\0${key}`)) {
        orphans.push({ unit, key, trust: trustOf.get(unit) ?? unitTrust(config, unit, undefined, cliTrust) });
      }
    }
  }
  return { units, parseErrors, orphans };
}

/** Clean = nothing out of sync. Strict units also fail on copies that silently disappeared. */
export function isClean(r: Report): boolean {
  return (
    r.parseErrors.length === 0 &&
    r.units.every((u) => u.errors.length === 0 && u.occurrences.every((o) => !FAILING.has(o.status))) &&
    r.orphans.every((o) => o.trust !== 'strict')
  );
}
