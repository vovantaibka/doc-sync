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
  occurrences: Record<string, OccRecord>;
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
