/* Moksha Paint — controller.
 *
 * The painting is a Gray-Scott reaction–diffusion field printed through a riso
 * duotone display pass. Three interchangeable backends do the work:
 *
 *   1. WebGPU   — WGSL fragment passes, rgba16float ping-pong targets
 *   2. WebGL2   — the same maths in GLSL ES 3.0, RGBA16F framebuffers
 *   3. Canvas2D — software typed-array sim, dithered, works anywhere
 *
 * Pick one with ?backend=webgpu|webgl2|cpu; otherwise it degrades automatically.
 */

import { createWebGPUBackend } from './backends/webgpu.js';
import { createWebGL2Backend } from './backends/webgl2.js';
import { createCPU2DBackend } from './backends/cpu2d.js';

const wrap = document.getElementById('canvas-wrap');
const overlay = document.getElementById('gpu-overlay');
const overlayTitle = document.getElementById('overlay-title');
const overlayMsg = document.getElementById('overlay-msg');
const overlayHint = document.getElementById('overlay-hint');
const sbGpu = document.getElementById('sb-gpu');
const sbInk = document.getElementById('sb-ink');
const sbFps = document.getElementById('sb-fps');
const feedEl = document.getElementById('feed');
const killEl = document.getElementById('kill');
const speedEl = document.getElementById('speed');
const chipFg = document.getElementById('chip-fg');

//  Riso ink drums: plate A only. Plate B is fixed Riso blue in the backends.
const PALETTE = [
  ['Riso pink', '#FF48B0'], ['Riso blue', '#0078BF'], ['Federal blue', '#3D5588'],
  ['Riso red', '#F15060'], ['Orange', '#FF6C2F'], ['Yellow', '#FFE800'],
  ['Green', '#00A95C'], ['Teal', '#00838A'], ['Mint', '#82D8D5'],
  ['Purple', '#765BA7'], ['Burgundy', '#914E72'], ['Fluoro orange', '#FF7477'],
  ['Sunflower', '#FFB511'], ['Lake', '#38558C'], ['Aqua', '#5EC8E5'],
  ['Sea foam', '#5EC8E5'], ['Bubble gum', '#F6A8C1'], ['Crimson', '#D7261E'],
  ['Sindoor', '#B3000F'], ['Haldi', '#E8A33D'], ['Indigo', '#2C3E8F'],
  ['Peacock', '#0E7C7B'], ['Lotus deep', '#C71076'], ['Petal', '#FFC2DE'],
  ['Hibiscus', '#E5402A'], ['Kumkum', '#7A0010'], ['Ink', '#1A0F2E'], ['Paper', '#F3EAD3'],
];

//  radii are fractions of the canvas HEIGHT (the backends correct the aspect,
//  so a brush is round on screen, not an ellipse on a wide canvas)
const TOOLS = {
  pencil: { radius: 0.005, dose: 0.55, mode: 0 },
  brush: { radius: 0.012, dose: 0.8, mode: 0 },
  spray: { radius: 0.026, dose: 0.75, mode: 2 },
  roller: { radius: 0.055, dose: 1.0, mode: 0 },
  eraser: { radius: 0.022, dose: 1.0, mode: 1 },
};

const PRESETS = {
  coral: [0.0545, 0.0620],
  mitosis: [0.0367, 0.0649],
  fingerprint: [0.0370, 0.0600],
  worms: [0.0780, 0.0610],
};

const qs = new URLSearchParams(location.search);
const qnum = (k) => (qs.get(k) !== null && !Number.isNaN(parseFloat(qs.get(k))) ? parseFloat(qs.get(k)) : null);

const st = {
  tool: 'brush',
  ink: PALETTE[0][1],
  inkName: PALETTE[0][0],
  inkIdx: 0,
  feed: 0.0545,
  kill: 0.0620,
  dt: 1.0,
  speed: 3,
  auto: false,
  demo: qs.get('demo') === '1',
  warm: qnum('warm') ?? 35,
  simMax: Math.round(Math.min(1024, Math.max(160, qnum('res') || 300))),
  halftoneCell: 4.5,
  simW: 0,
  simH: 0,
  frames: 0,
};
st.feed = qnum('f') ?? st.feed;
st.kill = qnum('k') ?? st.kill;
st.dt = qnum('dt') ?? st.dt;

const brush = { x: 0.5, y: 0.5, prevX: 0.5, prevY: 0.5, amt: 0, down: false };

//  every drum colour goes to the backends so a stroke keeps the ink it was
//  painted with, even after the palette selection moves on
const RGB = PALETTE.map(([, hex]) => hexToRGB(hex));
const PALETTE_FLAT = new Float32Array(RGB.length * 3);
RGB.forEach((c, i) => { PALETTE_FLAT[i * 3] = c[0]; PALETTE_FLAT[i * 3 + 1] = c[1]; PALETTE_FLAT[i * 3 + 2] = c[2]; });
let backend = null;
let backendName = 'pending';
let rafId = 0;
let visible = true;
let seedMode = qs.get('seed') === 'field' ? 1 : 0;

