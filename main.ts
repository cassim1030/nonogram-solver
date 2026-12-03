// Nonogram solver for make.fun nonogram-solver-01-run-20261202 (Team 02 build).
//
// Strategy, per puzzle, all work-budgeted (never clock-budgeted, so two runs
// write byte-for-byte identical output):
//   1. exact line solving to a fixed point (DP over each line's placements),
//   2. probing: every unknown cell tried both ways, contradictions rule a value
//      out and cells both trials agree on are kept,
//   3. depth-first search over single cells, line solving at every node,
//   4. for mid-size puzzles probing leaves unfinished: search with probing at
//      every node, which settles the cells each guess forces,
//   5. for large puzzles where that stalls: randomized row-placement search —
//      whole rows fixed to sampled consistent placements, backtracking on
//      contradiction, with a fixed-seed PRNG, so it stays deterministic.
// Anything unsolved is still answered with a valid grid (unknown cells empty),
// so every instance is always answered in the stated format.
//
// Node 22 runs `node /bot/main.ts`; TypeScript erasable syntax only, no imports
// beyond node built-ins, no network, no clock, no environment reads.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const UNKNOWN = 0;
const FILLED = 1;
const EMPTY = 2;

type Puzzle = { width: number; height: number; rows: number[][]; cols: number[][] };

function parsePuzzle(text: string): Puzzle {
  const lines = text.trim().split('\n');
  const [width, height] = lines[0]!.split(' ').map(Number);
  const clue = (l: string): number[] => (l.trim() === '0' ? [] : l.trim().split(' ').map(Number));
  return {
    width: width!,
    height: height!,
    rows: lines.slice(1, 1 + height!).map(clue),
    cols: lines.slice(1 + height!, 1 + height! + width!).map(clue),
  };
}

function gridText(p: Puzzle, grid: Int8Array): string {
  const out: string[] = [];
  for (let y = 0; y < p.height; y++) {
    let row = '';
    for (let x = 0; x < p.width; x++) row += grid[y * p.width + x] === FILLED ? '#' : '.';
    out.push(row);
  }
  return out.join('\n') + '\n';
}

/** Reusable scratch for the line DP; sized to the longest line (<= 70). */
class Scratch {
  prefE = new Int32Array(128);
  prefF = new Int32Array(128);
  fwd = new Uint8Array(64 * 128);
  bwd = new Uint8Array(64 * 128);
  canEmpty = new Uint8Array(128);
  fillMark = new Int32Array(129);
  rowBuf = new Int8Array(128);
  rowOut = new Int8Array(128);
  colBuf = new Int8Array(128);
  colOut = new Int8Array(128);
  rowDirty = new Uint8Array(128);
  colDirty = new Uint8Array(128);
}

/**
 * One line solved exactly: every placement of the clue's blocks consistent with
 * the known cells is weighed; cells every placement agrees on are written to
 * `out`. Returns false when no placement fits (a contradiction).
 *
 * Forward table fwd[j][i]: blocks 0..j-1 fit in [0,i). Backward table
 * bwd[j][i]: blocks j..k-1 fit in [i,L). A cell may be empty when some split
 * j has fwd[j][c] and bwd[j][c+1]; a cell is forced filled when some block
 * covers it in a placement whose prefix and suffix both fit.
 */
