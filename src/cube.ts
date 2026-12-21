/**
 * Sticker state for an n×n×n cube.
 *
 * Axes are 0 = x (right), 1 = y (up), 2 = z (toward the viewer). Layers along an
 * axis are numbered 0..n-1 in its positive direction. Face `axis * 2` points along
 * +axis and `axis * 2 + 1` along -axis, giving R L U D F B.
 *
 * Both faces of an axis share one coordinate frame: u runs along axis + 1 and
 * v along axis + 2 (mod 3), so a cell lives at `face * n² + v * n + u`.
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
  readonly cells: Uint8Array;
  /** Changed rectangle per face as u0, v0, u1, v1 (exclusive end); empty when u0 >= u1. */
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
    this.markAllDirty();
  }

  markAllDirty(): void {
    for (let face = 0; face < 6; face++) this.dirty.set([0, 0, this.n, this.n], face * 4);
  }

  turn({ axis, lo, hi, turns }: Move): void {
    const { n, cells } = this;
    const area = n * n;
    const last = n - 1;
    const rowFace = ((axis + 1) % 3) * 2;
    const colFace = ((axis + 2) % 3) * 2;
    const rowPos = rowFace * area;
    const rowNeg = rowPos + area;
    const colPos = colFace * area;
    const colNeg = colPos + area;

    for (let layer = lo; layer <= hi; layer++) {
      const row = layer * n;
      for (let t = 0; t < n; t++) {
        cycle(
          cells,
          rowPos + row + t,
          colPos + (last - t) * n + layer,
          rowNeg + row + last - t,
          colNeg + t * n + layer,
          turns,
        );
      }
    }
    this.touch(rowFace, 0, lo, n, hi + 1);
    this.touch(rowFace + 1, 0, lo, n, hi + 1);
    this.touch(colFace, lo, 0, hi + 1, n);
    this.touch(colFace + 1, lo, 0, hi + 1, n);

    if (hi === last) this.spinFace(axis * 2, turns);
    if (lo === 0) this.spinFace(axis * 2 + 1, turns);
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

  private spinFace(face: number, turns: Turns): void {
    const { n, cells } = this;
    const base = face * n * n;
    const last = n - 1;
    const uEnd = (n + 1) >> 1;
    const vEnd = n >> 1;
    for (let v = 0; v < vEnd; v++) {
      for (let u = 0; u < uEnd; u++) {
        cycle(
          cells,
          base + v * n + u,
          base + u * n + last - v,
          base + (last - v) * n + last - u,
          base + (last - u) * n + v,
          turns,
        );
      }
    }
    this.touch(face, 0, 0, n, n);
  }

  private touch(face: number, u0: number, v0: number, u1: number, v1: number): void {
    const { dirty } = this;
    const i = face * 4;
    if (dirty[i] >= dirty[i + 2]) {
      dirty[i] = u0;
      dirty[i + 1] = v0;
      dirty[i + 2] = u1;
      dirty[i + 3] = v1;
      return;
    }
    if (u0 < dirty[i]) dirty[i] = u0;
    if (v0 < dirty[i + 1]) dirty[i + 1] = v0;
    if (u1 > dirty[i + 2]) dirty[i + 2] = u1;
    if (v1 > dirty[i + 3]) dirty[i + 3] = v1;
  }
}

/** Moves four cells `turns` places along the cycle a → b → c → d → a. */
function cycle(cells: Uint8Array, a: number, b: number, c: number, d: number, turns: Turns): void {
  const ca = cells[a];
  const cb = cells[b];
  if (turns === 1) {
    cells[a] = cells[d];
    cells[d] = cells[c];
    cells[c] = cb;
    cells[b] = ca;
  } else if (turns === 3) {
    cells[a] = cb;
    cells[b] = cells[c];
    cells[c] = cells[d];
    cells[d] = ca;
  } else {
    cells[a] = cells[c];
    cells[c] = ca;
    cells[b] = cells[d];
    cells[d] = cb;
  }
}
