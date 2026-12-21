import type { Axis, Cube } from "./cube.ts";
import type { View } from "./view.ts";

/** Sticker colours in face order R L U D F B, as sRGB hex. */
const STICKERS = [0xc8102e, 0xff6a13, 0xf6f4ef, 0xffd21f, 0x00a651, 0x0b4fc4];
/** The same colours as little-endian RGBA pixels. */
const PIXELS = STICKERS.map(
  (c) => (0xff000000 | ((c & 0xff) << 16) | (c & 0xff00) | (c >> 16)) >>> 0,
);

export interface LayerRange {
  axis: Axis;
  lo: number;
  hi: number;
}

/** The layers in motion and how far they have turned, in radians. */
export interface Spin extends LayerRange {
  angle: number;
}

export interface Frame {
  spin: Spin | null;
  /** Layers to pick out by dimming the rest. */
  lit: LayerRange | null;
  /** Position of the solved shine, 0..1, or -1 for none. */
  shine: number;
}

// One box is 36 vertices built from gl_VertexID. A still cube is one box and a
// turning cube is at most three (layers below, turning, above), whatever its size.
const VERTEX = `#version 300 es
precision highp float;
uniform float uN;
uniform vec3 uMin, uMax;
uniform int uAxis;
uniform vec2 uSpin;
uniform mat3 uRotation;
uniform vec4 uProjection;
uniform float uDistance;
uniform int uFaceTurns[6];
out vec2 vUv;
out vec2 vStored;
out vec3 vCell;
out vec3 vEye;
flat out int vFace;
flat out int vCut;
flat out vec3 vTangentU, vTangentV, vNormal;

const vec2 CORNERS[6] = vec2[6](
  vec2(0, 0), vec2(1, 0), vec2(1, 1), vec2(0, 0), vec2(1, 1), vec2(0, 1));

vec3 spin(vec3 p) {
  int b = (uAxis + 1) % 3, c = (uAxis + 2) % 3;
  vec3 q = p;
  q[b] = p[b] * uSpin.x - p[c] * uSpin.y;
  q[c] = p[b] * uSpin.y + p[c] * uSpin.x;
  return q;
}

void main() {
  int face = gl_VertexID / 6;
  int a = face / 2, b = (a + 1) % 3, c = (a + 2) % 3;
  bool negative = (face & 1) == 1;
  vec2 corner = CORNERS[gl_VertexID % 6];
  if (negative) corner = corner.yx;

  vec3 cell;
  cell[a] = negative ? uMin[a] : uMax[a];
  cell[b] = mix(uMin[b], uMax[b], corner.x);
  cell[c] = mix(uMin[c], uMax[c], corner.y);
  vec3 u = vec3(0), v = vec3(0), n = vec3(0);
  u[b] = 1.0;
  v[c] = 1.0;
  n[a] = negative ? -1.0 : 1.0;

  vFace = face;
  vCut = (negative ? cell[a] > 0.0 : cell[a] < uN) ? 1 : 0;
  vUv = vec2(cell[b], cell[c]);
  // Undo the face's quarter turns to find where its stickers are stored.
  int turns = uFaceTurns[face];
  vStored = turns == 0 ? vUv
    : turns == 1 ? vec2(vUv.y, uN - vUv.x)
    : turns == 2 ? uN - vUv
    : vec2(uN - vUv.y, vUv.x);
  vCell = cell;
  vTangentU = uRotation * spin(u);
  vTangentV = uRotation * spin(v);
  vNormal = uRotation * spin(n);
  vEye = uRotation * spin(cell * 2.0 / uN - 1.0);

  float depth = uDistance - vEye.z;
  // Near and far planes hug the cube's bounding sphere.
  float near = uDistance - 1.8, far = uDistance + 1.8;
  gl_Position = vec4(
    vEye.xy * uProjection.xy + uProjection.zw * depth,
    ((far + near) * depth - 2.0 * far * near) / (far - near), depth);
}`;

