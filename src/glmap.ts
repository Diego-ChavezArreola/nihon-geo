// WebGL2 renderer for the map: polygons are triangulated once (in the mesh workers) and uploaded per
// prefecture, so a frame is a handful of draw calls regardless of how detailed the borders are.
import type { Mesh } from './mesh';

export type { Mesh };
type Range = [number, number]; // [first index, count]
type RGBA = [number, number, number, number];
/** Drawn before the land: the sea's depth bands and the neighbouring countries (one group, a colour per part). The
 *  inset gets its own copy, moved like the inset prefecture, over a cleared patch of background. */
export interface GLUnder { group: GLGroup; parts: { id: string; color: RGBA }[]; inset?: { xf: [number, number, number]; clip: [number, number, number, number]; bg: RGBA }; /** soft edge: centre x, y and radii (map units) */ fade?: [number, number, number, number] }

export interface GLGroupInput {
  context: { id: string; mesh: Mesh }[];
  regions: { id: string; mesh: Mesh }[];
  outlines: Mesh[];
}
export interface GLGroup {
  vao: WebGLVertexArrayObject;
  vbo: WebGLBuffer;
  ebo: WebGLBuffer;
  ctxTri: Range; regTri: Range; ctxLine: Range; regLine: Range; outLine: Range;
  feat: Map<string, Range>;
  /** drawn moved: x·s + ox (map units; 沖縄 as an inset); set by the map view before each frame */
  xf?: [number, number, number];
  /** clip to this screen rect (CSS px: x0, y0, x1, y1) */
  clip?: [number, number, number, number];
}

const VS = `#version 300 es
in vec2 a_pos;
uniform vec3 u_t;    // scale, tx, ty (device px)
uniform vec2 u_res;  // canvas size (device px)
uniform vec2 u_off;  // extra offset (device px) for thicker lines
out vec2 v_map;      // map units, for the sea's soft edge
void main() {
  v_map = a_pos;
  vec2 p = a_pos * u_t.x + u_t.yz + u_off;
  gl_Position = vec4(p.x / u_res.x * 2.0 - 1.0, 1.0 - p.y / u_res.y * 2.0, 0.0, 1.0);
}`;
const FS = `#version 300 es
precision highp float;
uniform vec4 u_color;
uniform vec4 u_fade; // centre (map units), 1 / radii: the sea fades out on an ellipse instead of ending at its data's edge
in vec2 v_map;
out vec4 o;
void main() {
  float a = u_color.a;
  if (u_fade.z > 0.0) a *= 1.0 - smoothstep(0.52, 1.0, length((v_map - u_fade.xy) * u_fade.zw));
  o = vec4(u_color.rgb * a, a);
}`;

export class GLRenderer {
  readonly gl: WebGL2RenderingContext;
  /** true when the browser runs WebGL on the CPU (hardware acceleration off) */
  readonly software: boolean;
  private prog: WebGLProgram;
  private uT: WebGLUniformLocation;
  private uRes: WebGLUniformLocation;
  private uOff: WebGLUniformLocation;
  private uColor: WebGLUniformLocation;
  private uFade: WebGLUniformLocation;
  private aPos: number;

  static create(canvas: HTMLCanvasElement): GLRenderer | null {
    try {
      const gl = canvas.getContext('webgl2', { antialias: true, premultipliedAlpha: true, alpha: true, preserveDrawingBuffer: false, powerPreference: 'high-performance' });
      return gl ? new GLRenderer(gl) : null;
    } catch {
      return null;
    }
  }