/* ---------------- helpers ---------------- */
function hexToRGB(hex) {           // hoisted: the palette table above needs it
  const n = parseInt(hex.slice(1), 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

function showOverlay(title, msg, hint) {
  overlayTitle.textContent = title;
  overlayMsg.textContent = msg;
  overlayHint.textContent = hint || '';
  overlay.classList.add('show');
}

function params(t) {
  const tool = TOOLS[st.tool] || TOOLS.brush;
  return {
    feed: st.feed,
    kill: st.kill,
    dt: st.dt,
    speed: st.speed,
    mode: tool.mode,
    brushR: tool.radius,
    brushAmt: brush.amt * tool.dose,
    brushX: brush.x,
    brushY: brush.y,
    prevX: brush.prevX,
    prevY: brush.prevY,
    time: t,
    halftoneCell: st.halftoneCell,
    inkIndex: st.inkIdx,
    palette: RGB,
    paletteFlat: PALETTE_FLAT,
    seedMode,
  };
}

/* ---------------- backend selection ---------------- */

//  capability probe on throwaway canvases so the real one is never poisoned
async function probeWebGPU() {
  if (!('gpu' in navigator)) return null;
  try {
    const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
    if (!adapter) return null;
    const info = adapter.info || {};
    return info.description || info.vendor || 'adapter';
  } catch {
    return null;
  }
}

function probeWebGL2() {
  try {
    const c = document.createElement('canvas');
    const gl = c.getContext('webgl2');
    if (!gl) return null;
    if (!gl.getExtension('EXT_color_buffer_float') && !gl.getExtension('EXT_color_buffer_half_float')) return null;
    const dbg = gl.getExtension('WEBGL_debug_renderer_info');
    const raw = dbg ? String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL)) : 'WebGL2';
    const gpu = raw.match(/(RTX|GTX|RX|Arc|Adreno|Apple|Mali|GeForce|Radeon|Iris|UHD)[^,)]*/i);
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return gpu ? gpu[0].trim() : raw.slice(0, 28);
  } catch {
    return null;
  }
}

function freshCanvas() {
  const old = document.getElementById('gpu-canvas');
  const next = document.createElement('canvas');
  next.id = 'gpu-canvas';
  old.replaceWith(next);
  return next;
}

async function pickBackend() {
  const forced = (qs.get('backend') || '').toLowerCase();
  const order = forced ? [forced] : ['webgpu', 'webgl2', 'cpu'];

  for (const kind of order) {
    try {
      if (kind === 'webgpu') {
        const detail = await probeWebGPU();
        if (!detail) continue;
        const b = await createWebGPUBackend(document.getElementById('gpu-canvas'));
        if (b) { backendName = `WebGPU · ${detail}`; return b; }
      } else if (kind === 'webgl2') {
        const detail = probeWebGL2();
        if (!detail) continue;
        const b = createWebGL2Backend(document.getElementById('gpu-canvas'));
        if (b) { backendName = `WebGL2 · ${detail}`; return b; }
      } else if (kind === 'cpu' || kind === 'canvas2d') {
        const b = createCPU2DBackend(document.getElementById('gpu-canvas'));
        if (b) { backendName = 'Canvas2D · software'; return b; }
      }
    } catch (err) {
      console.warn(`[moksha] ${kind} backend failed:`, err);
      freshCanvas();     // a dead context would poison every later tier
    }
  }
  return null;
}

/* ---------------- init ---------------- */
async function init() {
  backend = await pickBackend();
  if (!backend) {
    sbGpu.textContent = 'no renderer available';
    window.soulShell?.setLamp('bad');
    showOverlay('No renderer', 'Neither WebGPU, WebGL2 nor Canvas2D could be initialised here.', '');
    return;
  }

  sbGpu.textContent = backendName;
  document.documentElement.dataset.renderer = backendName;
  window.soulShell?.setLamp('ok');

  const set = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = v; };
  set('sys-status', 'device ready');
  set('sys-vendor', backendName.split('·')[0].trim());
  set('sys-arch', backendName);
  set('sys-device', backend.detail || '—');
  set('sys-format', 'canvas');

  doResize();
  const ro = new ResizeObserver(() => doResize());
  ro.observe(wrap);

  backend.clear();
  backend.seed(seedMode, params(0));
  backend.warmup(st.warm, params(0));
  startLoop();
}

