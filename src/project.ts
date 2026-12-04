import { execFileSync } from 'node:child_process';
import { homedir } from 'node:os';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { approvalsPath } from './approval.js';
import { CONFIG_PATH, writeConfig, type Trust } from './config.js';
import { SKILL, SKILL_PATH } from './guide.js';
import { installHook } from './hook.js';

export function gitTopLevel(dir: string): string | undefined {
  try {
    return execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return undefined;
  }
}

/**
 * A folder is a docsync project when its .docsync/ holds a config or a lock. The
 * per-user approvals folder (~/.docsync) is never one: otherwise anyone who approved a
 * command would have their whole home folder taken as a project from any folder under it.
 */
export function isProject(dir: string): boolean {
  const d = join(dir, '.docsync');
  const fold = (p: string) => (process.platform === 'win32' || process.platform === 'darwin' ? resolve(p).toLowerCase() : resolve(p));
  if ([dirname(approvalsPath()), join(homedir(), '.docsync')].some((a) => fold(a) === fold(d))) return false;
  return existsSync(join(d, 'config.json')) || existsSync(join(d, 'lock.json'));
}

/**
 * Like codegraph: use the nearest folder at or above `start` that is a docsync project,
 * so the command works from any subfolder of a project.
 * Falls back to the git root, then to `start`.
 */
export function findRoot(start: string): string {
  let dir = resolve(start);
  for (;;) {
    if (isProject(dir)) return dir;
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  const top = gitTopLevel(start);
  return top ? resolve(top) : resolve(start);
}

/** Root for `init`: the git root when inside a repository, else the given folder. */
export function initRoot(start: string): string {
  const top = gitTopLevel(start);
  return top ? resolve(top) : resolve(start);
}

const AGENT_BEGIN = '<!-- BEGIN docsync instructions -->';
const AGENT_END = '<!-- END docsync instructions -->';

export const AGENT_SECTION = `${AGENT_BEGIN}
## docsync

This project keeps duplicated documentation in sync with docsync. A block between a
\`docsync:unit=<id>\` marker and its \`/docsync\` marker (in Markdown or in a code comment)
is a linked copy of every other block with that unit id; the one marked \`source\` is the original.

- Editing: change the \`source\` block, never a copy, then run \`docsync sync\`.
  \`docsync show <unit>\` tells you where the source is.
- Writing: before writing install steps, requirements, config, environment variables, CLI or
  API usage, run \`docsync list\`. Reuse an existing unit with \`docsync insert <unit> <file>:<line>\`
  instead of retyping it. Content you put in two places becomes a unit
  (\`docsync mark <unit> <file>:<start>-<end> --source\`).
- Do not remove, rename or move markers unless asked to.
- Before finishing a task that touched docs or comments: run \`docsync dupes <changed files>\`,
  then \`docsync check\`, which must exit 0.
- Full rules (which copy is the source, exact or derived, unit names): run \`docsync guide\`.
${AGENT_END}
`;

/** Insert or replace the docsync section in an agent instructions file (CLAUDE.md, AGENTS.md). */
export function writeAgentSection(path: string): 'created' | 'updated' | 'added' {
  if (!existsSync(path)) {
    writeFileSync(path, AGENT_SECTION);
    return 'created';
  }
  const text = readFileSync(path, 'utf8');
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const section = AGENT_SECTION.replace(/\n/g, eol);
  const start = text.indexOf(AGENT_BEGIN);
  const end = text.indexOf(AGENT_END);
  if (start >= 0 && end > start) {
    writeFileSync(path, text.slice(0, start) + section.trimEnd() + text.slice(end + AGENT_END.length));
    return 'updated';
  }
  writeFileSync(path, text.replace(/\s*$/, '') + eol + eol + section);
  return 'added';
}

/**
 * Write the AI agent instructions: the docsync section in CLAUDE.md and/or AGENTS.md
 * (CLAUDE.md is created when neither exists) and, for Claude Code projects, the docsync
 * skill with the full writing guide.
 */
export function writeAgentInstructions(root: string): string[] {
  const done: string[] = [];
  const existing = ['CLAUDE.md', 'AGENTS.md'].filter((f) => existsSync(join(root, f)));
  const targets = existing.length ? existing : ['CLAUDE.md'];
  for (const f of targets) done.push(`${writeAgentSection(join(root, f))} docsync section in ${f}`);
  if (targets.includes('CLAUDE.md') || existsSync(join(root, '.claude'))) {
    const p = join(root, SKILL_PATH);
    const had = existsSync(p);
    mkdirSync(dirname(p), { recursive: true });
    writeFileSync(p, SKILL);
    done.push(`${had ? 'updated' : 'created'} Claude Code skill ${SKILL_PATH}`);
  }
  return done;
}

export interface InitOptions {
  trust: Trust;
  hook?: boolean;
  /** Write the AI agent instructions (default true). */
  agents?: boolean;
  force?: boolean;
}

export function initProject(root: string, opts: InitOptions): string[] {
  const done: string[] = [];
  if (existsSync(join(root, CONFIG_PATH)) && !opts.force) {
    throw new Error(
      `${CONFIG_PATH} already exists in ${root} (use --force to overwrite it). ` +
        'To add or refresh only the instructions for AI agents, run "docsync agents".',
    );
  }
  writeConfig(root, { trust: opts.trust });
  done.push(`created ${CONFIG_PATH} (trust: ${opts.trust})`);

  const ignore = join(root, '.docsync/.gitignore');
  mkdirSync(dirname(ignore), { recursive: true });
  writeFileSync(ignore, '# generated by "docsync graph"\ngraph.html\n');
  done.push('created .docsync/.gitignore (commit config.json, lock.json and history.jsonl)');

  if (opts.hook) {
    if (!gitTopLevel(root)) throw new Error('--hook needs a git repository');
    done.push(`installed git pre-commit hook ${installHook(root, opts.force)}`);
  }
  if (opts.agents !== false) done.push(...writeAgentInstructions(root));
  return done;
}
