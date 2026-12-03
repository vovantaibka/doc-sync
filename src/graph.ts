import type { Report } from './analyze.js';
import { FAILING } from './analyze.js';
import type { Trust } from './config.js';

export type NodeStatus = 'ok' | 'stale' | 'diverged' | 'conflict' | 'untracked' | 'error';

export interface GraphNode {
  id: string;
  type: 'file' | 'unit';
  label: string;
  status: NodeStatus;
  trust?: Trust;
  /** Source text preview (units only). */
  preview?: string;
  errors?: string[];
}

export interface GraphEdge {
  file: string; // node id
  unit: string; // node id
  role: 'source' | 'exact' | 'derived';
  status: NodeStatus;
  lines: number[];
  detail: string;
}

export interface Graph {
  generatedAt: string;
  nodes: GraphNode[];
  edges: GraphEdge[];
}

/**
 * Arrow direction.
 * - depends: an arrow points at what its tail depends on: copy file → unit → source file.
 * - flow:    an arrow follows the content: source file → unit → copy file.
 */
export type ArrowMode = 'depends' | 'flow';
export const ARROW_MODES: readonly ArrowMode[] = ['depends', 'flow'];

/**
 * Automatic arrangement.
 * - layered: source files on the left, units in the middle, copies on the right,
 *            ordered to keep crossing edges down.
 * - force:   physics-style layout that clusters files sharing many units.
 */
export type LayoutMode = 'layered' | 'force';
export const LAYOUT_MODES: readonly LayoutMode[] = ['layered', 'force'];

const RANK: Record<NodeStatus, number> = { ok: 0, untracked: 1, stale: 2, diverged: 3, conflict: 4, error: 5 };
const worst = (a: NodeStatus, b: NodeStatus): NodeStatus => (RANK[b] > RANK[a] ? b : a);

export function buildGraph(r: Report): Graph {
  const nodes = new Map<string, GraphNode>();
  const edges = new Map<string, GraphEdge>();
  const fileNode = (file: string) => {
    const id = 'f:' + file;
    if (!nodes.has(id)) nodes.set(id, { id, type: 'file', label: file, status: 'ok' });
    return nodes.get(id)!;
  };
  const addEdge = (file: string, unitId: string, role: GraphEdge['role'], status: NodeStatus, line: number, detail: string) => {
    const f = fileNode(file);
    const key = `${f.id}|${unitId}|${role}`;
    const e = edges.get(key);
    if (e) {
      e.status = worst(e.status, status);
      e.lines.push(line);
      if (detail && !e.detail) e.detail = detail;
    } else {
      edges.set(key, { file: f.id, unit: unitId, role, status, lines: [line], detail });
    }
    f.status = worst(f.status, status);
  };

  for (const u of r.units) {
    const id = 'u:' + u.unit;
    let status: NodeStatus = u.errors.length ? 'error' : 'ok';
    for (const o of u.occurrences) if (FAILING.has(o.status)) status = worst(status, o.status as NodeStatus);
    const preview = u.source ? (u.source.content.length > 600 ? u.source.content.slice(0, 600) + '…' : u.source.content) : undefined;
    nodes.set(id, { id, type: 'unit', label: u.unit, status, trust: u.trust, preview, errors: u.errors });
    if (u.source) addEdge(u.source.file, id, 'source', u.errors.length ? 'error' : 'ok', u.source.startLine, '');
    for (const o of u.occurrences) addEdge(o.block.file, id, o.block.mode, o.status as NodeStatus, o.block.startLine, o.detail);
  }
  return { generatedAt: new Date().toISOString(), nodes: [...nodes.values()], edges: [...edges.values()] };
}

