/* WebGL2 backend — the same Gray-Scott + riso pipeline in GLSL ES 3.0.
   Used when WebGPU is missing but float render targets are available. */

const VS = `#version 300 es
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;

const COMMON = `
precision highp float;
float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.x, p.y, p.x) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}`;

const SIM_FS = `#version 300 es
${COMMON}
uniform sampler2D uPrev;
uniform ivec2 uSize;
uniform float uFeed, uKill, uDt, uMode, uBrushR, uBrushAmt, uTime;
uniform vec2 uBrush;
uniform vec2 uBrushPrev;
uniform float uInkIndex;
out vec4 outColor;

vec3 tap(ivec2 c) {
  return texelFetch(uPrev, clamp(c, ivec2(0), uSize - ivec2(1)), 0).rgb;
}

void main() {
  ivec2 c = ivec2(floor(gl_FragCoord.xy));
  vec3 s = tap(c);

  vec3 nL = tap(c + ivec2(-1, 0));
  vec3 nR = tap(c + ivec2( 1, 0));
  vec3 nU = tap(c + ivec2(0, -1));
  vec3 nD = tap(c + ivec2(0,  1));
  vec3 nLU = tap(c + ivec2(-1, -1));
  vec3 nRU = tap(c + ivec2( 1, -1));
  vec3 nLD = tap(c + ivec2(-1,  1));
  vec3 nRD = tap(c + ivec2( 1,  1));

  vec2 lap = (nL.xy + nR.xy + nU.xy + nD.xy) * 0.2 + (nLU.xy + nRU.xy + nLD.xy + nRD.xy) * 0.05 - s.xy;

  //  ink id rides the frontier so old strokes keep their own colour
  float inkId = s.z;
  float bestV = s.y;
  if (nL.y > bestV) { bestV = nL.y; inkId = nL.z; }
  if (nR.y > bestV) { bestV = nR.y; inkId = nR.z; }
  if (nU.y > bestV) { bestV = nU.y; inkId = nU.z; }
  if (nD.y > bestV) { bestV = nD.y; inkId = nD.z; }
  if (nLU.y > bestV) { bestV = nLU.y; inkId = nLU.z; }
  if (nRU.y > bestV) { bestV = nRU.y; inkId = nRU.z; }
  if (nLD.y > bestV) { bestV = nLD.y; inkId = nLD.z; }
  if (nRD.y > bestV) { bestV = nRD.y; inkId = nRD.z; }

  float reaction = s.x * s.y * s.y;
  float du = 1.00 * lap.x - reaction + uFeed * (1.0 - s.x);
  float dv = 0.50 * lap.y + reaction - (uFeed + uKill) * s.y;

  vec2 res = s.xy + vec2(du, dv) * uDt;

  vec2 dimsF = vec2(uSize);
  vec2 uv = gl_FragCoord.xy / dimsF;
  float aspect = dimsF.x / dimsF.y;
  vec2 pa = (uv - uBrushPrev) * vec2(aspect, 1.0);
  vec2 ba = (uBrush - uBrushPrev) * vec2(aspect, 1.0);
  float tt = clamp(dot(pa, ba) / max(dot(ba, ba), 1e-6), 0.0, 1.0);
  float d = length(pa - ba * tt);
  if (uBrushAmt > 0.001 && d < uBrushR) {
    float fall = 1.0 - smoothstep(uBrushR * 0.25, uBrushR, d);
    float amt = clamp(fall * uBrushAmt, 0.0, 1.0);
    if (uMode > 1.5) {
      float n = hash12(gl_FragCoord.xy + vec2(uTime * 41.0, uTime * 17.0));
      res.y = max(res.y, amt * step(0.55, n) * 0.95);
    } else if (uMode > 0.5) {
      res.y *= (1.0 - amt * 0.9);
    } else {
      res.y = max(res.y, amt * 0.95);
      res.x = min(res.x, 1.0 - amt * 0.15);
      inkId = uInkIndex / 28.0;
    }
  }
  outColor = vec4(clamp(res.x, 0.0, 1.0), clamp(res.y, 0.0, 1.0), inkId, 1.0);
}`;

const SEED_FS = `#version 300 es
${COMMON}
uniform ivec2 uSize;
uniform float uSeedMode;
uniform float uInkIndex;
out vec4 outColor;

