import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isClean, type Report } from './analyze.js';
import { HISTORY_PATH } from './history.js';
import { LOCK_PATH } from './lock.js';
import { check, sync, type SyncResult } from './sync.js';

const MARK = '# docsync pre-commit hook';

/** Single-quote for sh. */
const shq = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
/** sh (also Git for Windows' sh) understands C:/... but not C:\... */
const shPath = (p: string) => p.replace(/\\/g, '/');

/**
 * The hook runs under sh on every platform (Git for Windows ships one). GUI git clients
 * often start it with a short PATH that has no node or docsync on it (nvm, Homebrew,
 * Windows npm folder), so it also remembers the node and docsync that installed it.
 */
function hookScript(): string {
  const node = shPath(process.execPath);
  const cli = shPath(fileURLToPath(new URL('./cli.js', import.meta.url)));
  return `#!/bin/sh
${MARK} (installed by "docsync hook install"; remove with "docsync hook uninstall")
if command -v docsync >/dev/null 2>&1; then
  exec docsync hook run
elif [ -f ${shq(cli)} ] && [ -f ${shq(node)} ]; then
  exec ${shq(node)} ${shq(cli)} hook run
elif command -v npx >/dev/null 2>&1; then
  exec npx --no-install docsync hook run
else
  echo "docsync pre-commit hook: docsync not found; reinstall it, then run \\"docsync hook install --force\\"" >&2
  exit 1
fi
`;
}

function hookPath(root: string): string {
  const p = execFileSync('git', ['rev-parse', '--git-path', 'hooks/pre-commit'], { cwd: root, encoding: 'utf8' }).trim();
  return isAbsolute(p) ? p : join(root, p);
}

export function installHook(root: string, force = false): string {
  const p = hookPath(root);
  if (existsSync(p) && !readFileSync(p, 'utf8').includes(MARK) && !force) {
    throw new Error(`${p} already exists and was not written by docsync (use --force to replace it)`);
  }
  writeFileSync(p, hookScript());
  chmodSync(p, 0o755);
  return p;
}

export function uninstallHook(root: string): string | undefined {
  const p = hookPath(root);
  if (!existsSync(p) || !readFileSync(p, 'utf8').includes(MARK)) return undefined;
  rmSync(p);
  return p;
}

/**
 * Pre-commit: let docsync fix what the trust levels allow, stage those fixes,
 * then block the commit if anything is still out of sync.
 */
export function runHook(root: string): { sync: SyncResult; report: Report; clean: boolean } {
  const result = sync(root);
  if (result.changedFiles.length) {
    const extra = [LOCK_PATH, HISTORY_PATH].filter((f) => existsSync(join(root, f)));
    execFileSync('git', ['add', '--', ...result.changedFiles, ...extra], { cwd: root });
  }
  const report = check(root);
  return { sync: result, report, clean: isClean(report) };
}
