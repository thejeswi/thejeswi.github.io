/* WebGPU backend — Gray-Scott reaction–diffusion + riso display pass.
   Implements the backend contract used by js/paint.js. */

const U_STRUCT = /* wgsl */ `
struct U {
  texel: vec2f,
  feed: f32,
  kill: f32,
  dt: f32,
  mode: f32,
  brushR: f32,
  brushAmt: f32,
  brush: vec2f,
  brushPrev: vec2f,
  time: f32,
  halftone: f32,
  pad0: f32,
  pad1: f32,
  inkIndex: f32,
  seedMode: f32,
};
@group(0) @binding(0) var<uniform> u: U;

fn hash12(p: vec2f) -> f32 {
  var p3 = fract(vec3f(p.x, p.y, p.x) * 0.1031);
  p3 = p3 + dot(p3, vec3f(p3.y, p3.z, p3.x) + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

@vertex fn vs(@builtin(vertex_index) vi: u32) -> @builtin(position) vec4f {
  var p = array<vec2f, 3>(vec2f(-1.0, -1.0), vec2f(3.0, -1.0), vec2f(-1.0, 3.0));
  return vec4f(p[vi], 0.0, 1.0);
}
`;

const SIM_WGSL = /* wgsl */ `
${U_STRUCT}
@group(0) @binding(1) var prevTex: texture_2d<f32>;

fn tap(c: vec2i) -> vec3f {
  let d = vec2i(textureDimensions(prevTex));
  return textureLoad(prevTex, clamp(c, vec2i(0), d - vec2i(1)), 0).rgb;
}

@fragment fn fs(@builtin(position) pos: vec4f) -> @location(0) vec4f {
  let dims = vec2i(textureDimensions(prevTex));
  let c = vec2i(i32(floor(pos.x)), i32(floor(pos.y)));
  let s = tap(c);

  let nL = tap(c + vec2i(-1, 0));
  let nR = tap(c + vec2i(1, 0));
  let nU = tap(c + vec2i(0, -1));
  let nD = tap(c + vec2i(0, 1));
  let nLU = tap(c + vec2i(-1, -1));
  let nRU = tap(c + vec2i(1, -1));
  let nLD = tap(c + vec2i(-1, 1));
  let nRD = tap(c + vec2i(1, 1));

  let lap = (nL.xy + nR.xy + nU.xy + nD.xy) * 0.2 + (nLU.xy + nRU.xy + nLD.xy + nRD.xy) * 0.05 - s.xy;

  //  ink id: whoever has the most chemical here wins the pixel, so a stroke's
  //  colour grows outward with its own front and never repaints older work
  var inkId = s.z;
  var bestV = s.y;
  if (nL.y > bestV) { bestV = nL.y; inkId = nL.z; }
  if (nR.y > bestV) { bestV = nR.y; inkId = nR.z; }
  if (nU.y > bestV) { bestV = nU.y; inkId = nU.z; }
  if (nD.y > bestV) { bestV = nD.y; inkId = nD.z; }
  if (nLU.y > bestV) { bestV = nLU.y; inkId = nLU.z; }
  if (nRU.y > bestV) { bestV = nRU.y; inkId = nRU.z; }
  if (nLD.y > bestV) { bestV = nLD.y; inkId = nLD.z; }
  if (nRD.y > bestV) { bestV = nRD.y; inkId = nRD.z; }

  let reaction = s.x * s.y * s.y;
  let du = 1.00 * lap.x - reaction + u.feed * (1.0 - s.x);
  let dv = 0.50 * lap.y + reaction - (u.feed + u.kill) * s.y;

  var uu = s.x + du * u.dt;
  var vv = s.y + dv * u.dt;

  let dimsF = vec2f(dims);
  let uv = pos.xy / dimsF;
  let aspect = dimsF.x / dimsF.y;
  //  distance to the stroke segment (previous pointer → current pointer)
  let pa = (uv - u.brushPrev) * vec2f(aspect, 1.0);
  let ba = (u.brush - u.brushPrev) * vec2f(aspect, 1.0);
  let tt = clamp(dot(pa, ba) / max(dot(ba, ba), 1e-6), 0.0, 1.0);
  let d = length(pa - ba * tt);
  if (u.brushAmt > 0.001 && d < u.brushR) {
    let fall = 1.0 - smoothstep(u.brushR * 0.25, u.brushR, d);
    let amt = clamp(fall * u.brushAmt, 0.0, 1.0);
    if (u.mode > 1.5) {
      let n = hash12(pos.xy + vec2f(u.time * 41.0, u.time * 17.0));
      vv = max(vv, amt * step(0.55, n) * 0.95);
    } else if (u.mode > 0.5) {
      vv = vv * (1.0 - amt * 0.9);
    } else {
      vv = max(vv, amt * 0.95);
      uu = min(uu, 1.0 - amt * 0.15);
      inkId = u.inkIndex / 28.0;   // store 0..1, decode as id * 28
    }
  }

  return vec4f(clamp(uu, 0.0, 1.0), clamp(vv, 0.0, 1.0), inkId, 1.0);
}
`;

