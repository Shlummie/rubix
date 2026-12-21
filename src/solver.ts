import { Cube, type Axis, type Move, type Turns } from "./cube.ts";
import {
  placeOf, readCubies, solveCorners, solveFrame, stickerIndex, stickerMap, type Position,
} from "./cubies.ts";
import { pack } from "./moves.ts";

/**
 * Solves any cube from its stickers alone.
 *
 * 1. Corners and middle edges, as a 2×2×2 or 3×3×3.
 * 2. The other edge pieces ("wings"), three at a time.
 * 3. Centres, a row at a time, with sequences that disturb nothing already solved.
 */
export function solve(stickers: Uint8Array, n: number): Int32Array {
  const cube = new Cube(n);
  cube.load(stickers);
  const out = new Recorder(cube);
  if (!cube.isSolved()) {
    solveOutside(out);
    if (n > 3) {
      solveWings(out);
      solveCentres(out);
    }
    if (!cube.isSolved()) throw new Error("The solver finished on an unsolved cube");
  }
  return out.result();
}

/** Turns the cube while writing down the moves, joining turns that cancel or combine. */
class Recorder {
  private moves = new Int32Array(1024);
  private count = 0;

  constructor(readonly cube: Cube) {}

  turn(move: Move): void {
    this.cube.turn(move);
    this.record(move.axis, move.lo, move.hi, move.turns);
  }

  /** Writes a move down without turning, for callers that place stickers themselves. */
  record(axis: Axis, lo: number, hi: number, turns: Turns): void {
    const move = pack({ axis, lo, hi, turns });
    // Turns about one axis commute, so look past a few of them for the same layers.
    for (let i = this.count - 1; i >= 0 && i >= this.count - 4; i--) {
      const other = this.moves[i];
      if ((other & 3) !== axis) break;
      if (((other ^ move) & ~12) !== 0) continue;
      const total = (((other >> 2) & 3) + turns) & 3;
      if (total) this.moves[i] = (other & ~12) | (total << 2);
      else this.moves.copyWithin(i, i + 1, this.count--);
      return;
    }
    if (this.count === this.moves.length) {
      const grown = new Int32Array(this.count * 2);
      grown.set(this.moves);
      this.moves = grown;
    }
    this.moves[this.count++] = move;
  }

  result(): Int32Array {
    return this.moves.slice(0, this.count);
  }
}

/* Corners and middle edges */

function solveOutside(out: Recorder): void {
  const { cube } = out;
  const { n } = cube;
  const odd = n % 2 === 1;
  const scale = [0, (n - 1) >> 1, n - 1];
  const colorAt = (face: number, at: Position) => {
    const [x, y, z] = at.map((c) => scale[c]);
    const axis = face >> 1;
    const p = [x, y, z];
    return cube.cells[cube.index(face, p[(axis + 1) % 3], p[(axis + 2) % 3])];
  };

  // Odd cubes have fixed centres to say which colour goes where. Even cubes have
  // none, so build around the corner at the back, bottom and left.
  const home = new Array<number>(6);
  if (odd) {
    for (let face = 0; face < 6; face++) home[colorAt(face, [1, 1, 1])] = face;
  } else {
    for (const face of [1, 3, 5]) {
      const color = colorAt(face, [0, 0, 0]);
      home[color] = face;
      home[color ^ 1] = face ^ 1;
    }
  }
  const cubies = readCubies((face, at) => home[colorAt(face, at)], odd);
  const moves = odd ? solveFrame(n, cubies, n === 3 ? 400 : 60) : solveCorners(n, cubies);
  for (const move of moves) out.turn(move);
}

/* Wings */

/**
 * The 24 wings in one pair of layers behave the same on every cube, so work them out
 * once on a 4×4×4. Each wing slot is known by one of its two stickers, picked so that
 * turns only ever carry picked stickers onto picked stickers.
 */
interface WingModel {
  /** Faces and positions of each slot's picked sticker and its partner. */
  slots: { face: number; otherFace: number; at: Position }[];
  slotOfFaces: Int8Array;
  /** Shortest known sequence taking a → b → c → a, by `a * 576 + b * 24 + c`. */
  cycles: (Move[] | undefined)[];
}

let wingModel: WingModel | null = null;

