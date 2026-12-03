import { isTrust, type Trust } from './config.js';
import { normalize } from './util.js';

export type FileKind = 'markdown' | 'code';
export type Mode = 'exact' | 'derived';

/** One marked occurrence of a unit inside a file. */
export interface Block {
  unit: string;
  file: string; // posix path relative to root
  /** n-th occurrence of this unit inside the same file (0-based). */
  index: number;
  isSource: boolean;
  mode: Mode;
  /** trust=... pinned on this marker (only honoured on the source). */
  trust?: Trust;
  kind: FileKind;
  /** 1-based line numbers of the start and end markers. */
  startLine: number;
  endLine: number;
  /** Normalized content with comment prefixes stripped. */
  content: string;
  /** Prefix put before every content line when writing (code comments only). */
  prefix: string;
  /** Content sits inside a block comment, where the two characters "*" + "/" would end the comment. */
  blockComment: boolean;
  /** Blank lines kept between the markers and the content. */
  padTop: number;
  padBottom: number;
}

export interface ParseError {
  file: string;
  line: number;
  message: string;
}

const MD_EXT = new Set(['.md', '.mdx', '.markdown']);

export function kindOf(file: string): FileKind {
  const dot = file.lastIndexOf('.');
  return MD_EXT.has(file.slice(dot).toLowerCase()) ? 'markdown' : 'code';
}