const FRAGMENT = `#version 300 es
precision highp float;
precision highp sampler2DArray;
uniform sampler2DArray uStickers;
uniform float uN;
uniform float uDistance;
uniform ivec3 uLit;
uniform float uShine;
in vec2 vUv;
in vec2 vStored;
in vec3 vCell;
in vec3 vEye;
flat in int vFace;
flat in int vCut;
flat in vec3 vTangentU, vTangentV, vNormal;
out vec4 color;

const vec3 KEY = vec3(-0.36, 0.68, 0.64);
const vec3 PLASTIC = vec3(0.012, 0.011, 0.014);

float roundedBox(vec2 p, float halfSize, float radius) {
  vec2 d = abs(p) - halfSize + radius;
  return length(max(d, 0.0)) + min(max(d.x, d.y), 0.0) - radius;
}

void main() {
  vec3 toEye = normalize(vec3(0, 0, uDistance) - vEye);
  vec3 normal = vNormal;
  vec3 albedo = PLASTIC;
  float sticker = 0.0;

  if (vCut == 0) {
    vec2 cell = fract(vUv) - 0.5;
    // Cells per pixel: past about half a cell, detail gives way to its average.
    float footprint = max(fwidth(vUv.x), fwidth(vUv.y));
    float far = smoothstep(0.12, 0.45, footprint);

    vec2 edge = sign(cell) * smoothstep(0.42, 0.5, abs(cell));
    vec2 lip = sign(cell) * smoothstep(0.37, 0.445, abs(cell)) * 0.35;
    float inside = clamp(0.5 - roundedBox(cell, 0.44, 0.1) / max(footprint, 1e-5), 0.0, 1.0);
    vec2 tilt = mix(edge, lip, inside) * (1.0 - far);
    normal = normalize(vNormal + vTangentU * tilt.x + vTangentV * tilt.y);

    // Anisotropic filtering makes some drivers blend magnified texels, so hold the
    // sample at the texel centre except within a pixel of the seam between two.
    vec2 seam = floor(vStored + 0.5);
    vec2 texel = seam + clamp((vStored - seam) / max(footprint, 1e-5), -0.5, 0.5);
    vec3 paint = textureGrad(
      uStickers, vec3(texel / uN, float(vFace)), dFdx(vStored) / uN, dFdy(vStored) / uN).rgb;

    sticker = mix(inside, 0.86, far);
    albedo = mix(PLASTIC, paint, sticker);
  }

  float diffuse = max(dot(normal, KEY), 0.0);
  float sky = 0.5 + 0.5 * normal.y;
  vec3 lit = albedo * (0.5 + 0.2 * sky + 0.55 * diffuse);
  float gloss = pow(max(dot(reflect(-toEye, normal), KEY), 0.0), 26.0);
  lit += gloss * mix(0.1, 0.16, sticker);

  if (uLit.x >= 0) {
    float layer = clamp(vCell[uLit.x], 0.001, uN - 0.001);
    if (layer < float(uLit.y) || layer > float(uLit.z + 1)) {
      lit = mix(lit, vec3(dot(lit, vec3(0.2, 0.7, 0.1))), 0.35) * 0.22;
    }
  }
  if (uShine >= 0.0) {
    float band = (vEye.y - vEye.x * 0.5) - mix(2.6, -2.6, uShine);
    lit += exp(-band * band * 7.0) * 0.55 * sticker;
  }

  lit = min(lit, 1.0);
  color = vec4(mix(lit * 12.92, 1.055 * pow(lit, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, lit)), 1);
}`;

const UNIFORMS = [
  "uN", "uMin", "uMax", "uAxis", "uSpin", "uRotation", "uProjection", "uDistance", "uLit", "uShine",
  "uFaceTurns",
] as const;
type Uniforms = Record<(typeof UNIFORMS)[number], WebGLUniformLocation | null>;

export class Renderer {
  private readonly gl: WebGL2RenderingContext;
  private uniforms!: Uniforms;
  private texture: WebGLTexture | null = null;
  private cube: Cube | null = null;
  private staging = new Uint32Array(0);
  private readonly min = new Float32Array(3);
  private readonly max = new Float32Array(3);

  /** Throws when WebGL 2 is unavailable. */
  constructor(private readonly canvas: HTMLCanvasElement, onRestored: () => void) {
    const gl = canvas.getContext("webgl2", { antialias: true, powerPreference: "high-performance" });
    if (!gl) throw new Error("WebGL 2 is unavailable");
    this.gl = gl;
    this.init();
    canvas.addEventListener("webglcontextlost", (e) => e.preventDefault());
    canvas.addEventListener("webglcontextrestored", () => {
      this.init();
      this.texture = null;
      if (this.cube) this.setCube(this.cube);
      onRestored();
    });
  }