void main() {
  vec2 dims = vec2(uSize);
  vec2 uv = gl_FragCoord.xy / dims;
  float aspect = dims.x / dims.y;
  vec2 p = (uv - vec2(0.5, 0.52)) * vec2(aspect, 1.0);
  float r = length(p);
  float ang = atan(p.y, p.x);

  float v = 0.0;
  if (uSeedMode < 0.5) {
    float petals = pow(abs(cos(ang * 4.0)), 0.7);
    float bloom = 0.052 + 0.155 * petals;
    v = step(r, bloom) * 0.95;
    v = max(v, smoothstep(0.007, 0.0, abs(r - (bloom + 0.03))));
    v = max(v, step(r, 0.032) * 0.95);
  } else {
    vec2 grid = floor(uv * 9.0);
    vec2 inCell = fract(uv * 9.0) - 0.5;
    float h = hash12(grid + 11.7);
    v = step(length(inCell), 0.17 + 0.27 * fract(h * 7.13)) * step(0.44, h) * 0.95;
  }
  v = max(v, step(0.9985, hash12(floor(gl_FragCoord.xy) * 1.7)) * 0.8);
  outColor = vec4(1.0, clamp(v, 0.0, 1.0), uInkIndex / 28.0, 1.0);
}`;

const COPY_FS = `#version 300 es
precision highp float;
uniform sampler2D uTex;
out vec4 outColor;
void main() { outColor = texture(uTex, gl_FragCoord.xy / vec2(textureSize(uTex, 0))); }`;

const DISPLAY_FS = `#version 300 es
${COMMON}
uniform sampler2D uTex;
uniform vec2 uTexel;
uniform vec2 uOutSize;
uniform float uHalftone;
uniform vec3 uPalette[28];
out vec4 outColor;

float screen(vec2 p, float angle, float cell) {
  float c = cos(angle), s = sin(angle);
  vec2 q = vec2(c * p.x - s * p.y, s * p.x + c * p.y) / cell;
  return length(fract(q) - 0.5);
}

