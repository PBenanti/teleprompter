// Motore del prompter: scorrimento, comandi, cronometro, indicatore di lettura.
import { $, clamp, fmtTime, countWords } from './util.js';
import * as S from './settings.js';

const REPEATABLE = new Set(['faster', 'slower', 'fasterBig', 'slowerBig', 'back', 'forward',
  'fontUp', 'fontDown', 'marginUp', 'marginDown', 'cueUp', 'cueDown']);

export class Prompter {
  constructor(root, hooks = {}) {
    this.root = root;
    this.hooks = hooks;
    this.viewport = $('.tp-viewport', root);
    this.content = $('.tp-content', root);
    this.stage = $('.tp-stage', root);
    this.hud = $('.tp-hud', root);
    this.ui = {
      play: $('[data-act="toggle"]', root), speed: $('.tp-speed-val', root), elapsed: $('.tp-elapsed', root),
      remaining: $('.tp-remaining', root), wpm: $('.tp-wpm', root), bar: $('.tp-progress i', root),
      count: $('.tp-countdown', root), toast: $('.tp-toast', root), title: $('.tp-title', root),
      timer: $('.tp-timer', root)
    };
    this.active = false;
    this.playing = false;
    this.y = 0;
    this.maxY = 1;
    this.glide = 0;
    this.elapsed = 0;
    this.words = 0;
    this.blocks = [];
    this.sections = [];
    this.anchor = null;
    this.script = null;
    this.hudForcedOff = false;
    this.overlayOpen = false;
    this._frame = this._frame.bind(this);
    this._bind();
    S.onChange((s, patch) => this._onSettings(patch));
  }

  /* ---------- Apertura e chiusura ---------- */
  async open(script, { fullscreen = S.get().autoFullscreen, resume = null } = {}) {
    this.script = script;
    this.root.hidden = false;
    document.body.classList.add('prompting');
    this.active = true;
    this.ended = false;
    this.elapsed = 0;
    this.glide = 0;
    this.ui.title.textContent = script.title || 'Senza titolo';
    this._render(script.html);
    if (fullscreen) await this.enterFullscreen();
    this.measure(true);
    this.y = resume != null ? clamp(resume, 0, 1) * this.maxY : 0;
    this._captureAnchor();
    this._draw(true);
    this._showHud();
    document.fonts?.ready.then(() => this.active && this.measure());
    this._last = performance.now();
    cancelAnimationFrame(this._raf);
    this._raf = requestAnimationFrame(this._frame);
    this._emit();
  }

  close() {
    if (!this.active) return;
    const ratio = this.progress;
    this.pause();
    this.active = false;
    cancelAnimationFrame(this._raf);
    clearTimeout(this._countTimer);
    this.ui.count.hidden = true;
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    this.root.hidden = true;
    document.body.classList.remove('prompting');
    this.root.classList.remove('hud-off');
    this._emit();
    this.hooks.onClose?.(this.script, ratio);
  }

  setHtml(html) { // testo modificato mentre il prompter è aperto
    if (!this.active) return;
    this._render(html);
    this.measure();
  }

  _render(html) {
    this.content.innerHTML = html;
    this.words = countWords(this.content.textContent);
    if (S.get().markNotes) markNotes(this.content);
  }

  /* ---------- Misure ---------- */
  measure(fresh = false) {
    if (!this.active) return;
    const vh = this.viewport.clientHeight;
    this.vh = vh;
    this.cueY = vh * S.get().cuePos / 100;
    const cs = getComputedStyle(this.content);
    const linePx = parseFloat(cs.lineHeight) || parseFloat(cs.fontSize) * 1.4;
    this.content.style.top = Math.round(this.cueY - linePx / 2) + 'px';
    const kids = [...this.content.children].flatMap(k => (k.tagName === 'UL' || k.tagName === 'OL') ? [...k.children] : [k]);
    this.blocks = kids.map(k => ({ top: k.offsetTop, h: k.offsetHeight || 1, heading: /^H[1-3]$/.test(k.tagName) }));
    const heads = this.blocks.filter(b => b.heading);
    this.sections = (heads.length ? heads : this.blocks).map(b => b.top);
    this.maxY = Math.max(1, this.content.offsetHeight - linePx * 0.5);
    if (!fresh && this.anchor && this.blocks[this.anchor.i]) {
      const b = this.blocks[this.anchor.i];
      this.y = clamp(b.top + this.anchor.f * b.h, 0, this.maxY);
    }
    this._draw(true);
  }

