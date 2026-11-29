// Rubik's Cube solver: a two-phase (Kociemba-style) search written from scratch.
// Phase 1 drives the cube into the subgroup where all edges and corners are
// oriented and the middle-slice edges sit in the middle slice; phase 2 solves
// inside that subgroup. All pruning / move tables are built at run time from
// the move definitions below, so the repository ships no lookup data.
// Pruning uses combined tables (twist x flip, twist x slice, flip x slice
// in phase 1; corner/edge permutation x slice permutation in phase 2).
// Deterministic: search is cut off by fixed node budgets, never by the clock,
// so two runs on the same set write byte-identical answers.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const FACES = 'URFDLB';
// The six quarter turns, as cubie permutations + orientation deltas. Cube
// convention (kit's cube.mjs header): corners URF UFL ULB UBR DFR DLF DBL DRB,
// edges UR UF UL UB DR DF DL DB FR FL BL BR; a move sends the cubie at
// position m.cp[to] to position `to`, adding m.co[to] / m.eo[to].
const BASIC = [
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // U
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2], ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // R
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0], ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] }, // F
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // D
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0], ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // L
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1], ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] }, // B
];
// Move number m = face*3 + power (0 quarter, 1 half, 2 counter-quarter).
const moveName = (m) => FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];
// Phase-2 moves: U U2 U' D D2 D' R2 L2 F2 B2.
const P2 = [0, 1, 2, 9, 10, 11, 4, 13, 7, 16];

const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];
function cnk(n, k) {
  if (k < 0 || k > n) return 0;
  let r = 1;
  for (let i = 0; i < k; i++) r = (r * (n - i)) / (i + 1);
  return r;
}

// ---- cubie cube ----
function solvedCube() {
  return { cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] };
}
function cloneCube(c) {
  return { cp: c.cp.slice(), co: c.co.slice(), ep: c.ep.slice(), eo: c.eo.slice() };
}
function quarterTurn(c, f) {
  const b = BASIC[f];
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  for (let to = 0; to < 8; to++) { cp[to] = c.cp[b.cp[to]]; co[to] = (c.co[b.cp[to]] + b.co[to]) % 3; }
  for (let to = 0; to < 12; to++) { ep[to] = c.ep[b.ep[to]]; eo[to] = (c.eo[b.ep[to]] + b.eo[to]) % 2; }
  c.cp = cp; c.co = co; c.ep = ep; c.eo = eo;
}
function applyMove(c, m) {
  const f = (m / 3) | 0, n = (m % 3) + 1;
  for (let k = 0; k < n; k++) quarterTurn(c, f);
}
function applyMoves(c, moves) { for (const m of moves) applyMove(c, m); return c; }
function isSolved(c) {
  for (let i = 0; i < 8; i++) if (c.cp[i] !== i || c.co[i] !== 0) return false;
  for (let i = 0; i < 12; i++) if (c.ep[i] !== i || c.eo[i] !== 0) return false;
  return true;
}

// Facelet parsing (Kociemba order U R F D L B, centres fixed).
const CORNER_FACELET = [[8, 9, 20], [6, 18, 38], [0, 36, 47], [2, 45, 11], [29, 26, 15], [27, 44, 24], [33, 53, 42], [35, 17, 51]];
const EDGE_FACELET = [[5, 10], [7, 19], [3, 37], [1, 46], [32, 16], [28, 25], [30, 43], [34, 52], [23, 12], [21, 41], [50, 39], [48, 14]];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];
function fromFacelets(s) {
  if (typeof s !== 'string' || !/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
  const c = solvedCube();
  const seenC = new Set(), seenE = new Set();
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CORNER_FACELET[i][ori]] !== 'U' && s[CORNER_FACELET[i][ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const col1 = s[CORNER_FACELET[i][(ori + 1) % 3]];
    const col2 = s[CORNER_FACELET[i][(ori + 2) % 3]];
    const j = CORNER_COLOR.findIndex((cc) => cc[0] === s[CORNER_FACELET[i][ori]] && cc[1] === col1 && cc[2] === col2);
    if (j < 0 || seenC.has(j)) return null;
    seenC.add(j); c.cp[i] = j; c.co[i] = ori;
  }
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_FACELET[i][0]], b = s[EDGE_FACELET[i][1]];
    let j = EDGE_COLOR.findIndex((ec) => ec[0] === a && ec[1] === b);
    let o = 0;
    if (j < 0) { j = EDGE_COLOR.findIndex((ec) => ec[0] === b && ec[1] === a); o = 1; }
    if (j < 0 || seenE.has(j)) return null;
    seenE.add(j); c.ep[i] = j; c.eo[i] = o;
  }
  return c;
}