const SEED_WGSL = /* wgsl */ `
${U_STRUCT}

@fragment fn fs(@builtin(position) pos: vec4f) -> @location(0) vec4f {
  let dims = vec2f(1.0 / u.texel.x, 1.0 / u.texel.y);
  let uv = pos.xy / dims;
  let aspect = dims.x / dims.y;
  let p = (uv - vec2f(0.5, 0.52)) * vec2f(aspect, 1.0);
  let r = length(p);
  let ang = atan2(p.y, p.x);

  var v = 0.0;
  if (u.seedMode < 0.5) {
    let petals = pow(abs(cos(ang * 4.0)), 0.7);
    let bloom = 0.052 + 0.155 * petals;
    v = step(r, bloom) * 0.95;
    v = max(v, smoothstep(0.007, 0.0, abs(r - (bloom + 0.03))));
    v = max(v, step(r, 0.032) * 0.95);
  } else {
    let grid = floor(uv * 9.0);
    let inCell = fract(uv * 9.0) - 0.5;
    let h = hash12(grid + 11.7);
    v = step(length(inCell), 0.17 + 0.27 * fract(h * 7.13)) * step(0.44, h) * 0.95;
  }
  let speck = step(0.9985, hash12(floor(pos.xy) * 1.7)) * 0.8;
  v = max(v, speck);
  return vec4f(1.0, clamp(v, 0.0, 1.0), u.inkIndex / 28.0, 1.0);
}
`;

const UV_VS = /* wgsl */ `
struct VOut {
  @builtin(position) pos: vec4f,
  @location(0) uv: vec2f,
};

@vertex fn vsUv(@builtin(vertex_index) vi: u32) -> VOut {
  var p = array<vec2f, 3>(vec2f(-1.0, -1.0), vec2f(3.0, -1.0), vec2f(-1.0, 3.0));
  var o: VOut;
  o.pos = vec4f(p[vi], 0.0, 1.0);
  o.uv = vec2f((p[vi].x + 1.0) * 0.5, 1.0 - (p[vi].y + 1.0) * 0.5);
  return o;
}
`;

