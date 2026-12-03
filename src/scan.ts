import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { parseFile, type Block, type ParseError } from './parse.js';
import { toPosix } from './util.js';

export const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'build', 'out', 'coverage', '.next', '.docsync']);
const EXTENSIONS = new Set(
  'md mdx markdown ts tsx mts cts js jsx mjs cjs py rb sh go rs java kt cs swift c h cpp hpp php sql lua yaml yml toml css scss vue svelte'
    .split(' ')
    .map((e) => '.' + e),
);

export function hasExt(file: string): boolean {
  const dot = file.lastIndexOf('.');
  return dot >= 0 && EXTENSIONS.has(file.slice(dot).toLowerCase());
}

/** Files to scan: tracked + untracked-but-not-ignored when inside git, else a directory walk. */
export function listFiles(root: string): string[] {
  try {
    const out = execFileSync('git', ['ls-files', '-co', '--exclude-standard', '-z'], {
      cwd: root,
      stdio: ['ignore', 'pipe', 'ignore'],
      maxBuffer: 256 * 1024 * 1024,
    }).toString();
    return out
      .split('\0')
      .filter(Boolean)
      .filter(hasExt)
      .filter((f) => !f.split('/').some((seg) => SKIP_DIRS.has(seg)))
      .sort();
  } catch {
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        if (e.isDirectory()) {
          if (!SKIP_DIRS.has(e.name)) walk(join(dir, e.name));
        } else if (e.isFile() && hasExt(e.name)) {
          files.push(toPosix(relative(root, join(dir, e.name))));
        }
      }
    };
    walk(root);
    return files.sort();
  }
}

export interface ScanResult {
  blocks: Block[];
  errors: ParseError[];
}

export function scan(root: string): ScanResult {
  const blocks: Block[] = [];
  const errors: ParseError[] = [];
  for (const file of listFiles(root)) {
    let text: string;
    try {
      text = readFileSync(join(root, file), 'utf8');
    } catch {
      continue; // deleted but still in the index, unreadable, etc.
    }
    if (!text.includes('docsync:') && !text.includes('/docsync')) continue;
    const r = parseFile(file, text);
    blocks.push(...r.blocks);
    errors.push(...r.errors);
  }
  return { blocks, errors };
}