  _captureAnchor() {
    const bl = this.blocks;
    if (!bl.length) { this.anchor = null; return; }
    let i = 0;
    for (let k = 0; k < bl.length; k++) { if (bl[k].top <= this.y) i = k; else break; }
    this.anchor = { i, f: clamp((this.y - bl[i].top) / bl[i].h, 0, 1.5) };
  }

  get progress() { return clamp(this.y / this.maxY, 0, 1); }

  /* ---------- Ciclo di animazione ---------- */
  _frame(now) {
    if (!this.active) return;
    const dt = Math.min(0.1, (now - this._last) / 1000);
    this._last = now;
    let moved = false;
    if (this.glide) {
      const step = Math.abs(this.glide) < 0.5 ? this.glide : this.glide * (1 - Math.exp(-dt * 14));
      this.y += step;
      this.glide -= step;
      moved = true;
    }
    if (this.playing) {
      this.y += S.get().speed * dt;
      this.elapsed += dt;
      moved = true;
      if (this.y >= this.maxY) {
        if (S.get().loop) { this.y = 0; this.glide = 0; }
        else { this.y = this.maxY; this.ended = true; this.pause(); this._toast('Fine dello script'); }
      }
    }
    if (moved) {
      this.y = clamp(this.y, 0, this.maxY);
      this._draw();
    }
    if (now - (this._lastUi || 0) > 200) {
      this._lastUi = now;
      this._captureAnchor();
      this._drawUi();
      if (this.playing && now - (this._lastEmit || 0) > 500) this._emit();
    }
    this._raf = requestAnimationFrame(this._frame);
  }

  _draw(withUi) {
    this.content.style.transform = `translate3d(0,${-this.y.toFixed(2)}px,0)`;
    if (withUi) this._drawUi();
  }

  _drawUi() {
    const s = S.get();
    this.ui.bar.style.transform = `scaleX(${this.progress.toFixed(4)})`;
    this.ui.speed.textContent = s.speed;
    this.ui.elapsed.textContent = fmtTime(this.elapsed);
    const rem = s.speed > 0 ? (this.maxY - this.y) / s.speed : Infinity;
    this.ui.remaining.textContent = isFinite(rem) ? '−' + fmtTime(rem) : '−:−−';
    this.ui.wpm.textContent = s.speed > 0 ? Math.round(this.words / (this.maxY / s.speed) * 60) + ' parole/min' : 'fermo';
    this.ui.play.classList.toggle('is-playing', this.playing);
    this.ui.play.title = this.playing ? 'Pausa' : 'Avvia';
  }

  /* ---------- Trasporto ---------- */
  play() {
    if (!this.active || this.playing || this._counting) return;
    if (this.ended || this.y >= this.maxY - 1) { this.y = 0; this.ended = false; this._draw(); }
    const n = S.get().countdown;
    if (n > 0 && this.y < 2) return this._countdown(n);
    this._start();
  }

  _start() {
    this.playing = true;
    this.root.classList.add('is-playing');
    this._last = performance.now();
    this._wake(true);
    this._showHud();
    this._drawUi();
    this._emit();
  }

  _countdown(n) {
    this._counting = true;
    const tick = () => {
      if (!this._counting) return;
      if (n <= 0) { this._counting = false; this.ui.count.hidden = true; this._start(); return; }
      this.ui.count.hidden = false;
      this.ui.count.textContent = n--;
      this._countTimer = setTimeout(tick, 1000);
    };
    tick();
  }

  pause() {
    if (this._counting) { this._counting = false; clearTimeout(this._countTimer); this.ui.count.hidden = true; }
    if (!this.playing) return;
    this.playing = false;
    this.root.classList.remove('is-playing');
    this._wake(false);
    this._showHud();
    this._drawUi();
    this._emit();
  }

  toggle() { (this.playing || this._counting) ? this.pause() : this.play(); }

  setSpeed(v, quiet) {
    v = clamp(Math.round(v), 0, 400);
    S.set({ speed: v });
    if (!quiet) this._toast('Velocità ' + v);
  }

  moveBy(px, smooth = true) {
    this.ended = false;
    if (smooth) this.glide = clamp(this.glide + px, -this.y - 1, this.maxY - this.y + 1);
    else { this.y = clamp(this.y + px, 0, this.maxY); this.glide = 0; this._draw(); }
  }

  seek(y, smooth = true) {
    this.ended = false;
    y = clamp(y, 0, this.maxY);
    if (smooth) this.glide = y - this.y;
    else { this.y = y; this.glide = 0; this._draw(true); }
  }