// ---- coordinates ----
// twist: base-3 number of co[0..6] (co[7] fixed by the orientation sum).
function encTwist(co) { let t = 0; for (let i = 0; i < 7; i++) t = t * 3 + co[i]; return t; }
function decTwist(t) {
  const co = new Array(8); let s = 0;
  for (let i = 6; i >= 0; i--) { co[i] = t % 3; s += co[i]; t = (t / 3) | 0; }
  co[7] = (3 - (s % 3)) % 3; return co;
}
// flip: bits of eo[0..10] (eo[11] fixed by parity).
function encFlip(eo) { let f = 0; for (let i = 0; i < 11; i++) f = f * 2 + eo[i]; return f; }
function decFlip(f) {
  const eo = new Array(12); let s = 0;
  for (let i = 10; i >= 0; i--) { eo[i] = f % 2; s += eo[i]; f = (f / 2) | 0; }
  eo[11] = s % 2; return eo;
}
// slice: combination rank of the positions holding the 4 middle edges (8..11).
function encSlice(ep) {
  const pos = [];
  for (let p = 0; p < 12; p++) if (ep[p] >= 8) pos.push(p);
  // Solved (slice edges at positions 8..11) must be 0: invert the rank.
  return 494 - (cnk(pos[0], 1) + cnk(pos[1], 2) + cnk(pos[2], 3) + cnk(pos[3], 4));
}
function decSlice(rank) {
  rank = 494 - rank;
  const pos = [];
  for (let k = 4; k >= 1; k--) {
    let n = k - 1;
    while (cnk(n + 1, k) <= rank) n++;
    pos.push(n); rank -= cnk(n, k);
  }
  pos.sort((a, b) => a - b);
  const is = new Array(12).fill(false);
  for (const p of pos) is[p] = true;
  return is;
}
// corner permutation: factorial (Lehmer) rank of cp.
function encPerm8(p) {
  let r = 0;
  for (let i = 0; i < 7; i++) {
    let cnt = 0;
    for (let j = i + 1; j < 8; j++) if (p[j] < p[i]) cnt++;
    r += cnt * FACT[7 - i];
  }
  return r;
}
function decPerm8(rank) {
  const avail = [0, 1, 2, 3, 4, 5, 6, 7], out = new Array(8);
  for (let i = 0; i < 8; i++) { const f = FACT[7 - i], idx = (rank / f) | 0; rank %= f; out[i] = avail.splice(idx, 1)[0]; }
  return out;
}
// UD-edge permutation: factorial rank of ep[0..7].
function encPerm8e(ep) {
  let r = 0;
  for (let i = 0; i < 7; i++) {
    let cnt = 0;
    for (let j = i + 1; j < 8; j++) if (ep[j] < ep[i]) cnt++;
    r += cnt * FACT[7 - i];
  }
  return r;
}
// slice-edge permutation: factorial rank of (ep[8..11] - 8).
function encPerm4(ep) {
  const a = [ep[8] - 8, ep[9] - 8, ep[10] - 8, ep[11] - 8];
  let r = 0;
  for (let i = 0; i < 3; i++) {
    let cnt = 0;
    for (let j = i + 1; j < 4; j++) if (a[j] < a[i]) cnt++;
    r += cnt * FACT[3 - i];
  }
  return r;
}
function decPerm4(rank) {
  const avail = [0, 1, 2, 3], out = new Array(4);
  for (let i = 0; i < 4; i++) { const f = FACT[3 - i], idx = (rank / f) | 0; rank %= f; out[i] = avail.splice(idx, 1)[0]; }
  return out;
}
function coords(c) {
  return { tw: encTwist(c.co), fl: encFlip(c.eo), sl: encSlice(c.ep), cp: encPerm8(c.cp), ep: encPerm8e(c.ep), sp: encPerm4(c.ep) };
}

