import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { CONFIG_PATH, type Config, type ValuePattern } from './config.js';
import { kindOf, type Block, type ParseError } from './parse.js';

/**
 * Value units: one short fact (a version, a port, a limit) that appears inside different
 * sentences and in files that cannot hold markers (package.json, YAML). The config gives a
 * regular expression per place; its first capture group is the value. The source pattern
 * must match exactly once; each use pattern matches one or more copies.
 */

function compile(unit: string, p: ValuePattern, where: string): RegExp {
  let re: RegExp;
  try {
    re = new RegExp(p.pattern, 'gd'); // d: exact offsets of the capture group
  } catch (e) {
    throw new Error(`units.${unit}.value.${where}: invalid pattern: ${(e as Error).message}`);
  }
  // A capture group is what gets compared and replaced; count them on an empty alternation.
  const groups = new RegExp(`${p.pattern}|`).exec('')!.length - 1;
  if (groups < 1) throw new Error(`units.${unit}.value.${where}: the pattern needs a capture group around the value`);
  return re;
}

interface Match {
  start: number;
  end: number;
  value: string;
  line: number;
}

function matches(text: string, re: RegExp): Match[] {
  const out: Match[] = [];
  re.lastIndex = 0;
  for (let m = re.exec(text); m; m = re.exec(text)) {
    if (m[0] === '') {
      re.lastIndex++; // an empty match would loop forever
      continue;
    }
    const value = m[1];
    const at = m.indices?.[1];
    if (value === undefined || !at) continue;
    const [start, end] = at;
    out.push({ start, end, value, line: text.slice(0, start).split('\n').length });
  }
  return out;
}

/**
 * Why `value` cannot be written over a match, or undefined when it can: it must stay one
 * non-empty line, and the pattern must still find the same place with the new value in it.
 */
function valueCheck(text: string, m: Match, re: RegExp): (value: string) => string | undefined {
  return (value) => {
    if (value === '' || /[\r\n]/.test(value)) return 'a value must be one non-empty line';
    const next = text.slice(0, m.start) + value + text.slice(m.end);
    const back = matches(next, re).find((x) => x.start === m.start);
    if (!back || back.value !== value) return `the pattern would no longer match "${value}" here, so the sentence must be updated by a person`;
    return undefined;
  };
}

export interface ValueScan {
  blocks: Block[];
  errors: ParseError[];
  /** Ids of value units, so markers with those ids can be reported. */
  units: Set<string>;
}

/** Occurrences of every value unit in the config, as blocks that sync can compare and write. */
export function scanValues(root: string, config: Config): ValueScan {
  const blocks: Block[] = [];
  const errors: ParseError[] = [];
  const units = new Set<string>();
  const texts = new Map<string, string | undefined>();
  const read = (file: string) => {
    if (!texts.has(file)) {
      try {
        texts.set(file, readFileSync(join(root, file), 'utf8').replace(/\r\n?/g, '\n'));
      } catch {
        texts.set(file, undefined);
      }
    }
    return texts.get(file);
  };
  const perFile = new Map<string, number>(); // "unit\0file" -> next index
  const taken = new Set<string>(); // "unit\0file\0offset" of every value already found

  for (const [unit, u] of Object.entries(config.units ?? {})) {
    if (!u.value) continue;
    units.add(unit);
    const fail = (file: string, message: string) => errors.push({ file, line: 1, message: `${unit}: ${message}` });
    const places: { p: ValuePattern; where: string; isSource: boolean }[] = [
      { p: u.value.source, where: 'source', isSource: true },
      ...u.value.uses.map((p, i) => ({ p, where: `uses[${i}]`, isSource: false })),
    ];
    for (const { p, where, isSource } of places) {
      let re: RegExp;
      try {
        re = compile(unit, p, where);
      } catch (e) {
        fail(CONFIG_PATH, (e as Error).message);
        continue;
      }
      const file = p.file.replace(/\\/g, '/').replace(/^\.\//, '');
      const text = read(file);
      if (text === undefined) {
        fail(file, `${file} (units.${unit}.value.${where}) does not exist`);
        continue;
      }
      const found = matches(text, re);
      if (found.length === 0) {
        fail(file, `pattern of units.${unit}.value.${where} matches nothing in ${file}; was the sentence reworded?`);
        continue;
      }
      if (isSource && found.length > 1) {
        fail(file, `the source pattern matches ${found.length} places in ${file} (lines ${found.map((f) => f.line).join(', ')}); make it match one`);
        continue;
      }
      for (const m of found) {
        // A use pattern that also finds the source's own spot does not make it a copy.
        const spot = `${unit}\0${file}\0${m.start}`;
        if (taken.has(spot)) continue;
        taken.add(spot);
        const k = `${unit}\0${file}`;
        const index = perFile.get(k) ?? 0;
        perFile.set(k, index + 1);
        blocks.push({
          unit,
          file,
          index,
          isSource,
          mode: 'exact',
          kind: kindOf(file),
          startLine: m.line,
          endLine: m.line,
          content: m.value,
          prefix: '',
          blockComment: false,
          padTop: 0,
          padBottom: 0,
          span: { start: m.start, end: m.end },
          valueCheck: valueCheck(text, m, re),
        });
      }
    }
  }
  return { blocks, errors, units };
}
