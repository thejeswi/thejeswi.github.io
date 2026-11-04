# SOUL.EXE — Moksha Desktop 98

A Win98 desktop pasted onto an Indian truck-art collage, running a real WebGPU paint program.
Tailnet only: **https://bazzite.taila8aee7.ts.net/**

```
                 ╔══════ HORN OK PLEASE ══════╗
    lotus      ✂  ┌ untitled - Paint ───────┐ │  lips, ghost hand
    cut-outs      │ File Edit View Options  │ │
                  │ ┌──┐ ┌───────────────┐  │ │  dancer crossing
                  │ │▨▨│ │  riso-printed │  │ │  the window border
                  │ │▨▨│ │  lotus shrine  │  │ │
                  │ └──┘ └───────────────┘  │ │  eye stack,
                  │ palette (28 riso inks)  │ │  banknote, tape
                  └─────────────────────────┘ │
```

## Design provenance

The art direction came from a review by Claude Opus 5.5 (`design/opus-review.md`) against the reference
collage the user supplied (`design/og-reference.jpg`). Its thesis: *"Your build is a clean Vista demo.
The OG image is a pasted-up collage. 'Further' means more layers, more overlap and more clashing print
textures, not more polish."* What that turned into:

| Decision | What shipped |
| --- | --- |
| Scale clash + edge bleed | 11 cut-outs, four cropped by the viewport, three crossing the window border |
| Sign-painter's headline | ragged yellow tin plate, Yatra One Devanagari over Baloo 2 caps, `OK` in a red chip, cyan extrude, tilted −2°, taped to the sky |
| Clashing print idioms | flat miniature lotuses, glossy airbrushed lips, halftone dancer and grass, photocopied banknote, sticker-sheet trio |
| The window as shrine | canvas opens seeded with a lotus rosette; henna hand + mandala stamped under the ink |
| Riso instead of 3D shading | display pass rebuilt as two ink plates: pink fill + blue fronts, halftone at 15°/75°, deliberate misregistration |

## What is in the box

| Piece | Notes |
| --- | --- |
| `css/98.css` | 98.css by jdan (MIT), vendored from npm `98.css@0.1.21`. No CDN, no JS. |
| `index.html` | Sprite sheet of hand-drawn `<symbol>` cut-outs, collage layers, sign, five windows, taskbar, start menu. |
| `css/desktop.css` | Collage geometry and z-order, sign typography, cut-out white borders + paste shadows, window chrome, phone layout, motion. |
| `js/wm.js` | ~260 lines: drag, focus, minimise/maximise/close, taskbar buttons, start menu, tray clock, toast. Emits `window:show/hide/resize`. |
| `js/paint.js` | WebGPU Gray–Scott sim (WGSL, ping-pong `rgba16float`, 300–760 px grid) + riso display pass at device resolution. |
| `assets/wallpaper.svg` | Deeper Frutiger sky, clouds torn with `feTurbulence`+`feDisplacementMap`, halftone grain in the hills. |
| `fonts/` | Yatra One, Baloo 2 (variable), Kaushan Script, Tiro Devanagari Hindi — all OFL, served locally. |
| `server.py` | Static server on `127.0.0.1:8090` + `POST/GET /__probe` for headless checks. |
| `design/` | Reference image, Opus brief, Opus review, v1 HTML/CSS. |

## Renderers (it runs without WebGPU)

The canvas asks for a renderer in this order and silently degrades:

| Backend | How | Grid | Notes |
| --- | --- | --- | --- |
| **WebGPU** | WGSL fragment passes, `rgba16float` ping-pong | 180–760 px | the intended path |
| **WebGL2** | identical maths in GLSL ES 3.0, RGBA16F FBOs | same | any browser with float render targets |
| **Canvas2D** | software typed-array sim, dithered print look | ≤220 px | runs anywhere, ~30 fps |

