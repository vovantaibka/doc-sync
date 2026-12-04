import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { commentStyle } from './author.js';
import { fenceRanges, kindOf, parseFile } from './parse.js';
import { listFiles } from './scan.js';
import { hash } from './util.js';

/** A run of lines in one file. */
export interface Span {
  file: string;
  startLine: number;
  endLine: number;
  /**
   * The span is only part of a Markdown code fence, where docsync ignores markers:
   * split the fence (or mark all of it) before linking. A span that covers a whole
   * fence's text is widened to the fence lines instead, so it can be marked as given.
   */
  fence?: { startLine: number; endLine: number };
}

/** Passages that appear in several places without docsync markers. */
export interface DupeGroup {
  spans: Span[];
  /** Matching text as found at the first span (normalized, comment leaders removed). */
  preview: string;
  lines: number;
}

export interface DupesOptions {
  /** Shortest repeated run, in meaningful lines. */
  minLines?: number;
  /** Shortest repeated run, in characters of normalized text. */
  minChars?: number;
  /** Only report groups that touch one of these files (root-relative). */
  files?: string[];
}

interface Entry {
  norm: string;
  line: number;
  /** Lines with the same seg are contiguous text (no code or blank line in between). */
  seg: number;
  /** Index into the file's fences when the line is inside a Markdown code fence. */
  fence?: number;
}

interface FileDoc {
  entries: Entry[];
  fences: { start: number; end: number }[];
}

