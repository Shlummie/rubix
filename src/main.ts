import { MAX_SIZE, MIN_SIZE, type Axis, type Turns } from "./cube.ts";
import { Game, type Save } from "./game.ts";
import { faceMove, formatMove, pack, parseMoves } from "./moves.ts";
import { Renderer, type LayerRange } from "./renderer.ts";
import type { SolveReply, SolveRequest } from "./solver.worker.ts";
import { View, type Hit } from "./view.ts";
import { workerSource } from "./worker-source.ts" with { type: "macro" };

const FACES = ["U", "D", "L", "R", "F", "B"];
const SIZE_STOPS = [
  ...Array.from({ length: 19 }, (_, i) => i + 2),
  25, 30, 40, 50, 64, 80, 100, 128, 160, 200, 256, 320, 400, 512, 640, 800, MAX_SIZE,
];
/** Moves of history shown on screen; "Copy all" gives the rest. */
const HISTORY_SHOWN = 40;
const SHINE_MS = 1100;

function el<T extends HTMLElement>(id: string): T {
  return document.getElementById(id) as T;
}

const canvas = el<HTMLCanvasElement>("cube");
const sizeInput = el<HTMLInputElement>("size");
const sizeSlider = el<HTMLInputElement>("size-slider");
const fromInput = el<HTMLInputElement>("from");
const toInput = el<HTMLInputElement>("to");
const movesInput = el<HTMLInputElement>("moves");
const movesError = el("moves-error");
const solveButton = el<HTMLButtonElement>("solve");
const undoButton = el<HTMLButtonElement>("undo");
const redoButton = el<HTMLButtonElement>("redo");
const rewindButton = el<HTMLButtonElement>("rewind");
const copyButton = el<HTMLButtonElement>("copy");
const homeButton = el<HTMLButtonElement>("home");
const animateInput = el<HTMLInputElement>("animate");
const timeText = el("time");
const statusText = el("status");
const historyText = el("history");

const view = new View();
const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");
let renderer: Renderer;
let game: Game;
let lit: LayerRange | null = null;
let shineStart = -1;

/* Frame loop: runs only while something moves, so an idle cube costs nothing. */

let frameRequested = false;
let lastFrame = 0;

function invalidate(): void {
  if (frameRequested) return;
  frameRequested = true;
  requestAnimationFrame(frame);
}

function frame(now: number): void {
  frameRequested = false;
  if (game.animating) {
    if (lastFrame) game.tick(now - lastFrame);
    updateStatus();
    if (!game.animating) {
      updateControls();
      scheduleSave();
    }
  }
  lastFrame = game.animating ? now : 0;

  let shine = -1;
  if (shineStart >= 0) {
    shine = (now - shineStart) / SHINE_MS;
    if (shine > 1) shine = shineStart = -1;
  }
  renderer.draw(view, { spin: game.spin, lit: game.spin ? null : lit, shine });
  homeButton.hidden = view.isHome;
  if (game.animating || shineStart >= 0) invalidate();
}

/* Saves: one per size, so changing size never loses a cube. */

let saveTimer = 0;

function scheduleSave(): void {
  clearTimeout(saveTimer);
  saveTimer = window.setTimeout(() => {
    // Saving settles the cube, so wait: the frame loop saves when playback ends.
    if (!game.animating && !grab) saveNow();
  }, 400);
}

function saveNow(): void {
  clearTimeout(saveTimer);
  try {
    localStorage.setItem("rubix:size", String(game.cube.n));
    localStorage.setItem(`rubix:${game.cube.n}`, JSON.stringify(game.save()));
  } catch (error) {
    console.warn("This cube could not be saved", error);
  }
}

function loadSave(n: number): Save | null {
  try {
    return JSON.parse(localStorage.getItem(`rubix:${n}`) ?? "null");
  } catch {
    return null;
  }
}

/* Solver: runs in a worker so a million-turn solution doesn't freeze the page. */

let solver: Worker | null = null;
let solveId = 0;
let thinking = false;
/** One-off message shown until the next action. */
let notice = "";

function cancelSolve(): void {
  thinking = false;
  notice = "";
}

