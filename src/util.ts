import { createHash } from 'node:crypto';

/** Split into lines, drop trailing whitespace and blank lines at both ends. */
export function normalize(text: string): string {
  const lines = text.replace(/\r\n?/g, '\n').split('\n').map((l) => l.trimEnd());
  while (lines.length && lines[0] === '') lines.shift();
  while (lines.length && lines[lines.length - 1] === '') lines.pop();
  return lines.join('\n');
}

export function hash(text: string): string {
  return createHash('sha256').update(normalize(text)).digest('hex').slice(0, 12);
}

export function toPosix(p: string): string {
  return p.replace(/\\/g, '/');
}
