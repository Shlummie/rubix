import { describe, expect, test } from "bun:test";
import { Cube, type Move, type Turns } from "../src/cube.ts";
import { Game } from "../src/game.ts";
import { formatMove, invert, pack, parseMoves, scramble, unpack } from "../src/moves.ts";
import { solve } from "../src/solver.ts";

/**
 * Independent model: every sticker is a point with an outward normal, turned by
 * real 3D rotation. Slow and obvious, to check the index arithmetic in Cube.
 */
function modelTurn(cells: Uint8Array, n: number, { axis, lo, hi, turns }: Move): Uint8Array {
  const out = cells.slice();
  const b = (axis + 1) % 3;
  const c = (axis + 2) % 3;
  for (let i = 0; i < cells.length; i++) {
    const face = Math.floor(i / (n * n));
    const a = face >> 1;
    const pos = [0, 0, 0];
    const normal = [0, 0, 0];
    normal[a] = face & 1 ? -1 : 1;
    pos[a] = face & 1 ? 0 : n - 1;
    pos[(a + 1) % 3] = i % n;
    pos[(a + 2) % 3] = Math.floor((i % (n * n)) / n);
    if (pos[axis] < lo || pos[axis] > hi) continue;
    for (let t = 0; t < turns; t++) {
      [pos[b], pos[c]] = [n - 1 - pos[c], pos[b]];
      [normal[b], normal[c]] = [-normal[c], normal[b]];
    }
    const a2 = normal.findIndex((x) => x !== 0);
    const face2 = a2 * 2 + (normal[a2] < 0 ? 1 : 0);
    out[face2 * n * n + pos[(a2 + 2) % 3] * n + pos[(a2 + 1) % 3]] = cells[i];
  }
  return out;
}

function play(n: number, text: string): Cube {
  const cube = new Cube(n);
  for (const move of parseMoves(text, n)) cube.turn(unpack(move));
  return cube;
}

test.each([2, 3, 4, 5, 8])("turns match a 3D rotation model at size %i", (n) => {
  const cube = new Cube(n);
  // Unique-ish labels so any misplaced sticker shows, not just a wrong colour.
  cube.cells.forEach((_, i) => (cube.cells[i] = i % 251));
  let model: Uint8Array = cube.cells.slice();
  for (let axis = 0; axis < 3; axis++) {
    for (let lo = 0; lo < n; lo++) {
      for (let hi = lo; hi < n; hi++) {
        for (const turns of [1, 2, 3] as Turns[]) {
          const move = { axis, lo, hi, turns } as Move;
          cube.turn(move);
          model = modelTurn(model, n, move);
          expect(cube.snapshot()).toEqual(model);
        }
      }
    }
  }
});

describe("notation", () => {
  test("sequences have their known orders", () => {
    expect(play(3, "R U R' U' ".repeat(6)).isSolved()).toBe(true);
    expect(play(3, "R U R' U' ".repeat(5)).isSolved()).toBe(false);
    expect(play(3, "R U ".repeat(105)).isSolved()).toBe(true);
    expect(play(3, "R U ".repeat(104)).isSolved()).toBe(false);
  });

  test("slices and rotations follow their reference faces", () => {
    const same = (n: number, a: string, b: string) =>
      expect(play(n, `F2 U ${a}`).snapshot()).toEqual(play(n, `F2 U ${b}`).snapshot());
    same(3, "M", "R L' x'");
    same(3, "E", "U D' y'");
    same(3, "S", "F' B z");
    same(3, "r", "Rw");
    same(5, "3Rw", "R 2R 3R");
    same(5, "2-4L'", "2L' 3L' 4L'");
    same(4, "x", "4Rw");
  });

  test("round-trips every layer range", () => {
    for (const n of [2, 3, 6, 7]) {
      for (const axis of [0, 1, 2] as const) {
        for (let lo = 0; lo < n; lo++) {
          for (let hi = lo; hi < n; hi++) {
            for (const turns of [1, 2, 3] as const) {
              const move = pack({ axis, lo, hi, turns });
              expect(parseMoves(formatMove(move, n), n)).toEqual([move]);
            }
          }
        }
      }
    }
    const widest = pack({ axis: 2, lo: 998, hi: 999, turns: 3 });
    expect(parseMoves(formatMove(widest, 1000), 1000)).toEqual([widest]);
  });

  test.each([
    ["R Q", 3], ["4R", 3], ["0R", 3], ["3-2R", 5], ["2-9R", 5], ["M", 4], ["R3", 3],
  ])("rejects %p on size %i", (text, n) => {
    expect(() => parseMoves(text, n)).toThrow();
  });
});