  seekRatio(r) { this.seek(clamp(r, 0, 1) * this.maxY, false); this._emit(); }

  gotoSection(dir) {
    const here = this.y + this.glide;
    let target;
    if (dir > 0) target = this.sections.find(t => t > here + 4);
    else target = [...this.sections].reverse().find(t => t < here - (this.playing ? S.get().speed * 1.5 : 4));
    if (target == null) target = dir > 0 ? this.maxY : 0;
    this.seek(target);
  }

  /* ---------- Azioni (tastiera, pulsanti, telecomando) ---------- */
  action(name, { repeat = false, value } = {}) {
    if (!this.active) return false;
    if (repeat && !REPEATABLE.has(name)) return true;
    const s = S.get();
    const jump = this.vh * s.jump / 100;
    switch (name) {
      case 'toggle': this.toggle(); break;
      case 'play': this.play(); break;
      case 'pause': this.pause(); break;
      case 'faster': this.setSpeed(s.speed + s.speedStep); break;
      case 'slower': this.setSpeed(s.speed - s.speedStep); break;
      case 'fasterBig': this.setSpeed(s.speed + s.speedBigStep); break;
      case 'slowerBig': this.setSpeed(s.speed - s.speedBigStep); break;
      case 'setSpeed': this.setSpeed(value, true); break;
      case 'back': this.moveBy(-jump); break;
      case 'forward': this.moveBy(jump); break;
      case 'scrollBy': this.moveBy(value || 0, false); break;
      case 'seekRatio': this.seekRatio(value || 0); break;
      case 'prevSection': this.gotoSection(-1); break;
      case 'nextSection': this.gotoSection(1); break;
      case 'top': this.seek(0); this.elapsed = 0; break;
      case 'end': this.seek(this.maxY); break;
      case 'fullscreen': this.toggleFullscreen(); break;
      case 'mirror': S.set({ mirrorH: !s.mirrorH }); this._toast(S.get().mirrorH ? 'Specchio attivo' : 'Specchio disattivo'); break;
      case 'mirrorV': S.set({ mirrorV: !s.mirrorV }); break;
      case 'fontUp': S.set({ fontSize: clamp(s.fontSize + 2, 16, 240) }); this._toast('Carattere ' + S.get().fontSize + ' px'); break;
      case 'fontDown': S.set({ fontSize: clamp(s.fontSize - 2, 16, 240) }); this._toast('Carattere ' + S.get().fontSize + ' px'); break;
      case 'marginUp': this._margins(1); break;
      case 'marginDown': this._margins(-1); break;
      case 'cueUp': S.set({ cuePos: clamp(s.cuePos - 1, 5, 90) }); break;
      case 'cueDown': S.set({ cuePos: clamp(s.cuePos + 1, 5, 90) }); break;
      case 'resetTimer': this.elapsed = 0; this._toast('Cronometro azzerato'); break;
      case 'hud': this.hudForcedOff = !this.hudForcedOff; this.hudForcedOff ? this._hideHud() : this._showHud(); break;
      case 'settings': this.hooks.onSettings?.(); break;
      case 'remote': this.hooks.onSettings?.('remote'); break;
      case 'edit': this.close(); break;
      case 'exit': this.close(); break;
      default: return false;
    }
    this._drawUi();
    if (!repeat) this._emit();
    return true;
  }

  _margins(d) {
    const s = S.get();
    const l = clamp(s.marginLeft + d, 0, 45), r = clamp(s.marginRight + d, 0, 45);
    S.set({ marginLeft: l, marginRight: r });
    this._toast(`Margini ${l}% · ${r}%`);
  }

  /* ---------- Schermo ---------- */
  async enterFullscreen() {
    if (document.fullscreenElement) return;
    try {
      await document.documentElement.requestFullscreen({ navigationUI: 'hide' });
      // In Chrome/Edge trattiene Esc: così un solo Esc esce dal prompter.
      navigator.keyboard?.lock?.(['Escape']).catch(() => {});
    } catch { /* il browser può rifiutare senza un gesto dell'utente */ }
  }

  toggleFullscreen() {
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    else this.enterFullscreen();
  }

  async _wake(on) {
    if (!('wakeLock' in navigator)) return;
    try {
      if (on && S.get().wakeLock) this._lock ??= await navigator.wakeLock.request('screen');
      else if (!on && this._lock) { await this._lock.release(); this._lock = null; }
    } catch { this._lock = null; }
  }