Force one with `?backend=webgpu|webgl2|cpu`; otherwise it probes capabilities on throwaway
canvases first (a failed context poisons a canvas forever) and picks the best available. The
status bar and system tray name the live backend.

## Widgets on the desktop

Every cut-out — lotuses, lips, dancer, banknote, eyes, stickers, tapes, the sign, the ghost hand —
is draggable. Drag moves by a transform delta so the piece tracks the pointer exactly (rotated
pieces have bigger bounding boxes than layout boxes, which is what makes naive `left`/`top` drags
jump), arrow keys nudge a focused piece, positions persist in `localStorage`, and **Start → Tidy
collage** resets them. Widgets live below the app windows, so a floating graphic can never cover an
app.

## Painter's controls

- **Drag** to paint. Ink seeds chemical B; fronts grow from wherever you put them. Strokes are
  stamped as a capsule between the previous and current pointer position, so a fast drag leaves a
  continuous line instead of dots, and the brush is aspect-corrected so it stays round.
- **Tools:** pencil / brush / airbrush (speckles) / roller / eraser / "bless with lotus" (reseeds the rosette).
- **Palette:** 28 riso ink drums — plate A only. Plate B is fixed Riso blue `#0078BF`.
  **Changing the swatch only affects new strokes:** every pixel carries the drum that painted it
  (the free blue channel of the `rgba16float` field), the id rides along with the chemical front
  (winner-take-all), and the display pass looks the colour up in a 28-entry palette uniform — so old
  work keeps its ink and the strokes layer like separate plates.
- **Options → Chemistry…** moves Feed / Kill / sim steps; **Options → presets** morph the culture into
  coral, mitosis, fingerprint or worms.
- **File → Save As…** exports a PNG straight from the WebGPU canvas.
- Ink plate, halftone, misregistration and paper grain are one fragment shader; the chemistry grid stays
  small so shapes stay big and cheap (~0.4 ms/frame at 789 px wide).

## Serving it

```bash
systemctl --user status soul98      # static server, enabled at boot
tailscale serve status              # https://bazzite.taila8aee7.ts.net -> 127.0.0.1:8090
```

`tailscale serve` is not optional: WebGPU needs a secure context. Local dev on `http://127.0.0.1:8090/`
works because loopback counts as secure.

## Browser note (this machine)

Chromium flatpak 156 needs the GPU path forced or `requestAdapter()` returns null:

```bash
flatpak run org.chromium.Chromium --enable-unsafe-webgpu --ignore-gpu-blocklist \
  --enable-features=Vulkan --disable-gpu-sandbox https://bazzite.taila8aee7.ts.net/
```

Phone Chrome 121+ / recent Safari needs no flags. Check `chrome://gpu` → *WebGPU: Hardware accelerated*.

## Debug hooks

- `window.__soulStats()` — ink, feed/kill, sim + display size, frames.
- `window.__soulStep(n)` — render `n` frames synchronously (rAF throttles to 1 Hz in an unfocused window).
- `window.__soulInk()` / `window.__soulWait()` — canvas probe / queue drain.
- `POST /__probe`, `GET /__probe` — last 50 page check-ins as JSON.
- URL overrides: `?res=&f=&k=&dt=&warm=&seed=field&demo=1`.

## Screenshots

`screenshots/` — desktop, phone (390×844), start menu, chemistry, system properties, read me,
canvas close-up.

## Layout

```
~/Personal/soul98/
├── index.html            server.py            README.md
├── css/{98.css, desktop.css}
├── js/{wm.js, paint.js}
├── assets/{wallpaper.svg, favicon.svg}
├── fonts/{YatraOne, baloo2, KaushanScript, TiroDevanagariHindi}
├── design/{og-reference.jpg, opus-brief.md, opus-review.md, index-v1.html, desktop-v1.css, README-v1.md}
├── screenshots/
└── probes.jsonl
```

Unit: `~/.config/systemd/user/soul98.service`.