const LEADS: Record<string, RegExp> = {
  '//': /^\s*(?:\/\/+|\/\*+|\*\/|\*)\s?/,
  '#': /^\s*#+\s?/,
  '--': /^\s*--\s?/,
  '/*': /^\s*(?:\/\*+|\*\/|\*)\s?/,
};
const ANY_LEAD = /^\s*(?:\/\/+|#+|--|\/\*+|\*\/|\*)\s?/;

/** Comment leader of a line in this file (so a C "#include" is not read as a comment). */
function codeLead(file: string): RegExp {
  const style = commentStyle(file);
  return style ? LEADS[style] : ANY_LEAD;
}
const FENCE = /^\s*(`{3,}|~{3,})/;

function meaningful(norm: string): boolean {
  return norm.length >= 3 && /[\p{L}\p{N}]/u.test(norm);
}

/** Lines of documentation in a file, outside docsync blocks, normalized for comparison. */
function entries(file: string, text: string): FileDoc {
  const kind = kindOf(file);
  const CODE_LEAD = codeLead(file);
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  const inBlock = new Set<number>();
  for (const b of parseFile(file, text).blocks) for (let l = b.startLine; l <= b.endLine; l++) inBlock.add(l);

  const fences = kind === 'markdown' ? fenceRanges(text) : [];
  const fenceOf = (line: number) => {
    const i = fences.findIndex((f) => line > f.start && line < f.end);
    return i < 0 ? undefined : i;
  };
  const out: Entry[] = [];
  let seg = 0;
  let open = false;
  const breakSeg = () => {
    if (open) seg++;
    open = false;
  };
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    if (inBlock.has(i + 1)) {
      breakSeg();
      continue;
    }
    let norm: string;
    if (kind === 'markdown') {
      if (raw.trim() === '' || FENCE.test(raw)) {
        breakSeg();
        continue;
      }
      norm = raw.trim();
    } else {
      // In code, only comments are documentation; a code line ends the passage.
      if (!CODE_LEAD.test(raw) || /^\s*#!/.test(raw)) {
        breakSeg();
        continue;
      }
      norm = raw.replace(CODE_LEAD, '').replace(/\s*\*\/\s*$/, '').trim();
      if (norm === '') {
        breakSeg();
        continue;
      }
    }
    norm = norm.replace(/\s+/g, ' ');
    if (!meaningful(norm)) continue; // e.g. "---", "|---|", a lone "}" in a comment
    out.push({ norm, line: i + 1, seg, fence: fenceOf(i + 1) });
    open = true;
  }
  return { entries: out, fences };
}

/**
 * Find passages of at least `minLines` consecutive documentation lines that appear in
 * more than one place, outside docsync markers. Comment leaders and spacing are ignored,
 * so a README paragraph copied into a code comment is found.
 */
export function findDupes(root: string, opts: DupesOptions = {}): DupeGroup[] {
  const minLines = Math.max(1, opts.minLines ?? 3);
  const minChars = opts.minChars ?? 60;
  const perFile = new Map<string, Entry[]>();
  const fencesOf = new Map<string, FileDoc['fences']>();
  for (const file of listFiles(root)) {
    let text: string;
    try {
      text = readFileSync(join(root, file), 'utf8');
    } catch {
      continue;
    }
    const doc = entries(file, text);
    if (doc.entries.length >= minLines) {
      perFile.set(file, doc.entries);
      fencesOf.set(file, doc.fences);
    }
  }

  // Every window of minLines contiguous lines, keyed by its text.
  type Pos = { file: string; i: number };
  const windows = new Map<string, Pos[]>();
  for (const [file, list] of perFile) {
    for (let i = 0; i + minLines <= list.length; i++) {
      if (list[i].seg !== list[i + minLines - 1].seg) continue;
      const text = list.slice(i, i + minLines).map((e) => e.norm).join('\n');
      if (text.length < minChars) continue;
      const k = hash(text);
      const at = windows.get(k) ?? [];
      // The same window repeating inside a run of identical lines is not a copy.
      const prev = at[at.length - 1];
      if (!(prev && prev.file === file && i - prev.i < minLines)) at.push({ file, i });
      windows.set(k, at);
    }
  }

  // Mark covered lines, and join windows that repeat each other (union-find over spans).
  const covered = new Map<string, Set<number>>();
  const links: Pos[][] = [];
  for (const at of windows.values()) {
    if (at.length < 2) continue;
    links.push(at);
    for (const p of at) {
      const set = covered.get(p.file) ?? new Set<number>();
      for (let j = p.i; j < p.i + minLines; j++) set.add(j);
      covered.set(p.file, set);
    }
  }

  // Merge covered entries into maximal spans per file (within one segment).
  const spanOf = new Map<string, number>(); // "file\0entryIndex" -> span id
  const spans: { file: string; from: number; to: number }[] = [];
  for (const [file, set] of covered) {
    const list = perFile.get(file)!;
    const idx = [...set].sort((a, b) => a - b);
    for (const i of idx) {
      const last = spans[spans.length - 1];
      if (last && last.file === file && last.to === i - 1 && list[i].seg === list[last.to].seg) last.to = i;
      else spans.push({ file, from: i, to: i });
      spanOf.set(`${file}\0${i}`, spans.length - 1);
    }
  }

  const parent = spans.map((_, i) => i);
  const find = (x: number): number => (parent[x] === x ? x : (parent[x] = find(parent[x])));
  for (const at of links) {
    const ids = at.map((p) => spanOf.get(`${p.file}\0${p.i}`)!);
    for (const id of ids.slice(1)) parent[find(id)] = find(ids[0]);
  }
  const groups = new Map<number, number[]>();
  spans.forEach((_, i) => groups.set(find(i), [...(groups.get(find(i)) ?? []), i]));

  const wanted = opts.files?.map((f) => f.replace(/\\/g, '/').replace(/^\.\//, ''));
  const fold = process.platform === 'win32' || process.platform === 'darwin' ? (s: string) => s.toLowerCase() : (s: string) => s;
  const result: DupeGroup[] = [];
  for (const ids of groups.values()) {
    if (ids.length < 2) continue;
    const out = ids.map((id) => {
      const s = spans[id];
      const list = perFile.get(s.file)!;
      const span = { file: s.file, startLine: list[s.from].line, endLine: list[s.to].line, from: s.from, to: s.to } as Span & {
        from: number;
        to: number;
      };
      const fi = list[s.from].fence;
      if (fi !== undefined) {
        const f = fencesOf.get(s.file)![fi];
        const inFence = list.filter((e) => e.fence === fi).length;
        if (s.to - s.from + 1 === inFence) [span.startLine, span.endLine] = [f.start, f.end];
        else span.fence = { startLine: f.start, endLine: f.end };
      }
      return span;
    });
    if (wanted && !out.some((s) => wanted.some((w) => fold(w) === fold(s.file)))) continue;
    out.sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : a.startLine - b.startLine));
    // Preview the shortest span: it is the part every copy shares.
    const short = out.reduce((a, b) => (b.to - b.from < a.to - a.from ? b : a));
    const text = perFile.get(short.file)!.slice(short.from, short.to + 1).map((e) => e.norm);
    result.push({
      spans: out.map(({ file, startLine, endLine, fence }) => ({ file, startLine, endLine, ...(fence ? { fence } : {}) })),
      preview: text.join('\n'),
      lines: text.length,
    });
  }
  return result.sort((a, b) => b.lines - a.lines || (a.spans[0].file < b.spans[0].file ? -1 : 1));
}
