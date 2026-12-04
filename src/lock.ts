import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

export interface OccRecord {
  /** Hash of this occurrence's content when it was last synced/accepted. */
  hash: string;
  /** Hash of the source content it was synced against. */
  syncedWith: string;
}

export interface UnitRecord {
  source: string; // occurrence key of the source
  sourceHash: string;
  /** Source text at the last sync, so a rewriter can see what changed. */
  sourceText?: string;
  /**
   * Older source texts that some copy is still synced with (keyed by hash), e.g. a derived
   * copy waiting for a person. Without them, a sync that moves the source on would lose
   * the text such a copy was written against.
   */
  sourceTexts?: Record<string, string>;
  occurrences: Record<string, OccRecord>;
}

/** Source text with this hash, if the lock still has it. */
export function sourceTextOf(rec: UnitRecord | undefined, h: string | undefined): string | undefined {
  if (!rec || h === undefined) return undefined;
  return h === rec.sourceHash ? rec.sourceText : rec.sourceTexts?.[h];
}

/**
 * Record a new current source on a unit, keeping the text of every older source that a
 * copy is still synced with, and dropping the texts no copy refers to any more.
 */
export function setSource(rec: UnitRecord, sourceHash: string, sourceText: string): void {
  const known: Record<string, string> = { ...(rec.sourceTexts ?? {}) };
  if (rec.sourceText !== undefined) known[rec.sourceHash] = rec.sourceText;
  rec.sourceHash = sourceHash;
  rec.sourceText = sourceText;
  const kept: Record<string, string> = {};
  for (const o of Object.values(rec.occurrences)) {
    if (o.syncedWith !== sourceHash && known[o.syncedWith] !== undefined) kept[o.syncedWith] = known[o.syncedWith];
  }
  if (Object.keys(kept).length) rec.sourceTexts = kept;
  else delete rec.sourceTexts;
}

/**
 * The source text the copies were last brought in line with: the current one when any copy
 * (or none at all) is synced with it, else the one most copies are synced with. A sync that
 * saw a passing state and updated no copy does not move this.
 */
export function syncedSourceText(rec: UnitRecord | undefined): string | undefined {
  if (!rec) return undefined;
  const counts = new Map<string, number>();
  for (const o of Object.values(rec.occurrences)) counts.set(o.syncedWith, (counts.get(o.syncedWith) ?? 0) + 1);
  if (counts.size === 0 || counts.has(rec.sourceHash)) return rec.sourceText;
  const [best] = [...counts].sort((a, b) => b[1] - a[1]);
  return sourceTextOf(rec, best[0]) ?? rec.sourceText;
}

export interface Lock {
  version: 1;
  units: Record<string, UnitRecord>;
}

export const LOCK_PATH = '.docsync/lock.json';

export function readLock(root: string): Lock {
  const p = join(root, LOCK_PATH);
  if (!existsSync(p)) return { version: 1, units: {} };
  const data = JSON.parse(readFileSync(p, 'utf8')) as Lock;
  if (data.version !== 1 || typeof data.units !== 'object') throw new Error(`${LOCK_PATH}: unsupported format`);
  return data;
}

function sortKeys<T>(obj: Record<string, T>): Record<string, T> {
  return Object.fromEntries(Object.entries(obj).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}

export function writeLock(root: string, lock: Lock): void {
  const units = sortKeys(
    Object.fromEntries(
      Object.entries(lock.units).map(([id, u]) => [id, { ...u, occurrences: sortKeys(u.occurrences) }]),
    ),
  );
  const p = join(root, LOCK_PATH);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, JSON.stringify({ version: 1, units }, null, 2) + '\n');
}