const DISPLAY_WGSL = /* wgsl */ `
${U_STRUCT}
${UV_VS}
@group(0) @binding(1) var tex: texture_2d<f32>;
@group(0) @binding(2) var samp: sampler;
@group(0) @binding(3) var<uniform> pal: array<vec4f, 28>;

fn screen(p: vec2f, angle: f32, cell: f32) -> f32 {
  let c = cos(angle);
  let s = sin(angle);
  let q = vec2f(c * p.x - s * p.y, s * p.x + c * p.y) / cell;
  return length(fract(q) - vec2f(0.5));
}

@fragment fn fsUv(@builtin(position) pos: vec4f, @location(0) uv: vec2f) -> @location(0) vec4f {
  let dims = vec2f(textureDimensions(tex));
  let px = vec2f(1.0 / dims.x, 1.0 / dims.y);

  let px0 = textureSampleLevel(tex, samp, uv, 0.0);
  let v = px0.g;
  let uu = px0.r;

  //  each pixel remembers which ink drum painted it
  let idx = i32(clamp(round(px0.b * 28.0), 0.0, 27.0));
  let inkA = pal[idx].rgb;

  let a = max(smoothstep(0.06, 0.30, v), 1.0 - smoothstep(0.22, 0.55, uu));
  let vb = textureSampleLevel(tex, samp, uv + vec2f(1.6, -1.1) * px, 0.0).g;
  let b = smoothstep(0.16, 0.44, vb);

  let cell = max(3.0, u.halftone);
  let fw = 0.13;
  let rA = 0.62 * sqrt(clamp(a, 0.0, 1.0));
  let rB = 0.62 * sqrt(clamp(b, 0.0, 1.0));
  var dotA = 1.0 - smoothstep(rA - fw, rA + fw, screen(pos.xy, 0.2618, cell));
  var dotB = 1.0 - smoothstep(rB - fw, rB + fw, screen(pos.xy, 1.3090, cell));
  dotA = max(dotA, step(0.86, a));
  dotB = max(dotB, step(0.92, b));

  let paper = vec3f(0.953, 0.918, 0.827);
  let inkB = vec3f(0.0, 0.470, 0.749);
  var col = paper;
  col = col * mix(vec3f(1.0), inkA, dotA * 0.95);
  col = col * mix(vec3f(1.0), inkB, dotB * 0.46);

  let grain = (hash12(floor(pos.xy)) - 0.5) * 0.055;
  let fibre = (hash12(floor(pos.xy / 3.0) + 5.0) - 0.5) * 0.04;
  col = col + vec3f(grain + fibre);
  return vec4f(clamp(col, vec3f(0.0), vec3f(1.0)), 1.0);
}
`;

const RESAMPLE_WGSL = /* wgsl */ `
${UV_VS}
@group(0) @binding(1) var tex: texture_2d<f32>;
@group(0) @binding(2) var samp: sampler;

@fragment fn fsUv(@location(0) uv: vec2f) -> @location(0) vec4f {
  return textureSampleLevel(tex, samp, uv, 0.0);
}
`;

