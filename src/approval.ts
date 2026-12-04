import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

/**
 * The rewriter and the commands that generate units are shell commands read from the
 * repository's own config, so cloning a repository must not be enough to run them.
 * Each machine approves the exact command
 * for each project, and the approval lives outside the repository (in the user's home),
 * where a commit cannot add or change it. Changing the command needs a new approval.
 */
interface Approvals {
  version: 1;
  /** project root (real path) -> approved rewriter command */
  rewriters: Record<string, string>;
  /** project root (real path) -> unit id -> approved command that generates the unit's source */
  commands?: Record<string, Record<string, string>>;
}

export function approvalsPath(): string {
  return join(process.env.DOCSYNC_HOME || join(homedir(), '.docsync'), 'approved-rewriters.json');
}

function projectKey(root: string): string {
  let p = resolve(root);
  try {
    // native: also expands Windows 8.3 short names (RUNNER~1), so one project has one key.
    p = realpathSync.native(p);
  } catch {
    // keep the resolved path
  }
  return process.platform === 'win32' ? p.toLowerCase() : p;
}

function readApprovals(): Approvals {
  const p = approvalsPath();
  if (!existsSync(p)) return { version: 1, rewriters: {} };
  try {
    const data = JSON.parse(readFileSync(p, 'utf8')) as Approvals;
    if (data.version === 1 && data.rewriters && typeof data.rewriters === 'object') return data;
  } catch {
    // unreadable file: treat as no approvals, never as approved
  }
  return { version: 1, rewriters: {} };
}

function writeApprovals(a: Approvals): void {
  const p = approvalsPath();
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, JSON.stringify(a, null, 2) + '\n');
}

export function isRewriterApproved(root: string, command: string): boolean {
  return readApprovals().rewriters[projectKey(root)] === command;
}

export function approveRewriter(root: string, command: string): void {
  const a = readApprovals();
  a.rewriters[projectKey(root)] = command;
  writeApprovals(a);
}

/** A generated unit's command runs only when this machine approved that exact command for that unit. */
export function isCommandApproved(root: string, unit: string, command: string): boolean {
  return readApprovals().commands?.[projectKey(root)]?.[unit] === command;
}

export function approveCommands(root: string, commands: Record<string, string>): void {
  const a = readApprovals();
  a.commands ??= {};
  a.commands[projectKey(root)] = { ...(a.commands[projectKey(root)] ?? {}), ...commands };
  writeApprovals(a);
}

/** Returns the number of command approvals removed for this project. */
export function revokeCommands(root: string): number {
  const a = readApprovals();
  const key = projectKey(root);
  const n = Object.keys(a.commands?.[key] ?? {}).length;
  if (n) {
    delete a.commands![key];
    writeApprovals(a);
  }
  return n;
}

/** Returns true when an approval was removed. */
export function revokeRewriter(root: string): boolean {
  const a = readApprovals();
  const key = projectKey(root);
  if (!(key in a.rewriters)) return false;
  delete a.rewriters[key];
  writeApprovals(a);
  return true;
}
