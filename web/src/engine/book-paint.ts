// SPDX-License-Identifier: AGPL-3.0-only
// Tradoor Terminal © 2026 rsalianto, https://github.com/tradoor-terminal/tradoor (terms: LICENSING.md)

/**
 * The Order Book's frames on the graphics chip: quads as the Rust lays them out
 * (crates/book-wasm/src/paint.rs), drawn in one call. One WebGL context for all
 * the panels, as browsers allow a page few: each frame is handed on to its
 * panel's own canvas as a picture, which copies nothing. Where a worker has no
 * WebGL2 the same quads are drawn on a 2D canvas, slower but the same.
 */
/** Bytes a quad: x, y, w, h as floats, where on the sheet (two shorts), the colour. */
const QUAD = 24;
const PLAIN = 65_535;

export interface Painter {
  /** `n` quads from `at` in the module's memory, onto `w` by `h` pixels, with this sheet of letters. */
  paint(memory: ArrayBuffer, at: number, n: number, w: number, h: number, sheet: OffscreenCanvas): ImageBitmap;
}

const VERTEX = `#version 300 es
layout(location=0)in vec4 r;layout(location=1)in vec2 t;layout(location=2)in vec4 c;
uniform vec2 size;out vec2 uv;out vec4 color;flat out int plain;
void main(){vec2 at=vec2(gl_VertexID&1,gl_VertexID>>1)*r.zw;uv=t+at;color=c;plain=t.x>65534.?1:0;
vec2 p=(r.xy+at)/size*2.-1.;gl_Position=vec4(p.x,-p.y,0,1);}`;
const FRAGMENT = `#version 300 es
precision highp float;uniform sampler2D sheet;in vec2 uv;in vec4 color;flat in int plain;out vec4 o;
void main(){o=plain==1?color:vec4(color.rgb,color.a*texelFetch(sheet,ivec2(uv),0).a);}`;

/** The painter this worker can have. */
export function painter(): Painter {
  const canvas = new OffscreenCanvas(1, 1);
  const gl = canvas.getContext('webgl2', { alpha: false, antialias: false, depth: false, stencil: false, powerPreference: 'low-power' });
  return gl ? chip(canvas, gl) : flat();
}

function chip(canvas: OffscreenCanvas, gl: WebGL2RenderingContext): Painter {
  let size: WebGLUniformLocation | null = null;
  let textures = new Map<OffscreenCanvas, WebGLTexture>();
  const shader = (kind: number, source: string) => {
    const s = gl.createShader(kind)!;
    gl.shaderSource(s, source);
    gl.compileShader(s);
    return s;
  };
  const begin = () => {
    textures = new Map();
    const program = gl.createProgram()!;
    gl.attachShader(program, shader(gl.VERTEX_SHADER, VERTEX));
    gl.attachShader(program, shader(gl.FRAGMENT_SHADER, FRAGMENT));
    gl.linkProgram(program);
    gl.useProgram(program);
    size = gl.getUniformLocation(program, 'size');
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
    for (const [i, count, type, normal, from] of [[0, 4, gl.FLOAT, false, 0], [1, 2, gl.UNSIGNED_SHORT, false, 16], [2, 4, gl.UNSIGNED_BYTE, true, 20]] as const) {
      gl.enableVertexAttribArray(i);
      gl.vertexAttribPointer(i, count, type, normal, QUAD, from);
      gl.vertexAttribDivisor(i, 1);
    }
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA);
  };
  begin();
  // The chip was taken away, as when a laptop sleeps, and given back: everything on it is made again.
  canvas.addEventListener('webglcontextlost', (e) => e.preventDefault());
  canvas.addEventListener('webglcontextrestored', begin);
  const use = (sheet: OffscreenCanvas) => {
    const held = textures.get(sheet);
    if (held) return gl.bindTexture(gl.TEXTURE_2D, held);
    // A sheet for each size of text and screen: a handful, the oldest let go.
    if (textures.size >= 8) {
      const [old, texture] = textures.entries().next().value!;
      gl.deleteTexture(texture);
      textures.delete(old);
    }
    const texture = gl.createTexture()!;
    textures.set(sheet, texture);
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, sheet);
    for (const side of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D, side, gl.CLAMP_TO_EDGE);
    for (const way of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, way, gl.NEAREST);
  };
  return {
    paint(memory, at, n, w, h, sheet) {
      if (canvas.width !== w) canvas.width = w;
      if (canvas.height !== h) canvas.height = h;
      gl.viewport(0, 0, w, h);
      gl.uniform2f(size, w, h);
      use(sheet);
      gl.bufferData(gl.ARRAY_BUFFER, new Uint8Array(memory, at, n * QUAD), gl.STREAM_DRAW);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, n);
      return canvas.transferToImageBitmap();
    },
  };
}

