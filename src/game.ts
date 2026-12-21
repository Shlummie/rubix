import { Cube } from "./cube.ts";
import { invert, pack, scramble, unpack, type PackedMove } from "./moves.ts";
import type { LayerRange, Spin } from "./renderer.ts";

const QUARTER = Math.PI / 2;

export type ClockState = "off" | "ready" | "running" | "solved";

/** Everything needed to rebuild a cube: replaying `moves[0..cursor]` from solved. */
export interface Save {
  moves: PackedMove[];
  cursor: number;
  scrambled: number;
  clock: ClockState;
  elapsed: number;
}

interface Playback {
  kind: "turn" | "moves" | "scramble" | "undo" | "redo" | "rewind";
  /** Moves to append; undo, redo and rewind walk the history instead. */
  list: PackedMove[];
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

  get time(): number {
    return this.elapsed + (this.clock === "running" ? performance.now() - this.startedAt : 0);
  }

  get turnsSinceScramble(): number {
    return Math.max(0, this.cursor - this.scrambled);
  }

  save(): Save {
    this.settle();
    const { moves, cursor, scrambled, clock } = this;
    return { moves, cursor, scrambled, clock, elapsed: this.time };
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
    this.moves = [];
    this.cursor = 0;
    this.clock = "off";
    this.elapsed = 0;
    this.scrambled = list.length;
    this.play("scramble", list, list.length, Math.min(90, 2400 / list.length));
  }

  undo(): void {
    this.settle();
    if (this.cursor > 0) this.play("undo", [], 1, 170);
  }

  redo(): void {
    this.settle();
    if (this.cursor < this.moves.length) this.play("redo", [], 1, 170);
  }

  /** Plays the history backwards to solved, or pauses if already doing so. */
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

  /** Finishes whatever is moving at once. A rewind stops after its current turn. */
  settle(): void {
    if (this.settling) this.finishDrag();
    const { playback } = this;
    if (!playback) return;
    if (playback.kind === "rewind") playback.total = Math.min(playback.total, playback.done + 1);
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
    while (playback.elapsed >= playback.duration && playback.done < playback.total) {
      this.commit(playback);
      playback.elapsed -= playback.duration;
    }
    if (playback.done === playback.total) {
      this.finish(playback);
      return;
    }
    const { axis, lo, hi, turns } = unpack(this.current(playback));
    const progress = easeOut(playback.elapsed / playback.duration);
    this.spin = { axis, lo, hi, angle: (turns === 3 ? -1 : turns) * QUARTER * progress };
  }

  private play(kind: Playback["kind"], list: PackedMove[], total: number, duration: number): void {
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
    if (kind === "undo" || kind === "rewind") {
      this.cursor--;
      // Backing into the scramble abandons the solve.
      if (this.cursor < this.scrambled) this.stopClock("off");
    } else if (kind === "redo") {
      this.cursor++;
    } else {
      this.append(move);
      if (kind !== "scramble") this.startClock();
    }
  }

  private finish({ kind }: Playback): void {
    this.playback = null;
    this.spin = null;
    if (kind === "scramble") this.clock = "ready";
    else this.checkSolved();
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

function easeOut(t: number): number {
  return 1 - (1 - t) ** 3;
}