  _showHud() {
    if (this.hudForcedOff) return;
    this.root.classList.remove('hud-off');
    clearTimeout(this._hudTimer);
    this._hudTimer = setTimeout(() => this._hideHud(), 2500);
  }

  _hideHud() {
    if (!this.hudForcedOff && (!this.playing || this.overlayOpen || this.hud.matches(':hover'))) return;
    this.root.classList.add('hud-off');
  }

  _toast(msg) {
    const t = this.ui.toast;
    t.textContent = msg;
    t.classList.add('show');
    clearTimeout(this._toastTimer);
    this._toastTimer = setTimeout(() => t.classList.remove('show'), 1100);
  }

  /* ---------- Eventi ---------- */
  _bind() {
    this.root.addEventListener('mousemove', () => this._showHud());
    this.hud.addEventListener('click', e => {
      const btn = e.target.closest('[data-act]');
      if (btn) { this.action(btn.dataset.act); btn.blur(); }
    });
    $('.tp-progress', this.root).addEventListener('click', e => {
      const r = e.currentTarget.getBoundingClientRect();
      this.seekRatio((e.clientX - r.left) / r.width);
    });
    this.stage.addEventListener('wheel', e => {
      e.preventDefault();
      const unit = e.deltaMode === 1 ? 40 : e.deltaMode === 2 ? this.vh : 1;
      this.moveBy(e.deltaY * unit, false);
    }, { passive: false });

    // trascinamento (mouse o dito) per spostare il testo; un semplice tocco avvia o ferma
    let drag = null;
    this.stage.addEventListener('pointerdown', e => {
      if (e.button) return;
      drag = { y: e.clientY, moved: false };
      this.stage.setPointerCapture(e.pointerId);
    });
    this.stage.addEventListener('pointermove', e => {
      if (!drag) return;
      const dy = e.clientY - drag.y;
      if (!drag.moved && Math.abs(dy) < 6) return;
      drag.moved = true;
      drag.y = e.clientY;
      this.moveBy(S.get().mirrorV ? dy : -dy, false);
    });
    const end = e => {
      if (!drag) return;
      const moved = drag.moved;
      drag = null;
      if (!moved && e.type === 'pointerup' && S.get().clickToggle) this.toggle();
    };
    this.stage.addEventListener('pointerup', end);
    this.stage.addEventListener('pointercancel', end);

    new ResizeObserver(() => this.active && this.measure()).observe(this.viewport);
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && this.playing) { this._lock = null; this._wake(true); }
    });
    document.addEventListener('fullscreenchange', () => {
      if (!document.fullscreenElement) navigator.keyboard?.unlock?.();
      this.root.classList.toggle('is-fullscreen', !!document.fullscreenElement);
    });
  }

  _onSettings(patch) {
    if (!this.active) return;
    const layoutKeys = ['fontFamily', 'fontSize', 'fontWeight', 'lineHeight', 'letterSpacing', 'paraSpacing',
      'align', 'uppercase', 'marginLeft', 'marginRight', 'cuePos'];
    if ('markNotes' in patch && this.script) this._render(this.script.html);
    if ('markNotes' in patch || layoutKeys.some(k => k in patch)) {
      // la variabile CSS è già aggiornata: si rimisura al prossimo fotogramma
      requestAnimationFrame(() => this.measure());
    }
    this._drawUi();
    this._emit();
  }

  getState() {
    const s = S.get();
    return {
      active: this.active, playing: this.playing || !!this._counting, speed: s.speed,
      progress: this.active ? this.progress : 0, elapsed: this.elapsed,
      remaining: this.active && s.speed > 0 ? (this.maxY - this.y) / s.speed : null,
      title: this.script?.title || '', fontSize: s.fontSize, mirrorH: s.mirrorH
    };
  }

  _emit() {
    this._lastEmit = performance.now();
    this.hooks.onState?.(this.getState());
  }
}

// Evidenzia le [note di regia] tra parentesi quadre.
function markNotes(root) {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const nodes = [];
  while (walker.nextNode()) if (walker.currentNode.nodeValue.includes('[')) nodes.push(walker.currentNode);
  for (const node of nodes) {
    const parts = node.nodeValue.split(/(\[[^\[\]\n]{1,120}\])/g);
    if (parts.length < 2) continue;
    const frag = document.createDocumentFragment();
    parts.forEach((p, i) => {
      if (!p) return;
      if (i % 2) { const s = document.createElement('span'); s.className = 'tp-note'; s.textContent = p; frag.append(s); }
      else frag.append(p);
    });
    node.replaceWith(frag);
  }
}