function solveLine(line: Int8Array, clue: number[], out: Int8Array, s: Scratch): boolean {
  const L = line.length;
  const k = clue.length;
  const { prefE, prefF, fwd, bwd, canEmpty, fillMark } = s;
  for (let i = 0; i < L; i++) {
    prefE[i + 1] = prefE[i] + (line[i] === EMPTY ? 1 : 0);
    prefF[i + 1] = prefF[i] + (line[i] === FILLED ? 1 : 0);
  }
  const noEmpty = (a: number, b: number): boolean => prefE[b] - prefE[a] === 0;
  const noFilled = (a: number, b: number): boolean => prefF[b] - prefF[a] === 0;
  const W1 = L + 1;
  // Boundary cells the recurrences read but never write (the scratch arrays are
  // reused across calls): no block fits in an empty prefix, and no block fits
  // after the line's end.
  for (let j = 1; j <= k; j++) fwd[j * W1] = 0;
  const W2 = L + 2;
  for (let j = 0; j < k; j++) bwd[j * W2 + L] = 0;
  for (let i = 0; i <= L; i++) fwd[i] = noFilled(0, i) ? 1 : 0;
  for (let j = 1; j <= k; j++) {
    const len = clue[j - 1]!;
    const base = j * W1;
    const prev = (j - 1) * W1;
    for (let i = 1; i <= L; i++) {
      let ok = fwd[base + i - 1] === 1 && line[i - 1] !== FILLED;
      if (!ok) {
        const st = i - len;
        if (st >= 0 && noEmpty(st, i)) {
          ok = j === 1 ? fwd[st] === 1 : st >= 1 && line[st - 1] !== FILLED && fwd[prev + st - 1] === 1;
        }
      }
      fwd[base + i] = ok ? 1 : 0;
    }
  }
  if (fwd[k * W1 + L] !== 1) return false;
  for (let i = 0; i <= L; i++) bwd[k * W2 + i] = noFilled(i, L) ? 1 : 0;
  for (let j = k - 1; j >= 0; j--) {
    const len = clue[j]!;
    const base = j * W2;
    const next = (j + 1) * W2;
    for (let i = L - 1; i >= 0; i--) {
      let ok = line[i] !== FILLED && bwd[base + i + 1] === 1;
      if (!ok) {
        const e = i + len;
        if (e <= L && noEmpty(i, e)) {
          ok = j === k - 1 ? bwd[k * W2 + e] === 1 : e < L && line[e] !== FILLED && bwd[next + e + 1] === 1;
        }
      }
      bwd[base + i] = ok ? 1 : 0;
    }
  }
  for (let c = 0; c < L; c++) {
    canEmpty[c] = 0;
    if (line[c] === FILLED) continue;
    for (let j = 0; j <= k; j++) {
      if (fwd[j * W1 + c] === 1 && bwd[j * W2 + c + 1] === 1) {
        canEmpty[c] = 1;
        break;
      }
    }
  }
  for (let i = 0; i <= L; i++) fillMark[i] = 0;
  for (let j = 0; j < k; j++) {
    const len = clue[j]!;
    for (let st = 0; st + len <= L; st++) {
      if (!noEmpty(st, st + len)) continue;
      const left = j === 0 ? fwd[st] === 1 : st >= 1 && line[st - 1] !== FILLED && fwd[j * W1 + st - 1] === 1;
      if (!left) continue;
      const e = st + len;
      const right = j === k - 1 ? bwd[k * W2 + e] === 1 : e < L && line[e] !== FILLED && bwd[(j + 1) * W2 + e + 1] === 1;
      if (!right) continue;
      fillMark[st]++;
      fillMark[e]--;
    }
  }
  let run = 0;
  for (let c = 0; c < L; c++) {
    run += fillMark[c];
    const f = run > 0;
    const e = canEmpty[c] === 1;
    if (line[c] === FILLED) {
      if (!f) return false;
      out[c] = FILLED;
      continue;
    }
    if (!f && !e) return false;
    out[c] = f && e ? UNKNOWN : f ? FILLED : EMPTY;
  }
  return true;
}

