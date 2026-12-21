import type { Axis } from "./cube.ts";

/** Eye distance from the cube's centre; the cube spans -1..1. */
const DISTANCE = 7;
const MAX_PITCH = 1.45;
const HOME_YAW = -0.62;
const HOME_PITCH = 0.5;

type Vec3 = [number, number, number];

export interface Hit {
  /** Axis of the face that was hit. */
  axis: Axis;
  /** Layer index under the point along each axis. */
  layer: Vec3;
  /** Hit position in cube space. */
  point: Vec3;
  sign: 1 | -1;
}

/**
 * Orbits the cube. Zoom scales the projected image rather than moving the eye, so
 * it can go deep into a large cube without clipping and stay fixed on the cursor.
 */
export class View {
  width = 1;
  height = 1;
  yaw = HOME_YAW;
  pitch = HOME_PITCH;
  zoom = 1;
  panX = 0;
  panY = 0;
  maxZoom = 1;
  /** Column-major cube-to-eye rotation. */
  readonly rotation = new Float32Array(9);

  constructor() {
    this.updateRotation();
  }

  /** Pixels per unit of x / depth at the current zoom. */
  get focal(): number {
    const radius = Math.min(this.width, this.height) / 2;
    return (radius * this.zoom * Math.sqrt(DISTANCE * DISTANCE - 3)) / Math.sqrt(3);
  }

  get distance(): number {
    return DISTANCE;
  }

  get isHome(): boolean {
    return this.zoom === 1 && this.yaw === HOME_YAW && this.pitch === HOME_PITCH;
  }

  home(): void {
    this.yaw = HOME_YAW;
    this.pitch = HOME_PITCH;
    this.zoom = 1;
    this.panX = this.panY = 0;
    this.updateRotation();
  }

  setSize(n: number): void {
    this.maxZoom = Math.max(3, n / 2);
    this.zoomAt(1, this.width / 2, this.height / 2);
  }

  orbit(dx: number, dy: number): void {
    const rate = 4 / (Math.min(this.width, this.height) * this.zoom);
    this.yaw += dx * rate;
    this.pitch = Math.max(-MAX_PITCH, Math.min(MAX_PITCH, this.pitch + dy * rate));
    this.updateRotation();
  }

  pan(dx: number, dy: number): void {
    this.panX += dx;
    this.panY += dy;
    this.clampPan();
  }

  /** Zooms by `factor`, keeping the image under (x, y) in place. */
  zoomAt(factor: number, x: number, y: number): void {
    const zoom = Math.max(1, Math.min(this.maxZoom, this.zoom * factor));
    const applied = zoom / this.zoom;
    const cx = x - this.width / 2;
    const cy = y - this.height / 2;
    this.panX = cx - (cx - this.panX) * applied;
    this.panY = cy - (cy - this.panY) * applied;
    this.zoom = zoom;
    this.clampPan();
  }

  pick(x: number, y: number, n: number): Hit | null {
    const f = this.focal;
    const origin = this.toCube(0, 0, DISTANCE);
    const ray = this.toCube(
      (x - this.width / 2 - this.panX) / f,
      -(y - this.height / 2 - this.panY) / f,
      -1,
    );
    let near = -Infinity;
    let far = Infinity;
    let axis: Axis = 0;
    for (const a of [0, 1, 2] as const) {
      const t1 = (-1 - origin[a]) / ray[a];
      const t2 = (1 - origin[a]) / ray[a];
      const enter = Math.min(t1, t2);
      if (enter > near) {
        near = enter;
        axis = a;
      }
      far = Math.min(far, Math.max(t1, t2));
    }
    if (near > far) return null;
    const point = origin.map((o, a) => o + ray[a] * near) as Vec3;
    const layer = point.map((p) =>
      Math.max(0, Math.min(n - 1, Math.floor(((p + 1) / 2) * n))),
    ) as Vec3;
    return { axis, layer, point, sign: ray[axis] < 0 ? 1 : -1 };
  }

  /** Screen movement, in pixels, per unit moved from `point` along `direction`. */
  screenVelocity(point: Vec3, direction: Vec3): [number, number] {
    const [x, y, z] = this.toEye(point);
    const [dx, dy, dz] = this.toEye(direction);
    const depth = DISTANCE - z;
    const f = this.focal;
    return [(f * (dx * depth + x * dz)) / depth ** 2, (-f * (dy * depth + y * dz)) / depth ** 2];
  }

  private clampPan(): void {
    const reach = ((this.zoom - 1) * Math.min(this.width, this.height)) / 2;
    this.panX = Math.max(-reach, Math.min(reach, this.panX));
    this.panY = Math.max(-reach, Math.min(reach, this.panY));
  }

  private toEye([x, y, z]: Vec3): Vec3 {
    const r = this.rotation;
    return [
      r[0] * x + r[3] * y + r[6] * z,
      r[1] * x + r[4] * y + r[7] * z,
      r[2] * x + r[5] * y + r[8] * z,
    ];
  }

  private toCube(x: number, y: number, z: number): Vec3 {
    const r = this.rotation;
    return [
      r[0] * x + r[1] * y + r[2] * z,
      r[3] * x + r[4] * y + r[5] * z,
      r[6] * x + r[7] * y + r[8] * z,
    ];
  }

  private updateRotation(): void {
    const cy = Math.cos(this.yaw);
    const sy = Math.sin(this.yaw);
    const cp = Math.cos(this.pitch);
    const sp = Math.sin(this.pitch);
    this.rotation.set([cy, sp * sy, -cp * sy, 0, cp, sp, sy, -sp * cy, cp * cy]);
  }
}