void main() {
  vec2 uv = gl_FragCoord.xy / uOutSize;
  vec4 px0 = texture(uTex, uv);
  float v = px0.g;
  float uu = px0.r;
  int idx = int(clamp(floor(px0.b * 28.0 + 0.5), 0.0, 27.0));
  vec3 inkA = uPalette[idx];

  float a = max(smoothstep(0.06, 0.30, v), 1.0 - smoothstep(0.22, 0.55, uu));
  float b = smoothstep(0.16, 0.44, texture(uTex, uv + vec2(1.6, -1.1) * uTexel).g);

  float cell = max(3.0, uHalftone);
  float fw = 0.13;
  float rA = 0.62 * sqrt(clamp(a, 0.0, 1.0));
  float rB = 0.62 * sqrt(clamp(b, 0.0, 1.0));
  float dotA = 1.0 - smoothstep(rA - fw, rA + fw, screen(gl_FragCoord.xy, 0.2618, cell));
  float dotB = 1.0 - smoothstep(rB - fw, rB + fw, screen(gl_FragCoord.xy, 1.3090, cell));
  dotA = max(dotA, step(0.86, a));
  dotB = max(dotB, step(0.92, b));

  vec3 paper = vec3(0.953, 0.918, 0.827);
  vec3 inkB = vec3(0.0, 0.470, 0.749);
  vec3 col = paper;
  col *= mix(vec3(1.0), inkA, dotA * 0.95);
  col *= mix(vec3(1.0), inkB, dotB * 0.46);

  float grain = (hash12(gl_FragCoord.xy) - 0.5) * 0.055;
  float fibre = (hash12(floor(gl_FragCoord.xy / 3.0) + 5.0) - 0.5) * 0.04;
  outColor = vec4(clamp(col + grain + fibre, 0.0, 1.0), 1.0);
}`;

function compile(gl, type, src) {
  const sh = gl.createShader(type);
  gl.shaderSource(sh, src);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(sh);
    gl.deleteShader(sh);
    throw new Error('GLSL: ' + log);
  }
  return sh;
}

function program(gl, fsSrc) {
  const p = gl.createProgram();
  gl.attachShader(p, compile(gl, gl.VERTEX_SHADER, VS));
  gl.attachShader(p, compile(gl, gl.FRAGMENT_SHADER, fsSrc));
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error('link: ' + gl.getProgramInfoLog(p));
  return p;
}

export function createWebGL2Backend(canvas) {
  const gl = canvas.getContext('webgl2', {
    alpha: false,
    antialias: false,
    depth: false,
    stencil: false,
    preserveDrawingBuffer: true,
  });
  if (!gl) return null;

  const halfFloat = gl.getExtension('EXT_color_buffer_float') || gl.getExtension('EXT_color_buffer_half_float');
  if (!halfFloat) return null;

  const simProg = program(gl, SIM_FS);
  const seedProg = program(gl, SEED_FS);
  const copyProg = program(gl, COPY_FS);
  const dispProg = program(gl, DISPLAY_FS);
  const vao = gl.createVertexArray();
  gl.bindVertexArray(vao);

  const linear = { min: gl.LINEAR, mag: gl.LINEAR, wrap: gl.CLAMP_TO_EDGE };

  function makeTarget(w, h) {
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, w, h, 0, gl.RGBA, gl.HALF_FLOAT, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, linear.min);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, linear.mag);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, linear.wrap);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, linear.wrap);
    const fbo = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    return { tex, fbo };
  }

  let targets = [];
  let read = 0;
  let simW = 0;
  let simH = 0;
  let hasArt = false;

  const U = (prog, name) => gl.getUniformLocation(prog, name);

  window.__glDbg = () => ({
    simW, simH, canvas: [canvas.width, canvas.height],
    viewport: [...gl.getParameter(gl.VIEWPORT)],
    uSize: gl.getUniform(seedProg, U(seedProg, 'uSize')),
    fb: gl.getParameter(gl.FRAMEBUFFER_BINDING) ? 'bound' : 'default',
  });

  function bindUniforms(p) {
    gl.useProgram(simProg);
    gl.uniform1i(U(simProg, 'uPrev'), 0);
    gl.uniform2i(U(simProg, 'uSize'), simW, simH);
    gl.uniform1f(U(simProg, 'uFeed'), p.feed);
    gl.uniform1f(U(simProg, 'uKill'), p.kill);
    gl.uniform1f(U(simProg, 'uDt'), p.dt);
    gl.uniform1f(U(simProg, 'uMode'), p.mode);
    gl.uniform1f(U(simProg, 'uBrushR'), p.brushR);
    gl.uniform1f(U(simProg, 'uBrushAmt'), p.brushAmt);
    //  GL framebuffers are bottom-up while the DOM rect is top-down: flip Y or the
    //  brush lands mirrored (press top-left, ink appears bottom-left).
    gl.uniform2f(U(simProg, 'uBrush'), p.brushX, 1.0 - p.brushY);
    gl.uniform2f(U(simProg, 'uBrushPrev'), p.prevX ?? p.brushX, 1.0 - (p.prevY ?? p.brushY));
    gl.uniform1f(U(simProg, 'uTime'), p.time);
    gl.uniform1f(U(simProg, 'uInkIndex'), p.inkIndex ?? 0);
  }

  function drawSim(from, to) {
    gl.bindFramebuffer(gl.FRAMEBUFFER, to.fbo);
    gl.viewport(0, 0, simW, simH);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, from.tex);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  function step(p) {
    bindUniforms(p);
    const from = targets[read];
    const to = targets[1 - read];
    drawSim(from, to);
    read = 1 - read;
  }

  return {
    kind: 'WebGL2',
    detail: (() => {
      const dbg = gl.getExtension('WEBGL_debug_renderer_info');
      const raw = dbg ? String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL)) : 'WebGL2';
      const gpu = raw.match(/(RTX|GTX|RX|Arc|Adreno|Apple|Mali|GeForce|Radeon|Iris|UHD)[^,)]*/i);
      return gpu ? gpu[0].trim() : raw.slice(0, 28);
    })(),
    get simSize() { return { w: simW, h: simH }; },

    resize(cssW, cssH, dpr, simTarget) {
      const aspect = cssH / cssW;
      const dispW = Math.max(240, Math.min(2400, Math.round(cssW * dpr)));
      const dispH = Math.max(160, Math.round(dispW * aspect));
      const w = Math.max(160, Math.round(Math.min(cssW * dpr, simTarget)));
      const h = Math.max(120, Math.round(w * aspect));
      const halftoneCell = Math.max(3.4, 4.5 * dpr);
      if (w === simW && h === simH && canvas.width === dispW && canvas.height === dispH) {
        return { simW, simH, dispW, dispH, halftoneCell };
      }

      const oldTargets = targets;
      const oldRead = read;
      const keep = hasArt && oldTargets.length === 2;

      simW = w;
      simH = h;
      canvas.width = dispW;
      canvas.height = dispH;
      targets = [makeTarget(w, h), makeTarget(w, h)];
      read = 0;

      if (keep) {
        //  rescale the old field into the new grid
        gl.useProgram(copyProg);
        gl.uniform1i(U(copyProg, 'uTex'), 0);
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, oldTargets[oldRead].tex);
        targets.forEach((t) => {
          gl.bindFramebuffer(gl.FRAMEBUFFER, t.fbo);
          gl.viewport(0, 0, simW, simH);
          gl.drawArrays(gl.TRIANGLES, 0, 3);
        });
        oldTargets.forEach((t) => { gl.deleteTexture(t.tex); gl.deleteFramebuffer(t.fbo); });
      }
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      return { simW, simH, dispW, dispH, halftoneCell };
    },

    seed(mode, p) {
      gl.useProgram(seedProg);
      gl.uniform1f(U(seedProg, 'uSeedMode'), mode);
      gl.uniform1f(U(seedProg, 'uInkIndex'), p ? (p.inkIndex ?? 0) : 0);
      gl.uniform2i(U(seedProg, 'uSize'), simW, simH);
      const t = targets[read];
      gl.bindFramebuffer(gl.FRAMEBUFFER, t.fbo);
      gl.viewport(0, 0, simW, simH);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      hasArt = true;
    },

    clear() {
      targets.forEach((t) => {
        gl.bindFramebuffer(gl.FRAMEBUFFER, t.fbo);
        gl.viewport(0, 0, simW, simH);
        gl.clearColor(1, 0, 0, 1);
        gl.clear(gl.COLOR_BUFFER_BIT);
      });
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      hasArt = false;
    },

    warmup(steps, p) {
      if (!steps) return;
      bindUniforms(p);
      for (let i = 0; i < steps; i++) step(p);
      hasArt = true;
    },

    frame(p) {
      const steps = Math.max(1, Math.round(p.speed));
      bindUniforms(p);
      for (let i = 0; i < steps; i++) step(p);

      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.viewport(0, 0, canvas.width, canvas.height);
      gl.useProgram(dispProg);
      gl.uniform1i(U(dispProg, 'uTex'), 0);
      gl.uniform2f(U(dispProg, 'uTexel'), 1 / simW, 1 / simH);
      gl.uniform2f(U(dispProg, 'uOutSize'), canvas.width, canvas.height);
      gl.uniform1f(U(dispProg, 'uHalftone'), p.halftoneCell);
      if (p.palette) gl.uniform3fv(U(dispProg, 'uPalette[0]'), p.paletteFlat);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, targets[read].tex);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      hasArt = true;
    },

    wait() { gl.finish(); return Promise.resolve(); },
    dispose() { targets.forEach((t) => { gl.deleteTexture(t.tex); gl.deleteFramebuffer(t.fbo); }); },
  };
}