/** A grid with no unknown cell satisfies every clue. */
function verify(p: Puzzle, grid: Int8Array): boolean {
  const lineClue = (cells: Int8Array | number[]): number[] => {
    const out: number[] = [];
    let r = 0;
    for (const c of cells) {
      if (c === FILLED) r++;
      else if (r > 0) {
        out.push(r);
        r = 0;
      }
    }
    if (r > 0) out.push(r);
    return out;
  };
  const same = (a: number[], b: number[]): boolean => a.length === b.length && a.every((v, i) => v === b[i]);
  for (let y = 0; y < p.height; y++) {
    if (!same(lineClue(grid.subarray(y * p.width, (y + 1) * p.width)), p.rows[y]!)) return false;
  }
  const col = new Int8Array(p.height);
  for (let x = 0; x < p.width; x++) {
    for (let y = 0; y < p.height; y++) col[y] = grid[y * p.width + x]!;
    if (!same(lineClue(col), p.cols[x]!)) return false;
  }
  return true;
}

type Status = 'solved' | 'stuck' | 'contradiction';

/**
 * Line solving to a fixed point on `grid` (changed in place), propagating only
 * from the dirty lines. `work` counts line solves; it stops at `budget` with
 * status 'stuck' and `out` set, so a caller can bound work deterministically.
 */
function propagate(
  p: Puzzle,
  grid: Int8Array,
  s: Scratch,
  budget: number,
  work: { n: number },
  dirtyRows: Uint8Array | null = null,
  dirtyCols: Uint8Array | null = null,
): { status: Status; out: boolean } {
  const { width: W, height: H } = p;
  const rowDirty = s.rowDirty;
  const colDirty = s.colDirty;
  if (dirtyRows) rowDirty.set(dirtyRows);
  else rowDirty.fill(1, 0, H);
  if (dirtyCols) colDirty.set(dirtyCols);
  else colDirty.fill(1, 0, W);
  for (let more = true; more; ) {
    more = false;
    for (let y = 0; y < H; y++) {
      if (!rowDirty[y]) continue;
      rowDirty[y] = 0;
      let unknown = 0;
      for (let x = 0; x < W; x++) {
        s.rowBuf[x] = grid[y * W + x]!;
        if (s.rowBuf[x] === UNKNOWN) unknown++;
      }
      if (unknown === 0) continue;
      if (++work.n > budget) return { status: 'stuck', out: true };
      if (!solveLine(s.rowBuf.subarray(0, W), p.rows[y]!, s.rowOut, s)) return { status: 'contradiction', out: false };
      for (let x = 0; x < W; x++) {
        if (s.rowOut[x] !== s.rowBuf[x]) {
          grid[y * W + x] = s.rowOut[x]!;
          colDirty[x] = 1;
          more = true;
        }
      }
    }
    for (let x = 0; x < W; x++) {
      if (!colDirty[x]) continue;
      colDirty[x] = 0;
      let unknown = 0;
      for (let y = 0; y < H; y++) {
        s.colBuf[y] = grid[y * W + x]!;
        if (s.colBuf[y] === UNKNOWN) unknown++;
      }
      if (unknown === 0) continue;
      if (++work.n > budget) return { status: 'stuck', out: true };
      if (!solveLine(s.colBuf.subarray(0, H), p.cols[x]!, s.colOut, s)) return { status: 'contradiction', out: false };
      for (let y = 0; y < H; y++) {
        if (s.colOut[y] !== s.colBuf[y]) {
          grid[y * W + x] = s.colOut[y]!;
          rowDirty[y] = 1;
          more = true;
        }
      }
    }
  }
  for (let i = 0; i < grid.length; i++) if (grid[i] === UNKNOWN) return { status: 'stuck', out: false };
  return { status: verify(p, grid) ? 'solved' : 'contradiction', out: false };
}

function countUnknown(grid: Int8Array): number {
  let n = 0;
  for (const c of grid) if (c === UNKNOWN) n++;
  return n;
}

/**
 * Probing on `grid` (changed in place): line solving, then each unknown cell
 * tried filled and empty on a copy; a value that contradicts is ruled out, the
 * cells both trials agree on are kept. Bounded by `budget` line solves.
 */