test.each([2, 3, 50])("scramble at size %i undoes to solved", (n) => {
  const cube = new Cube(n);
  const moves = scramble(n);
  for (const move of moves) cube.turn(unpack(move));
  expect(cube.isSolved()).toBe(false);
  for (const move of moves.reverse()) cube.turn(unpack(invert(move)));
  expect(cube.isSolved()).toBe(true);
});

describe("solver", () => {
  /** Solves from stickers alone, then replays the answer on a separate cube. */
  const turnsToSolve = (cube: Cube): number => {
    const moves = solve(cube.snapshot(), cube.n);
    for (const move of moves) cube.turn(unpack(move));
    expect(cube.isSolved()).toBe(true);
    return moves.length;
  };
  const scrambled = (n: number) => {
    const cube = new Cube(n);
    for (const move of scramble(n)) cube.turn(unpack(move));
    return cube;
  };

  test("2×2×2 never needs more than 11 turns", () => {
    for (let i = 0; i < 40; i++) expect(turnsToSolve(scrambled(2))).toBeLessThanOrEqual(11);
  });

  test("3×3×3 stays near 20 turns, superflip included", () => {
    expect(turnsToSolve(scrambled(3))).toBeLessThanOrEqual(23);
    const superflip = "U R2 F B R B2 R U2 L B2 R U' D' R2 F R' L B2 U2 F2";
    expect(turnsToSolve(play(3, superflip))).toBeLessThanOrEqual(23);
  });

  test("solves every size from 4 to 13", () => {
    for (let n = 4; n <= 13; n++) for (let i = 0; i < 4; i++) turnsToSolve(scrambled(n));
  });

  test("solves a 101-layer cube", () => {
    turnsToSolve(scrambled(101));
  });

  test.each([
    [3, "x y'"], [3, "M E S"], [4, "x z2"], [4, "2R"], [4, "2R2 U2 2R2 Uw2 2R2 2U2"], [5, "M"],
    [5, "x 2R"], [6, "3Rw U"], [7, "2-6L y"],
  ])("size %i handles %p", (n, text) => {
    turnsToSolve(play(n, text));
  });

  test("leaves a solved cube alone, however it is held", () => {
    expect(solve(new Cube(5).snapshot(), 5)).toHaveLength(0);
    expect(solve(play(4, "x y").snapshot(), 4)).toHaveLength(0);
  });

  test("rejects stickers that no cube could show", () => {
    const stickers = new Cube(3).snapshot();
    [stickers[0], stickers[20]] = [stickers[20], stickers[0]];
    expect(() => solve(stickers, 3)).toThrow();
  });
});

