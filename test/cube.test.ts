import { describe, expect, test } from "bun:test";
import { Cube, type Move, type Turns } from "../src/cube.ts";
import { Game } from "../src/game.ts";
import { formatMove, invert, pack, parseMoves, scramble, unpack } from "../src/moves.ts";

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
          expect(cube.cells).toEqual(model);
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
      expect(play(n, `F2 U ${a}`).cells).toEqual(play(n, `F2 U ${b}`).cells);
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
    expect(game.cube.cells).toEqual(play(3, "R U").cells);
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
    expect(game.cube.cells).toEqual(play(3, "R U F' L2").cells);
  });

  test("a dragged layer commits its quarter turns, backwards or past a full circle", () => {
    const drag = (quarters: number) => {
      const game = new Game(3, null, () => {});
      game.drag({ axis: 0, lo: 2, hi: 2 }, quarters * 1.5);
      game.release(quarters);
      finish(game);
      return game.cube.cells;
    };
    expect(drag(-1)).toEqual(play(3, "R").cells);
    expect(drag(5)).toEqual(play(3, "R'").cells);
    expect(drag(4)).toEqual(new Cube(3).cells);
  });

  test("a save restores the same cube, redo tail included", () => {
    const game = new Game(5, null, () => {});
    game.scramble();
    game.undo();
    const copy = new Game(5, JSON.parse(JSON.stringify(game.save())), () => {});
    expect(copy.cube.cells).toEqual(game.cube.cells);
    copy.redo();
    game.redo();
    finish(copy);
    finish(game);
    expect(copy.cube.cells).toEqual(game.cube.cells);
  });
});
