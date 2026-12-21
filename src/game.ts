import { Cube } from "./cube.ts";
import { invert, pack, scramble, unpack, type PackedMove } from "./moves.ts";
import type { LayerRange, Spin } from "./renderer.ts";

const QUARTER = Math.PI / 2;
/** Milliseconds of turning allowed per frame, so huge cubes stay responsive. */
const FRAME_BUDGET = 8;
/** Beyond this many turns a save keeps the stickers instead of the history. */
const MOST_SAVED_MOVES = 50_000;

export type ClockState = "off" | "ready" | "running" | "solved";

/** Everything needed to rebuild a cube: replaying `moves[0..cursor]` from `start`. */
export interface Save {
  /** Packed stickers the history begins from; solved when absent. */
  start?: string;
  moves: PackedMove[];
  cursor: number;
  scrambled: number;
  clock: ClockState;
  elapsed: number;
}

interface Playback {
  kind: "turn" | "moves" | "scramble" | "solve" | "undo" | "redo" | "rewind";
  /** Moves to append; undo, redo and rewind walk the history instead. */
  list: ArrayLike<PackedMove>;
  total: number;
  done: number;
  /** Milliseconds per move and time spent in the current one. */
  duration: number;
  elapsed: number;
}

/** A dragged layer easing into place after release. */
interface Settling extends LayerRange {
  from: number;
  quarters: number;
  duration: number;
  elapsed: number;
}

/** One cube in play: its state, history, solve clock and animation. */
export class Game {
  readonly cube: Cube;
  /** Turning layers to draw this frame. */
  spin: Spin | null = null;
  moves: PackedMove[] = [];
  cursor = 0;
  /** Number of scramble moves at the start of the history. */
  scrambled = 0;
  clock: ClockState = "off";
  /** Skips turn animation when set. */
  instant = false;
  /** Progress of the latest computer solve, until the cube is turned some other way. */
  autoSolve: { done: number; total: number } | null = null;

  private start: string | undefined;
  private elapsed = 0;
  private startedAt = 0;
  private playback: Playback | null = null;
  private settling: Settling | null = null;

  constructor(
    n: number,
    save: Save | null,
    private readonly onSolved: () => void,
  ) {
    this.cube = new Cube(n);
    if (!save) return;
    this.start = save.start;
    if (save.start) this.cube.load(unpackStickers(save.start, n));
    this.moves = save.moves;
    this.cursor = save.cursor;
    this.scrambled = save.scrambled;
    // A solve in progress resumes on the next turn, not while nobody is looking.
    this.clock = save.clock === "running" ? "ready" : save.clock;
    this.elapsed = save.elapsed;
    for (let i = 0; i < this.cursor; i++) this.cube.turn(unpack(this.moves[i]));
  }

  get animating(): boolean {
    return this.playback !== null || this.settling !== null;
  }

  get rewinding(): boolean {
    return this.playback?.kind === "rewind";
  }

  get solving(): boolean {
    return this.playback?.kind === "solve";
  }

  get time(): number {
    return this.elapsed + (this.clock === "running" ? performance.now() - this.startedAt : 0);
  }

  get turnsSinceScramble(): number {
    return Math.max(0, this.cursor - this.scrambled);
  }

  save(): Save {
    this.settle();
    const { start, moves, cursor, scrambled, clock } = this;
    if (moves.length > MOST_SAVED_MOVES) {
      const now = packStickers(this.cube);
      return { start: now, moves: [], cursor: 0, scrambled: 0, clock, elapsed: this.time };
    }
    return { start, moves, cursor, scrambled, clock, elapsed: this.time };
  }

  turn(move: PackedMove): void {
    this.play("turn", [move], 1, 170);
  }

  run(moves: PackedMove[]): void {
    this.play("moves", moves, moves.length, Math.min(220, 4000 / moves.length));
  }

  scramble(): void {
    this.settle();
    const list = scramble(this.cube.n);
    // Start from solved so the history is exactly the scramble plus the solve.
    this.cube.reset();
    this.start = undefined;
    this.moves = [];
    this.cursor = 0;
    this.clock = "off";
    this.elapsed = 0;
    this.scrambled = list.length;
    this.play("scramble", list, list.length, Math.min(90, 2400 / list.length));
  }

  /** Plays a computed solution. This gives up any timed solve. */
  solve(moves: ArrayLike<PackedMove>): void {
    this.play("solve", moves, moves.length, Math.min(250, 15_000 / moves.length));
    this.autoSolve = { done: 0, total: moves.length };
    this.stopClock("off");
  }

  undo(): void {
    this.settle();
    if (this.cursor > 0) this.play("undo", [], 1, 170);
  }

  redo(): void {
    this.settle();
    if (this.cursor < this.moves.length) this.play("redo", [], 1, 170);
  }

  /** Plays the history backwards to its start, or pauses if already doing so. */
  rewind(): void {
    const pause = this.rewinding;
    this.settle();
    if (pause || this.cursor === 0) return;
    this.play("rewind", [], this.cursor, Math.min(110, 2400 / this.cursor));
  }

  /** Follows a finger or pointer; `release` finishes the turn. */
  drag(range: LayerRange, angle: number): void {
    this.settle();
    this.spin = { ...range, angle };
  }

  release(quarters: number): void {
    if (!this.spin) return;
    const { axis, lo, hi, angle } = this.spin;
    const travel = Math.abs(quarters * QUARTER - angle) / QUARTER;
    this.settling = {
      axis, lo, hi, quarters,
      from: angle,
      duration: this.instant ? 0 : 60 + 130 * Math.min(1, travel),
      elapsed: 0,
    };
  }