function doResize() {
  if (!backend) return;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const rect = wrap.getBoundingClientRect();
  const cssW = Math.max(120, rect.width - 22);
  const cssH = Math.max(90, rect.height - 22);
  const simTarget = qnum('res') ? st.simMax : Math.max(180, Math.min(760, Math.round(cssW * 0.40)));
  const info = backend.resize(cssW, cssH, dpr, simTarget);
  if (!info) return;
  st.simW = info.simW;
  st.simH = info.simH;
  st.halftoneCell = info.halftoneCell;
  const el = document.getElementById('sys-simres');
  if (el) el.textContent = `${info.simW} × ${info.simH} sim → ${info.dispW} × ${info.dispH}`;
}

/* ---------------- frame loop ---------------- */
let last = performance.now();
let fpsAccum = 0;
let fpsCount = 0;

function frame(now) {
  rafId = 0;
  if (!backend || !visible) return;
  const rawDt = Math.max(0.0005, (now - last) / 1000);
  last = now;
  const t = now / 1000;

  if (st.auto && !brush.down) {
    brush.x = 0.5 + 0.33 * Math.sin(t * 0.31) * Math.cos(t * 0.13);
    brush.y = 0.5 + 0.28 * Math.sin(t * 0.23 + 1.7);
    brush.amt = 0.45 + 0.45 * Math.abs(Math.sin(t * 0.55));
  }

  backend.frame(params(t));
  brush.prevX = brush.x;
  brush.prevY = brush.y;
  st.frames++;

  fpsAccum += rawDt;
  fpsCount++;
  if (fpsAccum >= 0.5) {
    sbFps.textContent = `${Math.round(fpsCount / fpsAccum)} fps`;
    fpsAccum = 0;
    fpsCount = 0;
    const f = document.getElementById('sys-frames');
    if (f) f.textContent = st.frames.toLocaleString();
  }
  rafId = requestAnimationFrame(frame);
}

function startLoop() {
  if (!rafId && backend && visible) {
    last = performance.now();
    rafId = requestAnimationFrame(frame);
  }
}
function stopLoop() {
  if (rafId) cancelAnimationFrame(rafId);
  rafId = 0;
}

/* ---------------- input ---------------- */
function setBrushFromEvent(ev) {
  const c = document.getElementById('gpu-canvas');
  const rect = c.getBoundingClientRect();
  brush.x = Math.min(1, Math.max(0, (ev.clientX - rect.left) / rect.width));
  brush.y = Math.min(1, Math.max(0, (ev.clientY - rect.top) / rect.height));
}

function bindCanvasInput() {
  const c = document.getElementById('gpu-canvas');
  c.addEventListener('pointerdown', (ev) => {
    try { c.setPointerCapture(ev.pointerId); } catch { /* synthetic */ }
    brush.down = true;
    setBrushFromEvent(ev);
    brush.prevX = brush.x;
    brush.prevY = brush.y;
    brush.amt = 1;
    startLoop();
  });
  c.addEventListener('pointermove', (ev) => {
    if (!brush.down) return;
    setBrushFromEvent(ev);
    brush.amt = 1;
  });
  const end = () => { brush.down = false; brush.amt = 0; };
  c.addEventListener('pointerup', end);
  c.addEventListener('pointercancel', end);
  c.addEventListener('pointerleave', () => { if (!brush.down) brush.amt = 0; });
}

/* ---------------- palette + tools ---------------- */
const paletteEl = document.getElementById('palette');
PALETTE.forEach(([name, hex], i) => {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'swatch';
  b.style.background = hex;
  b.title = name;
  b.setAttribute('aria-label', name);
  b.setAttribute('aria-pressed', String(i === 0));
  b.addEventListener('click', () => {
    st.ink = hex;
    st.inkName = name;
    st.inkIdx = i;
    paletteEl.querySelectorAll('.swatch').forEach((s) => s.setAttribute('aria-pressed', String(s === b)));
    sbInk.textContent = `Ink: ${name}`;
    chipFg.style.background = hex;
    const inkLabel = document.getElementById('chem-ink');
    if (inkLabel) inkLabel.textContent = name;
  });
  paletteEl.appendChild(b);
});
chipFg.style.background = st.ink;
sbInk.textContent = `Ink: ${st.inkName}`;

function selectTool(name) {
  const tool = document.querySelector(`.tool[data-tool="${name}"]`);
  if (!tool) return;
  st.tool = name;
  document.querySelectorAll('.tool').forEach((t) => t.setAttribute('aria-pressed', String(t === tool)));
}

document.querySelectorAll('.tool').forEach((t) => {
  t.addEventListener('click', () => {
    if (t.dataset.tool === 'seed') { seedPatternAll(); return; }
    selectTool(t.dataset.tool);
  });
});

function seedPatternAll() {
  if (!backend) return;
  seedMode = 0;
  backend.seed(seedMode, params(performance.now() / 1000));
  backend.warmup(12, params(performance.now() / 1000));
  window.soulShell?.toast('Blessed with lotus');
}

