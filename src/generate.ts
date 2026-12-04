import { spawnSync } from 'node:child_process';
import { isCommandApproved } from './approval.js';
import type { Config } from './config.js';
import { syncedSourceText, type Lock } from './lock.js';
import { normalize } from './util.js';

/** The source of a unit whose text is the output of a command. */
export interface Generated {
  command: string;
  /** Output (normalized), or the output recorded at the last sync when the command did not run. */
  content?: string;
  /** Why there is no content: the command failed, or it is not approved and was never synced. */
  error?: string;
  /** Set when content comes from the lock instead of a fresh run. */
  warning?: string;
}

// Colour and cursor escape sequences: a terminal styling the output must not change the text.
const ANSI = /\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07]*\x07/g;

export function runCommand(root: string, command: string, timeoutMs = 60_000): { ok: true; text: string } | { ok: false; error: string } {
  const r = spawnSync(command, {
    cwd: root,
    shell: true,
    encoding: 'utf8',
    timeout: timeoutMs,
    maxBuffer: 16 * 1024 * 1024,
    env: { ...process.env, NO_COLOR: '1', FORCE_COLOR: '0' },
  });
  if (r.error) return { ok: false, error: r.error.message };
  if (r.status !== 0) {
    const err = (r.stderr || r.stdout || '').trim().split('\n').slice(0, 3).join(' / ');
    return { ok: false, error: `exited with ${r.status ?? r.signal}${err ? `: ${err.slice(0, 300)}` : ''}` };
  }
  const text = normalize((r.stdout ?? '').replace(ANSI, ''));
  if (text === '') return { ok: false, error: 'printed nothing' };
  return { ok: true, text };
}

/**
 * Sources of the units that config generates with a command. An approved command runs;
 * one that is not approved on this machine falls back to the output the copies were last
 * brought in line with (recorded in the lock), so they can still be compared (with a warning).
 */
export function generatedSources(root: string, config: Config, lock: Lock): Map<string, Generated> {
  const out = new Map<string, Generated>();
  for (const [unit, u] of Object.entries(config.units ?? {})) {
    if (!u.command) continue;
    const command = u.command;
    if (isCommandApproved(root, unit, command)) {
      const r = runCommand(root, command, u.timeoutMs);
      out.set(unit, r.ok ? { command, content: r.text } : { command, error: `command "${command}" ${r.error}` });
      continue;
    }
    const recorded = syncedSourceText(lock.units[unit]);
    out.set(
      unit,
      recorded !== undefined
        ? {
            command,
            content: recorded,
            warning: `command not approved on this machine, so copies were compared with its output at the last sync; check it, then run "docsync commands allow"`,
          }
        : { command, error: `command "${command}" is not approved on this machine; check it, then run "docsync commands allow"` },
    );
  }
  return out;
}