// ---- move tables (built once at run time) ----
function buildMoveTables() {
  // twist: 2187 x 18
  const TW = new Uint16Array(2187 * 18);
  for (let t = 0; t < 2187; t++) {
    const co = decTwist(t);
    for (let m = 0; m < 18; m++) {
      const b = BASIC[(m / 3) | 0], n = (m % 3) + 1;
      let cur = co;
      for (let k = 0; k < n; k++) {
        const nc = new Array(8);
        for (let to = 0; to < 8; to++) nc[to] = (cur[b.cp[to]] + b.co[to]) % 3;
        cur = nc;
      }
      TW[t * 18 + m] = encTwist(cur);
    }
  }
  // flip: 2048 x 18
  const FL = new Uint16Array(2048 * 18);
  for (let f = 0; f < 2048; f++) {
    const eo = decFlip(f);
    for (let m = 0; m < 18; m++) {
      const b = BASIC[(m / 3) | 0], n = (m % 3) + 1;
      let cur = eo;
      for (let k = 0; k < n; k++) {
        const ne = new Array(12);
        for (let to = 0; to < 12; to++) ne[to] = (cur[b.ep[to]] + b.eo[to]) % 2;
        cur = ne;
      }
      FL[f * 18 + m] = encFlip(cur);
    }
  }
  // slice: 495 x 18
  const SL = new Uint16Array(495 * 18);
  for (let s = 0; s < 495; s++) {
    const is = decSlice(s);
    for (let m = 0; m < 18; m++) {
      const b = BASIC[(m / 3) | 0], n = (m % 3) + 1;
      let cur = is;
      for (let k = 0; k < n; k++) {
        const ns = new Array(12);
        for (let to = 0; to < 12; to++) ns[to] = cur[b.ep[to]];
        cur = ns;
      }
      const ep = new Array(12).fill(0);
      let a = 0, b2 = 8;
      for (let p = 0; p < 12; p++) ep[p] = cur[p] ? b2++ : a++;
      SL[s * 18 + m] = encSlice(ep);
    }
  }
  // corner perm, phase-2 moves only: 40320 x 10
  const CP = new Uint16Array(40320 * 10);
  for (let c = 0; c < 40320; c++) {
    const cp = decPerm8(c);
    for (let j = 0; j < 10; j++) {
      const m = P2[j], b = BASIC[(m / 3) | 0], n = (m % 3) + 1;
      let cur = cp;
      for (let k = 0; k < n; k++) {
        const nc = new Array(8);
        for (let to = 0; to < 8; to++) nc[to] = cur[b.cp[to]];
        cur = nc;
      }
      CP[c * 10 + j] = encPerm8(cur);
    }
  }
  // UD-edge perm, phase-2 moves only: 40320 x 10
  const EP = new Uint16Array(40320 * 10);
  for (let e = 0; e < 40320; e++) {
    const ep8 = decPerm8(e);
    const ep = ep8.concat([8, 9, 10, 11]);
    for (let j = 0; j < 10; j++) {
      const m = P2[j], b = BASIC[(m / 3) | 0], n = (m % 3) + 1;
      let cur = ep;
      for (let k = 0; k < n; k++) {
        const ne = new Array(12);
        for (let to = 0; to < 12; to++) ne[to] = cur[b.ep[to]];
        cur = ne;
      }
      EP[e * 10 + j] = encPerm8e(cur);
    }
  }
  // slice-edge perm, phase-2 moves only: 24 x 10
  const SP = new Uint8Array(24 * 10);
  for (let s = 0; s < 24; s++) {
    const sp = decPerm4(s);
    const ep = [0, 1, 2, 3, 4, 5, 6, 7, sp[0] + 8, sp[1] + 8, sp[2] + 8, sp[3] + 8];
    for (let j = 0; j < 10; j++) {
      const m = P2[j], b = BASIC[(m / 3) | 0], n = (m % 3) + 1;
      let cur = ep;
      for (let k = 0; k < n; k++) {
        const ne = new Array(12);
        for (let to = 0; to < 12; to++) ne[to] = cur[b.ep[to]];
        cur = ne;
      }
      SP[s * 10 + j] = encPerm4(cur);
    }
  }
  return { TW, FL, SL, CP, EP, SP };
}