function requestSolve(): void {
  if (thinking || game.solving) {
    act(() => game.settle());
    return;
  }
  act(() => game.settle());
  const { cube } = game;
  if (cube.isSolved()) {
    notice = "This cube is already solved.";
    updateStatus();
    return;
  }
  if (!solver) {
    const source = new Blob([workerSource()], { type: "text/javascript" });
    solver = new Worker(URL.createObjectURL(source));
    solver.onmessage = ({ data }: MessageEvent<SolveReply>) => {
      // Turning the cube or changing size makes an answer in flight out of date.
      if (thinking && data.id === solveId) act(() => game.solve(data.moves));
    };
    solver.onerror = (e) => {
      console.error(e.message);
      solver?.terminate();
      solver = null;
      cancelSolve();
      notice = "The solver failed on this cube. Rewind still works.";
      updateControls();
      updateStatus();
    };
  }
  thinking = true;
  const stickers = cube.snapshot();
  const request: SolveRequest = { id: ++solveId, n: cube.n, stickers };
  solver.postMessage(request, [stickers.buffer]);
  updateControls();
  updateStatus();
}

/* Size */

function openSize(n: number): void {
  cancelSolve();
  game = new Game(n, loadSave(n), () => {
    if (!reducedMotion.matches) shineStart = performance.now();
  });
  game.instant = !animateInput.checked;
  renderer.setCube(game.cube);
  view.setSize(n);
  shineStart = -1;
  lit = null;
  movesError.textContent = "";

  sizeInput.value = String(n);
  const stop = SIZE_STOPS.findIndex((s) => s >= n);
  sizeSlider.value = String(stop);
  sizeSlider.setAttribute("aria-valuetext", `${n} layers`);
  el("size-detail").textContent =
    `${n} × ${n} × ${n}, ${(6 * n * n).toLocaleString("en")} stickers`;
  canvas.setAttribute("aria-label", `${n} by ${n} by ${n} cube`);
  fromInput.max = toInput.max = String(n);
  setLayers(Number(fromInput.value), Number(toInput.value));
  updateControls();
  updateStatus();
  invalidate();
}

function changeSize(n: number): void {
  if (!Number.isFinite(n)) n = game.cube.n;
  n = Math.max(MIN_SIZE, Math.min(MAX_SIZE, Math.round(n)));
  if (n === game.cube.n) {
    sizeInput.value = String(n);
    return;
  }
  saveNow();
  openSize(n);
}

/* Readouts */

function updateControls(): void {
  const { n } = game.cube;
  const { cursor, moves } = game;
  undoButton.disabled = cursor === 0;
  redoButton.disabled = cursor === moves.length;
  rewindButton.disabled = cursor === 0;
  rewindButton.textContent = game.rewinding ? "Pause" : "Rewind";
  solveButton.textContent = thinking ? "Cancel" : game.solving ? "Pause" : "Solve";
  copyButton.hidden = cursor === 0;
  const shown = moves.slice(Math.max(0, cursor - HISTORY_SHOWN), cursor);
  const hidden = cursor - shown.length;
  historyText.textContent = cursor
    ? (hidden ? `${hidden.toLocaleString("en")} earlier … ` : "") +
      shown.map((m) => formatMove(m, n)).join(" ")
    : "Turns you make appear here.";
}

let clockTimer = 0;

function updateStatus(): void {
  const { clock, time, scrambled, autoSolve } = game;
  const turns = countOf(game.turnsSinceScramble, "turn");
  timeText.hidden = thinking || clock === "off" || (clock === "ready" && time === 0);
  timeText.textContent = formatTime(time);
  let computer = "";
  if (thinking) {
    computer = "Working out a solution…";
  } else if (autoSolve) {
    const total = countOf(autoSolve.total, "turn");
    const done = autoSolve.done.toLocaleString("en");
    if (game.solving) computer = `Solving, ${done} of ${total}`;
    else if (autoSolve.done === autoSolve.total) computer = `Solved by the computer in ${total}`;
    else computer = `Stopped after ${done} of ${total}`;
  }
  const text = notice || computer || {
    off: "",
    ready: time
      ? `${turns}. The clock resumes on your next turn.`
      : `Scrambled with ${countOf(scrambled, "turn")}. The clock starts on your first.`,
    running: turns,
    solved: `Solved in ${turns}`,
  }[clock];
  if (statusText.textContent !== text) statusText.textContent = text;

  if (clock === "running" && !clockTimer) {
    clockTimer = window.setInterval(updateStatus, 100);
  } else if (clock !== "running") {
    clearInterval(clockTimer);
    clockTimer = 0;
  }
}