const MD_START = /^\s*<!--\s*docsync:(.*?)\s*-->\s*$/;
const MD_END = /^\s*<!--\s*\/docsync\s*-->\s*$/;
const CODE_START = /^(\s*)(\/\/+|#+|--|\/\*+|\*)\s*docsync:(.*?)\s*(?:\*\/)?\s*$/;
const CODE_END = /^\s*(?:\/\/+|#+|--|\/\*+|\*)\s*\/docsync\s*(?:\*\/)?\s*$/;
/** Comment leader of a content line inside a code file. */
const COMMENT_LEAD = /^(\s*)(\/\/+|#+|--|\*(?!\/))( ?)/;
const FENCE = /^\s*(`{3,}|~{3,})/;
const UNIT_ID = /^[A-Za-z0-9._-]+$/;

interface Attrs {
  unit?: string;
  source: boolean;
  mode: Mode;
  trust?: Trust;
  error?: string;
}

function parseAttrs(raw: string): Attrs {
  const attrs: Attrs = { source: false, mode: 'exact' };
  for (const tok of raw.split(/\s+/).filter(Boolean)) {
    const [k, v] = tok.split('=', 2);
    if (k === 'unit') attrs.unit = v;
    else if (k === 'source' && v === undefined) attrs.source = true;
    else if (k === 'mode' && (v === 'exact' || v === 'derived')) attrs.mode = v;
    else if (k === 'trust' && isTrust(v)) attrs.trust = v;
    else attrs.error = `unknown attribute "${tok}"`;
  }
  if (!attrs.error && (!attrs.unit || !UNIT_ID.test(attrs.unit))) {
    attrs.error = `missing or invalid unit id (allowed: letters, digits, . _ -)`;
  }
  return attrs;
}

export interface ParseResult {
  blocks: Block[];
  errors: ParseError[];
}

export function parseFile(file: string, text: string): ParseResult {
  const kind = kindOf(file);
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  const blocks: Block[] = [];
  const errors: ParseError[] = [];
  const perUnit = new Map<string, number>();
  const startRe = kind === 'markdown' ? MD_START : CODE_START;
  const endRe = kind === 'markdown' ? MD_END : CODE_END;

  let fence: string | null = null;
  let open: { attrs: Attrs; line: number; markerIndent: string; markerToken: string } | null = null;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (kind === 'markdown') {
      // Markers inside fenced code blocks are examples, not real markers.
      const f = FENCE.exec(line);
      if (f) {
        const ch = f[1][0];
        if (fence === null) fence = ch;
        else if (fence === ch) fence = null;
        continue;
      }
      if (fence !== null) continue;
    }

    const start = startRe.exec(line);
    if (start) {
      if (open) {
        errors.push({ file, line: i + 1, message: `nested marker; block opened at line ${open.line} is not closed` });
        continue;
      }
      const rawAttrs = kind === 'markdown' ? start[1] : start[3];
      const attrs = parseAttrs(rawAttrs);
      if (attrs.error) {
        errors.push({ file, line: i + 1, message: attrs.error });
        continue;
      }
      open = {
        attrs,
        line: i + 1,
        markerIndent: kind === 'code' ? start[1] : '',
        markerToken: kind === 'code' ? start[2] : '',
      };
      continue;
    }

    if (endRe.test(line)) {
      if (!open) {
        errors.push({ file, line: i + 1, message: 'closing marker without an opening marker' });
        continue;
      }
      const body = lines.slice(open.line, i);
      const { content, prefix } =
        kind === 'markdown' ? { content: normalize(body.join('\n')), prefix: '' } : stripComments(body, open.markerIndent, open.markerToken);
      const unit = open.attrs.unit!;
      const index = perUnit.get(unit) ?? 0;
      perUnit.set(unit, index + 1);
      blocks.push({
        unit,
        file,
        index,
        isSource: open.attrs.source,
        mode: open.attrs.mode,
        trust: open.attrs.trust,
        kind,
        startLine: open.line,
        endLine: i + 1,
        content,
        prefix,
        blockComment: kind === 'code' && prefix.trimStart().startsWith('*'),
        padTop: countBlank(body),
        padBottom: body.every((l) => l.trim() === '') ? 0 : countBlank([...body].reverse()),
      });
      open = null;
    }
  }
  if (open) errors.push({ file, line: open.line, message: 'marker is never closed' });
  return { blocks, errors };
}

function countBlank(lines: string[]): number {
  let n = 0;
  while (n < lines.length && lines[n].trim() === '') n++;
  return n === lines.length ? 0 : n;
}

function stripComments(body: string[], markerIndent: string, markerToken: string): { content: string; prefix: string } {
  const first = body.find((l) => l.trim() !== '');
  const m = first !== undefined ? COMMENT_LEAD.exec(first) : null;
  let prefix: string;
  if (m) prefix = m[1] + m[2] + (m[3] || ' ');
  else if (first !== undefined) prefix = ''; // raw code between markers
  else if (markerToken.startsWith('/*') || markerToken === '*') prefix = (markerToken === '*' ? markerIndent : markerIndent + ' ') + '* ';
  else prefix = markerIndent + markerToken + ' ';

  const content = prefix === '' ? body.join('\n') : body.map((l) => l.replace(COMMENT_LEAD, '')).join('\n');
  return { content: normalize(content), prefix };
}

/** Render normalized content as the lines that go between a block's markers. */
export function render(content: string, target: Block): string[] {
  const lines = content === '' ? [] : content.split('\n');
  const body =
    target.kind === 'markdown' || target.prefix === ''
      ? lines
      : lines.map((l) => (l === '' ? target.prefix.trimEnd() : target.prefix + l));
  const blank = target.kind === 'markdown' || target.prefix === '' ? '' : target.prefix.trimEnd();
  return [...Array(target.padTop).fill(blank), ...body, ...Array(target.padBottom).fill(blank)];
}

/**
 * Why `content` cannot be written into `target` safely, or undefined when it can.
 * A write must never change the meaning of the file around the block: no comment
 * terminator that would end a block comment early, and nothing the parser would read
 * as a marker or an unclosed fence (checked by parsing the rendered block back).
 */
export function unsafeContent(content: string, target: Block): string | undefined {
  if (target.blockComment && content.includes('*/')) {
    return 'the new text contains "*/", which would end the comment around this copy and turn the rest into code';
  }
  const [open, close] =
    target.kind === 'markdown'
      ? [`<!-- docsync:unit=${target.unit} -->`, '<!-- /docsync -->']
      : [`// docsync:unit=${target.unit}`, '// /docsync'];
  const back = parseFile(target.file, [open, ...render(content, target), close].join('\n'));
  if (back.errors.length || back.blocks.length !== 1 || back.blocks[0].content !== normalize(content)) {
    return 'the new text contains docsync markers or an unclosed code fence, so this copy would not read back the same';
  }
  return undefined;
}
