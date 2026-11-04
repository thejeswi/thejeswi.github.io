/* Moksha Desktop 98 — window manager, taskbar, start menu.
   Vanilla JS, ~230 lines, no dependencies. */
(() => {
  'use strict';

  const desktopEl = document.getElementById('desktop');
  const tasksEl = document.getElementById('tasks');
  const startBtn = document.getElementById('start');
  const startMenu = document.getElementById('startmenu');
  const clockEl = document.getElementById('clock');
  const toastEl = document.getElementById('toast');
  const shutdownEl = document.getElementById('shutdown');

  let zTop = 10;
  let activeWin = null;
  const tasks = new Map(); // id -> button

  /* ---------- geometry helpers ---------- */
  const deskRect = () => desktopEl.getBoundingClientRect();

  function clampToDesk(el) {
    const d = deskRect();
    const w = el.offsetWidth;
    const h = el.offsetHeight;
    let left = el.offsetLeft;
    let top = el.offsetTop;
    left = Math.min(Math.max(left, -w + 90), d.width - 90);
    top = Math.min(Math.max(top, 0), Math.max(0, d.height - 26));
    el.style.left = left + 'px';
    el.style.top = top + 'px';
  }

  /* ---------- window state ---------- */
  const wins = new Map();
  document.querySelectorAll('.window').forEach((el) => {
    const id = el.id;
    const title = el.dataset.title || el.getAttribute('aria-label') || 'Window';
    wins.set(id, { el, title, minimized: false, maximized: false, prevRect: null, opened: false });

    const titleBar = el.querySelector('.title-bar');
    const controls = el.querySelector('.title-bar-controls');

    // focus on any interaction inside the window
    el.addEventListener('pointerdown', () => focusWin(id), true);

    // drag
    if (titleBar) {
      titleBar.addEventListener('pointerdown', (ev) => {
        if (ev.target.closest('button')) return;
        if (window.matchMedia('(max-width: 820px)').matches) return;
        const state = wins.get(id);
        if (state.maximized) return;
        const startX = ev.clientX;
        const startY = ev.clientY;
        const origLeft = el.offsetLeft;
        const origTop = el.offsetTop;
        titleBar.setPointerCapture(ev.pointerId);
        const move = (e) => {
          el.style.left = origLeft + (e.clientX - startX) + 'px';
          el.style.top = origTop + (e.clientY - startY) + 'px';
        };
        const up = () => {
          titleBar.removeEventListener('pointermove', move);
          titleBar.removeEventListener('pointerup', up);
          titleBar.removeEventListener('pointercancel', up);
          clampToDesk(el);
        };
        titleBar.addEventListener('pointermove', move);
        titleBar.addEventListener('pointerup', up);
        titleBar.addEventListener('pointercancel', up);
      });
      titleBar.addEventListener('dblclick', () => toggleMax(id));
    }

    // controls
    if (controls) {
      controls.addEventListener('click', (ev) => {
        const btn = ev.target.closest('button');
        if (!btn) return;
        const label = btn.getAttribute('aria-label');
        if (label === 'Close') closeWin(id);
        else if (label === 'Minimize') minimizeWin(id);
        else if (label === 'Maximize' || label === 'Restore') toggleMax(id);
      });
    }
  });

  function focusWin(id) {
    const st = wins.get(id);
    if (!st) return;
    if (st.el.classList.contains('hidden')) openWin(id);
    st.el.style.zIndex = ++zTop;
    activeWin = id;
    wins.forEach((s, k) => {
      const bar = s.el.querySelector('.title-bar');
      if (!bar) return;
      bar.classList.toggle('inactive', k !== id);
    });
    tasks.forEach((btn, k) => btn.setAttribute('aria-pressed', String(k === id && !wins.get(k).minimized)));
    document.dispatchEvent(new CustomEvent('window:focus', { detail: { id } }));
  }

  function taskButton(id) {
    let btn = tasks.get(id);
    if (btn) return btn;
    const st = wins.get(id);
    btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'task-btn';
    btn.textContent = st.title;
    btn.dataset.target = id;
    btn.addEventListener('click', (ev) => {
      ev.stopPropagation();
      const s = wins.get(id);
      if (!s.minimized && activeWin === id) minimizeWin(id);
      else openWin(id);
    });
    tasks.set(id, btn);
    tasksEl.appendChild(btn);
    return btn;
  }

  function openWin(id) {
    const st = wins.get(id);
    if (!st) return;
    st.el.classList.remove('hidden');
    st.minimized = false;
    st.opened = true;
    taskButton(id);
    focusWin(id);
    document.dispatchEvent(new CustomEvent('window:show', { detail: { id } }));
    requestAnimationFrame(() => {
      if (!st.maximized && window.innerWidth > 820) clampToDesk(st.el);
    });
  }

  function closeWin(id) {
    const st = wins.get(id);
    if (!st) return;
    st.el.classList.add('hidden');
    st.minimized = false;
    const btn = tasks.get(id);
    if (btn) { btn.remove(); tasks.delete(id); }
    if (activeWin === id) {
      activeWin = null;
      const next = [...wins.entries()].filter(([, s]) => !s.el.classList.contains('hidden'));
      if (next.length) focusWin(next[next.length - 1][0]);
    }
    document.dispatchEvent(new CustomEvent('window:hide', { detail: { id } }));
  }

  function minimizeWin(id) {
    const st = wins.get(id);
    if (!st) return;
    st.minimized = true;
    st.el.classList.add('hidden');
    const btn = tasks.get(id);
    if (btn) btn.setAttribute('aria-pressed', 'false');
    if (activeWin === id) activeWin = null;
    document.dispatchEvent(new CustomEvent('window:hide', { detail: { id } }));
  }

  function toggleMax(id) {
    const st = wins.get(id);
    if (!st) return;
    const el = st.el;
    const btn = el.querySelector('.title-bar-controls button[aria-label="Maximize"], .title-bar-controls button[aria-label="Restore"]');
    if (!st.maximized) {
      st.prevRect = { left: el.style.left, top: el.style.top, width: el.style.width, height: el.style.height };
      el.style.left = '0px';
      el.style.top = '0px';
      el.style.width = '100%';
      el.style.height = '100%';
      st.maximized = true;
      if (btn) btn.setAttribute('aria-label', 'Restore');
    } else {
      const p = st.prevRect || {};
      el.style.left = p.left || '';
      el.style.top = p.top || '';
      el.style.width = p.width || '';
      el.style.height = p.height || '';
      st.maximized = false;
      if (btn) btn.setAttribute('aria-label', 'Maximize');
    }
    document.dispatchEvent(new CustomEvent('window:resize', { detail: { id } }));
  }

  /* ---------- desktop icons ---------- */
  function selectIcon(el) {
    document.querySelectorAll('.desk-icon').forEach((x) => x.classList.toggle('selected', x === el));
  }

  document.querySelectorAll('.desk-icon').forEach((icon) => {
    const open = () => {
      selectIcon(icon);
      const id = icon.dataset.open;
      if (!wins.has(id)) return;
      const st = wins.get(id);
      if (!st.el.classList.contains('hidden')) focusWin(id);
      else openWin(id);
    };
    icon.addEventListener('click', () => open());
    icon.addEventListener('dblclick', open);
    icon.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') open(); });
  });

  desktopEl.addEventListener('pointerdown', (ev) => {
    if (ev.target === desktopEl) selectIcon(null);
  });

  /* ---------- menus (Win98 style: hover switches while open) ---------- */
  let menuOpen = null;

  function closeMenus() {
    document.querySelectorAll('.menu.open').forEach((m) => m.classList.remove('open'));
    menuOpen = null;
  }

  document.querySelectorAll('.menu').forEach((menu) => {
    const title = menu.querySelector('.menu-title');
    if (!title) return;
    title.addEventListener('click', (ev) => {
      ev.stopPropagation();
      const isOpen = menu.classList.contains('open');
      closeMenus();
      if (!isOpen) { menu.classList.add('open'); menuOpen = menu; }
    });
    menu.addEventListener('pointerenter', () => {
      if (menuOpen && menuOpen !== menu) {
        closeMenus();
        menu.classList.add('open');
        menuOpen = menu;
      }
    });
  });

  document.addEventListener('pointerdown', (ev) => {
    if (!ev.target.closest('.menu')) closeMenus();
  });

  /* ---------- delegated actions ---------- */
  document.addEventListener('click', (ev) => {
    const opener = ev.target.closest('[data-open]');
    if (opener && !opener.classList.contains('desk-icon')) {
      closeStartMenu();
      closeMenus();
      openWin(opener.dataset.open);
      return;
    }
    const act = ev.target.closest('[data-action]');
    if (!act) return;
    const action = act.dataset.action;
    if (act.closest('.menu-dropdown')) closeMenus();
    if (action === 'close-window') {
      const win = act.closest('.window');
      if (win) closeWin(win.id);
      return;
    }
    if (action === 'tidy') {
      tidyWidgets();
      closeStartMenu();
      return;
    }
    if (action === 'shutdown') {
      closeStartMenu();
      shutdownEl.classList.add('open');
      return;
    }
    if (action === 'about') {
      openWin('win-about');
      return;
    }
    if (action === 'help') {
      openWin('win-readme');
      return;
    }
    if (window.moksha && typeof window.moksha.action === 'function') {
      window.moksha.action(action, act);
    }
  });

  /* ---------- start menu ---------- */
  function closeStartMenu() {
    startMenu.classList.remove('open');
    startBtn.setAttribute('aria-expanded', 'false');
  }
  startBtn.addEventListener('click', (ev) => {
    ev.stopPropagation();
    const open = startMenu.classList.toggle('open');
    startBtn.setAttribute('aria-expanded', String(open));
  });
  document.addEventListener('pointerdown', (ev) => {
    if (!startMenu.classList.contains('open')) return;
    if (ev.target.closest('#startmenu') || ev.target.closest('#start')) return;
    closeStartMenu();
  });
  document.addEventListener('keydown', (ev) => {
    if (ev.key === 'Escape') { closeStartMenu(); closeMenus(); }
  });

  /* ---------- clock ---------- */
  function tickClock() {
    const d = new Date();
    let h = d.getHours();
    const ap = h >= 12 ? 'PM' : 'AM';
    h = h % 12 || 12;
    clockEl.textContent = `${h}:${String(d.getMinutes()).padStart(2, '0')} ${ap}`;
  }
  tickClock();
  setInterval(tickClock, 15000);

  /* ---------- toast ---------- */
  let toastTimer = null;
  function toast(msg, ms = 2600) {
    toastEl.textContent = msg;
    toastEl.classList.add('open');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toastEl.classList.remove('open'), ms);
  }

  /* ---------- public shell API ---------- */
  window.soulShell = {
    open: openWin,
    close: closeWin,
    toast,
    isVisible(id) {
      const st = wins.get(id);
      return !!st && !st.el.classList.contains('hidden');
    },
    setLamp(state) {
      const lamp = document.getElementById('gpu-lamp');
      if (!lamp) return;
      lamp.classList.remove('bad', 'idle');
      if (state !== 'ok') lamp.classList.add(state === 'bad' ? 'bad' : 'idle');
      const label = document.getElementById('gpu-label');
      if (label) label.textContent = state === 'ok' ? 'WebGPU' : state === 'bad' ? 'no GPU' : 'GPU';
    },
  };

  /* ---------- draggable collage widgets ----------
     Every cut-out on the desktop is a graphic widget: grab it and move it. They
     live below the app windows, so a dragged widget can never cover a window. */
  const WIDGET_KEY = 'moksha.widgets.v3';
  const widgetEls = [...document.querySelectorAll('.cut'), document.getElementById('sign')].filter(Boolean);
  let widgetZ = 1;

  const deskBox = () => desktopEl.getBoundingClientRect();

  function widgetKey(el, idx) {
    const raw = (el.getAttribute && el.getAttribute('class')) || '';
    const cls = raw.trim().split(/\s+/).filter((c) => c && c !== 'cut').join('_');
    return `${idx}-${cls || el.id || 'w'}`;
  }

  /*  Drag is a transform translate, never left/top.
   *  These pieces are rotated, and a rotated element's bounding box is bigger
   *  than its layout box — converting the rect to left/top therefore jumps the
   *  piece on grab and the piece stops tracking the pointer. Prepending a
   *  translate() to the authored transform keeps the grab point exactly under
   *  the finger. */
  function baseOf(el) {
    if (el.dataset.base !== undefined) return el.dataset.base;
    let base = '';
    if (el.id === 'sign') {
      base = 'translateX(-50%) rotate(-2deg)';   // keep the percentage live
    } else {
      const computed = getComputedStyle(el).transform;
      base = computed && computed !== 'none' ? computed : '';
    }
    el.dataset.base = base;
    return base;
  }

  function offsetOf(el) {
    return [parseFloat(el.dataset.dx || '0'), parseFloat(el.dataset.dy || '0')];
  }

  function applyOffset(el, dx, dy) {
    const base = baseOf(el);
    el.style.transform = `translate(${dx}px, ${dy}px)${base ? ' ' + base : ''}`;
    el.dataset.dx = String(dx);
    el.dataset.dy = String(dy);
  }

  function clampOffset(el, dx, dy) {
    const d = deskBox();
    const margin = 64;                       // a grabbable sliver stays on screen
    const r = el.getBoundingClientRect();
    let adjX = 0;
    let adjY = 0;
    if (r.right < margin) adjX = margin - r.right;
    else if (r.left > d.width - margin) adjX = (d.width - margin) - r.left;
    if (r.bottom < margin) adjY = margin - r.bottom;
    else if (r.top > d.height - margin) adjY = (d.height - margin) - r.top;
    return [dx + adjX, dy + adjY];
  }

  function saveWidgets() {
    const store = {};
    widgetEls.forEach((el) => {
      if (!el.dataset.widget) return;
      if (el.dataset.dx || el.dataset.dy) {
        store[el.dataset.widget] = { dx: el.dataset.dx, dy: el.dataset.dy, moved: '1' };
      }
    });
    try { localStorage.setItem(WIDGET_KEY, JSON.stringify(store)); } catch { /* private mode */ }
  }

  function loadWidgets() {
    let store = {};
    try { store = JSON.parse(localStorage.getItem(WIDGET_KEY) || '{}'); } catch { store = {}; }
    widgetEls.forEach((el) => {
      const pos = el.dataset.widget && store[el.dataset.widget];
      if (!pos || !pos.moved) return;
      if (el.classList.contains('fairy')) el.style.animation = 'none';
      applyOffset(el, parseFloat(pos.dx) || 0, parseFloat(pos.dy) || 0);
    });
  }

  function tidyWidgets() {
    try { localStorage.removeItem(WIDGET_KEY); } catch { /* ignore */ }
    widgetEls.forEach((el) => {
      el.style.transform = '';
      el.style.zIndex = '';
      el.style.animation = '';
      delete el.dataset.dx;
      delete el.dataset.dy;
      el.classList.remove('dragging');
    });
    toast('Collage tidied');
  }

  function makeWidget(el, idx) {
    el.dataset.widget = widgetKey(el, idx);

    el.addEventListener('pointerdown', (ev) => {
      if (ev.button !== 0 && ev.button !== undefined) return;
      ev.preventDefault();
      ev.stopPropagation();

      const [dx0, dy0] = offsetOf(el);
      const startX = ev.clientX;
      const startY = ev.clientY;

      //  a CSS keyframe animation on transform would fight the drag
      el.style.animation = 'none';
      el.classList.add('dragging');
      el.style.zIndex = String(++widgetZ + 10);
      try { el.setPointerCapture(ev.pointerId); } catch { /* synthetic pointer */ }

      const move = (e) => {
        let dx = dx0 + (e.clientX - startX);
        let dy = dy0 + (e.clientY - startY);
        applyOffset(el, dx, dy);
        [dx, dy] = clampOffset(el, dx, dy);
        if (String(dx) !== el.dataset.dx || String(dy) !== el.dataset.dy) applyOffset(el, dx, dy);
      };
      const up = () => {
        el.removeEventListener('pointermove', move);
        el.removeEventListener('pointerup', up);
        el.removeEventListener('pointercancel', up);
        el.classList.remove('dragging');
        saveWidgets();
      };
      el.addEventListener('pointermove', move);
      el.addEventListener('pointerup', up);
      el.addEventListener('pointercancel', up);
    });

    el.addEventListener('keydown', (e) => {
      const step = e.shiftKey ? 24 : 8;
      const map = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] };
      const delta = map[e.key];
      if (!delta) return;
      e.preventDefault();
      const [dx, dy] = offsetOf(el);
      applyOffset(el, dx + delta[0], dy + delta[1]);
      saveWidgets();
    });
  }

  widgetEls.forEach(makeWidget);
  loadWidgets();
  window.addEventListener('resize', () => {
    widgetEls.forEach((el) => {
      if (!el.dataset.dx && !el.dataset.dy) return;
      const [dx, dy] = offsetOf(el);
      const [cx, cy] = clampOffset(el, dx, dy);
      if (cx !== dx || cy !== dy) applyOffset(el, cx, cy);
    });
  });

  /* open the paint window on load */
  requestAnimationFrame(() => {
    openWin('win-paint');
    focusWin('win-paint');
  });
})();
