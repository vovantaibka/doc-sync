import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

/**
 * How much docsync may do on its own.
 * - strict:   never writes without an explicit `--yes`; prints the plan instead.
 * - balanced: rewrites stale exact copies; everything else needs a person.
 * - auto:     resolves everything it can: promotes edited copies, lets the source win
 *             conflicts, and rewrites derived copies through the configured rewriter.
 */
export type Trust = 'strict' | 'balanced' | 'auto';
export const TRUST_LEVELS: readonly Trust[] = ['strict', 'balanced', 'auto'];

export interface RewriterConfig {
  /** Shell command. Receives a JSON request on stdin, prints the new copy text on stdout. */
  command: string;
  timeoutMs?: number;
}

/** A place where a value unit's value appears: the first capture group of `pattern` in `file`. */
export interface ValuePattern {
  file: string;
  pattern: string;
}

export interface UnitConfig {
  trust?: Trust;
  /**
   * Shell command whose output is the unit's source (e.g. a CLI's --help). Every marker
   * of the unit is then a copy. Runs only after "docsync commands allow" on this machine.
   */
  command?: string;
  timeoutMs?: number;
  /** A short value (version, port, limit) found by patterns instead of markers. */
  value?: { source: ValuePattern; uses: ValuePattern[] };
}

export interface Config {
  trust: Trust;
  /** Per-unit settings. */
  units?: Record<string, UnitConfig>;
  rewriter?: RewriterConfig;
}

export const CONFIG_PATH = '.docsync/config.json';

export function isTrust(v: unknown): v is Trust {
  return typeof v === 'string' && (TRUST_LEVELS as readonly string[]).includes(v);
}

export function readConfig(root: string): Config {
  const p = join(root, CONFIG_PATH);
  if (!existsSync(p)) return { trust: 'balanced' };
  const raw = JSON.parse(readFileSync(p, 'utf8')) as Partial<Config>;
  const trust = raw.trust ?? 'balanced';
  if (!isTrust(trust)) throw new Error(`${CONFIG_PATH}: trust must be one of ${TRUST_LEVELS.join(', ')}`);
  for (const [id, u] of Object.entries(raw.units ?? {})) {
    if (u.trust !== undefined && !isTrust(u.trust)) throw new Error(`${CONFIG_PATH}: units.${id}.trust is invalid`);
    if (u.command !== undefined && (typeof u.command !== 'string' || u.command.trim() === '')) {
      throw new Error(`${CONFIG_PATH}: units.${id}.command must be a non-empty string`);
    }
    if (u.value !== undefined) {
      const ok = (p: unknown) => !!p && typeof (p as ValuePattern).file === 'string' && typeof (p as ValuePattern).pattern === 'string';
      if (!ok(u.value.source) || !Array.isArray(u.value.uses) || !u.value.uses.every(ok)) {
        throw new Error(`${CONFIG_PATH}: units.${id}.value needs source {file, pattern} and uses [{file, pattern}, ...]`);
      }
      if (u.command !== undefined) throw new Error(`${CONFIG_PATH}: units.${id} cannot have both a command and a value`);
    }
    if (u.timeoutMs !== undefined && !(typeof u.timeoutMs === 'number' && u.timeoutMs > 0)) {
      throw new Error(`${CONFIG_PATH}: units.${id}.timeoutMs must be a positive number`);
    }
  }
  if (raw.rewriter && typeof raw.rewriter.command !== 'string') {
    throw new Error(`${CONFIG_PATH}: rewriter.command must be a string`);
  }
  return { trust, units: raw.units, rewriter: raw.rewriter };
}

export function writeConfig(root: string, config: Config): void {
  const p = join(root, CONFIG_PATH);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, JSON.stringify(config, null, 2) + '\n');
}

const RANK: Record<Trust, number> = { strict: 0, balanced: 1, auto: 2 };

/**
 * Effective trust of a unit: source marker, then config.units, then config.trust.
 * A --trust flag can only make it stricter, so a run from the command line or CI
 * never gets more freedom than the team configured.
 */
export function unitTrust(config: Config, unit: string, markerTrust: Trust | undefined, cliTrust?: Trust): Trust {
  const base = markerTrust ?? config.units?.[unit]?.trust ?? config.trust;
  return cliTrust !== undefined && RANK[cliTrust] < RANK[base] ? cliTrust : base;
}