export function toMermaid(g: Graph, arrows: ArrowMode = 'depends'): string {
  const ids = new Map(g.nodes.map((n, i) => [n.id, (n.type === 'unit' ? 'u' : 'f') + i]));
  const q = (s: string) => s.replace(/"/g, '#quot;');
  const out = ['flowchart LR'];
  for (const n of g.nodes) {
    const id = ids.get(n.id)!;
    out.push(n.type === 'unit' ? `  ${id}(["${q(n.label)}"])` : `  ${id}["${q(n.label)}"]`);
  }
  const bad: number[] = [];
  g.edges.forEach((e, i) => {
    const f = ids.get(e.file)!;
    const u = ids.get(e.unit)!;
    // In "flow" content goes source file → unit → copy; "depends" reverses every arrow.
    const [from, to] = (e.role === 'source') === (arrows === 'flow') ? [f, u] : [u, f];
    if (e.role === 'source') out.push(`  ${from} == source ==> ${to}`);
    else if (e.role === 'exact') out.push(`  ${from} -- exact --> ${to}`);
    else out.push(`  ${from} -. derived .-> ${to}`);
    if (e.status !== 'ok') bad.push(i);
  });
  out.push('  classDef ok fill:#e8f5e9,stroke:#2e7d32,color:#1b1b1b');
  out.push('  classDef warn fill:#fff4d6,stroke:#b7791f,color:#1b1b1b');
  out.push('  classDef bad fill:#fde2e1,stroke:#c0392b,color:#1b1b1b');
  for (const n of g.nodes) {
    const cls = n.status === 'ok' ? 'ok' : n.status === 'stale' || n.status === 'untracked' ? 'warn' : 'bad';
    out.push(`  class ${ids.get(n.id)} ${cls}`);
  }
  if (bad.length) out.push(`  linkStyle ${bad.join(',')} stroke:#c0392b,stroke-width:2px`);
  return out.join('\n') + '\n';
}

export interface HtmlOptions {
  title?: string;
  /** Initial layout; when omitted the page uses the viewer's last choice, else "layered". */
  layout?: LayoutMode;
  /** Initial arrow direction; when omitted the page uses the viewer's last choice, else "depends". */
  arrows?: ArrowMode;
}

export function toHtml(g: Graph, opts: HtmlOptions = {}): string {
  const data = JSON.stringify(g).replace(/</g, '\\u003c');
  const options = JSON.stringify({ layout: opts.layout ?? null, arrows: opts.arrows ?? null });
  const title = (opts.title ?? 'docsync graph').replace(/[<>&"]/g, '');
  // Function replacers: the data may contain "$&"-style sequences.
  return HTML.replace('__TITLE__', () => title)
    .replace('__OPTIONS__', () => options)
    .replace('__DATA__', () => data);
}

const HTML = String.raw`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>__TITLE__</title>
<style>
:root {
  --bg: #fbfaf8; --panel: #ffffff; --ink: #1d1d1f; --muted: #6b6b70; --line: #c9c5be;
  --ok: #2f7d4f; --untracked: #5b6b8c; --stale: #b7791f; --diverged: #8a4fbf; --conflict: #c0392b; --error: #c0392b;
  --file: #eef0f3; --unit: #1d1d1f; --unit-ink: #ffffff; --accent: #2b59c3;
}
@media (prefers-color-scheme: dark) {
  :root {
    --bg: #161618; --panel: #1f1f22; --ink: #ececef; --muted: #9a9aa2; --line: #4a4a52;
    --ok: #5cbf86; --untracked: #8fa0c4; --stale: #e0a84a; --diverged: #b98be6; --conflict: #ef6b5e; --error: #ef6b5e;
    --file: #2a2a2f; --unit: #ececef; --unit-ink: #161618; --accent: #7fa2ff;
  }
}
* { box-sizing: border-box; }
html, body { margin: 0; height: 100%; background: var(--bg); color: var(--ink);
  font: 14px/1.45 ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; }
.app { display: grid; grid-template-columns: 1fr 340px; grid-template-rows: auto 1fr; height: 100%; }
header { grid-column: 1 / -1; display: flex; flex-wrap: wrap; align-items: center; gap: 12px 16px;
  padding: 12px 20px; border-bottom: 1px solid var(--line); }
h1 { font-size: 16px; margin: 0; font-weight: 650; letter-spacing: -0.01em; }
.stats { display: flex; gap: 14px; color: var(--muted); font-variant-numeric: tabular-nums; }
.stats b { color: var(--ink); font-weight: 600; }
.stats .bad b { color: var(--conflict); }
.controls { margin-left: auto; display: flex; flex-wrap: wrap; gap: 10px; align-items: center; }
input[type=search] { font: inherit; padding: 6px 10px; border: 1px solid var(--line); border-radius: 8px;
  background: var(--panel); color: var(--ink); width: 180px; }
label.toggle { display: flex; gap: 6px; align-items: center; color: var(--muted); cursor: pointer; user-select: none; }
button { font: inherit; padding: 6px 10px; border-radius: 8px; border: 1px solid var(--line); background: var(--panel); color: var(--ink); cursor: pointer; }
button:focus-visible, input:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
.seg { display: flex; align-items: stretch; border: 1px solid var(--line); border-radius: 8px; overflow: hidden; background: var(--panel); }
.seg .seg-label { display: flex; align-items: center; padding: 0 8px; color: var(--muted); font-size: 12px; border-right: 1px solid var(--line); }
.seg button { border: 0; border-radius: 0; padding: 5px 10px; font-size: 13px; }
.seg button + button { border-left: 1px solid var(--line); }
.seg button[aria-pressed="true"] { background: var(--ink); color: var(--bg); }
#stage { position: relative; overflow: hidden; }
#stage > svg { width: 100%; height: 100%; display: block; cursor: grab; }
#stage > svg.panning { cursor: grabbing; }
.edge { fill: none; stroke: var(--line); stroke-width: 1.5; }
.edge.source { stroke-width: 2.5; stroke: var(--muted); }
.edge.derived { stroke-dasharray: 5 4; }
.edge.st-stale { stroke: var(--stale); } .edge.st-diverged { stroke: var(--diverged); }
.edge.st-conflict, .edge.st-error { stroke: var(--conflict); } .edge.st-untracked { stroke: var(--untracked); }
.node { cursor: pointer; }
.node.file rect { fill: var(--file); stroke: var(--line); }
.node.file text { fill: var(--ink); font-size: 12px; }
.node.unit rect { fill: var(--unit); }
.node.unit text { fill: var(--unit-ink); font-size: 12px; font-weight: 600; }
.node .dot { stroke: var(--panel); stroke-width: 2; }
.col-label { fill: var(--muted); font-size: 11px; letter-spacing: 0.08em; text-transform: uppercase; }
.dim { opacity: 0.15; }
.node.selected rect { stroke: var(--accent); stroke-width: 2.5; }
aside { border-left: 1px solid var(--line); background: var(--panel); overflow: auto; padding: 18px 20px; }
aside h2 { font-size: 15px; margin: 0 0 2px; word-break: break-all; }
aside .kind { color: var(--muted); font-size: 12px; text-transform: uppercase; letter-spacing: 0.06em; }
aside ul { list-style: none; padding: 0; margin: 12px 0; }
aside li { padding: 8px 0; border-top: 1px solid var(--line); }
aside li .where { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 12px; word-break: break-all; }
aside li .detail { color: var(--muted); font-size: 12px; }
aside pre { white-space: pre-wrap; background: var(--bg); border: 1px solid var(--line); border-radius: 8px; padding: 10px; font-size: 12px; }
.pill { display: inline-block; padding: 1px 8px; border-radius: 999px; font-size: 11px; font-weight: 600; color: #fff; margin-right: 6px; }
.legend { display: grid; gap: 6px; margin-top: 10px; color: var(--muted); font-size: 12px; }
.legend div { display: flex; align-items: center; gap: 8px; }
.legend svg { width: 40px; height: 12px; flex: none; }
.hint { color: var(--muted); font-size: 12px; margin: 14px 0 0; }
.empty { color: var(--muted); }
@media (max-width: 800px) { .app { grid-template-columns: 1fr; grid-template-rows: auto 60vh auto; } aside { border-left: 0; border-top: 1px solid var(--line); } }
</style>
</head>
<body>
<div class="app">
  <header>
    <h1>docsync graph</h1>
    <div class="stats" id="stats"></div>
    <div class="controls">
      <input type="search" id="q" placeholder="Filter files or units" aria-label="Filter files or units">
      <label class="toggle"><input type="checkbox" id="onlyBad"> Out of sync only</label>
      <div class="seg" role="group" aria-label="Auto-arrange">
        <span class="seg-label">Arrange</span>
        <button data-layout="layered" title="Arrange automatically: sources left, units middle, copies right (resets dragged positions)">Layered</button>
        <button data-layout="force" title="Arrange automatically by clustering related files (resets dragged positions)">Force</button>
      </div>
      <div class="seg" role="group" aria-label="Arrow direction">
        <span class="seg-label">Arrows</span>
        <button data-arrows="depends" title="Each arrow points at what it depends on">copy → source</button>
        <button data-arrows="flow" title="Each arrow follows the content from the source to its copies">source → copy</button>
      </div>
      <button id="fit" title="Zoom to fit">Fit</button>
    </div>
  </header>
  <div id="stage"><svg id="svg"><g id="vp"><g id="cols"></g><g id="edges"></g><g id="nodes"></g></g></svg></div>
  <aside id="side"></aside>
</div>
<script>
const G = __DATA__;
const OPTS = __OPTIONS__;
const STATUS_LABEL = { ok: 'In sync', untracked: 'Untracked', stale: 'Stale', diverged: 'Diverged', conflict: 'Conflict', error: 'Error' };
const ROLE_LABEL = { source: 'source', exact: 'exact copy', derived: 'derived copy' };
const css = (v) => getComputedStyle(document.documentElement).getPropertyValue(v).trim();
const color = (s) => css('--' + s);
const NS = 'http://www.w3.org/2000/svg';
const el = (tag, attrs = {}, parent) => { const e = document.createElementNS(NS, tag); for (const k in attrs) e.setAttribute(k, attrs[k]); if (parent) parent.appendChild(e); return e; };
const h = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };

// ---- view preferences: explicit CLI option, else the viewer's last choice, else the default
const store = {
  get(k) { try { return localStorage.getItem('docsync.' + k); } catch (e) { return null; } },
  set(k, v) { try { localStorage.setItem('docsync.' + k, v); } catch (e) {} },
};
const pick = (opt, stored, allowed, dflt) => (allowed.includes(opt) ? opt : allowed.includes(stored) ? stored : dflt);
let layoutMode = pick(OPTS.layout, store.get('layout'), ['layered', 'force'], 'layered');
let arrowMode = pick(OPTS.arrows, store.get('arrows'), ['depends', 'flow'], 'depends');

const byId = new Map(G.nodes.map((n) => [n.id, n]));
const nbrs = new Map(G.nodes.map((n) => [n.id, new Set()]));
for (const e of G.edges) { nbrs.get(e.file).add(e.unit); nbrs.get(e.unit).add(e.file); }
const sourceFiles = new Set(G.edges.filter((e) => e.role === 'source').map((e) => e.file));

// ---- stats
const units = G.nodes.filter((n) => n.type === 'unit');
const files = G.nodes.filter((n) => n.type === 'file');
const badUnits = units.filter((n) => n.status !== 'ok').length;
const stats = document.getElementById('stats');
[['units', units.length], ['files', files.length], ['links', G.edges.length], ['out of sync', badUnits]].forEach(([k, v], i) => {
  const s = h('span', i === 3 && v ? 'bad' : ''); const b = h('b', '', String(v)); s.append(b, ' ' + k); stats.append(s);
});

// ---- arrowheads, one per status colour
const svg = document.getElementById('svg'), vp = document.getElementById('vp');
const defs = el('defs', {});
svg.insertBefore(defs, svg.firstChild);
for (const s of ['ok', 'untracked', 'stale', 'diverged', 'conflict', 'error']) {
  const m = el('marker', { id: 'ah-' + s, viewBox: '0 0 10 10', refX: 9, refY: 5, markerWidth: 9, markerHeight: 9,
    markerUnits: 'userSpaceOnUse', orient: 'auto' }, defs);
  el('path', { d: 'M0,0 L10,5 L0,10 z', fill: s === 'ok' ? color('muted') : color(s) }, m);
}

// ---- nodes and edges
const gC = document.getElementById('cols'), gE = document.getElementById('edges'), gN = document.getElementById('nodes');
const edgeEls = G.edges.map((e) => {
  const p = el('path', { class: 'edge ' + e.role + ' st-' + e.status, 'marker-end': 'url(#ah-' + e.status + ')' }, gE);
  el('title', {}, p);
  return p;
});
const shortLabel = (n) => { const s = n.label; return s.length > 34 ? '…' + s.slice(-33) : s; };
const nodeEls = G.nodes.map((n) => {
  const g = el('g', { class: 'node ' + n.type }, gN);
  const label = shortLabel(n);
  const w = Math.max(48, label.length * 7 + 22), hgt = 26;
  n.w = w; n.h = hgt;
  el('rect', { x: -w / 2, y: -hgt / 2, width: w, height: hgt, rx: n.type === 'unit' ? 13 : 6 }, g);
  const t = el('text', { 'text-anchor': 'middle', 'dominant-baseline': 'central' }, g); t.textContent = label;
  el('circle', { class: 'dot', cx: w / 2 - 2, cy: -hgt / 2 + 2, r: 5, fill: color(n.status) }, g);
  const tip = el('title', {}, g); tip.textContent = n.label + ' — ' + STATUS_LABEL[n.status];
  g.addEventListener('pointerdown', (ev) => startDrag(ev, n));
  return g;
});

// Ends of an edge in arrow order. "flow": source file → unit → copy file; "depends" reverses it.
function ends(e) {
  const f = byId.get(e.file), u = byId.get(e.unit);
  const flow = e.role === 'source' ? [f, u] : [u, f];
  return arrowMode === 'flow' ? flow : [flow[1], flow[0]];
}
// Point where the line from the node centre towards (px, py) leaves its box.
function clip(n, px, py, pad) {
  const dx = px - n.x, dy = py - n.y;
  if (!dx && !dy) return [n.x, n.y];
  const t = Math.min((n.w / 2 + pad) / (Math.abs(dx) || 1e-9), (n.h / 2 + pad) / (Math.abs(dy) || 1e-9));
  return [n.x + dx * t, n.y + dy * t];
}
function edgePath(e) {
  const [a, b] = ends(e);
  if (layoutMode === 'layered' && Math.abs(b.x - a.x) > (a.w + b.w) / 2 + 20) {
    // Horizontal S-curve from the side of one box to the side of the other.
    const s = Math.sign(b.x - a.x);
    const x1 = a.x + s * a.w / 2, x2 = b.x - s * (b.w / 2 + 2);
    const c = Math.max(40, Math.abs(x2 - x1) / 2);
    return 'M' + x1 + ',' + a.y + ' C' + (x1 + s * c) + ',' + a.y + ' ' + (x2 - s * c) + ',' + b.y + ' ' + x2 + ',' + b.y;
  }
  const dx = b.x - a.x, dy = b.y - a.y, len = Math.hypot(dx, dy) || 1;
  const qx = (a.x + b.x) / 2 - dy / len * 14, qy = (a.y + b.y) / 2 + dx / len * 14;
  const p1 = clip(a, qx, qy, 0), p2 = clip(b, qx, qy, 2);
  return 'M' + p1[0] + ',' + p1[1] + ' Q' + qx + ',' + qy + ' ' + p2[0] + ',' + p2[1];
}
function draw() {
  G.nodes.forEach((n, i) => nodeEls[i].setAttribute('transform', 'translate(' + n.x + ',' + n.y + ')'));
  G.edges.forEach((e, i) => edgeEls[i].setAttribute('d', edgePath(e)));
}
function retitleEdges() {
  G.edges.forEach((e, i) => {
    const [a, b] = ends(e);
    const verb = arrowMode === 'depends' ? ' depends on ' : ' → ';
    edgeEls[i].firstChild.textContent = a.label + verb + b.label + ' · ' + ROLE_LABEL[e.role] + ' · ' + STATUS_LABEL[e.status];
  });
}

// ---- automatic layouts (pure: return target positions, do not move nodes)
function layeredLayout() {
  const colOf = (n) => (n.type === 'unit' ? 1 : sourceFiles.has(n.id) ? 0 : 2);
  const cols = [[], [], []];
  for (const n of G.nodes) cols[colOf(n)].push(n);
  for (const c of cols) c.sort((a, b) => a.label.localeCompare(b.label));
  const rank = new Map();
  const reindex = () => cols.forEach((c) => c.forEach((n, i) => rank.set(n.id, (i + 0.5) / c.length)));
  const bary = (n) => { const ns = [...nbrs.get(n.id)]; return ns.length ? ns.reduce((s, m) => s + rank.get(m), 0) / ns.length : rank.get(n.id); };
  reindex();
  // Barycenter sweeps: order each column by the mean position of its neighbours to reduce crossings.
  for (let it = 0; it < 16; it++) {
    for (const c of (it % 2 ? [0, 2, 1] : [1, 0, 2])) {
      const b = new Map(cols[c].map((n) => [n.id, bary(n)]));
      cols[c].sort((x, y) => b.get(x.id) - b.get(y.id) || x.label.localeCompare(y.label));
      reindex();
    }
  }
  const GAP = 150, ROW = 46;
  const maxW = cols.map((c) => Math.max(60, ...c.map((n) => n.w)));
  const xs = [0, maxW[0] / 2 + GAP + maxW[1] / 2];
  xs[2] = xs[1] + maxW[1] / 2 + GAP + maxW[2] / 2;
  const out = new Map();
  for (const c of [0, 2]) cols[c].forEach((n, i) => out.set(n.id, { x: xs[c], y: (i - (cols[c].length - 1) / 2) * ROW }));
  // Units sit level with the files they link, then get pushed apart to stay readable.
  const want = cols[1].map((n) => { const ns = [...nbrs.get(n.id)]; return ns.length ? ns.reduce((s, m) => s + out.get(m).y, 0) / ns.length : 0; });
  const ys = want.slice();
  for (let i = 1; i < ys.length; i++) if (ys[i] < ys[i - 1] + ROW) ys[i] = ys[i - 1] + ROW;
  const shift = ys.length ? (want.reduce((s, v) => s + v, 0) - ys.reduce((s, v) => s + v, 0)) / ys.length : 0;
  cols[1].forEach((n, i) => out.set(n.id, { x: xs[1], y: ys[i] + shift }));
  return { pos: G.nodes.map((n) => out.get(n.id)), columns: cols.map((c, i) => (c.length ? xs[i] : null)) };
}
function forceLayout() {
  const N = G.nodes, W = 1200, H = 800;
  let seed = 7; const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const P = N.map((n) => ({ x: W / 2 + (rnd() - 0.5) * W * 0.8, y: H / 2 + (rnd() - 0.5) * H * 0.8, vx: 0, vy: 0, w: n.w, h: n.h }));
  const ix = new Map(N.map((n, i) => [n.id, i]));
  const iter = N.length > 400 ? 150 : 400;
  for (let t = 0; t < iter; t++) {
    const alpha = 1 - t / iter;
    for (let i = 0; i < P.length; i++) for (let j = i + 1; j < P.length; j++) {
      const a = P[i], b = P[j]; let dx = b.x - a.x, dy = b.y - a.y; const d2 = dx * dx + dy * dy || 0.01;
      const f = 9000 / d2; const d = Math.sqrt(d2); dx /= d; dy /= d;
      a.vx -= dx * f; a.vy -= dy * f; b.vx += dx * f; b.vy += dy * f;
    }
    for (const e of G.edges) {
      const a = P[ix.get(e.file)], b = P[ix.get(e.unit)]; const dx = b.x - a.x, dy = b.y - a.y; const d = Math.hypot(dx, dy) || 1;
      const f = (d - 170) * 0.04; a.vx += dx / d * f; a.vy += dy / d * f; b.vx -= dx / d * f; b.vy -= dy / d * f;
    }
    for (const p of P) {
      p.vx += (W / 2 - p.x) * 0.004; p.vy += (H / 2 - p.y) * 0.004;
      p.x += Math.max(-30, Math.min(30, p.vx)) * alpha; p.y += Math.max(-30, Math.min(30, p.vy)) * alpha;
      p.vx *= 0.6; p.vy *= 0.6;
    }
  }
  // Long file names: push overlapping boxes apart vertically.
  for (let pass = 0; pass < 40; pass++) {
    let moved = false;
    for (let i = 0; i < P.length; i++) for (let j = i + 1; j < P.length; j++) {
      const a = P[i], b = P[j];
      const ox = (a.w + b.w) / 2 + 12 - Math.abs(a.x - b.x), oy = (a.h + b.h) / 2 + 10 - Math.abs(a.y - b.y);
      if (ox > 0 && oy > 0) { const s = a.y <= b.y ? 1 : -1; a.y -= s * oy / 2; b.y += s * oy / 2; moved = true; }
    }
    if (!moved) break;
  }
  return { pos: P.map((p) => ({ x: p.x, y: p.y })), columns: null };
}

// ---- column captions for the layered layout
function drawColumns(columns, pos) {
  gC.replaceChildren();
  if (!columns) return;
  const top = Math.min(...pos.map((p) => p.y)) - 44;
  ['Sources', 'Units', 'Copies'].forEach((text, i) => {
    if (columns[i] === null) return;
    const t = el('text', { class: 'col-label', x: columns[i], y: top, 'text-anchor': 'middle' }, gC);
    t.textContent = text;
  });
}

// ---- pan / zoom / fit
let view = { x: 0, y: 0, k: 1 };
const apply = () => vp.setAttribute('transform', 'translate(' + view.x + ',' + view.y + ') scale(' + view.k + ')');
function fitView(pos) {
  const r = svg.getBoundingClientRect();
  if (!pos.length || !r.width) return view;
  const minX = Math.min(...pos.map((p, i) => p.x - G.nodes[i].w / 2)) - 40, maxX = Math.max(...pos.map((p, i) => p.x + G.nodes[i].w / 2)) + 40;
  const minY = Math.min(...pos.map((p) => p.y)) - 70, maxY = Math.max(...pos.map((p) => p.y)) + 40;
  const k = Math.min(r.width / (maxX - minX), r.height / (maxY - minY), 1.6);
  return { k, x: (r.width - (maxX - minX) * k) / 2 - minX * k, y: (r.height - (maxY - minY) * k) / 2 - minY * k };
}
function fit() { view = fitView(G.nodes.map((n) => ({ x: n.x, y: n.y }))); apply(); }

// ---- auto-arrange with a short animation (skipped when the viewer prefers reduced motion)
let anim = null;
const reduceMotion = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
function arrange(mode, animate) {
  layoutMode = mode; store.set('layout', mode); syncButtons();
  const { pos, columns } = mode === 'force' ? forceLayout() : layeredLayout();
  drawColumns(columns, pos);
  const toView = fitView(pos);
  if (anim) cancelAnimationFrame(anim);
  if (!animate || reduceMotion || G.nodes.some((n) => n.x === undefined)) {
    G.nodes.forEach((n, i) => { n.x = pos[i].x; n.y = pos[i].y; });
    view = toView; apply(); draw(); return;
  }
  const from = G.nodes.map((n) => ({ x: n.x, y: n.y })), fromView = { ...view }, t0 = performance.now(), D = 450;
  const step = (now) => {
    const k = Math.min(1, (now - t0) / D), e = 1 - Math.pow(1 - k, 3);
    G.nodes.forEach((n, i) => { n.x = from[i].x + (pos[i].x - from[i].x) * e; n.y = from[i].y + (pos[i].y - from[i].y) * e; });
    view = { x: fromView.x + (toView.x - fromView.x) * e, y: fromView.y + (toView.y - fromView.y) * e, k: fromView.k + (toView.k - fromView.k) * e };
    apply(); draw();
    anim = k < 1 ? requestAnimationFrame(step) : null;
  };
  anim = requestAnimationFrame(step);
}
function setArrows(mode) {
  arrowMode = mode; store.set('arrows', mode); syncButtons(); draw(); retitleEdges();
  if (!selected) select(null); // refresh the legend text
}
function syncButtons() {
  document.querySelectorAll('[data-layout]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.layout === layoutMode)));
  document.querySelectorAll('[data-arrows]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.arrows === arrowMode)));
}
document.querySelectorAll('[data-layout]').forEach((b) => (b.onclick = () => arrange(b.dataset.layout, true)));
document.querySelectorAll('[data-arrows]').forEach((b) => (b.onclick = () => setArrows(b.dataset.arrows)));
document.getElementById('fit').onclick = fit;

// ---- drag nodes, pan, zoom
const toWorld = (cx, cy) => { const r = svg.getBoundingClientRect(); return [(cx - r.left - view.x) / view.k, (cy - r.top - view.y) / view.k]; };
let drag = null;
function startDrag(ev, n) { ev.stopPropagation(); drag = { n, moved: false, sx: ev.clientX, sy: ev.clientY }; }
svg.addEventListener('pointerdown', (ev) => { drag = { pan: true, sx: ev.clientX - view.x, sy: ev.clientY - view.y, moved: false }; svg.classList.add('panning'); svg.setPointerCapture(ev.pointerId); });
svg.addEventListener('pointermove', (ev) => {
  if (!drag) return;
  if (!drag.pan && Math.hypot(ev.clientX - drag.sx, ev.clientY - drag.sy) < 4) return;
  drag.moved = true;
  if (drag.pan) { view.x = ev.clientX - drag.sx; view.y = ev.clientY - drag.sy; apply(); }
  else { if (anim) { cancelAnimationFrame(anim); anim = null; } const [x, y] = toWorld(ev.clientX, ev.clientY); drag.n.x = x; drag.n.y = y; draw(); }
});
svg.addEventListener('pointerup', () => {
  if (drag && !drag.moved) select(drag.pan ? null : drag.n.id);
  drag = null; svg.classList.remove('panning'); });
svg.addEventListener('wheel', (ev) => {
  ev.preventDefault();
  const r = svg.getBoundingClientRect(); const cx = ev.clientX - r.left, cy = ev.clientY - r.top;
  const k = Math.max(0.2, Math.min(4, view.k * Math.exp(-ev.deltaY * 0.0015)));
  view.x = cx - (cx - view.x) * (k / view.k); view.y = cy - (cy - view.y) * (k / view.k); view.k = k; apply();
}, { passive: false });

// ---- filter + selection
let selected = null;
const q = document.getElementById('q'), onlyBad = document.getElementById('onlyBad');
function visible(n) {
  if (onlyBad.checked && n.status === 'ok') return false;
  const s = q.value.trim().toLowerCase();
  if (!s) return true;
  if (n.label.toLowerCase().includes(s)) return true;
  for (const m of nbrs.get(n.id)) if (byId.get(m).label.toLowerCase().includes(s)) return true;
  return false;
}
function refresh() {
  const focus = selected ? new Set([selected, ...nbrs.get(selected)]) : null;
  G.nodes.forEach((n, i) => {
    const on = visible(n) && (!focus || focus.has(n.id));
    nodeEls[i].classList.toggle('dim', !on);
    nodeEls[i].classList.toggle('selected', n.id === selected);
  });
  G.edges.forEach((e, i) => {
    const on = visible(byId.get(e.file)) && visible(byId.get(e.unit)) && (!focus || e.file === selected || e.unit === selected);
    edgeEls[i].classList.toggle('dim', !on);
  });
}
q.addEventListener('input', refresh); onlyBad.addEventListener('change', refresh);

const side = document.getElementById('side');
function pill(status) { const p = h('span', 'pill', STATUS_LABEL[status]); p.style.background = color(status); return p; }
function select(id) {
  selected = id; refresh(); side.replaceChildren();
  if (!id) return overview();
  const n = byId.get(id);
  side.append(h('div', 'kind', n.type === 'unit' ? 'Unit · trust: ' + n.trust : 'File'), h('h2', '', n.label));
  const st = h('div'); st.append(pill(n.status)); side.append(st);
  for (const err of n.errors || []) side.append(h('p', 'detail', '⚠ ' + err));
  const list = h('ul');
  const rel = G.edges.filter((e) => (n.type === 'unit' ? e.unit === id : e.file === id));
  rel.sort((a, b) => (a.role === 'source' ? -1 : b.role === 'source' ? 1 : 0));
  for (const e of rel) {
    const other = byId.get(n.type === 'unit' ? e.file : e.unit);
    const li = h('li'); const top = h('div'); top.append(pill(e.status), h('b', '', ROLE_LABEL[e.role]));
    const w = h('div', 'where', other.label + (n.type === 'unit' ? ':' + e.lines.join(', ') : ' (line ' + e.lines.join(', ') + ')'));
    w.style.cursor = 'pointer'; w.onclick = () => select(other.id);
    li.append(top, w); if (e.detail) li.append(h('div', 'detail', e.detail)); list.append(li);
  }
  side.append(list);
  if (n.preview) { side.append(h('div', 'kind', 'Source content')); side.append(h('pre', '', n.preview)); }
}
function overview() {
  side.append(h('div', 'kind', 'Overview'), h('h2', '', badUnits ? badUnits + ' unit(s) need attention' : 'Everything is in sync'));
  const list = h('ul');
  for (const n of units.filter((u) => u.status !== 'ok')) {
    const li = h('li'); li.append(pill(n.status), h('b', '', n.label)); li.style.cursor = 'pointer'; li.onclick = () => select(n.id); list.append(li);
  }
  if (!badUnits) list.append(h('li', 'empty', 'Click a unit or file to see its links.'));
  side.append(list);
  const lg = h('div', 'legend');
  const row = (dash, width, stroke, text, status) => {
    const d = h('div'); const s = el('svg', { viewBox: '0 0 40 12' });
    el('line', { x1: 1, y1: 6, x2: 37, y2: 6, stroke: stroke, 'stroke-width': width, 'stroke-dasharray': dash, 'marker-end': 'url(#ah-' + status + ')' }, s);
    d.append(s, text); lg.append(d);
  };
  const depends = arrowMode === 'depends';
  row('', 2.5, color('muted'), depends ? 'unit → its source file' : 'source file → its unit', 'ok');
  row('', 1.5, color('line'), depends ? 'exact copy → the unit it copies' : 'unit → exact copy', 'ok');
  row('5 4', 1.5, color('line'), depends ? 'derived copy (reworded) → its unit' : 'unit → derived copy (reworded)', 'ok');
  for (const s of ['stale', 'diverged', 'conflict', 'untracked']) row('', 2, color(s), STATUS_LABEL[s], s);
  side.append(h('div', 'kind', 'Legend'), lg);
  side.append(h('p', 'hint', depends
    ? 'Arrows point at what each block depends on: follow them to reach the source that owns the content.'
    : 'Arrows follow the content: from the source, through the unit, to every copy that must be updated.'));
  side.append(h('p', 'hint', 'Drag boxes to move them. "Arrange" puts everything back automatically.'));
}

syncButtons();
retitleEdges();
select(null);
arrange(layoutMode, false);
requestAnimationFrame(() => { view = fitView(G.nodes.map((n) => ({ x: n.x, y: n.y }))); apply(); });
window.addEventListener('resize', fit);
</script>
</body>
</html>
`;