function countOf(count: number, noun: string): string {
  return `${count.toLocaleString("en")} ${noun}${count === 1 ? "" : "s"}`;
}

function formatTime(ms: number): string {
  const tenths = Math.floor(ms / 100);
  const seconds = `${Math.floor(tenths / 10) % 60}.${tenths % 10}`;
  const minutes = Math.floor(tenths / 600);
  if (minutes === 0) return seconds;
  if (minutes < 60) return `${minutes}:${seconds.padStart(4, "0")}`;
  return `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, "0")}:${seconds.padStart(4, "0")}`;
}

/** Runs a game action, then brings the page up to date with it. */
function act(action: () => void): void {
  shineStart = -1;
  movesError.textContent = "";
  cancelSolve();
  action();
  updateControls();
  updateStatus();
  scheduleSave();
  invalidate();
}

/* Face pad and layer range */

function setLayers(from: number, to: number): void {
  const { n } = game.cube;
  from = Math.max(1, Math.min(n, Math.round(from) || 1));
  to = Math.max(from, Math.min(n, Math.round(to) || 1));
  fromInput.value = String(from);
  toInput.value = String(to);
}

function layersFor(face: string, clockwise: Turns) {
  return faceMove(game.cube.n, face, Number(fromInput.value), Number(toInput.value), clockwise);
}

function setLit(range: LayerRange | null): void {
  lit = range;
  invalidate();
}

function buildPad(): void {
  const pad = el("pad");
  for (const clockwise of [1, 3] as const) {
    for (const face of FACES) {
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = clockwise === 1 ? face : `${face}′`;
      button.setAttribute("aria-label", `${face} ${clockwise === 1 ? "clockwise" : "counter-clockwise"}`);
      button.addEventListener("click", () =>
        act(() => game.turn(pack(layersFor(face, clockwise)))),
      );
      // Pointing at a face button picks out the layers it would turn.
      button.addEventListener("pointerenter", (e) => {
        if (e.pointerType === "mouse") setLit(layersFor(face, clockwise));
      });
      button.addEventListener("pointerleave", () => setLit(null));
      pad.append(button);
    }
  }
}

/* Pointer: drag a sticker to turn, drag elsewhere to orbit, pinch or wheel to zoom. */

/** A sticker held but not yet moved far enough to choose a layer. */
interface Grab {
  hit: Hit;
  x: number;
  y: number;
  turning: { range: LayerRange; ux: number; uy: number; pixelsPerRadian: number } | null;
  angle: number;
}

const pointers = new Map<number, { x: number; y: number }>();
let grab: Grab | null = null;
let panning = false;

function localPoint(e: PointerEvent | WheelEvent): { x: number; y: number } {
  const box = canvas.getBoundingClientRect();
  return { x: e.clientX - box.left, y: e.clientY - box.top };
}

function startTurning(g: Grab, dx: number, dy: number): void {
  const { axis: normal, sign, point, layer } = g.hit;
  const { n } = game.cube;
  let best = 0;
  for (const axis of [0, 1, 2] as const) {
    if (axis === normal) continue;
    // A turn about `axis` carries this face along axis × normal.
    const direction: [number, number, number] = [0, 0, 0];
    direction[3 - axis - normal] = (normal - axis + 3) % 3 === 1 ? sign : -sign;
    const [vx, vy] = view.screenVelocity(point, direction);
    const speed = Math.hypot(vx, vy);
    const along = Math.abs(dx * vx + dy * vy) / speed;
    if (along <= best) continue;
    best = along;
    const width = Number(toInput.value) - Number(fromInput.value) + 1;
    const lo = Math.max(0, Math.min(n - width, layer[axis] - (width >> 1)));
    g.turning = {
      range: { axis: axis as Axis, lo, hi: lo + width - 1 },
      ux: vx / speed,
      uy: vy / speed,
      // Zoomed deep into a big cube, a quarter turn shouldn't need a mile of mouse.
      pixelsPerRadian: Math.max(60, Math.min(speed, 220)),
    };
  }
}

