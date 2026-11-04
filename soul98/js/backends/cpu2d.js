/* Canvas2D backend — software Gray-Scott on typed arrays, dithered to look printed.
   Last-resort fallback so the desktop still paints with no WebGPU and no WebGL2. */

const BAYER = [0, 2, 3, 1];

export function createCPU2DBackend(canvas) {
  const ctx = canvas.getContext('2d', { alpha: false });
  if (!ctx) return null;

  const MAX_W = 220;          // CPU grid is deliberately tiny
  let W = 0;
  let H = 0;
  let u = null;
  let v = null;
  let id = null;        // per-pixel ink drum index (0..27)
  let u2 = null;
  let v2 = null;
  let off = null;             // offscreen ImageData canvas
  let offCtx = null;
  let image = null;
  let hasArt = false;

  function alloc(w, h) {
    W = w;
    H = h;
    u = new Float32Array(w * h).fill(1);
    v = new Float32Array(w * h);
    id = new Float32Array(w * h);
    u2 = new Float32Array(w * h).fill(1);
    v2 = new Float32Array(w * h);
    off = document.createElement('canvas');
    off.width = w;
    off.height = h;
    offCtx = off.getContext('2d', { alpha: false });
    image = offCtx.createImageData(w, h);
  }

  function sample(from, x, y) {
    const xi = x < 0 ? 0 : x >= W ? W - 1 : x;
    const yi = y < 0 ? 0 : y >= H ? H - 1 : y;
    return yi * W + xi;
  }

  function step(p) {
    const dt = p.dt;
    const f = p.feed;
    const k = p.kill;
    const brushR2 = p.brushR * p.brushR;
    const bx = p.brushX * W;
    const by = p.brushY * H;
    const px = (p.prevX ?? p.brushX) * W;
    const py = (p.prevY ?? p.brushY) * H;
    const sx = bx - px;
    const sy = by - py;
    const segLen2 = sx * sx + sy * sy;
    const brushing = p.brushAmt > 0.001;
    const brushInk = p.inkIndex ?? 0;

    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const i = y * W + x;
        const c = u[i];
        const d = v[i];

        const l = sample(i, x - 1, y);
        const r = sample(i, x + 1, y);
        const up = sample(i, x, y - 1);
        const dn = sample(i, x, y + 1);
        const lu = sample(i, x - 1, y - 1);
        const ru = sample(i, x + 1, y - 1);
        const ld = sample(i, x - 1, y + 1);
        const rd = sample(i, x + 1, y + 1);

        const lapU = (u[l] + u[r] + u[up] + u[dn]) * 0.2 + (u[lu] + u[ru] + u[ld] + u[rd]) * 0.05 - c;
        const lapV = (v[l] + v[r] + v[up] + v[dn]) * 0.2 + (v[lu] + v[ru] + v[ld] + v[rd]) * 0.05 - d;

        const reaction = c * d * d;
        let nu = c + (1.0 * lapU - reaction + f * (1 - c)) * dt;
        let nv = d + (0.5 * lapV + reaction - (f + k) * d) * dt;

        if (brushing) {
          //  distance to the stroke segment, normalised by height so the brush is round
          const dx = x + 0.5 - px;
          const dy = y + 0.5 - py;
          const tt = segLen2 > 1e-6 ? Math.min(1, Math.max(0, (dx * sx + dy * sy) / segLen2)) : 0;
          const qx = dx - sx * tt;
          const qy = dy - sy * tt;
          const dist = Math.hypot(qx, qy) / H;
          if (dist * dist < brushR2) {
            const fall = 1 - Math.min(1, Math.max(0, (dist - p.brushR * 0.25) / (p.brushR * 0.75)));
            const amt = Math.min(1, Math.max(0, fall * p.brushAmt));
            if (p.mode > 1.5) {
              const n = Math.random();
              if (n > 0.55) nv = Math.max(nv, amt * 0.95);
            } else if (p.mode > 0.5) {
              nv *= 1 - amt * 0.9;
            } else {
              nv = Math.max(nv, amt * 0.95);
              nu = Math.min(nu, 1 - amt * 0.15);
              id[i] = brushInk;         // this stroke owns the pixels it lays down
            }
          }
        }

        //  the ink id follows the chemical front, so older strokes keep their colour
        let nid = id[i];
        let bestV = d;
        const nbrs = [l, r, up, dn, lu, ru, ld, rd];
        for (let k = 0; k < 8; k++) {
          const j = nbrs[k];
          if (v[j] > bestV) { bestV = v[j]; nid = id[j]; }
        }
        u2[i] = nu < 0 ? 0 : nu > 1 ? 1 : nu;
        v2[i] = nv < 0 ? 0 : nv > 1 ? 1 : nv;
        id[i] = nid;
      }
    }
    const tu = u; u = u2; u2 = tu;
    const tv = v; v = v2; v2 = tv;
    hasArt = true;
  }

  function paint(p) {
    const data = image.data;
    const paper = [243, 234, 211];
    const palette = p.palette || [[1, 0, 0]];
    const inkB = [0, 120, 191];
    const cell = 2.0;

    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const i = y * W + x;
        const vv = v[i];
        const uu = u[i];
        const a = Math.max(smooth(0.06, 0.30, vv), 1 - smooth(0.22, 0.55, uu));
        const bi = sample(i, x + 2, y - 2);
        const b = smooth(0.16, 0.44, v[bi]);

        const tA = (BAYER[(y % 2) * 2 + (x % 2)] + 0.5) / 4;
        const tB = (BAYER[((y + 1) % 2) * 2 + ((x + 1) % 2)] + 0.5) / 4;
        const onA = a > tA ? 1 : 0;
        const onB = b > tB ? 1 : 0;

        const drum = palette[Math.max(0, Math.min(palette.length - 1, Math.round(id[i])))] || [0, 0, 0];
        const inkA = [drum[0] * 255, drum[1] * 255, drum[2] * 255];

        const grain = (Math.random() - 0.5) * 14;
        const o = i * 4;
        for (let ch = 0; ch < 3; ch++) {
          let col = paper[ch];
          if (onA) col *= 1 - (1 - inkA[ch] / 255) * 0.95;
          if (onB) col *= 1 - (1 - inkB[ch] / 255) * 0.46;
          data[o + ch] = col + grain;
        }
        data[o + 3] = 255;
      }
    }
    offCtx.putImageData(image, 0, 0);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(off, 0, 0, canvas.width, canvas.height);
  }

  function smooth(e0, e1, x) {
    const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
    return t * t * (3 - 2 * t);
  }

  return {
    kind: 'Canvas2D',
    detail: 'software (CPU)',
    get simSize() { return { w: W, h: H }; },

    resize(cssW, cssH, dpr, simTarget) {
      const aspect = cssH / cssW;
      const dispW = Math.max(240, Math.min(2400, Math.round(cssW * dpr)));
      const dispH = Math.max(160, Math.round(dispW * aspect));
      const target = Math.min(simTarget, MAX_W);
      const w = Math.max(96, Math.round(Math.min(cssW, target)));
      const h = Math.max(72, Math.round(w * aspect));
      const halftoneCell = Math.max(3.4, 4.5 * dpr);

      if (w === W && h === H && canvas.width === dispW && canvas.height === dispH) {
        return { simW: W, simH: H, dispW, dispH, halftoneCell };
      }

      const oldU = u;
      const oldV = v;
      const oldId = id;
      const oldW = W;
      const oldH = H;
      canvas.width = dispW;
      canvas.height = dispH;
      alloc(w, h);

      if (oldU && oldW && oldH) {
        //  nearest-neighbour rescale of the old field
        for (let y = 0; y < h; y++) {
          for (let x = 0; x < w; x++) {
            const sx = Math.min(oldW - 1, Math.floor((x / w) * oldW));
            const sy = Math.min(oldH - 1, Math.floor((y / h) * oldH));
            const si = sy * oldW + sx;
            const di = y * w + x;
            u[di] = oldU[si];
            v[di] = oldV[si];
            id[di] = oldId ? oldId[si] : 0;
          }
        }
      }
      return { simW: w, simH: h, dispW, dispH, halftoneCell };
    },

    seed(mode, p) {
      const inkIndex = p ? (p.inkIndex ?? 0) : 0;
      const aspect = W / H;
      for (let y = 0; y < H; y++) {
        for (let x = 0; x < W; x++) {
          const i = y * W + x;
          if (mode < 0.5) {
            const px = ((x + 0.5) / W - 0.5) * aspect;
            const py = (y + 0.5) / H - 0.52;
            const r = Math.hypot(px, py);
            const ang = Math.atan2(py, px);
            const petals = Math.pow(Math.abs(Math.cos(ang * 4)), 0.7);
            const bloom = 0.052 + 0.155 * petals;
            let val = r < bloom ? 0.95 : 0;
            val = Math.max(val, Math.abs(r - (bloom + 0.03)) < 0.007 ? 1 : 0);
            val = Math.max(val, r < 0.032 ? 0.95 : 0);
            u[i] = 1;
            v[i] = val;
            id[i] = inkIndex;
          } else {
            const gx = Math.floor(((x + 0.5) / W) * 9);
            const gy = Math.floor(((y + 0.5) / H) * 9);
            const h = hash(gx + 11.7, gy + 3.1);
            const cx = (((x + 0.5) / W) * 9) % 1 - 0.5;
            const cy = (((y + 0.5) / H) * 9) % 1 - 0.5;
            const rad = 0.17 + 0.27 * frac(h * 7.13);
            u[i] = 1;
            v[i] = h > 0.44 && Math.hypot(cx, cy) < rad ? 0.95 : 0;
            id[i] = v[i] > 0 ? inkIndex : 0;
          }
          if (Math.random() > 0.9985) v[i] = Math.max(v[i], 0.8);
        }
      }
      hasArt = true;
    },

    clear() {
      u.fill(1);
      v.fill(0);
      id.fill(0);
      hasArt = false;
    },

    warmup(steps, p) {
      for (let i = 0; i < steps; i++) step(p);
      hasArt = true;
    },

    frame(p) {
      const n = Math.max(1, Math.round(p.speed));
      for (let i = 0; i < n; i++) step(p);
      paint(p);
    },

    wait() { return Promise.resolve(); },
    dispose() { u = v = u2 = v2 = null; },
  };
}

function frac(x) { return x - Math.floor(x); }
function hash(x, y) {
  let p = (x * 0.1031 + y * 0.1337) % 1;
  p = frac(p);
  return frac(p * p * (p + 33.33) * 1031.7);
}