function probe(p: Puzzle, grid: Int8Array, s: Scratch, budget: number, work: { n: number }): Status {
  const { width: W, height: H } = p;
  let r = propagate(p, grid, s, budget, work);
  if (r.status !== 'stuck' || r.out) return r.status;
  const dr = new Uint8Array(H);
  const dc = new Uint8Array(W);
  for (let moved = true; moved; ) {
    moved = false;
    for (let cell = 0; cell < grid.length; cell++) {
      if (grid[cell] !== UNKNOWN) continue;
      if (work.n > budget) return 'stuck';
      const y = (cell / W) | 0;
      const x = cell % W;
      dr.fill(0);
      dc.fill(0);
      dr[y] = 1;
      dc[x] = 1;
      const results: { grid: Int8Array; status: Status }[] = [];
      for (const v of [FILLED, EMPTY]) {
        const g = grid.slice();
        g[cell] = v;
        const rr = propagate(p, g, s, budget, work, dr, dc);
        results.push({ grid: g, status: rr.status });
        if (rr.out) return 'stuck';
      }
      const [a, b] = results as [{ grid: Int8Array; status: Status }, { grid: Int8Array; status: Status }];
      if (a.status === 'contradiction' && b.status === 'contradiction') return 'contradiction';
      if (a.status === 'solved') {
        grid.set(a.grid);
        return 'solved';
      }
      if (b.status === 'solved' && a.status === 'contradiction') {
        grid.set(b.grid);
        return 'solved';
      }
      let changed = false;
      if (a.status === 'contradiction') {
        grid.set(b.grid);
        changed = true;
      } else if (b.status === 'contradiction') {
        grid.set(a.grid);
        changed = true;
      } else {
        for (let i = 0; i < grid.length; i++) {
          if (grid[i] === UNKNOWN && a.grid[i] !== UNKNOWN && a.grid[i] === b.grid[i]) {
            grid[i] = a.grid[i]!;
            changed = true;
          }
        }
        if (changed) {
          r = propagate(p, grid, s, budget, work);
          if (r.status !== 'stuck') return r.status;
          if (r.out) return 'stuck';
        }
      }
      if (changed) moved = true;
    }
  }
  return 'stuck';
}

/** The unknown cell to branch on: the first unknown cell of the line with the fewest unknown cells. */
function branchCell(p: Puzzle, grid: Int8Array): number {
  const { width: W, height: H } = p;
  let best = -1;
  let bestCount = Infinity;
  for (let y = 0; y < H; y++) {
    let n = 0;
    let first = -1;
    for (let x = 0; x < W; x++) {
      if (grid[y * W + x] === UNKNOWN) {
        n++;
        if (first < 0) first = y * W + x;
      }
    }
    if (n > 0 && n < bestCount) {
      bestCount = n;
      best = first;
    }
  }
  for (let x = 0; x < W; x++) {
    let n = 0;
    let first = -1;
    for (let y = 0; y < H; y++) {
      if (grid[y * W + x] === UNKNOWN) {
        n++;
        if (first < 0) first = y * W + x;
      }
    }
    if (n > 0 && n < bestCount) {
      bestCount = n;
      best = first;
    }
  }
  return best;
}

/** Depth-first search over single cells, line solving at every node. */
function dfs(p: Puzzle, grid: Int8Array, s: Scratch, budget: number, work: { n: number }): Int8Array | null {
  const r = propagate(p, grid, s, budget, work);
  if (r.out || r.status === 'contradiction') return null;
  if (r.status === 'solved') return grid;
  const cell = branchCell(p, grid);
  for (const v of [FILLED, EMPTY]) {
    const g = grid.slice();
    g[cell] = v;
    const sol = dfs(p, g, s, budget, work);
    if (sol) return sol;
    if (work.n > budget) return null;
  }
  return null;
}