  setCube(cube: Cube): void {
    const { gl } = this;
    const { n } = cube;
    this.cube = cube;
    this.staging = new Uint32Array(n * n);
    cube.markAllDirty();

    gl.deleteTexture(this.texture);
    this.texture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.texture);
    gl.texStorage3D(gl.TEXTURE_2D_ARRAY, Math.floor(Math.log2(n)) + 1, gl.SRGB8_ALPHA8, n, n, 6);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    const aniso = gl.getExtension("EXT_texture_filter_anisotropic");
    if (aniso) gl.texParameterf(gl.TEXTURE_2D_ARRAY, aniso.TEXTURE_MAX_ANISOTROPY_EXT, 8);
  }

  draw(view: View, { spin, lit, shine }: Frame): void {
    const { gl, canvas, cube, uniforms: u } = this;
    if (!cube || gl.isContextLost()) return;
    this.upload(cube);

    const ratio = devicePixelRatio;
    const width = Math.round(view.width * ratio);
    const height = Math.round(view.height * ratio);
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
    }
    gl.viewport(0, 0, width, height);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);

    const { n } = cube;
    const f = view.focal;
    gl.uniform1f(u.uN, n);
    gl.uniform1f(u.uDistance, view.distance);
    gl.uniformMatrix3fv(u.uRotation, false, view.rotation);
    gl.uniform4f(
      u.uProjection,
      (2 * f) / view.width,
      (2 * f) / view.height,
      (2 * view.panX) / view.width,
      (-2 * view.panY) / view.height,
    );
    gl.uniform3i(u.uLit, lit ? lit.axis : -1, lit?.lo ?? 0, lit?.hi ?? 0);
    gl.uniform1f(u.uShine, shine);
    gl.uniform1iv(u.uFaceTurns, cube.faceTurns);

    if (!spin) {
      this.box(0, 0, n, 0);
      return;
    }
    if (spin.lo > 0) this.box(spin.axis, 0, spin.lo, 0);
    this.box(spin.axis, spin.lo, spin.hi + 1, spin.angle);
    if (spin.hi < n - 1) this.box(spin.axis, spin.hi + 1, n, 0);
  }

  /** Draws layers from..to (exclusive) along `axis`, turned by `angle`. */
  private box(axis: Axis, from: number, to: number, angle: number): void {
    const { gl, uniforms: u, min, max } = this;
    min.fill(0);
    max.fill(this.cube!.n);
    min[axis] = from;
    max[axis] = to;
    gl.uniform3fv(u.uMin, min);
    gl.uniform3fv(u.uMax, max);
    gl.uniform1i(u.uAxis, axis);
    gl.uniform2f(u.uSpin, Math.cos(angle), Math.sin(angle));
    gl.drawArrays(gl.TRIANGLES, 0, 36);
  }

  /** Sends only the rectangles that changed since the last frame. */
  private upload({ n, cells, dirty }: Cube): void {
    const { gl, staging } = this;
    let changed = false;
    for (let face = 0; face < 6; face++) {
      const [u0, v0, u1, v1] = dirty.subarray(face * 4, face * 4 + 4);
      if (u0 >= u1) continue;
      const base = face * n * n;
      let k = 0;
      for (let v = v0; v < v1; v++) {
        for (let i = base + v * n + u0, end = base + v * n + u1; i < end; i++) {
          staging[k++] = PIXELS[cells[i]];
        }
      }
      gl.texSubImage3D(
        gl.TEXTURE_2D_ARRAY, 0, u0, v0, face, u1 - u0, v1 - v0, 1,
        gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(staging.buffer, 0, k * 4),
      );
      changed = true;
    }
    if (!changed) return;
    dirty.fill(0);
    gl.generateMipmap(gl.TEXTURE_2D_ARRAY);
  }

  private init(): void {
    const { gl } = this;
    const program = gl.createProgram();
    for (const [type, source] of [
      [gl.VERTEX_SHADER, VERTEX],
      [gl.FRAGMENT_SHADER, FRAGMENT],
    ] as const) {
      const shader = gl.createShader(type)!;
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      gl.attachShader(program, shader);
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS) && !gl.isContextLost()) {
        throw new Error(gl.getShaderInfoLog(shader) ?? "Shader failed to compile");
      }
    }
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS) && !gl.isContextLost()) {
      throw new Error(gl.getProgramInfoLog(program) ?? "Program failed to link");
    }
    gl.useProgram(program);
    this.uniforms = Object.fromEntries(
      UNIFORMS.map((name) => [name, gl.getUniformLocation(program, name)]),
    ) as Uniforms;
    gl.enable(gl.DEPTH_TEST);
    gl.enable(gl.CULL_FACE);
    gl.clearColor(0, 0, 0, 0);
  }
}
