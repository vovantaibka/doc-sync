// Prints "docsync help" as the current sources define it, for the cli-help unit in
// .docsync/config.json. dist/ is rebuilt first when a source is newer than the build,
// so a hook or check never compares the docs with a stale help text.
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, statSync } from 'node:fs';

const out = 'dist/src/cli.js';
const sources = ['tsconfig.json', ...readdirSync('src').filter((f) => f.endsWith('.ts')).map((f) => `src/${f}`)];
const newest = Math.max(...sources.map((f) => statSync(f).mtimeMs));
if (!existsSync(out) || statSync(out).mtimeMs < newest) {
  // tsc output stays off stdout: only the help text may be printed there.
  execFileSync(process.execPath, ['node_modules/typescript/bin/tsc', '-p', '.'], { stdio: ['ignore', 'ignore', 'inherit'] });
}
execFileSync(process.execPath, [out, 'help'], { stdio: ['ignore', 'inherit', 'inherit'] });