function moveGrab(g: Grab, x: number, y: number): void {
  const dx = x - g.x;
  const dy = y - g.y;
  if (!g.turning) {
    if (Math.hypot(dx, dy) < 6) return;
    startTurning(g, dx, dy);
    cancelSolve();
    updateControls();
    updateStatus();
  }
  const t = g.turning;
  if (!t) return;
  g.angle = (dx * t.ux + dy * t.uy) / t.pixelsPerRadian;
  game.drag(t.range, g.angle);
  invalidate();
}

function releaseGrab(cancel: boolean): void {
  const g = grab;
  grab = null;
  if (!g?.turning) return;
  let quarters = Math.round(g.angle / (Math.PI / 2));
  // A short, deliberate flick is still a turn.
  if (quarters === 0 && Math.abs(g.angle) > 0.3) quarters = Math.sign(g.angle);
  act(() => game.release(cancel ? 0 : quarters));
}

canvas.addEventListener("pointerdown", (e) => {
  if (pointers.size === 2) return;
  canvas.setPointerCapture(e.pointerId);
  const p = localPoint(e);
  pointers.set(e.pointerId, p);
  canvas.classList.add("held");
  if (pointers.size === 2) {
    releaseGrab(true);
    return;
  }
  panning = e.button === 1 || (e.button === 0 && e.shiftKey);
  if (e.button !== 0 || panning) return;
  const hit = view.pick(p.x, p.y, game.cube.n);
  if (!hit) return;
  if (game.animating) act(() => game.settle());
  grab = { hit, x: p.x, y: p.y, turning: null, angle: 0 };
});

canvas.addEventListener("pointermove", (e) => {
  const p = localPoint(e);
  const previous = pointers.get(e.pointerId);
  if (!previous) {
    canvas.classList.toggle("on-cube", view.pick(p.x, p.y, game.cube.n) !== null);
    return;
  }
  if (pointers.size === 2) {
    const other = [...pointers].find(([id]) => id !== e.pointerId)![1];
    const before = Math.hypot(previous.x - other.x, previous.y - other.y);
    const after = Math.hypot(p.x - other.x, p.y - other.y);
    view.pan((p.x - previous.x) / 2, (p.y - previous.y) / 2);
    if (before > 0) view.zoomAt(after / before, (p.x + other.x) / 2, (p.y + other.y) / 2);
    invalidate();
  } else if (grab) {
    moveGrab(grab, p.x, p.y);
  } else {
    const dx = p.x - previous.x;
    const dy = p.y - previous.y;
    if (panning) view.pan(dx, dy);
    else view.orbit(dx, dy);
    invalidate();
  }
  pointers.set(e.pointerId, p);
});

function endPointer(e: PointerEvent): void {
  if (!pointers.delete(e.pointerId)) return;
  releaseGrab(e.type === "pointercancel");
  if (pointers.size === 0) canvas.classList.remove("held");
}
canvas.addEventListener("pointerup", endPointer);
canvas.addEventListener("pointercancel", endPointer);
canvas.addEventListener("contextmenu", (e) => e.preventDefault());

canvas.addEventListener(
  "wheel",
  (e) => {
    e.preventDefault();
    const { x, y } = localPoint(e);
    const pixels = e.deltaMode === WheelEvent.DOM_DELTA_LINE ? e.deltaY * 33 : e.deltaY;
    // Trackpad pinches arrive as ctrl+wheel with much smaller steps.
    view.zoomAt(Math.exp(-pixels * (e.ctrlKey ? 0.01 : 0.0018)), x, y);
    invalidate();
  },
  { passive: false },
);

/* Keyboard */

const ORBIT_KEYS: Record<string, [number, number]> = {
  ArrowLeft: [-60, 0],
  ArrowRight: [60, 0],
  ArrowUp: [0, -60],
  ArrowDown: [0, 60],
};