function wings(): WingModel {
  if (wingModel) return wingModel;
  const moves: Move[] = [];
  for (const axis of [0, 1, 2] as const) {
    for (let layer = 0; layer < 4; layer++) {
      for (const turns of [1, 2, 3] as const) moves.push({ axis, lo: layer, hi: layer, turns });
    }
  }
  const maps = moves.map((move) => stickerMap(4, move));
  const inverse = (m: number) => m - (m % 3) + 2 - (m % 3);

  const picked = [stickerIndex(4, 2, [1, 3, 3])];
  for (let i = 0; i < picked.length; i++) {
    for (const map of maps) if (!picked.includes(map[picked[i]])) picked.push(map[picked[i]]);
  }
  const slotOfFaces = new Int8Array(36).fill(-1);
  const slots = picked.map((index, slot) => {
    const { face, at } = placeOf(4, index);
    // The partner lies on the other face this edge touches.
    const axis = [0, 1, 2].find((a) => a !== face >> 1 && (at[a] === 0 || at[a] === 3))!;
    const otherFace = axis * 2 + (at[axis] === 0 ? 1 : 0);
    slotOfFaces[face * 6 + otherFace] = slot;
    return { face, otherFace, at };
  });

  const slotMaps = maps.map((map) => picked.map((index) => picked.indexOf(map[index])));
  const cornerStickers: number[] = [];
  for (let face = 0; face < 6; face++) {
    for (const cell of [0, 3, 12, 15]) cornerStickers.push(face * 16 + cell);
  }

  const found: (number[] | undefined)[] = new Array(24 ** 3);
  const layers: number[][] = Array.from({ length: 40 }, () => []);
  const offer = (cycle: number[], sequence: number[]) => {
    const [a, b, c] = cycle;
    for (const key of [a * 576 + b * 24 + c, b * 576 + c * 24 + a, c * 576 + a * 24 + b]) {
      if (found[key] && found[key].length <= sequence.length) continue;
      found[key] = sequence;
      layers[sequence.length].push(key);
    }
  };

  // Seed with every commutator [x, a b a'] that moves three wings and no corners.
  for (let x = 0; x < 36; x++) {
    for (let a = 0; a < 36; a++) {
      for (let b = 0; b < 36; b++) {
        if (moves[a].axis === moves[b].axis || x === a) continue;
        const sequence = [x, a, b, inverse(a), inverse(x), a, inverse(b), inverse(a)];
        const run = (start: number, through: ArrayLike<number>[]) =>
          sequence.reduce((at, m) => through[m][at], start);
        const cycle: number[] = [];
        for (let slot = 0; slot < 24 && cycle.length < 4; slot++) {
          if (run(slot, slotMaps) !== slot) cycle.push(slot);
        }
        if (cycle.length !== 3 || cornerStickers.some((c) => run(c, maps) !== c)) continue;
        const second = run(cycle[0], slotMaps);
        offer([cycle[0], second, run(second, slotMaps)], shorten(sequence));
      }
    }
  }
  // Reach the rest by wrapping a known cycle in a setup turn and its undoing.
  for (let length = 0; length + 2 < layers.length; length++) {
    for (const key of layers[length]) {
      const sequence = found[key]!;
      if (sequence.length !== length) continue;
      const cycle = [Math.floor(key / 576), Math.floor(key / 24) % 24, key % 24];
      for (let m = 0; m < 36; m++) {
        const undo = inverse(m);
        offer(cycle.map((slot) => slotMaps[undo][slot]), shorten([m, ...sequence, undo]));
      }
    }
  }
  wingModel = { slots, slotOfFaces, cycles: found.map((s) => s?.map((m) => moves[m])) };
  return wingModel;

  function shorten(sequence: number[]): number[] {
    const kept: number[] = [];
    for (const m of sequence) {
      let i = kept.length - 1;
      while (i >= 0 && moves[kept[i]].axis === moves[m].axis && moves[kept[i]].lo !== moves[m].lo) i--;
      if (i < 0 || moves[kept[i]].axis !== moves[m].axis) {
        kept.push(m);
        continue;
      }
      const total = (moves[kept[i]].turns + moves[m].turns) & 3;
      if (total) kept[i] = m - (m % 3) + total - 1;
      else kept.splice(i, 1);
    }
    return kept;
  }
}

