import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { keyOf, where, type OccReport, type UnitReport } from './analyze.js';
import { readLock, writeLock } from './lock.js';
import { readConfig } from './config.js';
import { fenceRanges, kindOf, parseFile, type Block, type Mode } from './parse.js';
import { hasExt } from './scan.js';
import { check } from './sync.js';
import { hash, normalize } from './util.js';

/** Comment leader used for new markers in a code file. "/*" means a block comment. */
export type CommentStyle = '//' | '#' | '--' | '/*';

const STYLE_BY_EXT: Record<string, CommentStyle> = {};
for (const e of 'ts tsx mts cts js jsx mjs cjs go rs java kt cs swift c h cpp hpp php scss'.split(' ')) STYLE_BY_EXT['.' + e] = '//';
for (const e of 'py rb sh yaml yml toml'.split(' ')) STYLE_BY_EXT['.' + e] = '#';
for (const e of 'sql lua'.split(' ')) STYLE_BY_EXT['.' + e] = '--';
STYLE_BY_EXT['.css'] = '/*';

export const COMMENT_STYLES: readonly CommentStyle[] = ['//', '#', '--', '/*'];

/** Default comment style for a code file, or undefined when it cannot be guessed (e.g. .vue). */
export function commentStyle(file: string): CommentStyle | undefined {
  const dot = file.lastIndexOf('.');
  return dot >= 0 ? STYLE_BY_EXT[file.slice(dot).toLowerCase()] : undefined;
}

export interface FileLine {
  file: string;
  line?: number;
  end?: number;
}