window.addEventListener("keydown", (e) => {
  const target = e.target as HTMLElement;
  const typing = target instanceof HTMLInputElement && target.type !== "range";
  if (typing || e.altKey) return;
  const key = e.key.toLowerCase();

  if (e.ctrlKey || e.metaKey) {
    if (key !== "z" && key !== "y") return;
    e.preventDefault();
    act(() => (key === "y" || e.shiftKey ? game.redo() : game.undo()));
    return;
  }
  if (FACES.includes(key.toUpperCase())) {
    if (e.repeat) return;
    act(() => game.turn(pack(layersFor(key.toUpperCase(), e.shiftKey ? 3 : 1))));
    return;
  }
  if (key === "[" || key === "]") {
    const from = Number(fromInput.value);
    const to = Number(toInput.value);
    const step = key === "]" ? 1 : -1;
    if (from + step >= 1 && to + step <= game.cube.n) setLayers(from + step, to + step);
    return;
  }
  const orbit = ORBIT_KEYS[e.key];
  if (orbit && !(target instanceof HTMLInputElement)) {
    e.preventDefault();
    view.orbit(...orbit);
    invalidate();
  }
});

/* Panel */

sizeSlider.max = String(SIZE_STOPS.length - 1);
sizeSlider.addEventListener("input", () => changeSize(SIZE_STOPS[Number(sizeSlider.value)]));
sizeInput.addEventListener("change", () => changeSize(sizeInput.valueAsNumber));
sizeInput.addEventListener("keydown", (e) => {
  if (e.key === "Enter") sizeInput.blur();
});

el("scramble").addEventListener("click", () => act(() => game.scramble()));
solveButton.addEventListener("click", requestSolve);
undoButton.addEventListener("click", () => act(() => game.undo()));
redoButton.addEventListener("click", () => act(() => game.redo()));
rewindButton.addEventListener("click", () => act(() => game.rewind()));
homeButton.addEventListener("click", () => {
  view.home();
  invalidate();
});

fromInput.addEventListener("change", () => {
  const from = Number(fromInput.value);
  setLayers(from, Math.max(from, Number(toInput.value)));
});
toInput.addEventListener("change", () => {
  const to = Math.max(1, Number(toInput.value));
  setLayers(Math.min(to, Number(fromInput.value)), to);
});

el("moves-form").addEventListener("submit", (e) => {
  e.preventDefault();
  movesError.textContent = "";
  try {
    const moves = parseMoves(movesInput.value, game.cube.n);
    if (moves.length) act(() => game.run(moves));
  } catch (error) {
    movesError.textContent = (error as Error).message;
  }
});
movesInput.addEventListener("input", () => (movesError.textContent = ""));

copyButton.addEventListener("click", async () => {
  const { n } = game.cube;
  const text = game.moves.slice(0, game.cursor).map((m) => formatMove(m, n)).join(" ");
  try {
    await navigator.clipboard.writeText(text);
    copyButton.textContent = "Copied";
  } catch {
    copyButton.textContent = "Copy blocked by browser";
  }
  setTimeout(() => (copyButton.textContent = "Copy all"), 1600);
});

// Turning is the point of the page, so it follows this switch rather than the
// system's reduced-motion setting, which only drops the decorative shine.
animateInput.addEventListener("change", () => {
  game.instant = !animateInput.checked;
  localStorage.setItem("rubix:animate", animateInput.checked ? "on" : "off");
});
window.addEventListener("pagehide", saveNow);

/* Start */

function start(): void {
  try {
    renderer = new Renderer(canvas, invalidate);
  } catch (error) {
    console.error(error);
    el("hint").textContent =
      "This browser can't draw the cube because WebGL 2 is off. Turn on hardware acceleration and reload.";
    return;
  }
  buildPad();
  animateInput.checked = localStorage.getItem("rubix:animate") !== "off";
  const n = Number(localStorage.getItem("rubix:size"));
  openSize(n >= MIN_SIZE && n <= MAX_SIZE ? n : 3);
  new ResizeObserver(([entry]) => {
    view.width = entry.contentRect.width;
    view.height = entry.contentRect.height;
    view.pan(0, 0);
    invalidate();
  }).observe(canvas);
}

start();