// mulberry32: a small deterministic PRNG (fixed seed -> identical output).
function makeRng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const cntBuf: Float64Array[] = [];
function countTable(line: Int8Array, clue: number[]): Float64Array[] {
  const L = line.length;
  const k = clue.length;
  while (cntBuf.length <= k) cntBuf.push(new Float64Array(128));
  const cnt = cntBuf.slice(0, k + 1);
  let ok = 1;
  for (let i = L; i >= 0; i--) {
    if (i < L && line[i] === FILLED) ok = 0;
    cnt[k]![i] = ok;
  }
  for (let j = k - 1; j >= 0; j--) {
    const len = clue[j]!;
    for (let i = L; i >= 0; i--) {
      let c = 0;
      if (i < L && line[i] !== FILLED) c += cnt[j]![i + 1]!;
      const e = i + len;
      if (e <= L) {
        let fit = 1;
        for (let t = i; t < e; t++) if (line[t] === EMPTY) { fit = 0; break; }
        if (fit) {
          if (j === k - 1) c += cnt[k]![e]!;
          else if (e < L && line[e] !== FILLED) c += cnt[j + 1]![e + 1]!;
        }
      }
      cnt[j]![i] = c;
    }
  }
  return cnt;
}

/** One uniformly sampled placement of the clue consistent with the known cells, or null. */
function samplePlacement(line: Int8Array, clue: number[], rand: () => number): Int8Array | null {
  const L = line.length;
  const k = clue.length;
  const cnt = countTable(line, clue);
  if (cnt[0]![0] === 0) return null;
  const out = new Int8Array(L).fill(EMPTY);
  let i = 0;
  for (let j = 0; j < k; j++) {
    const len = clue[j]!;
    for (;;) {
      let wPlace = 0;
      const e = i + len;
      if (e <= L) {
        let fit = 1;
        for (let t = i; t < e; t++) if (line[t] === EMPTY) { fit = 0; break; }
        if (fit) {
          if (j === k - 1) wPlace = cnt[k]![e]!;
          else if (e < L && line[e] !== FILLED) wPlace = cnt[j + 1]![e + 1]!;
        }
      }
      const wSkip = i < L && line[i] !== FILLED ? cnt[j]![i + 1]! : 0;
      const tot = wPlace + wSkip;
      if (tot === 0) return null;
      if (rand() * tot < wPlace) {
        for (let t = i; t < e; t++) out[t] = FILLED;
        i = e + (j === k - 1 ? 0 : 1);
        break;
      }
      i++;
    }
  }
  return out;
}

/**
 * Row-placement search: pick the row with the fewest unknown cells, fix it to
 * a sampled consistent placement, propagate, recurse; backtrack on
 * contradiction. Each restart uses a fresh fixed seed. Bounded by `budget`
 * line solves, so the whole run stays deterministic.
 */
function rowSearch(
  p: Puzzle,
  grid: Int8Array,
  s: Scratch,
  budget: number,
  work: { n: number },
  rand: () => number,
): Int8Array | null {
  const r = propagate(p, grid, s, budget, work);
  if (r.out || r.status === 'contradiction') return null;
  if (r.status === 'solved') return grid;
  const { width: W, height: H } = p;
  let bestRow = -1;
  let bestUnk = Infinity;
  for (let y = 0; y < H; y++) {
    let n = 0;
    for (let x = 0; x < W; x++) if (grid[y * W + x] === UNKNOWN) n++;
    if (n > 0 && n < bestUnk) {
      bestUnk = n;
      bestRow = y;
    }
  }
  const line = new Int8Array(W);
  for (let x = 0; x < W; x++) line[x] = grid[bestRow * W + x]!;
  for (let t = 0; t < 8; t++) {
    const pl = samplePlacement(line, p.rows[bestRow]!, rand);
    if (!pl) return null;
    const g = grid.slice();
    for (let x = 0; x < W; x++) g[bestRow * W + x] = pl[x]!;
    const sol = rowSearch(p, g, s, budget, work, rand);
    if (sol) return sol;
    if (work.n > budget) return null;
  }
  return null;
}

/** Depth-first search over single cells, probing at every node (below the top
 * one, which the caller already probed): each probe settles the cells the
 * guess forces, so the tree stays small on puzzles root probing alone cannot
 * crack. Bounded by `budget` line solves. */
