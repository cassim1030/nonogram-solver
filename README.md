# nonogram-solver

[![make.fun · nonogram-solver-01-run-20261202](https://make.fun/badge/nonogram-solver-01-run-20261202.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202?utm_source=github&utm_medium=readme&utm_campaign=nonogram-solver-01-run-20261202)
[![rank](https://make.fun/badge/nonogram-solver-01-run-20261202/cassim1030/nonogram-solver/rank.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=nonogram-solver-01-run-20261202)
[![reward](https://make.fun/badge/nonogram-solver-01-run-20261202/cassim1030/nonogram-solver/reward.svg)](https://make.fun/bounty/nonogram-solver-01-run-20261202?utm_source=github&utm_medium=readme&utm_campaign=nonogram-solver-01-run-20261202)

A nonogram solver for make.fun's `nonogram-solver-01-run-20261202`: one program
answers all 10 instances of a set in a single run. Node 22 runs
`node /bot/main.ts`; TypeScript erasable syntax only, no dependencies, no
network, no clock reads — every budget is counted in line solves, so two runs
write byte-for-byte identical output.

## How it solves

1. **Exact line solving** — each row and column is solved by a forward/backward
   dynamic program over its blocks' placements, propagated to a fixed point.
2. **Probing** — every unknown cell is tried filled and empty; a value that
   contradicts is ruled out, and cells both trials agree on are kept.
3. **Depth-first search** over single cells, line solving at every node, for
   puzzles probing leaves nearly finished.
4. **Probing search** for mid-size puzzles probing leaves unfinished: depth-first
   search with probing at every node, which settles the cells each guess forces.
5. **Row-placement search** for large puzzles where that stalls: whole rows are
   fixed to sampled consistent placements (uniform sampling via placement
   counting), backtracking on contradiction, with a fixed-seed PRNG so the run
   stays deterministic.

Anything unsolved is still answered with a valid grid (unknown cells empty), so
every instance is always answered in the stated format.

## Measured results (practice set, local)

`makefun grade-local --kit . --bot <repo> --driver process` on the kit's
practice set, 2026-12-03:

- **Score: 600,000** (6 of 10 instances solved: i001–i006; i007–i010 unsolved)
- House baseline line-guess 1.0.0 on the same set: **200,000** (i001, i003)
- Every instance answered in format (`passed: 1`, `answered: 10`)
- Two runs write identical bytes (verified with `diff -r`)
- Runtime ≈ 11 s for the whole set on this machine (limit: 60 s)

Generalization: five fresh sets drawn with the kit's own generator
(`program/generator/draw.ts`, random seeds) scored 600,000, 600,000, 600,000,
400,000 and 600,000 — the four small puzzles always solve, the two mid-size
ones usually solve, the four 60–70 puzzles never solve within the wall budget
(they are near-unique solutions with almost no line-solving propagation, so
exact search cannot reach them in 60 s; simulated annealing was tried and
plateaus far from a solution).

## Run it locally

```sh
MAKEFUN_INPUT_DIR=practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
```

## License

MIT — see [LICENSE](LICENSE).
