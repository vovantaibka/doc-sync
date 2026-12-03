import { watch as fsWatch } from 'node:fs';
import { hasExt, SKIP_DIRS } from './scan.js';
import { sync, type SyncOptions, type SyncResult } from './sync.js';
import { toPosix } from './util.js';

/**
 * Re-run sync whenever a doc or source file changes. What it is allowed to write
 * follows each unit's trust level: strict units are only reported.
 */
export function watch(root: string, opts: SyncOptions, onRun: (r: SyncResult) => void): () => void {
  const suppressed = new Map<string, number>(); // files we just wrote -> ignore events until
  let timer: NodeJS.Timeout | undefined;

  const run = () => {
    timer = undefined;
    try {
      const r = sync(root, opts);
      const until = Date.now() + 1000;
      for (const f of r.changedFiles) suppressed.set(f, until);
      onRun(r);
    } catch (e) {
      console.error(`docsync: ${(e as Error).message}`);
    }
  };

  const watcher = fsWatch(root, { recursive: true }, (_event, filename) => {
    if (!filename) return;
    const f = toPosix(filename.toString());
    if (f.split('/').some((seg) => SKIP_DIRS.has(seg)) || !hasExt(f)) return;
    const until = suppressed.get(f);
    if (until !== undefined && Date.now() < until) return;
    if (timer) clearTimeout(timer);
    timer = setTimeout(run, 300);
  });

  run();
  return () => {
    if (timer) clearTimeout(timer);
    watcher.close();
  };
}