function dfsProbe(
  p: Puzzle,
  grid: Int8Array,
  s: Scratch,
  budget: number,
  work: { n: number },
  probed: boolean,
): Int8Array | null {
  const st = probed ? propagate(p, grid, s, budget, work).status : probe(p, grid, s, budget, work);
  if (st === 'contradiction') return null;
  if (st === 'solved') return grid;
  if (work.n > budget) return null;
  const cell = branchCell(p, grid);
  if (cell < 0) return null;
  for (const v of [FILLED, EMPTY]) {
    const g = grid.slice();
    g[cell] = v;
    const sol = dfsProbe(p, g, s, budget, work, false);
    if (sol) return sol;
    if (work.n > budget) return null;
  }
  return null;
}

/** Solve one puzzle; always returns a grid (a partial one when unsolved). */
function solvePuzzle(p: Puzzle, budget: number): { grid: Int8Array; work: number } {
  const s = new Scratch();
  const work = { n: 0 };
  const grid = new Int8Array(p.width * p.height);
  // 1. line solving, then probing. Probing is what cracks the mid-size puzzles
  // (it needs ~75k line solves on a 44x43), so it gets most of the budget
  // there; on the large puzzles it settles almost nothing and only burns
  // wall time, so it is capped hard by size (one pass is ~2 trials a cell).
  const cells = p.width * p.height;
  const probeCap = cells <= 2500 ? 120000 : 30000;
  const probeBudget = Math.min(Math.floor(budget * 0.5), probeCap);
  const st = probe(p, grid, s, probeBudget, work);
  if (st === 'solved') return { grid, work: work.n };
  if (st === 'contradiction') return { grid, work: work.n };
  const unk = countUnknown(grid);
  // 2. few unknowns left: exact cell DFS finishes it.
  if (unk <= 400) {
    const sol = dfs(p, grid, s, budget, work);
    if (sol) return { grid: sol, work: work.n };
  } else if (cells <= 2500) {
    // 3. mid-size puzzle probing left unfinished: search with probing at
    // every node. This cracks puzzles root probing cannot (it settles the
    // cells each guess forces); the big puzzles are excluded — a probe pass
    // there costs ~40k line solves and settles almost nothing.
    const sol = dfsProbe(p, grid, s, budget, work, true);
    if (sol) return { grid: sol, work: work.n };
  } else {
    // 4. large puzzle: row-placement search with fixed-seed restarts,
    // capped so an unsolved large puzzle cannot eat the whole wall.
    const rowBudget = Math.min(budget, work.n + 60000);
    let seed = 0x9e3779b9;
    while (work.n < rowBudget) {
      const rand = makeRng(seed);
      seed = (seed + 0x85ebca6b) >>> 0;
      const sol = rowSearch(p, grid.slice(), s, rowBudget, work, rand);
      if (sol) return { grid: sol, work: work.n };
    }
  }
  return { grid, work: work.n };
}

const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
const ids = readdirSync(I).sort();
// The whole set shares one wall budget of 60 s; each puzzle gets a cap by
// size — small puzzles need almost nothing, mid-size ones need room for
// probing search (~160k line solves on a hard 40x40), large ones are capped
// so they cannot starve the rest — and unused work is handed on to the
// puzzles after it. Line solves run at tens of thousands a second, so the
// caps below stay far inside the wall.
const TOTAL_WORK = 1600000;
const puzzles = ids.map((id) => ({ id, p: parsePuzzle(readFileSync(join(I, id, 'puzzle.txt'), 'utf8')) }));
let remaining = TOTAL_WORK;
for (const { id, p } of puzzles) {
  const cells = p.width * p.height;
  const cap = cells <= 800 ? 40000 : cells <= 2500 ? 300000 : 150000;
  const budget = Math.min(cap, remaining);
  const { grid, work } = solvePuzzle(p, budget);
  remaining -= work;
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'solution.txt'), gridText(p, grid));
}