function solveWings(out: Recorder): void {
  const { cube } = out;
  const { n } = cube;
  const { slots, slotOfFaces, cycles } = wings();
  const home = new Array<number>(6);
  for (let face = 0; face < 6; face++) home[cube.cells[cube.index(face, 0, 0)]] = face;

  for (let depth = 1; depth < (n - 1) >> 1 || (n % 2 === 0 && depth < n / 2); depth++) {
    const scale = [0, depth, n - 1 - depth, n - 1];
    const faceShowing = (face: number, at: Position) => {
      const axis = face >> 1;
      const u = scale[at[(axis + 1) % 3]];
      const v = scale[at[(axis + 2) % 3]];
      return home[cube.cells[cube.index(face, u, v)]];
    };
    const readGoals = () =>
      slots.map(({ face, otherFace, at }) =>
        slotOfFaces[faceShowing(face, at) * 6 + faceShowing(otherFace, at)],
      );

    let goal = readGoals();
    if (isOdd(goal)) {
      // Three-cycles can't fix an odd arrangement, but one inner quarter turn can.
      out.turn({ axis: 0, lo: depth, hi: depth, turns: 1 });
      goal = readGoals();
    }

    for (;;) {
      const lost = slots.map((_, slot) => slot).filter((slot) => goal[slot] !== slot);
      if (lost.length === 0) break;
      let best: number[] = [];
      let bestRate = Infinity;
      for (const a of lost) {
        const b = goal[a];
        // A swapped pair needs a third slot to pass through.
        const thirds = goal[b] === a ? lost.filter((slot) => slot !== a && slot !== b) : [goal[b]];
        for (const c of thirds) {
          const solved = 1 + (goal[b] === c ? 1 : 0) + (goal[c] === a ? 1 : 0);
          const rate = cycles[a * 576 + b * 24 + c]!.length / solved;
          if (rate < bestRate) {
            bestRate = rate;
            best = [a, b, c];
          }
        }
      }
      const [a, b, c] = best;
      for (const { axis, lo, turns } of cycles[a * 576 + b * 24 + c]!) {
        out.turn({ axis, lo: scale[lo], hi: scale[lo], turns });
      }
      [goal[b], goal[c], goal[a]] = [goal[a], goal[b], goal[c]];
    }
  }
}

function isOdd(permutation: number[]): boolean {
  const seen = new Set<number>();
  let swaps = 0;
  for (let i = 0; i < permutation.length; i++) {
    for (let j = i; !seen.has(j); j = permutation[j]) {
      seen.add(j);
      if (permutation[j] !== i) swaps++;
    }
  }
  return swaps % 2 === 1;
}

/* Centres */

/**
 * Longest stretch of don't-care stickers to sweep up so that two runs become one
 * wide turn. Wide turns save moves but take longer to play on huge cubes.
 */
const WIDEST_GAP = 1000;
const HUGE_CUBE_GAP = 2;
const HUGE_CUBE = 200;

function solveCentres(out: Recorder): void {
  // The last face fills itself once the other five are done.
  for (let target = 0; target < 5; target++) fillFace(out, target);
}

function fillFace(out: Recorder, target: number): void {
  const { cube } = out;
  const { n, cells } = cube;
  const last = n - 1;
  const color = cells[cube.index(target, 0, 0)];
  let missing = 0;
  for (let v = 1; v < last; v++) {
    for (let u = 1; u < last; u++) if (cells[cube.index(target, u, v)] !== color) missing++;
  }
  while (missing > 0) {
    const before = missing;
    for (let source = target + 1; source < 6 && missing > 0; source++) {
      const spin: Move = {
        axis: (source >> 1) as Axis,
        lo: source & 1 ? 0 : last,
        hi: source & 1 ? 0 : last,
        turns: 1,
      };
      // Four quarter turns line every source centre up with each place it can go,
      // and leave the source face as it started.
      for (let quarter = 0; quarter < 4; quarter++) {
        if (missing > 0) missing -= fillFrom(out, target, source, color);
        out.turn(spin);
      }
    }
    if (missing === before) throw new Error("The solver got stuck on a centre");
  }
}

/**
 * Moves stickers of `color` straight across from `source` to `target`, row by row.
 *
 * With X = slices carrying the source onto the target and E = a quarter turn of the
 * target, the sequence X E Y E' X' E Y' E' (Y one more such slice) cycles three
 * stickers for every slice in X and puts everything else back:
 * source[c, row] → target[c, row] → source[y, c] → source[c, row].
 */
