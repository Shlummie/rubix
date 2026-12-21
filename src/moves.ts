import type { Axis, Move, Turns } from "./cube.ts";

/** A move in one integer: axis (2 bits), turns (2), lo (10), hi (10). */
export type PackedMove = number;

export function pack({ axis, lo, hi, turns }: Move): PackedMove {
  return axis | (turns << 2) | (lo << 4) | (hi << 14);
}

export function unpack(p: PackedMove): Move {
  return {
    axis: (p & 3) as Axis,
    turns: ((p >> 2) & 3) as Turns,
    lo: (p >> 4) & 1023,
    hi: (p >> 14) & 1023,
  };
}

export function invert(p: PackedMove): PackedMove {
  return (p & ~12) | ((4 - ((p >> 2) & 3)) << 2);
}

/** Turns layers `from`..`to`, counted from 1 at the named face. */
export function faceMove(n: number, face: string, from: number, to: number, clockwise: Turns): Move {
  const index = "RLUDFB".indexOf(face);
  const axis = (index >> 1) as Axis;
  return index & 1
    ? { axis, lo: from - 1, hi: to - 1, turns: clockwise }
    : { axis, lo: n - to, hi: n - from, turns: (4 - clockwise) as Turns };
}

const TOKEN = /^(?:(\d+)(?:-(\d+))?)?([UDLRFB])(w?)(2'?|')?$/;
const WHOLE = /^([xyzMES])(2'?|')?$/;
const WHOLE_FACE: Record<string, string> = { x: "R", y: "U", z: "F", M: "L", E: "D", S: "F" };

/** Reads SiGN/WCA notation. Throws an Error whose message is fit to show the user. */
export function parseMoves(text: string, n: number): PackedMove[] {
  const tokens = text.replace(/[’′`]/g, "'").split(/\s+/).filter(Boolean);
  return tokens.map((token) => pack(parseToken(token, n)));
}

function parseToken(token: string, n: number): Move {
  const whole = WHOLE.exec(token);
  if (whole) {
    const [, letter, suffix] = whole;
    const face = WHOLE_FACE[letter];
    if ("xyz".includes(letter)) return faceMove(n, face, 1, n, clockwiseTurns(suffix));
    if (n % 2 === 0) throw new Error(`${token} needs a middle layer, and ${n}×${n}×${n} has none.`);
    const middle = (n + 1) / 2;
    return faceMove(n, face, middle, middle, clockwiseTurns(suffix));
  }

  // Lowercase face letters are the older spelling of a wide turn: r = Rw.
  const wide = /^[udlrfb]/.test(token) ? token[0].toUpperCase() + "w" + token.slice(1) : token;
  const match = TOKEN.exec(wide);
  if (!match) throw new Error(`"${token}" isn't a turn. Try R, U', F2, Rw or 3-5L.`);
  const [, first, second, face, w, suffix] = match;
  const from = second ? Number(first) : first && !w ? Number(first) : 1;
  const to = Number(second ?? first ?? (w ? 2 : 1));
  if (from < 1 || to < from || to > n) {
    throw new Error(`${token} is out of range. This cube has layers 1 to ${n}.`);
  }
  return faceMove(n, face, from, to, clockwiseTurns(suffix));
}

function clockwiseTurns(suffix: string | undefined): Turns {
  return suffix === undefined ? 1 : suffix === "'" ? 3 : 2;
}

const POSITIVE = ["R", "U", "F"];
const NEGATIVE = ["L", "D", "B"];

export function formatMove(p: PackedMove, n: number): string {
  const { axis, lo, hi, turns } = unpack(p);
  if (lo === 0 && hi === n - 1) return "xyz"[axis] + suffixFor(4 - turns);

  const fromPositive = n - hi;
  const fromNegative = lo + 1;
  if (lo === hi && fromPositive === fromNegative) {
    return "MES"[axis] + suffixFor(axis === 2 ? 4 - turns : turns);
  }

  const positive = fromPositive <= fromNegative;
  const face = (positive ? POSITIVE : NEGATIVE)[axis];
  const from = positive ? fromPositive : fromNegative;
  const width = hi - lo + 1;
  const suffix = suffixFor(positive ? 4 - turns : turns);
  if (width === 1) return (from === 1 ? "" : from) + face + suffix;
  if (from === 1) return `${width === 2 ? "" : width}${face}w${suffix}`;
  return `${from}-${from + width - 1}${face}${suffix}`;
}

function suffixFor(clockwise: number): string {
  return clockwise === 1 ? "" : clockwise === 2 ? "2" : "'";
}

/** 20 turns per extra layer from 3×3×3 up, matching official scramble lengths. */
export function scrambleLength(n: number): number {
  return n === 2 ? 11 : 20 * (n - 2);
}

/** Leaves the middle layer of odd cubes alone so the centres stay on their home faces. */
export function scramble(n: number, random: () => number = Math.random): PackedMove[] {
  const middle = n % 2 ? (n - 1) / 2 : -1;
  const moves: PackedMove[] = [];
  let lastAxis = -1;
  let lastLayer = -1;
  let run = 0;
  while (moves.length < scrambleLength(n)) {
    const axis = Math.floor(random() * 3) as Axis;
    const layer = Math.floor(random() * n);
    if (layer === middle) continue;
    // Repeats on one axis would cancel or merge: R R', R L R, and R L on a 2×2×2.
    if (axis === lastAxis && (n === 2 || run === 2 || layer === lastLayer)) continue;
    run = axis === lastAxis ? run + 1 : 1;
    lastAxis = axis;
    lastLayer = layer;
    const turns = (1 + Math.floor(random() * 3)) as Turns;
    moves.push(pack({ axis, lo: layer, hi: layer, turns }));
  }
  return moves;
}