/** Parse "path", "path:12" or "path:12-20" (a Windows drive letter is not a line number). */
export function parseLocation(spec: string): FileLine {
  const m = /^(.+?):(\d+)(?:-(\d+))?$/.exec(spec);
  const clean = (f: string) => f.replace(/\\/g, '/').replace(/^\.\//, '');
  if (!m) return { file: clean(spec) };
  return { file: clean(m[1]), line: Number(m[2]), end: m[3] !== undefined ? Number(m[3]) : undefined };
}

function attrText(unit: string, source: boolean, mode: Mode): string {
  return `docsync:unit=${unit}${source ? ' source' : ''}${mode === 'derived' ? ' mode=derived' : ''}`;
}

/** Marker lines in a file's syntax: [open, close]. */
function markers(file: string, attrs: string, indent: string, style: CommentStyle | undefined): [string, string] {
  if (kindOf(file) === 'markdown') return [`<!-- ${attrs} -->`, '<!-- /docsync -->'];
  if (!style) throw new Error(`cannot tell which comment syntax ${file} uses; pass --comment ${COMMENT_STYLES.join('|')}`);
  if (style === '/*') return [`${indent}/* ${attrs}`, `${indent} * /docsync */`];
  return [`${indent}${style} ${attrs}`, `${indent}${style} /docsync`];
}

/** Content lines of a new block, commented for code files. */
function bodyLines(file: string, content: string, indent: string, style: CommentStyle | undefined): string[] {
  const lines = content === '' ? [] : content.split('\n');
  if (kindOf(file) === 'markdown') return lines;
  const lead = style === '/*' ? `${indent} *` : `${indent}${style}`;
  return lines.map((l) => (l === '' ? lead : `${lead} ${l}`));
}

interface Target {
  path: string;
  eol: string;
  lines: string[];
  /** The file ended with a newline (its last element in `lines` is ''). */
  trailingNewline: boolean;
  exists: boolean;
}

function readTarget(root: string, file: string, create: boolean): Target {
  if (!hasExt(file)) throw new Error(`docsync does not scan ${file} (unsupported extension)`);
  const path = join(root, file);
  if (!existsSync(path)) {
    if (!create) throw new Error(`${file} does not exist`);
    return { path, eol: '\n', lines: [], trailingNewline: true, exists: false };
  }
  const text = readFileSync(path, 'utf8');
  if (text === '') return { path, eol: '\n', lines: [], trailingNewline: true, exists: true };
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  const trailingNewline = lines.length > 1 && lines[lines.length - 1] === '';
  if (trailingNewline) lines.pop();
  return { path, eol, lines, trailingNewline, exists: true };
}

function serialize(t: Target, lines: string[]): string {
  return lines.join(t.eol) + (t.trailingNewline || !t.exists ? t.eol : '');
}

/**
 * Write `next` only if, parsed back, it has exactly the expected new block and no new
 * marker errors: a new block must never swallow, break or nest inside existing markers,
 * or land inside a Markdown code fence where docsync would not see it.
 */
function verifyAndWrite(
  file: string,
  t: Target,
  next: string[],
  expect: { unit: string; startLine: number; source: boolean; mode: Mode; content: string },
): Block {
  const before = parseFile(file, t.lines.join('\n'));
  const after = parseFile(file, next.join('\n'));
  const block = after.blocks.find((b) => b.unit === expect.unit && b.startLine === expect.startLine);
  if (after.errors.length > before.errors.length || after.blocks.length !== before.blocks.length + 1 || !block) {
    const why = after.errors.find((e) => !before.errors.some((x) => x.line === e.line && x.message === e.message));
    throw new Error(
      `the new block would not read back cleanly${why ? ` (line ${why.line}: ${why.message})` : ''}; ` +
        'is the line inside another docsync block or a Markdown code fence?',
    );
  }
  if (block.isSource !== expect.source || block.mode !== expect.mode || block.content !== normalize(expect.content)) {
    throw new Error('the new block would not read back with the same content; write the markers by hand');
  }
  mkdirSync(dirname(t.path), { recursive: true });
  writeFileSync(t.path, serialize(t, next));
  return block;
}

/**
 * The lock names occurrences by their position among same-unit blocks of a file
 * (path#n). A new block before existing ones shifts their n, so shift the lock too.
 */
function shiftLockKeys(root: string, unit: string, file: string, fromIndex: number): void {
  const lock = readLock(root);
  const rec = lock.units[unit];
  if (!rec) return;
  const shift = (key: string) => {
    const m = /^(.*)#(\d+)$/.exec(key);
    return m && m[1] === file && Number(m[2]) >= fromIndex ? `${m[1]}#${Number(m[2]) + 1}` : key;
  };
  rec.source = shift(rec.source);
  rec.occurrences = Object.fromEntries(Object.entries(rec.occurrences).map(([k, v]) => [shift(k), v]));
  writeLock(root, lock);
}

function noValueUnit(root: string, unit: string): void {
  if (readConfig(root).units?.[unit]?.value) {
    throw new Error(`"${unit}" is a value unit: add the place to units.${unit}.value.uses in .docsync/config.json instead of markers`);
  }
}

function healthyUnit(root: string, unit: string): UnitReport {
  noValueUnit(root, unit);
  const u = check(root).units.find((x) => x.unit === unit);
  if (!u) throw new Error(`unit "${unit}" not found (docsync list shows the units)`);
  if (!u.source || u.errors.length) throw new Error(`unit "${unit}": ${u.errors.join('; ')}`);
  return u;
}

function indentAt(lines: string[], i: number): string {
  for (const j of [i, i - 1]) {
    const l = lines[j];
    if (l !== undefined && l.trim() !== '') return /^\s*/.exec(l)![0];
  }
  return '';
}

export interface InsertOptions {
  mode?: Mode;
  comment?: CommentStyle;
}

export interface AuthorResult {
  block: Block;
  /** Status of the new block after writing (undefined for a source). */
  occurrence?: OccReport;
  /** The file is not scanned (e.g. ignored by git), so docsync will not see the block. */
  invisible: boolean;
}

function result(root: string, unit: string, file: string, startLine: number): AuthorResult {
  const u = check(root).units.find((x) => x.unit === unit);
  const all = [...(u?.source ? [u.source] : []), ...(u?.occurrences.map((o) => o.block) ?? [])];
  const block = all.find((b) => b.file === file && b.startLine === startLine);
  const occurrence = u?.occurrences.find((o) => o.block === block);
  if (u?.source && occurrence?.status === 'ok' && occurrence.block.mode === 'exact') {
    // Record the new copy as synced, so a later source change reports it as stale like the others.
    const lock = readLock(root);
    const rec = (lock.units[unit] ??= { source: keyOf(u.source), sourceHash: u.sourceHash!, sourceText: u.source.content, occurrences: {} });
    rec.occurrences[occurrence.key] = { hash: hash(occurrence.block.content), syncedWith: u.sourceHash! };
    // Keep the text this copy is synced with, even if the lock's current source is another one.
    if (rec.sourceHash !== u.sourceHash) rec.sourceTexts = { ...(rec.sourceTexts ?? {}), [u.sourceHash!]: u.source.content };
    writeLock(root, lock);
  }
  return { block: block ?? ({ unit, file, startLine } as Block), occurrence, invisible: !block };
}

/**
 * Insert a linked copy of a unit at `file:line` (before that line; at the end without
 * a line), with the source's current text, in the file's own marker syntax.
 */
export function insert(root: string, unit: string, spec: string, opts: InsertOptions = {}): AuthorResult {
  const u = healthyUnit(root, unit);
  const { file, line, end } = parseLocation(spec);
  if (end !== undefined) throw new Error('insert takes one line (file:line), not a range; use "docsync mark" to link existing lines');
  const mode = opts.mode ?? 'exact';
  const t = readTarget(root, file, true);
  const at = line === undefined ? t.lines.length : line - 1;
  if (at < 0 || at > t.lines.length) throw new Error(`${file} has ${t.lines.length} line(s); line must be 1-${t.lines.length + 1}`);

  const style = opts.comment ?? commentStyle(file);
  const content = u.source!.content;
  if (kindOf(file) !== 'markdown' && style === '/*' && content.includes('*/')) {
    throw new Error('the source text contains "*/", which would end the block comment; use --comment // (or #, --)');
  }
  const indent = kindOf(file) === 'markdown' ? '' : indentAt(t.lines, at);
  const [open, close] = markers(file, attrText(unit, false, mode), indent, style);
  const block = [open, ...bodyLines(file, content, indent, style), close];
  if (kindOf(file) === 'markdown') {
    if (at > 0 && t.lines[at - 1].trim() !== '') block.unshift('');
    if (at < t.lines.length && t.lines[at].trim() !== '') block.push('');
  }
  const startLine = at + 1 + (block[0] === '' ? 1 : 0);
  const next = [...t.lines.slice(0, at), ...block, ...t.lines.slice(at)];
  const written = verifyAndWrite(file, t, next, { unit, startLine, source: false, mode, content });
  shiftLockKeys(root, unit, file, written.index);
  return result(root, unit, file, startLine);
}

export interface MarkOptions {
  source?: boolean;
  mode?: Mode;
  comment?: CommentStyle;
}

/**
 * Wrap existing lines `file:start-end` in markers: make them the source of a new unit
 * (--source), or link text that already repeats a unit as one of its copies.
 */
export function mark(root: string, unit: string, spec: string, opts: MarkOptions = {}): AuthorResult {
  if (!/^[A-Za-z0-9._-]+$/.test(unit)) throw new Error(`invalid unit id "${unit}" (allowed: letters, digits, . _ -)`);
  noValueUnit(root, unit);
  const { file, line, end } = parseLocation(spec);
  if (line === undefined) throw new Error('give the lines to wrap as file:start-end (or file:line for one line)');
  const last = end ?? line;
  const mode = opts.mode ?? 'exact';
  const source = !!opts.source;
  if (source && mode === 'derived') throw new Error('the source cannot be derived');

  const existing = check(root).units.find((x) => x.unit === unit);
  // A unit whose only problem is a missing source may get one; any other existing unit already has one.
  if (source && existing && !existing.errors.some((e) => e.startsWith('no occurrence is marked'))) {
    throw new Error(`unit "${unit}" already has a source${existing.source ? ` at ${where(existing.source)}` : ''}; pick another id`);
  }
  if (!source && !existing) throw new Error(`unit "${unit}" does not exist yet; mark its source first with --source`);

  const t = readTarget(root, file, false);
  if (line < 1 || last < line || last > t.lines.length) throw new Error(`${file} has ${t.lines.length} line(s); bad range ${line}-${last}`);
  if (kindOf(file) === 'markdown') {
    // docsync ignores markers inside a code fence, so a block must hold whole fences.
    const f = fenceRanges(t.lines.join('\n')).find((x) => line <= x.end && last >= x.start && !(line <= x.start && last >= x.end));
    if (f) {
      throw new Error(
        `lines ${line}-${last} cut through the code fence at ${file}:${f.start}-${f.end}, and docsync ignores markers inside a fence. ` +
          `Mark the whole fence (${file}:${f.start}-${f.end}), or split it so the shared lines have a fence of their own.`,
      );
    }
  }
  const body = t.lines.slice(line - 1, last);
  const first = body.find((l) => l.trim() !== '') ?? '';
  const indent = /^\s*/.exec(first)![0];

  let style = opts.comment ?? commentStyle(file);
  if (kindOf(file) === 'code' && !opts.comment) {
    // Reuse the leader the wrapped lines already have, so markers and text match.
    const lead = /^\s*(\/\/+|#+|--|\*(?!\/))/.exec(first)?.[1];
    if (lead === '*') style = '/*';
    else if (lead) style = lead.startsWith('//') ? '//' : lead.startsWith('#') ? '#' : '--';
  }
  let [open, close] = markers(file, attrText(unit, source, mode), indent, style);
  if (kindOf(file) === 'code' && style === '/*' && /^\s*\*(?!\/)/.test(first)) {
    // Inside an existing /** ... */ comment: markers are " * " lines like their neighbours.
    open = `${indent}* ${attrText(unit, source, mode)}`;
    close = `${indent}* /docsync`;
  }
  const next = [...t.lines.slice(0, line - 1), open, ...body, close, ...t.lines.slice(last)];
  const content = kindOf(file) === 'markdown' ? normalize(body.join('\n')) : parseFile(file, [open, ...body, close].join('\n')).blocks[0]?.content;
  if (content === undefined) throw new Error('these lines cannot be wrapped in markers; write them by hand');
  const written = verifyAndWrite(file, t, next, { unit, startLine: line, source, mode, content });
  shiftLockKeys(root, unit, file, written.index);
  return result(root, unit, file, line);
}
