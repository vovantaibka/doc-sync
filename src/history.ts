import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { Trust } from './config.js';

export type HistoryAction = 'update' | 'force' | 'source-wins' | 'auto-promote' | 'promote' | 'rewrite' | 'accept';

/** One change docsync made. `before` keeps the overwritten text so nothing is lost silently. */
export interface HistoryEntry {
  time: string;
  action: HistoryAction;
  unit: string;
  file: string;
  line: number;
  trust: Trust;
  before?: string;
  after?: string;
}

export const HISTORY_PATH = '.docsync/history.jsonl';

export function appendHistory(root: string, entries: Omit<HistoryEntry, 'time'>[]): void {
  if (entries.length === 0) return;
  const p = join(root, HISTORY_PATH);
  mkdirSync(dirname(p), { recursive: true });
  const time = new Date().toISOString();
  appendFileSync(p, entries.map((e) => JSON.stringify({ time, ...e }) + '\n').join(''));
}

export function readHistory(root: string): HistoryEntry[] {
  const p = join(root, HISTORY_PATH);
  if (!existsSync(p)) return [];
  return readFileSync(p, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l) as HistoryEntry);
}