function syncSliders() {
  if (feedEl) feedEl.value = String(st.feed);
  if (killEl) killEl.value = String(st.kill);
  if (speedEl) speedEl.value = String(st.speed);
  const inkLabel = document.getElementById('chem-ink');
  if (inkLabel) inkLabel.textContent = st.inkName;
}
feedEl?.addEventListener('input', () => { st.feed = parseFloat(feedEl.value); });
killEl?.addEventListener('input', () => { st.kill = parseFloat(killEl.value); });
speedEl?.addEventListener('input', () => { st.speed = parseInt(speedEl.value, 10); });

/* ---------------- shell events ---------------- */
document.addEventListener('window:hide', (ev) => {
  if (ev.detail.id !== 'win-paint') return;
  visible = false;
  stopLoop();
});
document.addEventListener('window:show', (ev) => {
  if (ev.detail.id !== 'win-paint') return;
  visible = true;
  startLoop();
});
document.addEventListener('window:resize', (ev) => {
  if (ev.detail.id === 'win-paint') setTimeout(doResize, 60);
});

/* ---------------- menu actions ---------------- */
function savePNG() {
  const c = document.getElementById('gpu-canvas');
  const name = `moksha-paint-${Date.now()}.png`;
  const done = (blob) => {
    if (!blob) { window.soulShell?.toast('Could not capture canvas'); return; }
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 4000);
    window.soulShell?.toast(`Saved ${name}`);
  };
  if (c.toBlob) c.toBlob(done, 'image/png');
  else done(null);
}

function applyPreset(name) {
  const p = PRESETS[name];
  if (!p) return;
  st.feed = p[0];
  st.kill = p[1];
  syncSliders();
  window.soulShell?.toast(`Preset: ${name}`);
}

window.moksha = {
  action(name) {
    switch (name) {
      case 'save':
      case 'save-png': savePNG(); break;
      case 'clear':
        if (!backend) return;
        brush.amt = 0;
        backend.clear();
        window.soulShell?.toast('Blank canvas — drag to paint');
        break;
      case 'seed': seedPatternAll(); break;
      case 'autopaint':
        st.auto = !st.auto;
        window.soulShell?.toast(st.auto ? 'Auto-paint on' : 'Auto-paint off');
        break;
      case 'toggle-panel':
        window.soulShell?.toast(`${backendName} · ${st.simW}×${st.simH} · ${st.frames} frames`);
        break;
      case 'fullscreen':
        if (document.fullscreenElement) document.exitFullscreen();
        else document.getElementById('win-paint').requestFullscreen?.();
        break;
      case 'preset-coral': applyPreset('coral'); break;
      case 'preset-mitosis': applyPreset('mitosis'); break;
      case 'preset-fingerprint': applyPreset('fingerprint'); break;
      case 'preset-worms': applyPreset('worms'); break;
      default: break;
    }
  },
};

/* ---------------- debug hooks ---------------- */
const errors = [];
window.addEventListener('error', (e) => errors.push(String(e.message)));
window.addEventListener('unhandledrejection', (e) => errors.push('promise: ' + String(e.reason)));

window.__soulStats = () => ({ ...st, visible, frames: st.frames, backend: backendName });
window.__soulWait = () => (backend ? backend.wait() : Promise.resolve());
window.__soulStep = (n = 60) => {
  if (!backend) return 0;
  const t0 = performance.now();
  for (let i = 0; i < n; i++) {
    backend.frame(params(performance.now() / 1000));
    brush.prevX = brush.x;
    brush.prevY = brush.y;
  }
  st.frames += n;
  return { frames: st.frames, ms: Math.round(performance.now() - t0), backend: backendName };
};

let probeEnabled = true;
function reportProbe() {
  if (!probeEnabled) return;
  fetch('/__probe', {
    method: 'POST',
    body: JSON.stringify({
      href: location.href,
      secure: window.isSecureContext,
      gpu: !!navigator.gpu,
      webgl2: (() => { try { return !!document.createElement('canvas').getContext('webgl2'); } catch { return false; } })(),
      backend: backendName,
      frames: st.frames,
      simW: st.simW,
      simH: st.simH,
      fps: sbFps.textContent,
      status: sbGpu.textContent,
      overlay: overlay.classList.contains('show') ? overlayTitle.textContent : null,
      errors,
      ua: navigator.userAgent,
    }),
  }).catch(() => { probeEnabled = false; });   // static hosts have no probe endpoint
}

syncSliders();
bindCanvasInput();
init()
  .then(() => setTimeout(reportProbe, 3500))
  .catch((err) => {
    console.error(err);
    window.soulShell?.setLamp('bad');
    showOverlay('Renderer failed', String(err && err.message ? err.message : err), 'Open the console.');
    setTimeout(reportProbe, 800);
  });
