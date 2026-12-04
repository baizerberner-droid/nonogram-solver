# Nonogram solver — make.fun bounty entry

Entry for make.fun **"Build the best nonogram solver, 2 December 2026"**
(`nonogram-solver-01-run-20261202`, $150 USDC, 50 paid places, deadline
2026-12-04 12:00 UTC / 20:00 Beijing time).

## What it does

`main.ts` (Node 22, TypeScript, no dependencies) solves a whole set of 10
nonograms in one run, inside the 60 s wall-clock limit:

1. **Exact line solving** — forward/backward DP over clue blocks computes
   every cell forced in all consistent arrangements, iterated to a fixed
   point over all rows and columns.
2. **Probing** — at *every* search node, each unknown cell is tried both
   ways; a contradicting value is ruled out, and cells both trials agree
   on are fixed. This is what prunes the tree on these puzzles, where line
   solving alone settles almost nothing (the kit's own reference search
   works the same way).
3. **Depth-first search** — branches on whole line placements: the
   row/column with the fewest unknown cells has its consistent placements
   enumerated (cap 200); each placement fixes a whole line at once, which
   collapses the tree compared with guessing one cell at a time. If a line
   has too many placements, it falls back to a single-cell branch on its
   first unknown cell, FILLED first. The first complete grid found is a
   valid answer: the checker awards 1,000 points per puzzle to *any* grid
   satisfying every clue (puzzles need not have a unique solution).
4. **Budgeting** — the search stops ONLY on deterministic work counters
   (line solves, probe trials, DFS nodes), never on the clock, so two runs
   produce byte-identical outputs (the grader's `run_deterministic`
   check). A fixed global line-solve budget (1,000,000) is shared across
   the 10 puzzles; a wall-clock guard is checked only between puzzles as
   an emergency backstop. An unsolved puzzle is still written out as a
   well-formed partial grid (unknown cells as `.`) so the run completes.

## Input / output

- Input: `$MAKEFUN_INPUT_DIR/<id>/puzzle.txt` (default `/input`), one
  instance per id (`i001`–`i010`). Format: line 1 `"<width> <height>"`,
  then one clue line per row, then one per column; a clue line is
  space-separated block lengths, `0` for an empty line.
- Output: `$MAKEFUN_OUTPUT_DIR/<id>/solution.txt` (default `/output`),
  one line per row, `#` filled / `.` empty, newline after each line.
  Files are written mode 0644, directories 0755.

## Local test (practice set from the kit)

```sh
MAKEFUN_INPUT_DIR=<kit>/practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
```

Then score each `out/<id>/solution.txt` with the kit checker
(`program/scorer/checker/check.mjs`, `points(files, key, outputs)`).

## Verified results (2026-12-04, local Node v24.22.1, kit practice set)

- **Score: 6,000 / 10,000** with the kit's own checker
  (`program/scorer/checker/check.mjs`): i001–i006 solved (1,000 each),
  i007–i010 scored 0 (valid format, partial grids).
  - i001 22×17, i002 23×20, i003 30×24, i004 26×21, i005 44×43
    (solved in 2.6 s standalone), i006 49×40 — all solved.
  - i007 61×66, i008 60×67, i009 65×69, i010 65×68 — not solved.
    After line solving + probing only ~3 of ~4,000 cells are settled on
    these; the kit's own reference search with probing also failed to
    solve i007 within 120 s, and a WalkSAT-style local search prototype
    (min-Hamming cost, single-cell flips) stalled at cost ~1006/1100
    after 300k steps, so the 60–70 tier is genuinely hard for this
    approach in the time available. A single-cell-flip local search and
    the placement enumerator were unit-tested (enumerator: 300 random
    lines, 0 mismatches vs brute force).
- **Runtime: 29.6 s** for the whole 10-puzzle set (limit 60 s).
- **Determinism verified**: two full runs produce byte-identical outputs
  (`diff -r` clean).
- **Repo size: 27,375 bytes** (limit 1 MiB). No dependencies; only
  erasable TypeScript syntax, so Node 22 type stripping can run it.
  Output files mode 0644, directories 0755, as required.

The final scored set is drawn after the deadline from drand round
34527612, so practice results are indicative, not a guarantee. The
practice set's 6 smaller puzzles match the final set's size mix
(2× 15–25, 2× 20–30, 2× 40–50, 4× 60–70), so a similar score is
expected if the final puzzles are of comparable difficulty.

## Submission (needs the entrant)

This repository is the code only. To submit, the entrant needs:

1. A **public GitHub repository** created after the competition opened
   (2026-12-02 12:00 UTC) containing this code at one commit, plus
   `.makefun/owner.json` (`{"wallet": "<Solana wallet>"}`) unless the
   make.fun account is signed in with GitHub as the repository's owner.
2. A **Solana wallet on the make.fun account** (the payout wallet; it
   signs the entry message).
3. Run the kit CLI (`node cli/makefun.mjs grade-local --kit . --bot <repo>`
   to check locally, then `submit`) before 2026-12-04 12:00 UTC.
   No transcripts are required for this competition
   (`transcripts_required: false`).

No wallet, keypair, or account is included in this repository.