function fillFrom(out: Recorder, target: number, source: number, color: number): number {
  const { cube } = out;
  const { n, cells } = cube;
  const last = n - 1;
  const top = (target >> 1) as Axis;
  const side = source >> 1;
  const slice = (top === side ? (top + 1) % 3 : 3 - top - side) as Axis;
  const along = 3 - top - slice;
  const topLayer = target & 1 ? 0 : last;
  const carry = ((ringPlace(target, slice) - ringPlace(source, slice) + 4) & 3) as Turns;
  const uncarry = (4 - carry) as Turns;
  const maxGap = n > HUGE_CUBE ? HUGE_CUBE_GAP : WIDEST_GAP;
  const runs: number[] = [];
  let filled = 0;

  const place = (face: number, p: Position) => {
    const axis = face >> 1;
    return cube.index(face, p[(axis + 1) % 3], p[(axis + 2) % 3]);
  };

  for (let row = 1; row < last; row++) {
    // The slice Y sits where this row lands after E, so it can't also be in X.
    // Turning the target the other way moves Y, which covers the slot it blocked.
    let blocked = -1;
    for (const lift of [1, 3] as const) {
      const at = (c: number): Position => {
        const p: Position = [0, 0, 0];
        p[top] = topLayer;
        p[slice] = c;
        p[along] = row;
        return p;
      };
      const spots = (c: number): [number, number, number] => {
        const lifted = rotate(at(c), top, lift, last);
        return [
          place(target, at(c)),
          place(source, rotate(at(c), slice, uncarry, last)),
          place(source, rotate(lifted, slice, uncarry, last)),
        ];
      };
      const [t0, s0, b0] = spots(0);
      const [t1, s1, b1] = spots(1);
      const stepT = t1 - t0;
      const stepS = s1 - s0;
      const stepB = b1 - b0;
      if (blocked >= 0) {
        // Second way round: only worth it for the slot the first way missed.
        if (cells[t0 + blocked * stepT] === color || cells[s0 + blocked * stepS] !== color) break;
      }
      const y = rotate(at(0), top, lift, last)[slice];

      runs.length = 0;
      let start = -1;
      let end = -1;
      for (let c = 1; c < last; c++) {
        const has = cells[s0 + c * stepS] === color;
        const full = cells[t0 + c * stepT] === color;
        if (c === y || (full && !has)) {
          if (start >= 0) runs.push(start, end);
          start = -1;
        } else if (has && !full) {
          if (start >= 0 && c - end - 1 > maxGap) {
            runs.push(start, end);
            start = -1;
          }
          if (start < 0) start = c;
          end = c;
        }
      }
      if (start >= 0) runs.push(start, end);
      blocked = y;
      if (runs.length === 0) continue;

      for (let i = 0; i < runs.length; i += 2) {
        out.record(slice, runs[i], runs[i + 1], carry);
        for (let c = runs[i]; c <= runs[i + 1]; c++) {
          const t = t0 + c * stepT;
          const s = s0 + c * stepS;
          const b = b0 + c * stepB;
          const held = cells[t];
          if (held !== color) filled++;
          cells[t] = cells[s];
          cells[s] = cells[b];
          cells[b] = held;
          if (cells[t] !== color) filled--;
        }
      }
      const drop = (4 - lift) as Turns;
      out.record(top, topLayer, topLayer, lift);
      out.record(slice, y, y, carry);
      out.record(top, topLayer, topLayer, drop);
      for (let i = 0; i < runs.length; i += 2) out.record(slice, runs[i], runs[i + 1], uncarry);
      out.record(top, topLayer, topLayer, lift);
      out.record(slice, y, y, uncarry);
      out.record(top, topLayer, topLayer, drop);
    }
  }
  return filled;
}

/** A face's place in the order quarter turns about `axis` carry faces around. */
function ringPlace(face: number, axis: Axis): number {
  return (face >> 1 === (axis + 1) % 3 ? 0 : 1) + (face & 1) * 2;
}

function rotate(p: Position, axis: number, turns: number, last: number): Position {
  const b = (axis + 1) % 3;
  const c = (axis + 2) % 3;
  const out: Position = [...p];
  for (let i = 0; i < turns; i++) [out[b], out[c]] = [last - out[c], out[b]];
  return out;
}

