/**
 * Sticker state for an n×n×n cube.
 *
 * Axes are 0 = x (right), 1 = y (up), 2 = z (toward the viewer). Layers along an
 * axis are numbered 0..n-1 in its positive direction. Face `axis * 2` points along
 * +axis and `axis * 2 + 1` along -axis, giving R L U D F B.
 *
 * Both faces of an axis share one coordinate frame: u runs along axis + 1 and
 * v along axis + 2 (mod 3).
 *
 * Turning an outer layer would mean moving all n² stickers of its face, so faces
 * are stored unturned beside a count of quarter turns. Every turn is then O(n).
 */
export type Axis = 0 | 1 | 2;
/** Quarter turns, counter-clockwise when looking down the axis at the origin. */
export type Turns = 1 | 2 | 3;

export interface Move {
  axis: Axis;
  /** First and last turning layer, inclusive. */
  lo: number;
  hi: number;
  turns: Turns;
}

export const MIN_SIZE = 2;
export const MAX_SIZE = 1000;

export class Cube {
  readonly n: number;
  /** Stickers as stored; `index` finds the one showing at a position. */
  readonly cells: Uint8Array;
  /** Quarter turns from each face's stored layout to how it shows, as (u, v) → (n-1-v, u). */
  readonly faceTurns = new Uint8Array(6);
  /** Changed rectangle of `cells` per face as u0, v0, u1, v1 (exclusive end); empty when u0 >= u1. */
  readonly dirty = new Int32Array(24);

  constructor(n: number) {
    this.n = n;
    this.cells = new Uint8Array(6 * n * n);
    this.reset();
  }

  /** Returns every sticker to its home face. */
  reset(): void {
    const area = this.n * this.n;
    for (let face = 0; face < 6; face++) {
      this.cells.fill(face, face * area, (face + 1) * area);
    }
    this.faceTurns.fill(0);
    this.markAllDirty();
  }

  /** Replaces the state with stickers listed by face, then v, then u. */
  load(stickers: Uint8Array): void {
    this.cells.set(stickers);
    this.faceTurns.fill(0);
    this.markAllDirty();
  }

  /** The stickers as they show, listed by face, then v, then u. */
  snapshot(): Uint8Array {
    const { n, cells } = this;
    const out = new Uint8Array(cells.length);
    let k = 0;
    for (let face = 0; face < 6; face++) {
      for (let v = 0; v < n; v++) {
        const start = this.index(face, 0, v);
        const step = this.index(face, 1, v) - start;
        for (let u = 0, i = start; u < n; u++, i += step) out[k++] = cells[i];
      }
    }
    return out;
  }

  /** Where in `cells` the sticker showing at (u, v) is stored. */
  index(face: number, u: number, v: number): number {
    const { n } = this;
    const last = n - 1;
    const base = face * n * n;
    switch (this.faceTurns[face]) {
      case 0: return base + v * n + u;
      case 1: return base + (last - u) * n + v;
      case 2: return base + (last - v) * n + last - u;
      default: return base + u * n + last - v;
    }
  }

  markAllDirty(): void {
    for (let face = 0; face < 6; face++) this.dirty.set([0, 0, this.n, this.n], face * 4);
  }

  turn({ axis, lo, hi, turns }: Move): void {
    const { n, cells, faceTurns } = this;
    const last = n - 1;
    const rowFace = ((axis + 1) % 3) * 2;
    const colFace = ((axis + 2) % 3) * 2;

    // Four strips trade places: a → b → c → d → a, one quarter turn apart.
    let a = this.index(rowFace, 0, lo);
    let b = this.index(colFace, lo, last);
    let c = this.index(rowFace + 1, last, lo);
    let d = this.index(colFace + 1, lo, 0);
    const stepA = this.index(rowFace, 1, lo) - a;
    const stepB = this.index(colFace, lo, last - 1) - b;
    const stepC = this.index(rowFace + 1, last - 1, lo) - c;
    const stepD = this.index(colFace + 1, lo, 1) - d;
    const far = lo < last ? lo + 1 : lo - 1;
    const sign = far - lo;
    const nextA = (this.index(rowFace, 0, far) - a) * sign - n * stepA;
    const nextB = (this.index(colFace, far, last) - b) * sign - n * stepB;
    const nextC = (this.index(rowFace + 1, last, far) - c) * sign - n * stepC;
    const nextD = (this.index(colFace + 1, far, 0) - d) * sign - n * stepD;

    for (let layer = lo; layer <= hi; layer++) {
      if (turns === 1) {
        for (let t = 0; t < n; t++) {
          const held = cells[d];
          cells[d] = cells[c];
          cells[c] = cells[b];
          cells[b] = cells[a];
          cells[a] = held;
          a += stepA; b += stepB; c += stepC; d += stepD;
        }
      } else if (turns === 3) {
        for (let t = 0; t < n; t++) {
          const held = cells[a];
          cells[a] = cells[b];
          cells[b] = cells[c];
          cells[c] = cells[d];
          cells[d] = held;
          a += stepA; b += stepB; c += stepC; d += stepD;
        }
      } else {
        for (let t = 0; t < n; t++) {
          const heldA = cells[a];
          const heldB = cells[b];
          cells[a] = cells[c];
          cells[c] = heldA;
          cells[b] = cells[d];
          cells[d] = heldB;
          a += stepA; b += stepB; c += stepC; d += stepD;
        }
      }
      a += nextA; b += nextB; c += nextC; d += nextD;
    }
    this.touch(rowFace, 0, lo, last, hi);
    this.touch(rowFace + 1, 0, lo, last, hi);
    this.touch(colFace, lo, 0, hi, last);
    this.touch(colFace + 1, lo, 0, hi, last);

    if (hi === last) faceTurns[axis * 2] = (faceTurns[axis * 2] + turns) & 3;
    if (lo === 0) faceTurns[axis * 2 + 1] = (faceTurns[axis * 2 + 1] + turns) & 3;
  }

  isSolved(): boolean {
    const { cells } = this;
    const area = this.n * this.n;
    for (let start = 0; start < cells.length; start += area) {
      const color = cells[start];
      for (let i = start + 1; i < start + area; i++) if (cells[i] !== color) return false;
    }
    return true;
  }

  /** Marks the stored cells behind the showing rectangle (u0, v0)..(u1, v1), inclusive. */
  private touch(face: number, u0: number, v0: number, u1: number, v1: number): void {
    const { n, dirty } = this;
    const base = face * n * n;
    const p = this.index(face, u0, v0) - base;
    const q = this.index(face, u1, v1) - base;
    const pu = p % n;
    const qu = q % n;
    const pv = (p - pu) / n;
    const qv = (q - qu) / n;
    const left = pu < qu ? pu : qu;
    const top = pv < qv ? pv : qv;
    const right = (pu < qu ? qu : pu) + 1;
    const bottom = (pv < qv ? qv : pv) + 1;
    const i = face * 4;
    const empty = dirty[i] >= dirty[i + 2];
    if (empty || left < dirty[i]) dirty[i] = left;
    if (empty || top < dirty[i + 1]) dirty[i + 1] = top;
    if (empty || right > dirty[i + 2]) dirty[i + 2] = right;
    if (empty || bottom > dirty[i + 3]) dirty[i + 3] = bottom;
  }
}
