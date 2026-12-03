import { spawnSync } from 'node:child_process';
import type { RewriterConfig } from './config.js';
import { normalize } from './util.js';

/** What a rewriter receives on stdin (JSON). It prints the new copy text on stdout. */
export interface RewriteRequest {
  unit: string;
  file: string;
  line: number;
  /** Source text the copy was last in line with (may be missing for a copy never synced). */
  previousSource?: string;
  source: string;
  copy: string;
}

export type RewriteResult = { ok: true; text: string } | { ok: false; error: string };

export function runRewriter(root: string, cfg: RewriterConfig, req: RewriteRequest): RewriteResult {
  const r = spawnSync(cfg.command, {
    cwd: root,
    shell: true,
    input: JSON.stringify(req),
    encoding: 'utf8',
    timeout: cfg.timeoutMs ?? 120_000,
    maxBuffer: 16 * 1024 * 1024,
  });
  if (r.error) return { ok: false, error: r.error.message };
  if (r.status !== 0) return { ok: false, error: `rewriter exited with ${r.status}: ${(r.stderr || '').trim().slice(0, 300)}` };
  const text = normalize(r.stdout ?? '');
  if (text === '') return { ok: false, error: 'rewriter printed nothing' };
  return { ok: true, text };
}