function bfsDepth(n, table, nMoves) {
  const d = new Int8Array(n).fill(-1);
  d[0] = 0;
  const q = [0];
  for (let head = 0; head < q.length; head++) {
    const s = q[head], nd = d[s] + 1;
    for (let m = 0; m < nMoves; m++) {
      const t = table[s * nMoves + m];
      if (d[t] < 0) { d[t] = nd; q.push(t); }
    }
  }
  return d;
}

// BFS over a pair of coordinates: state index a*nB + b, transitions taken
// from the two single-coordinate move tables. Reuses one big queue.
const PAIR_Q = new Int32Array(2187 * 2048);
function bfsPair(nA, nB, tabA, tabB, nMoves) {
  const n = nA * nB;
  const d = new Int8Array(n).fill(-1);
  d[0] = 0;
  let head = 0, tail = 0;
  PAIR_Q[tail++] = 0;
  while (head < tail) {
    const s = PAIR_Q[head++];
    const a = (s / nB) | 0, b = s % nB;
    const nd = d[s] + 1;
    const baseA = a * nMoves, baseB = b * nMoves;
    for (let m = 0; m < nMoves; m++) {
      const t = tabA[baseA + m] * nB + tabB[baseB + m];
      if (d[t] < 0) { d[t] = nd; PAIR_Q[tail++] = t; }
    }
  }
  return d;
}

let TW, FL, SL, CP, EP, SP, TWD, FLD, SLD, CPD, EPD, SPD;
let TF, TS, FS, CPSP, EPSP; // combined pruning tables (much stronger)
function buildTables() {
  const t = buildMoveTables();
  TW = t.TW; FL = t.FL; SL = t.SL; CP = t.CP; EP = t.EP; SP = t.SP;
  TWD = bfsDepth(2187, TW, 18);
  FLD = bfsDepth(2048, FL, 18);
  SLD = bfsDepth(495, SL, 18);
  CPD = bfsDepth(40320, CP, 10);
  EPD = bfsDepth(40320, EP, 10);
  SPD = bfsDepth(24, SP, 10);
  TF = bfsPair(2187, 2048, TW, FL, 18);
  TS = bfsPair(2187, 495, TW, SL, 18);
  FS = bfsPair(2048, 495, FL, SL, 18);
  CPSP = bfsPair(40320, 24, CP, SP, 10);
  EPSP = bfsPair(40320, 24, EP, SP, 10);
}

// ---- search: one node counter shared by both phases (deterministic) ----
// A plain iterative-deepening phase-1 search wastes its budget proving that
// no short phase-1 path exists, so instead this is one depth-limited DFS:
// dive to the G1 subgroup, and whenever it is reached, try phase 2 on the
// spot with whatever of the total depth budget T is left. The first search
// uses a generous T (22); then T is lowered one step at a time while a
// shorter solution keeps turning up.
let nodes = 0, nodeCap = 0, aborted = false;
let found2 = null, solTotal = null;

