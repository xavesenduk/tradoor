// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/**
 * The Spaghetti Chart's lines on the graphics chip. Every close held is there
 * already, a picture a bar wide and a market high: a frame sends eight numbers
 * a line and the chip works out where each piece of it stands, so a drag or a
 * zoom sends no points at all. One context for every chart, as browsers allow
 * a page few; each frame is copied onto its chart's own canvas.
 */
const VERTEX = `#version 300 es
precision highp float;precision highp sampler2D;
uniform sampler2D cells,lines;uniform vec4 at;uniform vec2 size;uniform ivec4 run;uniform int parts;
out vec2 pos;flat out vec2 shape;flat out vec3 tint;
void main(){
int line=gl_InstanceID/parts,i=(gl_InstanceID-line*parts)*run.y,j=min(i+run.y,run.z);
vec4 a=texelFetch(lines,ivec2(0,line),0);
float p=texelFetch(cells,ivec2((run.x+i)%run.w,int(a.x)),0).r,q=texelFetch(cells,ivec2((run.x+j)%run.w,int(a.x)),0).r;
gl_Position=vec4(2,2,2,1);
if(p<=0.||q<=0.)return;
vec2 A=vec2(at.x+float(i)*at.y,at.z-(p*a.y-1.)*at.w),B=vec2(at.x+float(j)*at.y,at.z-(q*a.y-1.)*at.w);
float len=max(length(B-A),1e-4),r=a.z+1.;
vec2 d=(B-A)/len;
pos=vec2((gl_VertexID&1)==0?-r:len+r,(gl_VertexID&2)==0?-r:r);
shape=vec2(len,a.z);tint=texelFetch(lines,ivec2(1,line),0).rgb;
vec2 c=(A+d*pos.x+vec2(-d.y,d.x)*pos.y)/size*2.-1.;
gl_Position=vec4(c.x,-c.y,0,1);}`;
const FRAGMENT = `#version 300 es
precision highp float;in vec2 pos;flat in vec2 shape;flat in vec3 tint;out vec4 o;
void main(){float off=length(vec2(pos.x-clamp(pos.x,0.,shape.x),pos.y)),a=clamp(shape.y+.5-off,0.,1.);o=vec4(tint*a,a);}`;

/** Rows are made room for this many at a time. */
const ROWS = 256;

/** The closes of one bar length, as the module holds them. */
export interface Cells {
  id: number;
  rows: number;
  newest: number;
  all(): Float32Array;
  column(bar: number): Float32Array;
}

/** Where the lines go: device pixels, but for the bars. */
export interface Place {
  width: number;
  height: number;
  /** x of the first bar, pixels a bar, y of nought, pixels to a whole. */
  at: [number, number, number, number];
  /** The first bar's column, bars a piece, bars in all. */
  run: [number, number, number];
  parts: number;
}

export class Lines {
  private readonly canvas = new OffscreenCanvas(1, 1);
  private readonly gl: WebGL2RenderingContext;
  private readonly bars: number;
  private table: WebGLTexture | null = null;
  private held = new Map<number, { texture: WebGLTexture; rows: number; newest: number; ticked: boolean }>();
  private readonly spots: Record<string, WebGLUniformLocation | null> = {};

  /** Null where this worker has no WebGL2. */
  static make(bars: number): Lines | null {
    const lines = new Lines(bars);
    return lines.gl ? lines : null;
  }

  private constructor(bars: number) {
    this.bars = bars;
    this.gl = this.canvas.getContext('webgl2', { alpha: true, antialias: false, depth: false, stencil: false, powerPreference: 'low-power' })!;
    if (!this.gl) return;
    this.begin();
    // The chip was taken away, as when a laptop sleeps, and given back: everything on it is made again.
    this.canvas.addEventListener('webglcontextlost', (e) => e.preventDefault());
    this.canvas.addEventListener('webglcontextrestored', () => {
      this.held = new Map();
      this.begin();
    });
  }

  private begin(): void {
    const { gl } = this;
    const program = gl.createProgram()!;
    for (const [kind, source] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, FRAGMENT]] as const) {
      const s = gl.createShader(kind)!;
      gl.shaderSource(s, source);
      gl.compileShader(s);
      gl.attachShader(program, s);
    }
    gl.linkProgram(program);
    gl.useProgram(program);
    for (const name of ['cells', 'lines', 'at', 'size', 'run', 'parts']) this.spots[name] = gl.getUniformLocation(program, name);
    gl.uniform1i(this.spots.cells!, 0);
    gl.uniform1i(this.spots.lines!, 1);
    gl.bindVertexArray(gl.createVertexArray());
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    this.table = this.texture(1);
  }

  private texture(unit: number): WebGLTexture {
    const { gl } = this;
    const t = gl.createTexture()!;
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, t);
    for (const side of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D, side, gl.CLAMP_TO_EDGE);
    for (const way of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, way, gl.NEAREST);
    return t;
  }

  /** Closes loaded or a market added: the whole picture again at the next frame. */
  changed(cells: number): void {
    const h = this.held.get(cells);
    if (h) h.newest = 0;
  }

  /** Prices came for the bar now running: its column again at the next frame. */
  ticked(cells: number): void {
    const h = this.held.get(cells);
    if (h) h.ticked = true;
  }

  drop(cells: number): void {
    const h = this.held.get(cells);
    if (h) this.gl.deleteTexture(h.texture);
    this.held.delete(cells);
  }

  /** The picture on the chip brought up to the module's: a bar or two of it, or all. */
  private sync(c: Cells): void {
    const { gl, bars } = this;
    let h = this.held.get(c.id);
    const rows = Math.ceil(c.rows / ROWS) * ROWS;
    gl.activeTexture(gl.TEXTURE0);
    if (!h || h.rows !== rows) {
      if (h) gl.deleteTexture(h.texture);
      h = { texture: this.texture(0), rows, newest: 0, ticked: true };
      gl.texStorage2D(gl.TEXTURE_2D, 1, gl.R32F, bars, rows);
      this.held.set(c.id, h);
    } else gl.bindTexture(gl.TEXTURE_2D, h.texture);
    // A drag or a zoom: nothing to send.
    if (h.newest === c.newest && !h.ticked) return;
    if (c.newest - h.newest > 4 || c.newest < h.newest) gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, bars, c.rows, gl.RED, gl.FLOAT, c.all());
    else for (let b = h.newest; b <= c.newest; b++) gl.texSubImage2D(gl.TEXTURE_2D, 0, ((b % bars) + bars) % bars, 0, 1, c.rows, gl.RED, gl.FLOAT, c.column(b));
    [h.newest, h.ticked] = [c.newest, false];
  }

  /** The lines, eight numbers each, in the top left corner of a see-through canvas, which only ever grows: panes of
   *  different sizes take turns on it, and sizing it afresh for each would cost more than the lines do. */
  paint(c: Cells, lines: Float32Array, n: number, p: Place): OffscreenCanvas {
    const { gl, canvas, spots } = this;
    if (canvas.width < p.width) canvas.width = p.width;
    if (canvas.height < p.height) canvas.height = p.height;
    this.sync(c);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.table);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, 2, n, 0, gl.RGBA, gl.FLOAT, lines);
    gl.viewport(0, canvas.height - p.height, p.width, p.height);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.uniform4f(spots.at!, ...p.at);
    gl.uniform2f(spots.size!, p.width, p.height);
    gl.uniform4i(spots.run!, ...p.run, this.bars);
    gl.uniform1i(spots.parts!, p.parts);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, n * p.parts);
    return canvas;
  }
}