function flat(): Painter {
  const canvas = new OffscreenCanvas(1, 1);
  const ctx = canvas.getContext('2d', { alpha: false })!;
  /** The letters in each colour they are drawn in, by sheet. */
  let tinted = new Map<number, OffscreenCanvas>();
  let of: OffscreenCanvas | null = null;
  const letters = (sheet: OffscreenCanvas, rgb: number): OffscreenCanvas => {
    if (of !== sheet || tinted.size > 24) [of, tinted] = [sheet, new Map()];
    let own = tinted.get(rgb);
    if (!own) {
      own = new OffscreenCanvas(sheet.width, sheet.height);
      const c = own.getContext('2d')!;
      c.drawImage(sheet, 0, 0);
      c.globalCompositeOperation = 'source-in';
      c.fillStyle = `rgb(${rgb & 255} ${(rgb >> 8) & 255} ${(rgb >> 16) & 255})`;
      c.fillRect(0, 0, own.width, own.height);
      tinted.set(rgb, own);
    }
    return own;
  };
  return {
    paint(memory, at, n, w, h, sheet) {
      if (canvas.width !== w) canvas.width = w;
      if (canvas.height !== h) canvas.height = h;
      const f = new Float32Array(memory, at, n * 6);
      const s = new Uint16Array(memory, at, n * 12);
      const c = new Uint32Array(memory, at, n * 6);
      for (let i = 0; i < n; i++) {
        const [x, y, qw, qh] = [f[i * 6]!, f[i * 6 + 1]!, f[i * 6 + 2]!, f[i * 6 + 3]!];
        const [u, v, color] = [s[i * 12 + 8]!, s[i * 12 + 9]!, c[i * 6 + 5]!];
        ctx.globalAlpha = (color >>> 24) / 255;
        if (u === PLAIN) {
          ctx.fillStyle = `rgb(${color & 255} ${(color >> 8) & 255} ${(color >> 16) & 255})`;
          ctx.fillRect(x, y, qw, qh);
        } else ctx.drawImage(letters(sheet, color & 0xffffff), u, v, qw, qh, x, y, qw, qh);
      }
      ctx.globalAlpha = 1;
      return canvas.transferToImageBitmap();
    },
  };
}

// ---------------------------------------------------------------- the letters

/** A panel's text, in CSS pixels. */
export interface BookFont {
  family: string;
  px: number;
}

export interface Sheet {
  canvas: OffscreenCanvas;
  /** Copies of each letter, a part of a pixel apart. */
  phases: number;
  /** Four cap heights, then seven numbers a glyph, as `view_sheet` reads them. */
  numbers: Float64Array;
  glyphs: number;
}

/** Glyphs before the space, by the number the Rust gives them (paint.rs). */
const OTHERS = ['', '−', '▲', '▼', '·', '≥', 'Σ', '±'];
const LETTERS = 128;
/** A letter is drawn this many times over a pixel, so a row of them stands as evenly as the browser's own text. */
const PHASES = 4;

const sheets = new Map<string, Sheet>();

/** Every letter the panels write with, drawn once in white: small, plain, bold, large. */
export function sheetOf(font: BookFont, dpr: number): Sheet {
  const key = `${font.px}|${dpr}|${font.family}`;
  const held = sheets.get(key);
  if (held) return held;
  const px = font.px * dpr;
  const fonts = [`${Math.max(9 * dpr, px - 2 * dpr)}px ${font.family}`, `${px}px ${font.family}`, `700 ${px}px ${font.family}`, `500 ${Math.round(px * 2.1)}px ${font.family}`];
  const measure = new OffscreenCanvas(1, 1).getContext('2d')!;
  const width = 1024;
  /** Where each goes: font, glyph, place on the sheet, size, how far left of the pen and under the line it reaches. */
  const cells: { font: number; c: string; x: number; y: number; w: number; h: number; left: number; up: number; phase: number }[] = [];
  const caps: number[] = [];
  let [x, y, tall] = [0, 0, 0];
  // Letters keep to whole pixels where the browser's own do: its text is hinted, and a copy moved by half would differ.
  measure.font = fonts[1]!;
  const each = measure.measureText('0'.repeat(20)).width / 20;
  const phases = Math.abs(each - Math.round(each)) < 0.01 ? 1 : PHASES;
  const place = (w: number, h: number): [number, number] => {
    if (x + w > width) [x, y, tall] = [0, y + tall + 1, 0];
    const at: [number, number] = [x, y];
    x += w + 1;
    tall = Math.max(tall, h);
    return at;
  };
  const numbers: number[] = [];
  for (const [f, name] of fonts.entries()) {
    measure.font = name;
    const cap = measure.measureText('H');
    caps.push(cap.actualBoundingBoxAscent);
    for (let g = 0; g < LETTERS; g++) {
      const c = g < 32 ? (OTHERS[g] ?? '') : String.fromCharCode(g);
      const m = measure.measureText(c || ' ');
      for (let phase = 0; phase < phases; phase++) {
        // The large font writes prices alone.
        if (c === '' || c === ' ' || (f === 3 && !/[\d.,−]/.test(c))) {
          numbers.push(0, 0, 0, 0, m.width, 0, 0);
          continue;
        }
        const left = Math.ceil(Math.max(0, m.actualBoundingBoxLeft)) + 1;
        const up = Math.ceil(m.actualBoundingBoxAscent) + 1;
        const w = left + Math.ceil(m.actualBoundingBoxRight) + 2;
        const h = up + Math.ceil(Math.max(0, m.actualBoundingBoxDescent)) + 1;
        const [cx, cy] = place(w, h);
        cells.push({ font: f, c, x: cx, y: cy, w, h, left, up, phase });
        numbers.push(cx, cy, w, h, m.width, -left, -up);
      }
    }
  }
  const canvas = new OffscreenCanvas(width, y + tall + 1);
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#fff';
  for (const cell of cells) {
    if (ctx.font !== fonts[cell.font]) ctx.font = fonts[cell.font]!;
    ctx.fillText(cell.c, cell.x + cell.left + cell.phase / phases, cell.y + cell.up);
  }
  const sheet: Sheet = { canvas, phases, numbers: Float64Array.from([...caps, ...numbers]), glyphs: LETTERS * fonts.length * phases };
  if (sheets.size >= 8) sheets.delete(sheets.keys().next().value!);
  sheets.set(key, sheet);
  return sheet;
}
