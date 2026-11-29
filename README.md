[![make.fun](https://make.fun/badge/rubiks-cube-solver-01-run-20261129.svg)](https://make.fun/c/rubiks-cube-solver-01-run-20261129)
[![rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261129/keep0626/rubiks-cube-solver-01-run-20261129/rank.svg)](https://make.fun/c/rubiks-cube-solver-01-run-20261129)
[![reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261129/keep0626/rubiks-cube-solver-01-run-20261129/reward.svg)](https://make.fun/c/rubiks-cube-solver-01-run-20261129)

# Rubik's Cube solver

A from-scratch two-phase (Kociemba-style) solver in a single `main.ts`
(Node 22, no dependencies). It reads 10 scrambled cubes from `/input/<id>/cube.txt`
(54-letter facelet strings) and writes a move string to
`/output/<id>/solution.txt` for each, in one run.

How it works: the cube is tracked in cubie coordinates (corner/edge
permutation and orientation). Phase 1 searches (iterative-deepening A*)
until all corners and edges are oriented and the middle-slice edges sit in
the middle slice; phase 2 finishes the cube inside that subgroup with
quarter turns of U/D and half turns of the other faces. Move tables and
pruning tables (twist 2187, flip 2048, slice 495, corner/edge permutation
40320 each) are generated at run time from the move definitions, so the
repository ships no lookup data and stays far under the 1 MiB cap. Pruning
uses combined tables (twist x flip, twist x slice, flip x slice in phase 1;
corner/edge permutation x slice permutation in phase 2), all generated the
same way.

The search is cut off by fixed node budgets, never by the wall clock, so
two runs on the same set produce byte-identical output.

## Run

```sh
node main.ts
```

Reads `/input`, writes `/output` (or `MAKEFUN_INPUT_DIR` /
`MAKEFUN_OUTPUT_DIR` when set, as in the kit's local grading).