describe("game", () => {
  const finish = (game: Game) => {
    while (game.animating) game.tick(50);
  };

  test("solving a scramble stops the clock and reports once", () => {
    let solved = 0;
    const game = new Game(3, null, () => solved++);
    game.scramble();
    finish(game);
    expect(game.clock).toBe("ready");
    const solution = game.moves.map(invert).reverse();
    game.run(solution);
    finish(game);
    expect([solved, game.clock, game.turnsSinceScramble]).toEqual([1, "solved", 20]);
  });

  test("rewinding never counts as a solve", () => {
    let solved = 0;
    const game = new Game(4, null, () => solved++);
    game.scramble();
    game.turn(parseMoves("R", 4)[0]);
    game.rewind();
    finish(game);
    expect([solved, game.clock, game.cube.isSolved()]).toEqual([0, "off", true]);
    expect(game.moves.length).toBe(41);
  });

  test("a rewind pauses in place and a new turn drops the redo tail", () => {
    const game = new Game(3, null, () => {});
    game.run(parseMoves("R U F", 3));
    finish(game);
    game.rewind();
    game.tick(1);
    game.rewind();
    expect(game.animating).toBe(false);
    expect(game.cube.snapshot()).toEqual(play(3, "R U").snapshot());
    game.turn(parseMoves("D", 3)[0]);
    finish(game);
    expect(game.moves).toEqual(parseMoves("R U D", 3));
  });

  test("turns pressed mid-animation are all kept", () => {
    const game = new Game(3, null, () => {});
    for (const move of parseMoves("R U F' L2", 3)) {
      game.turn(move);
      game.tick(10);
    }
    finish(game);
    expect(game.cube.snapshot()).toEqual(play(3, "R U F' L2").snapshot());
  });

  test("a dragged layer commits its quarter turns, backwards or past a full circle", () => {
    const drag = (quarters: number) => {
      const game = new Game(3, null, () => {});
      game.drag({ axis: 0, lo: 2, hi: 2 }, quarters * 1.5);
      game.release(quarters);
      finish(game);
      return game.cube.snapshot();
    };
    expect(drag(-1)).toEqual(play(3, "R").snapshot());
    expect(drag(5)).toEqual(play(3, "R'").snapshot());
    expect(drag(4)).toEqual(new Cube(3).snapshot());
  });

  test("a computer solve ends the timed solve and can be stopped partway", () => {
    let shines = 0;
    const game = new Game(4, null, () => shines++);
    game.scramble();
    finish(game);
    game.turn(parseMoves("R", 4)[0]);
    finish(game);
    game.solve(solve(game.cube.snapshot(), 4));
    game.tick(300);
    game.settle();
    expect(game.cube.isSolved()).toBe(false);
    expect([shines, game.clock]).toEqual([0, "off"]);
    const rest = solve(game.cube.snapshot(), 4);
    game.solve(rest);
    finish(game);
    expect([shines, game.cube.isSolved()]).toEqual([1, true]);
    expect(game.autoSolve).toEqual({ done: rest.length, total: rest.length });
  });

  test("a history too long to save keeps the stickers", () => {
    const moves = Array.from({ length: 50_001 }, () => scramble(7)[0]);
    const game = new Game(7, null, () => {});
    game.instant = true;
    game.run(moves);
    finish(game);
    const restore = () => new Game(7, JSON.parse(JSON.stringify(game.save())), () => {});
    expect(restore().cube.snapshot()).toEqual(game.cube.snapshot());

    game.solve(solve(game.cube.snapshot(), 7));
    finish(game);
    const copy = restore();
    expect(copy.cube.snapshot()).toEqual(game.cube.snapshot());
    copy.turn(parseMoves("R", 7)[0]);
    finish(copy);
    const again = new Game(7, JSON.parse(JSON.stringify(copy.save())), () => {});
    expect(again.cube.snapshot()).toEqual(copy.cube.snapshot());
  });

  test("a save restores the same cube, redo tail included", () => {
    const game = new Game(5, null, () => {});
    game.scramble();
    game.undo();
    const copy = new Game(5, JSON.parse(JSON.stringify(game.save())), () => {});
    expect(copy.cube.snapshot()).toEqual(game.cube.snapshot());
    copy.redo();
    game.redo();
    finish(copy);
    finish(game);
    expect(copy.cube.snapshot()).toEqual(game.cube.snapshot());
  });
});