  /** Finishes whatever is moving at once. Rewinds and solves stop after their current turn. */
  settle(): void {
    if (this.settling) this.finishDrag();
    const { playback } = this;
    if (!playback) return;
    if (playback.kind === "rewind" || playback.kind === "solve") {
      playback.total = Math.min(playback.total, playback.done + 1);
    }
    while (playback.done < playback.total) this.commit(playback);
    this.finish(playback);
  }

  /** Advances the animation by `dt` milliseconds. */
  tick(dt: number): void {
    const { playback, settling } = this;
    if (settling) {
      settling.elapsed += dt;
      if (settling.elapsed >= settling.duration) {
        this.finishDrag();
      } else {
        const { axis, lo, hi, from, quarters, elapsed, duration } = settling;
        const angle = from + (quarters * QUARTER - from) * easeOut(elapsed / duration);
        this.spin = { axis, lo, hi, angle };
      }
      return;
    }
    if (!playback) return;

    playback.elapsed += dt;
    const deadline = performance.now() + FRAME_BUDGET;
    while (playback.elapsed >= playback.duration && playback.done < playback.total) {
      this.commit(playback);
      playback.elapsed -= playback.duration;
      if ((playback.done & 15) === 0 && performance.now() > deadline) playback.elapsed = 0;
      if (playback.elapsed === 0) break;
    }
    if (playback.done === playback.total) {
      this.finish(playback);
      return;
    }
    const { axis, lo, hi, turns } = unpack(this.current(playback));
    const progress = easeOut(playback.elapsed / playback.duration);
    this.spin = { axis, lo, hi, angle: (turns === 3 ? -1 : turns) * QUARTER * progress };
  }

  private play(
    kind: Playback["kind"], list: ArrayLike<PackedMove>, total: number, duration: number,
  ): void {
    this.settle();
    this.playback = {
      kind, list, total, done: 0, duration: this.instant ? 0 : duration, elapsed: 0,
    };
  }

  private current({ kind, list, done }: Playback): PackedMove {
    if (kind === "undo" || kind === "rewind") return invert(this.moves[this.cursor - 1]);
    if (kind === "redo") return this.moves[this.cursor];
    return list[done];
  }

  private commit(playback: Playback): void {
    const move = this.current(playback);
    const { kind } = playback;
    this.cube.turn(unpack(move));
    playback.done++;
    if (this.clock === "solved") this.clock = "off";
    if (kind === "solve") this.autoSolve!.done = playback.done;
    else this.autoSolve = null;
    if (kind === "undo" || kind === "rewind") {
      this.cursor--;
      // Backing into the scramble abandons the solve.
      if (this.cursor < this.scrambled) this.stopClock("off");
    } else if (kind === "redo") {
      this.cursor++;
    } else {
      this.append(move);
      if (kind !== "scramble" && kind !== "solve") this.startClock();
    }
  }

  private finish({ kind }: Playback): void {
    this.playback = null;
    this.spin = null;
    if (kind === "scramble") this.clock = "ready";
    else if (kind !== "solve") this.checkSolved();
    else if (this.autoSolve!.done === this.autoSolve!.total) this.onSolved();
  }

  private finishDrag(): void {
    const { axis, lo, hi, quarters } = this.settling!;
    this.settling = null;
    this.spin = null;
    const turns = ((quarters % 4) + 4) % 4;
    if (turns === 0) return;
    const move = { axis, lo, hi, turns: turns as 1 | 2 | 3 };
    this.cube.turn(move);
    if (this.clock === "solved") this.clock = "off";
    this.autoSolve = null;
    this.append(pack(move));
    this.startClock();
    this.checkSolved();
  }

  private append(move: PackedMove): void {
    this.moves.length = this.cursor;
    this.moves.push(move);
    this.cursor++;
  }

  private startClock(): void {
    if (this.clock !== "ready") return;
    this.clock = "running";
    this.startedAt = performance.now();
  }

  private stopClock(state: ClockState): void {
    this.elapsed = this.time;
    this.clock = state;
  }

  private checkSolved(): void {
    if (this.clock !== "running" || !this.cube.isSolved()) return;
    this.stopClock("solved");
    this.onSolved();
  }
}

/** Three stickers to a byte, as base64. A solved cube is just its six face colours. */
function packStickers(cube: Cube): string {
  const area = cube.n * cube.n;
  if (cube.isSolved()) {
    return Array.from({ length: 6 }, (_, face) => cube.cells[face * area]).join("");
  }
  const stickers = cube.snapshot();
  const chunk = new Uint8Array(24_576);
  let text = "";
  for (let i = 0; i < stickers.length; ) {
    let k = 0;
    for (; k < chunk.length && i < stickers.length; k++, i += 3) {
      chunk[k] = stickers[i] * 36 + stickers[i + 1] * 6 + stickers[i + 2];
    }
    text += btoa(String.fromCharCode(...chunk.subarray(0, k)));
  }
  return text;
}

function unpackStickers(text: string, n: number): Uint8Array {
  const area = n * n;
  const stickers = new Uint8Array(6 * area);
  if (text.length === 6) {
    for (let face = 0; face < 6; face++) {
      stickers.fill(Number(text[face]), face * area, (face + 1) * area);
    }
    return stickers;
  }
  const bytes = atob(text);
  for (let i = 0; i < bytes.length; i++) {
    const three = bytes.charCodeAt(i);
    stickers[i * 3] = Math.floor(three / 36);
    stickers[i * 3 + 1] = Math.floor(three / 6) % 6;
    stickers[i * 3 + 2] = three % 6;
  }
  return stickers;
}

function easeOut(t: number): number {
  return 1 - (1 - t) ** 3;
}