function dfs2(cp, ep, sp, left, prevFace, path) {
  if (aborted || found2) return;
  nodes++;
  if (nodes > nodeCap) { aborted = true; return; }
  const h = Math.max(CPD[cp], EPD[ep], SPD[sp], CPSP[cp * 24 + sp], EPSP[ep * 24 + sp]);
  if (h > left) return;
  if (left === 0) { if (h === 0) found2 = path.slice(); return; }
  for (let j = 0; j < 10; j++) {
    const m = P2[j], f = (m / 3) | 0;
    if (f === prevFace) continue;
    if (prevFace >= 0 && f === (prevFace + 3) % 6 && f < prevFace) continue;
    path.push(m);
    dfs2(CP[cp * 10 + j], EP[ep * 10 + j], SP[sp * 10 + j], left - 1, f, path);
    path.pop();
    if (aborted || found2) return;
  }
}
// Shortest phase-2 solution up to maxDepth, or null (aborted counts as null).
function findPhase2(cp, ep, sp, maxDepth) {
  const lb = Math.max(CPD[cp], EPD[ep], SPD[sp]);
  if (lb > maxDepth) return null;
  for (let d = lb; d <= maxDepth; d++) {
    found2 = null;
    dfs2(cp, ep, sp, d, -1, []);
    if (found2) return found2;
    if (aborted) return null;
  }
  return null;
}

// Phase-1 DFS with a depth limit; whenever G1 is reached, try phase 2 with
// the remaining total budget. Phase 1 never needs more than 12 moves.
function dfs1T(tw, fl, sl, left, prevFace, path, cube0, T) {
  if (aborted || solTotal) return;
  nodes++;
  if (nodes > nodeCap) { aborted = true; return; }
  const h = Math.max(TF[tw * 2048 + fl], TS[tw * 495 + sl], FS[fl * 495 + sl]);
  if (h > left) return;
  if (tw === 0 && fl === 0 && sl === 0) {
    const c2 = applyMoves(cloneCube(cube0), path);
    if (isSolved(c2)) { solTotal = path.slice(); return; }
    const k2 = coords(c2);
    const s2 = findPhase2(k2.cp, k2.ep, k2.sp, T - path.length);
    if (s2) { solTotal = path.concat(s2); return; }
    if (aborted) return;
    // Otherwise keep extending this phase-1 path: it may re-enter G1 with
    // a shorter phase-2 tail.
  }
  if (left === 0) return;
  for (let m = 0; m < 18; m++) {
    const f = (m / 3) | 0;
    if (f === prevFace) continue;
    if (prevFace >= 0 && f === (prevFace + 3) % 6 && f < prevFace) continue;
    path.push(m);
    dfs1T(TW[tw * 18 + m], FL[fl * 18 + m], SL[sl * 18 + m], left - 1, f, path, cube0, T);
    path.pop();
    if (aborted || solTotal) return;
  }
}

// Try to solve within total depth T under the shared node budget.
function solveTotal(cube, T, cap) {
  const k = coords(cube);
  nodes = 0; nodeCap = cap; aborted = false; solTotal = null;
  dfs1T(k.tw, k.fl, k.sl, Math.min(T, 12), -1, [], cube, T);
  return solTotal;
}

// Solve one cube: first find any solution within 22 moves (generous total,
// so the first G1 state usually works), then keep trying one move shorter
// until an attempt fails (proven impossible at that length, or budget out).
// Budgets are node counts, so the result is deterministic.
function solveOne(cube, cap) {
  let best = solveTotal(cube, 22, cap);
  if (!best) return null;
  while (best.length > 17) {
    const better = solveTotal(cube, best.length - 1, cap);
    if (!better) break;
    best = better;
  }
  return best;
}

function solveWithEscalation(cube) {
  let sol = solveOne(cube, 12000000);
  if (sol) return sol;
  sol = solveOne(cube, 48000000);
  if (sol) return sol;
  return solveOne(cube, 96000000);
}

// ---- driver ----
const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

buildTables();
for (const id of readdirSync(I).sort()) {
  const text = readFileSync(join(I, id, 'cube.txt'), 'utf8').trim();
  const cube = fromFacelets(text);
  let moves = [];
  if (cube) {
    const sol = solveWithEscalation(cube);
    if (sol) moves = sol;
  }
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'solution.txt'), moves.map(moveName).join(' ') + '\n');
}
