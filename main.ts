// Nonogram solver for make.fun "Build the best nonogram solver, 2 December 2026".
//
// Strategy (written from scratch for this entry):
//   1. Exact line solving: for every row/column, a forward/backward DP over
//      the clue blocks computes, for each cell, whether it can be empty and
//      whether it can be filled in *some* arrangement consistent with the
//      known cells. Cells forced one way in every arrangement are fixed;
//      lines are re-solved to a fixed point. This is the standard exact
//      line deduction. Scratch buffers are reused across calls, and only
//      lines dirtied by the last assignment are re-solved, so a search node
//      costs a handful of line solves instead of a whole grid.
//   2. Probing: at every search node, unknown cells are tried both ways;
//      a value that contradicts is ruled out, and cells both trials agree
//      on are fixed. This is what prunes the tree on these puzzles, where
//      line solving alone settles almost nothing (the kit's own reference
//      search works the same way). Capped per call, because on the large
//      random puzzles probing alone settles almost nothing.
//   3. Depth-first search, branching on whole line placements: the
//      row/column with the fewest unknown cells has its consistent
//      placements enumerated (capped); each placement fixes a whole line at
//      once, which collapses the search tree compared with guessing one
//      cell at a time. If a line has too many placements, fall back to a
//      single-cell branch on its first unknown cell. The first complete
//      grid found satisfies every clue, which is all the checker asks for
//      (any satisfying grid scores 1,000; puzzles need not have a unique
//      solution).
//   4. Budgeting: the search stops ONLY on deterministic work counters
//      (line solves, probe trials, DFS nodes) — never on the clock — so
//      two runs of the program produce byte-identical outputs, which the
//      grader requires (run_deterministic). A fixed global line-solve
//      budget is shared across the 10 puzzles, so the whole set finishes
//      in ~30 s locally, well inside the 60 s limit. A wall-clock guard
//      exists only as an emergency backstop before a puzzle starts; it
//      does not interrupt a search in progress.
//
// Input:  /input/<id>/puzzle.txt  (or $MAKEFUN_INPUT_DIR)
//   line 1: "<width> <height>", then one clue line per row (top to bottom),
//   then one per column (left to right); a clue line is space-separated
//   block lengths, "0" for an empty line.
// Output: /output/<id>/solution.txt (or $MAKEFUN_OUTPUT_DIR)
//   one line per row, '#' = filled, '.' = empty, newline after each line.
// Run locally on the practice set:
//   MAKEFUN_INPUT_DIR=practice/input MAKEFUN_OUTPUT_DIR=out node main.ts

import { chmodSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const UNKNOWN = 0;
const FILLED = 1;
const EMPTY = 2;

// ---------------------------------------------------------------- tuning
// Global line-solve budget shared across all 10 puzzles (~30 s locally at
// ~30k line solves/s; the 60 s limit leaves ample headroom even on a
// slower grader). No single puzzle may take more than the per-puzzle cap.
const TOTAL_LINE_SOLVES = 1_000_000;
const MAX_LINE_SOLVES_PER_PUZZLE = 200_000;
const MIN_LINE_SOLVES_PER_PUZZLE = 20_000;
// Trials per single probing pass. Probing runs at *every* search node (the
// kit's own reference search works the same way): it is what prunes the
// tree on these puzzles, where line solving alone settles almost nothing.
// The shared line-solve budget above is the real limiter.
const PROBE_TRIALS_PER_CALL = 20_000;
const DFS_NODES_PER_PUZZLE = 500_000;
const MAX_PLACEMENTS = 200; // branch over line placements only up to this many
// Emergency wall-clock backstop (ms from process start). Checked only
// between puzzles, never inside a search, so it cannot make two runs differ.
const GLOBAL_WALL_MS = 52_000;
const START_MS = Date.now();

interface Puzzle {
  width: number;
  height: number;
  rows: number[][];
  cols: number[][];
}

type Status = 'solved' | 'stuck' | 'contradiction';

class Solver {
  p: Puzzle;
  lineSolvesLeft: number;
  nodesLeft: number;
  exhausted: boolean;
  // Scratch buffers, sized for the longest line (max(width, height)).
  private emptyBefore: Int32Array;
  private filledBefore: Int32Array;
  private fwd: Uint8Array;
  private bwd: Uint8Array;
  private canEmpty: Uint8Array;
  private fillMark: Int32Array;

  constructor(p: Puzzle, lineSolves: number, nodes: number) {
    this.p = p;
    this.lineSolvesLeft = lineSolves;
    this.nodesLeft = nodes;
    this.exhausted = false;
    const L = Math.max(p.width, p.height);
    const kMax = Math.max(...p.rows.map((c) => c.length), ...p.cols.map((c) => c.length), 1);
    this.emptyBefore = new Int32Array(L + 1);
    this.filledBefore = new Int32Array(L + 1);
    this.fwd = new Uint8Array((kMax + 1) * (L + 1));
    this.bwd = new Uint8Array((kMax + 1) * (L + 2));
    this.canEmpty = new Uint8Array(L);
    this.fillMark = new Int32Array(L + 1);
  }

  // -------------------------------------------- exact line solve (DP)
  // Solve one line exactly: `line` against `clue`. Writes the cells every
  // consistent arrangement agrees on into `out`, returns false on
  // contradiction.
  solveLine(line: Int8Array, clue: number[], out: Int8Array): boolean {
    const L = line.length;
    const k = clue.length;
    const emptyBefore = this.emptyBefore;
    const filledBefore = this.filledBefore;
    for (let i = 0; i < L; i++) {
      emptyBefore[i + 1] = emptyBefore[i] + (line[i] === EMPTY ? 1 : 0);
      filledBefore[i + 1] = filledBefore[i] + (line[i] === FILLED ? 1 : 0);
    }
    const noEmpty = (a: number, b: number): boolean => emptyBefore[b]! - emptyBefore[a]! === 0;
    const noFilled = (a: number, b: number): boolean => filledBefore[b]! - filledBefore[a]! === 0;

    const W1 = L + 1;
    const fwd = this.fwd;
    // Scratch buffers are reused across calls: clear the regions this call
    // uses first (cells this call never writes, e.g. fwd[j*W1+0] for j>=1,
    // must read as 0, not as a stale value from a longer line).
    fwd.fill(0, 0, (k + 1) * W1);
    for (let i = 0; i <= L; i++) fwd[i] = noFilled(0, i) ? 1 : 0;
    for (let j = 1; j <= k; j++) {
      const len = clue[j - 1]!;
      for (let i = 1; i <= L; i++) {
        let ok = fwd[j * W1 + i - 1] === 1 && line[i - 1] !== FILLED;
        const s = i - len;
        if (!ok && s >= 0 && noEmpty(s, i)) {
          if (j === 1) ok = fwd[s] === 1;
          else ok = s >= 1 && line[s - 1] !== FILLED && fwd[(j - 1) * W1 + s - 1] === 1;
        }
        fwd[j * W1 + i] = ok ? 1 : 0;
      }
    }
    if (fwd[k * W1 + L] !== 1) return false;

    const W2 = L + 2;
    const bwd = this.bwd;
    bwd.fill(0, 0, (k + 1) * W2);
    for (let i = 0; i <= L; i++) bwd[k * W2 + i] = noFilled(i, L) ? 1 : 0;
    for (let j = k - 1; j >= 0; j--) {
      const len = clue[j]!;
      for (let i = L - 1; i >= 0; i--) {
        let ok = line[i] !== FILLED && bwd[j * W2 + i + 1] === 1;
        const e = i + len;
        if (!ok && e <= L && noEmpty(i, e)) {
          if (j === k - 1) ok = bwd[k * W2 + e] === 1;
          else ok = e < L && line[e] !== FILLED && bwd[(j + 1) * W2 + e + 1] === 1;
        }
        bwd[j * W2 + i] = ok ? 1 : 0;
      }
    }

    const canEmpty = this.canEmpty;
    const fillMark = this.fillMark;
    for (let c = 0; c < L; c++) canEmpty[c] = 0;
    for (let c = 0; c <= L; c++) fillMark[c] = 0;
    for (let c = 0; c < L; c++) {
      if (line[c] === FILLED) continue;
      for (let j = 0; j <= k; j++) {
        if (fwd[j * W1 + c] === 1 && bwd[j * W2 + c + 1] === 1) {
          canEmpty[c] = 1;
          break;
        }
      }
    }
    for (let j = 0; j < k; j++) {
      const len = clue[j]!;
      for (let s = 0; s + len <= L; s++) {
        if (!noEmpty(s, s + len)) continue;
        const left =
          j === 0 ? fwd[s] === 1 : s >= 1 && line[s - 1] !== FILLED && fwd[j * W1 + s - 1] === 1;
        if (!left) continue;
        const e = s + len;
        const right =
          j === k - 1
            ? bwd[k * W2 + e] === 1
            : e < L && line[e] !== FILLED && bwd[(j + 1) * W2 + e + 1] === 1;
        if (!right) continue;
        fillMark[s]!++;
        fillMark[e]!--;
      }
    }
    let run = 0;
    for (let c = 0; c < L; c++) {
      run += fillMark[c]!;
      const f = run > 0;
      const e = canEmpty[c] === 1;
      if (!f && !e) return false;
      out[c] = f && e ? UNKNOWN : f ? FILLED : EMPTY;
    }
    return true;
  }

  // Line solving to a fixed point on `grid` (changed in place). Only the
  // lines flagged in dirtyRows/dirtyCols are (re-)solved; newly changed
  // cells dirty their crossing lines. Pass null to solve every line.
  lineSolve(
    grid: Int8Array,
    dirtyRows: Uint8Array | null,
    dirtyCols: Uint8Array | null,
  ): Status {
    const p = this.p;
    const W = p.width;
    const H = p.height;
    const rowDirty = dirtyRows ?? new Uint8Array(H).fill(1);
    const colDirty = dirtyCols ?? new Uint8Array(W).fill(1);
    const rowBuf = new Int8Array(W);
    const rowOut = new Int8Array(W);
    const colBuf = new Int8Array(H);
    const colOut = new Int8Array(H);
    for (let more = true; more; ) {
      more = false;
      for (let y = 0; y < H; y++) {
        if (!rowDirty[y]) continue;
        rowDirty[y] = 0;
        let unknown = 0;
        for (let x = 0; x < W; x++) {
          rowBuf[x] = grid[y * W + x]!;
          if (rowBuf[x] === UNKNOWN) unknown++;
        }
        if (unknown === 0) continue;
        if (--this.lineSolvesLeft < 0) {
          this.exhausted = true;
          return 'stuck';
        }
        if (!this.solveLine(rowBuf, p.rows[y]!, rowOut)) return 'contradiction';
        for (let x = 0; x < W; x++) {
          if (rowOut[x] !== rowBuf[x]) {
            grid[y * W + x] = rowOut[x]!;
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
          colBuf[y] = grid[y * W + x]!;
          if (colBuf[y] === UNKNOWN) unknown++;
        }
        if (unknown === 0) continue;
        if (--this.lineSolvesLeft < 0) {
          this.exhausted = true;
          return 'stuck';
        }
        if (!this.solveLine(colBuf, p.cols[x]!, colOut)) return 'contradiction';
        for (let y = 0; y < H; y++) {
          if (colOut[y] !== colBuf[y]) {
            grid[y * W + x] = colOut[y]!;
            rowDirty[y] = 1;
            more = true;
          }
        }
      }
    }
    for (let i = 0; i < grid.length; i++) {
      if (grid[i] === UNKNOWN) return 'stuck';
    }
    return verify(p, grid) ? 'solved' : 'contradiction';
  }

  // One trial: set cell, line-solve the affected row/column only.
  private trial(
    grid: Int8Array,
    cell: number,
    value: number,
  ): { grid: Int8Array; status: Status } {
    const g = grid.slice();
    g[cell] = value;
    const W = this.p.width;
    const H = this.p.height;
    const dr = new Uint8Array(H);
    const dc = new Uint8Array(W);
    dr[Math.floor(cell / W)] = 1;
    dc[cell % W] = 1;
    return { grid: g, status: this.lineSolve(g, dr, dc) };
  }

  // Probing on `grid` (changed in place): line solving, then each unknown
  // cell tried both ways; a contradicting value is ruled out, and cells
  // both trials agree on are fixed. Stops when a full pass moves nothing
  // or the trial cap is reached (a soft cap: it never aborts the search).
  probe(grid: Int8Array): Status {
    let status = this.lineSolve(grid, null, null);
    if (status !== 'stuck' || this.exhausted) return status;
    let trialsLeft = PROBE_TRIALS_PER_CALL;
    for (let moved = true; moved; ) {
      moved = false;
      for (let cell = 0; cell < grid.length; cell++) {
        if (grid[cell] !== UNKNOWN) continue;
        if (--trialsLeft < 0) return 'stuck';
        const a = this.trial(grid, cell, FILLED);
        if (this.exhausted) return 'stuck';
        if (a.status === 'solved') {
          grid.set(a.grid);
          return 'solved';
        }
        const b = this.trial(grid, cell, EMPTY);
        if (this.exhausted) return 'stuck';
        if (a.status === 'contradiction' && b.status === 'contradiction') {
          return 'contradiction';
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
            const r = this.lineSolve(grid, null, null);
            if (r !== 'stuck') return r;
          }
        }
        if (changed) moved = true;
      }
    }
    return 'stuck';
  }

  // -------------------------------------------- line placement enumeration
  // Enumerate the consistent placements of one line (cells + clue) into
  // `out` (each an Int8Array of the line's cells), stopping after `cap`
  // placements. Returns the number found (cap+1 means "more than cap").
  enumeratePlacements(line: Int8Array, clue: number[], cap: number, out: Int8Array[]): number {
    const L = line.length;
    const k = clue.length;
    const cur = new Int8Array(L).fill(EMPTY);
    let count = 0;
    const place = (j: number, pos: number): void => {
      if (count > cap) return;
      if (j === k) {
        for (let i = pos; i < L; i++) if (line[i] === FILLED) return;
        out.push(cur.slice());
        count++;
        return;
      }
      const len = clue[j]!;
      for (let s = pos; s + len <= L; s++) {
        if (count > cap) return;
        // Cells before the block must hold no FILLED.
        let ok = true;
        for (let i = pos; i < s; i++) if (line[i] === FILLED) { ok = false; break; }
        if (!ok) break; // a FILLED cell further right cannot be skipped either
        // The block itself must hold no EMPTY.
        for (let i = s; i < s + len; i++) if (line[i] === EMPTY) { ok = false; break; }
        if (!ok) continue;
        // Separator after the block must not be FILLED (unless at the end).
        if (s + len < L && line[s + len] === FILLED) continue;
        for (let i = s; i < s + len; i++) cur[i] = FILLED;
        place(j + 1, s + len + 1);
        for (let i = s; i < s + len; i++) cur[i] = EMPTY;
        // If a FILLED cell sits at s, no later start can cover it: the next
        // block would have to start after it, leaving it uncovered.
        if (line[s] === FILLED) break;
      }
    };
    place(0, 0);
    return count;
  }

  // The row/column with the fewest unknown cells, and its placement count.
  private pickBranchLine(grid: Int8Array): {
    isRow: boolean;
    index: number;
    placements: Int8Array[];
    placementCount: number;
    firstUnknown: number;
  } {
    const p = this.p;
    const W = p.width;
    const H = p.height;
    let bestUnknown = Infinity;
    let best: { isRow: boolean; index: number } = { isRow: true, index: 0 };
    const lineBuf = new Int8Array(Math.max(W, H));
    const countUnknown = (isRow: boolean, idx: number): { n: number; first: number } => {
      let n = 0;
      let first = -1;
      const len = isRow ? W : H;
      for (let i = 0; i < len; i++) {
        const c = isRow ? grid[idx * W + i]! : grid[i * W + idx]!;
        if (c === UNKNOWN) {
          n++;
          if (first < 0) first = i;
        }
      }
      return { n, first };
    };
    for (let y = 0; y < H; y++) {
      const { n } = countUnknown(true, y);
      if (n > 0 && n < bestUnknown) {
        bestUnknown = n;
        best = { isRow: true, index: y };
      }
    }
    for (let x = 0; x < W; x++) {
      const { n } = countUnknown(false, x);
      if (n > 0 && n < bestUnknown) {
        bestUnknown = n;
        best = { isRow: false, index: x };
      }
    }
    const { first } = countUnknown(best.isRow, best.index);
    const len = best.isRow ? W : H;
    for (let i = 0; i < len; i++) {
      lineBuf[i] = best.isRow ? grid[best.index * W + i]! : grid[i * W + best.index]!;
    }
    const clue = best.isRow ? p.rows[best.index]! : p.cols[best.index]!;
    const placements: Int8Array[] = [];
    const line = lineBuf.slice(0, len);
    const placementCount = this.enumeratePlacements(line, clue, MAX_PLACEMENTS, placements);
    return { ...best, placements, placementCount, firstUnknown: first };
  }

  // ------------------------------------------------------------ search
  solve(): Int8Array | null {
    const p = this.p;
    const root = new Int8Array(p.width * p.height);
    const visit = (
      grid: Int8Array,
      dirtyRows: Uint8Array | null,
      dirtyCols: Uint8Array | null,
      depth: number,
    ): Int8Array | null => {
      if (this.exhausted) return null;
      if (--this.nodesLeft < 0) {
        this.exhausted = true;
        return null;
      }
      // Probe at every node, not just the root: on these puzzles line
      // solving alone settles almost nothing, and probing is what prunes
      // the search tree (mirrors the kit's own reference search).
      const status = this.probe(grid);
      if (this.exhausted || status === 'contradiction') return null;
      if (status === 'solved') return grid;

      const branch = this.pickBranchLine(grid);
      const W = p.width;
      if (branch.placementCount <= MAX_PLACEMENTS && branch.placements.length > 0) {
        // Branch over whole-line placements.
        for (const placement of branch.placements) {
          const g = grid.slice();
          const dr = new Uint8Array(p.height);
          const dc = new Uint8Array(p.width);
          let changed = false;
          for (let i = 0; i < placement.length; i++) {
            const cell = branch.isRow
              ? branch.index * W + i
              : i * W + branch.index;
            if (g[cell] !== placement[i]) {
              g[cell] = placement[i]!;
              changed = true;
              dr[Math.floor(cell / W)] = 1;
              dc[cell % W] = 1;
            }
          }
          if (!changed) continue;
          const found = visit(g, dr, dc, depth + 1);
          if (found) return found;
          if (this.exhausted) return null;
        }
        return null;
      }
      // Fallback: single-cell branch on the first unknown of that line.
      const cell = branch.isRow
        ? branch.index * W + branch.firstUnknown
        : branch.firstUnknown * W + branch.index;
      for (const v of [FILLED, EMPTY]) {
        const g = grid.slice();
        g[cell] = v;
        const dr = new Uint8Array(p.height);
        const dc = new Uint8Array(p.width);
        dr[Math.floor(cell / W)] = 1;
        dc[cell % W] = 1;
        const found = visit(g, dr, dc, depth + 1);
        if (found) return found;
        if (this.exhausted) return null;
      }
      return null;
    };
    return visit(root, null, null, 0);
  }
}

function parsePuzzle(text: string): Puzzle {
  const lines = text.trim().split('\n');
  const [width, height] = lines[0]!.trim().split(/\s+/).map(Number);
  const clue = (l: string): number[] =>
    l.trim() === '0' ? [] : l.trim().split(/\s+/).map(Number);
  const rows: number[][] = [];
  const cols: number[][] = [];
  for (let y = 0; y < height; y++) rows.push(clue(lines[1 + y]!));
  for (let x = 0; x < width; x++) cols.push(clue(lines[1 + height + x]!));
  return { width, height, rows, cols };
}

function verify(p: Puzzle, grid: Int8Array): boolean {
  const W = p.width;
  const H = p.height;
  const lineClue = (cells: Int8Array): number[] => {
    const out: number[] = [];
    let run = 0;
    for (const c of cells) {
      if (c === FILLED) run++;
      else if (run > 0) {
        out.push(run);
        run = 0;
      }
    }
    if (run > 0) out.push(run);
    return out;
  };
  const same = (a: number[], b: number[]): boolean =>
    a.length === b.length && a.every((v, i) => v === b[i]);
  for (let y = 0; y < H; y++) {
    if (!same(lineClue(grid.subarray(y * W, (y + 1) * W)), p.rows[y]!)) return false;
  }
  const col = new Int8Array(H);
  for (let x = 0; x < W; x++) {
    for (let y = 0; y < H; y++) col[y] = grid[y * W + x]!;
    if (!same(lineClue(col), p.cols[x]!)) return false;
  }
  return true;
}

// ------------------------------------------------------------ main
function solvePuzzle(p: Puzzle, lineSolves: number): Int8Array {
  // Keep the line-solved partial grid first: if the search later runs out
  // of its work share, the answer is at least that, never all-empty.
  const partial = new Int8Array(p.width * p.height);
  new Solver(p, TOTAL_LINE_SOLVES, 0).lineSolve(partial, null, null);
  const solver = new Solver(p, lineSolves, DFS_NODES_PER_PUZZLE);
  const solved = solver.solve();
  return { grid: solved ?? partial, used: lineSolves - solver.lineSolvesLeft };
}

function gridText(p: Puzzle, grid: Int8Array): string {
  const lines: string[] = [];
  for (let y = 0; y < p.height; y++) {
    let s = '';
    for (let x = 0; x < p.width; x++) s += grid[y * p.width + x] === FILLED ? '#' : '.';
    lines.push(s);
  }
  return lines.join('\n') + '\n';
}

const INPUT = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const OUTPUT = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

const ids = readdirSync(INPUT).sort();
let workLeft = TOTAL_LINE_SOLVES;
for (let i = 0; i < ids.length; i++) {
  const id = ids[i]!;
  const text = readFileSync(join(INPUT, id, 'puzzle.txt'), 'utf8');
  const puzzle = parsePuzzle(text);
  // Share the remaining deterministic work budget across the puzzles
  // still to go (same sharing rule as a time budget, but in work units,
  // so two runs behave identically).
  const left = ids.length - i;
  let share = Math.min(
    MAX_LINE_SOLVES_PER_PUZZLE,
    Math.max(MIN_LINE_SOLVES_PER_PUZZLE, Math.floor((workLeft / left) * 2)),
    Math.max(0, workLeft),
  );
  let grid: Int8Array;
  if (Date.now() - START_MS > GLOBAL_WALL_MS) {
    // Emergency backstop only: out of wall clock before this puzzle
    // started — write the line-solved partial grid and move on.
    const partial = new Int8Array(puzzle.width * puzzle.height);
    new Solver(puzzle, TOTAL_LINE_SOLVES, 0).lineSolve(partial, null, null);
    grid = partial;
    share = 0;
  } else {
    const r = solvePuzzle(puzzle, share);
    grid = r.grid;
    workLeft -= r.used;
  }
  const dir = join(OUTPUT, id);
  mkdirSync(dir, { recursive: true });
  chmodSync(dir, 0o755);
  const file = join(dir, 'solution.txt');
  writeFileSync(file, gridText(puzzle, grid));
  chmodSync(file, 0o644);
}