export async function createWebGPUBackend(canvas) {
  if (!('gpu' in navigator)) return null;
  const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' }).catch(() => null);
  if (!adapter) return null;

  const device = await adapter.requestDevice();
  const context = canvas.getContext('webgpu');
  const format = navigator.gpu.getPreferredCanvasFormat();
  context.configure({ device, format, alphaMode: 'opaque' });

  const uniformBuffer = device.createBuffer({ size: 80, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const paletteBuffer = device.createBuffer({ size: 28 * 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const paletteData = new Float32Array(28 * 4);
  function writePalette(palette) {
    if (!palette) return;
    for (let i = 0; i < 28; i++) {
      const c = palette[i] || [0, 0, 0];
      paletteData[i * 4] = c[0];
      paletteData[i * 4 + 1] = c[1];
      paletteData[i * 4 + 2] = c[2];
      paletteData[i * 4 + 3] = 1;
    }
    device.queue.writeBuffer(paletteBuffer, 0, paletteData);
  }

  const sampler = device.createSampler({ magFilter: 'linear', minFilter: 'linear', addressModeU: 'clamp-to-edge', addressModeV: 'clamp-to-edge' });
  const uData = new Float32Array(20);

  const simModule = device.createShaderModule({ code: SIM_WGSL });
  const seedModule = device.createShaderModule({ code: SEED_WGSL });
  const dispModule = device.createShaderModule({ code: DISPLAY_WGSL });
  const resModule = device.createShaderModule({ code: RESAMPLE_WGSL });

  const simPipeline = device.createRenderPipeline({
    layout: 'auto',
    vertex: { module: simModule, entryPoint: 'vs' },
    fragment: { module: simModule, entryPoint: 'fs', targets: [{ format: 'rgba16float' }] },
    primitive: { topology: 'triangle-list' },
  });
  const seedPipeline = device.createRenderPipeline({
    layout: 'auto',
    vertex: { module: seedModule, entryPoint: 'vs' },
    fragment: { module: seedModule, entryPoint: 'fs', targets: [{ format: 'rgba16float' }] },
    primitive: { topology: 'triangle-list' },
  });
  const displayPipeline = device.createRenderPipeline({
    layout: 'auto',
    vertex: { module: dispModule, entryPoint: 'vsUv' },
    fragment: { module: dispModule, entryPoint: 'fsUv', targets: [{ format }] },
    primitive: { topology: 'triangle-list' },
  });
  const resamplePipeline = device.createRenderPipeline({
    layout: 'auto',
    vertex: { module: resModule, entryPoint: 'vsUv' },
    fragment: { module: resModule, entryPoint: 'fsUv', targets: [{ format: 'rgba16float' }] },
    primitive: { topology: 'triangle-list' },
  });

  let textures = [];
  let simBind = [];
  let displayBind = [];
  let seedBind = null;
  let readIdx = 0;
  let simW = 0;
  let simH = 0;
  let hasArt = false;

  const info = adapter.info || {};
  const label = info.description || info.vendor || 'adapter';

  function makeTexture(w, h) {
    return device.createTexture({
      size: [w, h],
      format: 'rgba16float',
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.RENDER_ATTACHMENT,
    });
  }

  function pass(encoder, pipeline, bindGroup, target, clear = null) {
    const p = encoder.beginRenderPass({
      colorAttachments: [{
        view: target.createView(),
        loadOp: clear ? 'clear' : 'clear',
        storeOp: 'store',
        clearValue: clear || { r: 1, g: 0, b: 0, a: 1 },
      }],
    });
    p.setPipeline(pipeline);
    p.setBindGroup(0, bindGroup);
    p.draw(3);
    p.end();
  }

  function rebind() {
    simBind = textures.map((t) => device.createBindGroup({
      layout: simPipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: uniformBuffer } },
        { binding: 1, resource: t.createView() },
      ],
    }));
    displayBind = textures.map((t) => device.createBindGroup({
      layout: displayPipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: { buffer: uniformBuffer } },
        { binding: 1, resource: t.createView() },
        { binding: 2, resource: sampler },
        { binding: 3, resource: { buffer: paletteBuffer } },
      ],
    }));
    seedBind = device.createBindGroup({
      layout: seedPipeline.getBindGroupLayout(0),
      entries: [{ binding: 0, resource: { buffer: uniformBuffer } }],
    });
  }

  function writeUniform(p) {
    uData[0] = 1 / simW;
    uData[1] = 1 / simH;
    uData[2] = p.feed;
    uData[3] = p.kill;
    uData[4] = p.dt;
    uData[5] = p.mode;
    uData[6] = p.brushR;
    uData[7] = p.brushAmt;
    uData[8] = p.brushX;
    uData[9] = p.brushY;
    uData[10] = p.prevX ?? p.brushX;
    uData[11] = p.prevY ?? p.brushY;
    uData[12] = p.time;
    uData[13] = p.halftoneCell;
    //  ink sits at byte 64 (align 16 after time/halftone/pads) → float index 16
    uData[14] = 0;
    uData[15] = 0;
    uData[16] = p.inkIndex ?? 0;
    uData[17] = p.seedMode;
    uData[18] = 0;
    uData[19] = 0;
    device.queue.writeBuffer(uniformBuffer, 0, uData);
  }

  device.pushErrorScope?.('validation');

  return {
    kind: 'WebGPU',
    detail: label,
    get simSize() { return { w: simW, h: simH }; },

    resize(cssW, cssH, dpr, simTarget) {
      const aspect = cssH / cssW;
      const dispW = Math.max(240, Math.min(2400, Math.round(cssW * dpr)));
      const dispH = Math.max(160, Math.round(dispW * aspect));
      const w = Math.max(160, Math.round(Math.min(cssW * dpr, simTarget)));
      const h = Math.max(120, Math.round(w * aspect));
      const halftoneCell = Math.max(3.4, 4.5 * dpr);

      const old = textures;
      const oldRead = readIdx;
      const keep = hasArt && old.length === 2;

      const same = w === simW && h === simH && canvas.width === dispW && canvas.height === dispH;
      if (same) return { simW: w, simH: h, dispW, dispH, halftoneCell };

      simW = w;
      simH = h;
      canvas.width = dispW;
      canvas.height = dispH;
      textures = [makeTexture(w, h), makeTexture(w, h)];
      rebind();
      readIdx = 0;

      if (keep) {
        //  rescale the existing painting into the new grid instead of wiping it
        const enc = device.createCommandEncoder();
        textures.forEach((target) => {
          const bind = device.createBindGroup({
            layout: resamplePipeline.getBindGroupLayout(0),
            entries: [
              { binding: 1, resource: old[oldRead].createView() },
              { binding: 2, resource: sampler },
            ],
          });
          pass(enc, resamplePipeline, bind, target);
        });
        device.queue.submit([enc.finish()]);
        device.queue.onSubmittedWorkDone().then(() => old.forEach((t) => t.destroy()));
      }
      return { simW: w, simH: h, dispW, dispH, halftoneCell };
    },

    seed(mode, p) {
      writeUniform({ ...p, seedMode: mode });
      const enc = device.createCommandEncoder();
      pass(enc, seedPipeline, seedBind, textures[readIdx]);
      device.queue.submit([enc.finish()]);
      hasArt = true;
    },

    clear() {
      const enc = device.createCommandEncoder();
      textures.forEach((t) => {
        const rp = enc.beginRenderPass({
          colorAttachments: [{ view: t.createView(), loadOp: 'clear', storeOp: 'store', clearValue: { r: 1, g: 0, b: 0, a: 1 } }],
        });
        rp.end();
      });
      device.queue.submit([enc.finish()]);
      hasArt = false;
    },

    warmup(steps, p) {
      if (!steps) return;
      writeUniform(p);
      const enc = device.createCommandEncoder();
      for (let i = 0; i < steps; i++) {
        const write = 1 - readIdx;
        pass(enc, simPipeline, simBind[readIdx], textures[write]);
        readIdx = write;
      }
      device.queue.submit([enc.finish()]);
      hasArt = true;
    },

    frame(p) {
      writePalette(p.palette);
      writeUniform(p);
      const steps = Math.max(1, Math.round(p.speed));
      const enc = device.createCommandEncoder();
      for (let i = 0; i < steps; i++) {
        const write = 1 - readIdx;
        pass(enc, simPipeline, simBind[readIdx], textures[write]);
        readIdx = write;
      }
      const display = enc.beginRenderPass({
        colorAttachments: [{
          view: context.getCurrentTexture().createView(),
          loadOp: 'clear',
          storeOp: 'store',
          clearValue: { r: 0.98, g: 0.97, b: 0.95, a: 1 },
        }],
      });
      display.setPipeline(displayPipeline);
      display.setBindGroup(0, displayBind[readIdx]);
      display.draw(3);
      display.end();
      device.queue.submit([enc.finish()]);
      hasArt = true;
    },

    wait() { return device.queue.onSubmittedWorkDone(); },
    dispose() { textures.forEach((t) => t.destroy()); device.destroy(); },
  };
}