  private constructor(gl: WebGL2RenderingContext) {
    this.gl = gl;
    const dbg = gl.getExtension('WEBGL_debug_renderer_info');
    const name = String(gl.getParameter(dbg ? dbg.UNMASKED_RENDERER_WEBGL : gl.RENDERER));
    this.software = /swiftshader|llvmpipe|softpipe|software|basic render/i.test(name);
    const sh = (type: number, src: string) => {
      const s = gl.createShader(type)!;
      gl.shaderSource(s, src);
      gl.compileShader(s);
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) ?? 'shader');
      return s;
    };
    const p = gl.createProgram()!;
    gl.attachShader(p, sh(gl.VERTEX_SHADER, VS));
    gl.attachShader(p, sh(gl.FRAGMENT_SHADER, FS));
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p) ?? 'link');
    this.prog = p;
    this.uT = gl.getUniformLocation(p, 'u_t')!;
    this.uRes = gl.getUniformLocation(p, 'u_res')!;
    this.uOff = gl.getUniformLocation(p, 'u_off')!;
    this.uColor = gl.getUniformLocation(p, 'u_color')!;
    this.uFade = gl.getUniformLocation(p, 'u_fade')!;
    this.aPos = gl.getAttribLocation(p, 'a_pos');
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  }

  buildGroup(input: GLGroupInput, old?: GLGroup): GLGroup {
    const gl = this.gl;
    if (old) this.freeGroup(old);
    let nv = 0, nt = 0, nl = 0;
    for (const f of [...input.context, ...input.regions]) { nv += f.mesh.v.length; nt += f.mesh.t.length; nl += f.mesh.l.length; }
    for (const m of input.outlines) { nv += m.v.length; nl += m.l.length; }
    const verts = new Float32Array(nv);
    const idx = new Uint32Array(nt + nl);
    let vo = 0, io = 0;
    const feat = new Map<string, Range>();
    const putTris = (list: { id: string; mesh: Mesh }[], vbase: number[]): Range => {
      const start = io;
      list.forEach((f, i) => {
        const b = vbase[i];
        const s = io;
        for (let j = 0; j < f.mesh.t.length; j++) idx[io++] = f.mesh.t[j] + b;
        feat.set(f.id, [s, io - s]);
      });
      return [start, io - start];
    };
    const putVerts = (m: Mesh) => { const b = vo / 2; verts.set(m.v, vo); vo += m.v.length; return b; };
    const ctxBase = input.context.map((f) => putVerts(f.mesh));
    const regBase = input.regions.map((f) => putVerts(f.mesh));
    const outBase = input.outlines.map((m) => putVerts(m));
    const ctxTri = putTris(input.context, ctxBase);
    const regTri = putTris(input.regions, regBase);
    const putLines = (meshes: Mesh[], bases: number[]): Range => {
      const start = io;
      meshes.forEach((m, i) => { for (let j = 0; j < m.l.length; j++) idx[io++] = m.l[j] + bases[i]; });
      return [start, io - start];
    };
    const ctxLine = putLines(input.context.map((f) => f.mesh), ctxBase);
    const regLine = putLines(input.regions.map((f) => f.mesh), regBase);
    const outLine = putLines(input.outlines, outBase);

    const vao = gl.createVertexArray()!;
    gl.bindVertexArray(vao);
    const vbo = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    gl.bufferData(gl.ARRAY_BUFFER, verts, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(this.aPos);
    gl.vertexAttribPointer(this.aPos, 2, gl.FLOAT, false, 0, 0);
    const ebo = gl.createBuffer()!;
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ebo);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, idx, gl.STATIC_DRAW);
    gl.bindVertexArray(null);
    return { vao, vbo, ebo, ctxTri, regTri, ctxLine, regLine, outLine, feat };
  }

  freeGroup(g: GLGroup): void {
    const gl = this.gl;
    gl.deleteVertexArray(g.vao);
    gl.deleteBuffer(g.vbo);
    gl.deleteBuffer(g.ebo);
  }

  render(
    view: { k: number; x: number; y: number; dpr: number; w: number; h: number },
    groups: GLGroup[],
    specials: { group: GLGroup; id: string; color: RGBA }[],
    colors: { context: RGBA; land: RGBA; border: RGBA; outline: RGBA },
    /** draw into this screen rect only (CSS px), over a `bg` fill, at the real positions (a lens) */
    lens?: { rect: [number, number, number, number]; bg: RGBA },
    under?: GLUnder,
  ): void {
    const gl = this.gl;
    const { k, x, y, dpr, w, h } = view;
    gl.viewport(0, 0, w, h);
    if (lens) {
      const [x0, y0, x1, y1] = lens.rect;
      gl.enable(gl.SCISSOR_TEST);
      gl.scissor(Math.floor(x0 * dpr), Math.floor(h - y1 * dpr), Math.ceil((x1 - x0) * dpr), Math.ceil((y1 - y0) * dpr));
      gl.clearColor(lens.bg[0], lens.bg[1], lens.bg[2], 1);
    } else gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.useProgram(this.prog);
    gl.uniform2f(this.uRes, w, h);
    gl.uniform2f(this.uOff, 0, 0);
    gl.uniform4f(this.uFade, 0, 0, 0, 0);
    const draw = (mode: number, r: Range) => { if (r[1]) gl.drawElements(mode, r[1], gl.UNSIGNED_INT, r[0] * 4); };
    // per group: the view transform, plus the group's own shift (if any)
    let cur: GLGroup['xf'] | null = null;
    let curClip: GLGroup['clip'] | null = null;
    const use = (g: GLGroup) => {
      gl.bindVertexArray(g.vao);
      if (lens) {
        if (cur === null) { cur = undefined; gl.uniform3f(this.uT, k * dpr, x * dpr, y * dpr); }
        return;
      }
      if (g.xf !== cur) {
        cur = g.xf;
        const [ox, oy, s] = g.xf ?? [0, 0, 1];
        gl.uniform3f(this.uT, k * s * dpr, (x + ox * k) * dpr, (y + oy * k) * dpr);
      }
      if (g.clip !== curClip) {
        curClip = g.clip;
        if (g.clip) {
          const [x0, y0, x1, y1] = g.clip;
          gl.enable(gl.SCISSOR_TEST);
          gl.scissor(Math.floor(x0 * dpr), Math.floor(h - y1 * dpr), Math.ceil((x1 - x0) * dpr), Math.ceil((y1 - y0) * dpr));
        } else gl.disable(gl.SCISSOR_TEST);
      }
    };

    if (under) {
      if (under.fade) { const [cx, cy, rx, ry] = under.fade; gl.uniform4f(this.uFade, cx, cy, 1 / rx, 1 / ry); }
      const parts = () => { for (const p of under.parts) { const r = under.group.feat.get(p.id); if (!r) continue; gl.uniform4fv(this.uColor, p.color); draw(gl.TRIANGLES, r); } };
      under.group.xf = undefined;
      under.group.clip = undefined;
      use(under.group);
      parts();
      if (under.inset && !lens) {
        const [x0, y0, x1, y1] = under.inset.clip;
        const bg = under.inset.bg;
        gl.enable(gl.SCISSOR_TEST);
        gl.scissor(Math.floor(x0 * dpr), Math.floor(h - y1 * dpr), Math.ceil((x1 - x0) * dpr), Math.ceil((y1 - y0) * dpr));
        gl.clearColor(bg[0], bg[1], bg[2], 1);
        gl.clear(gl.COLOR_BUFFER_BIT);
        under.group.xf = under.inset.xf;
        under.group.clip = under.inset.clip;
        use(under.group);
        parts();
        under.group.xf = undefined;
        under.group.clip = undefined;
      }
      gl.uniform4f(this.uFade, 0, 0, 0, 0);
    }
    for (const g of groups) {
      use(g);
      gl.uniform4fv(this.uColor, colors.context);
      draw(gl.TRIANGLES, g.ctxTri);
      gl.uniform4fv(this.uColor, colors.land);
      draw(gl.TRIANGLES, g.regTri);
    }
    for (const s of specials) {
      const r = s.group.feat.get(s.id);
      if (!r) continue;
      use(s.group);
      gl.uniform4fv(this.uColor, s.color);
      draw(gl.TRIANGLES, r);
    }
    // borders: 1 device px, doubled on HiDPI so they stay visible
    const passes = dpr >= 1.5 ? [[0, 0], [0.6, 0.6]] : [[0, 0]];
    gl.uniform4fv(this.uColor, colors.border);
    for (const [ox, oy] of passes) {
      gl.uniform2f(this.uOff, ox, oy);
      for (const g of groups) { use(g); draw(gl.LINES, g.ctxLine); draw(gl.LINES, g.regLine); }
    }
    gl.uniform4fv(this.uColor, colors.outline);
    for (const [ox, oy] of [[0, 0], [0.9, 0], [0, 0.9]]) {
      gl.uniform2f(this.uOff, ox * dpr, oy * dpr);
      for (const g of groups) { use(g); draw(gl.LINES, g.outLine); }
    }
    gl.disable(gl.SCISSOR_TEST);
    gl.bindVertexArray(null);
  }
}
