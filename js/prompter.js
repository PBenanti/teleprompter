// Motore del prompter: scorrimento, comandi, cronometro, voce, registrazione, viste secondarie.
import { $, clamp, fmtTime, countWords, download, safeFilename } from './util.js';
import * as S from './settings.js';
import { decorate } from './render.js';
import { View, openOutputWindow, openPipWindow } from './view.js';
import { VoiceFollower, voiceSupported } from './voice.js';
import { Recorder, recorderSupported } from './recorder.js';

const REPEATABLE = new Set(['faster', 'slower', 'fasterBig', 'slowerBig', 'back', 'forward',
  'fontUp', 'fontDown', 'marginUp', 'marginDown', 'cueUp', 'cueDown']);
const LAYOUT_KEYS = ['fontFamily', 'fontSize', 'fontWeight', 'lineHeight', 'letterSpacing', 'paraSpacing',
  'align', 'uppercase', 'marginLeft', 'marginRight', 'cuePos'];
const RENDER_KEYS = ['markNotes', 'speakerColors', 'myVoice', 'voiceFollow'];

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
      rec: $('.tp-rec', root), recTime: $('.tp-rec b', root), cam: $('.tp-cam', root),
      heard: $('.tp-heard', root), voiceBtn: $('[data-act="voice"]', root), recBtn: $('[data-act="record"]', root),
      outBtn: $('[data-act="output"]', root), pipBtn: $('[data-act="pip"]', root)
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
    this.tokens = [];
    this.anchor = null;
    this.script = null;
    this.hudForcedOff = false;
    this.overlayOpen = false;
    this.views = [];      // secondo schermo e finestra flottante
    this.output = null;
    this.pip = null;
    this.recorder = new Recorder();
    this.voice = new VoiceFollower({
      onAdvance: pos => this._voiceTo(pos),
      onStatus: (st, detail) => this._voiceStatus(st, detail)
    });
    this._tick = this._tick.bind(this);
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
    this._syncVoicePos();
    this._draw(true);
    this._showHud();
    document.fonts?.ready.then(() => this.active && this.measure());
    this._last = performance.now();
    this._loop(window);
    this.views.forEach(v => { v.render(script.html); this._loop(v.win); });
    this._emit();
  }

  close() {
    if (!this.active) return;
    const ratio = this.progress;
    this.pause();
    if (this.recorder.active) this.stopRecording();
    this.active = false;
    clearTimeout(this._countTimer);
    this.ui.count.hidden = true;
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    if (this.pip) { const p = this.pip; p.close(); this._viewClosed(p); }
    this.output?.render('');
    this.root.hidden = true;
    document.body.classList.remove('prompting');
    this.root.classList.remove('hud-off');
    this._emit();
    this.hooks.onClose?.(this.script, ratio);
  }

  setHtml(html) { // testo modificato mentre il prompter è aperto
    if (!this.active) return;
    this._render(html);
    this.views.forEach(v => v.render(html));
    this.measure();
  }

  _render(html) {
    const s = S.get();
    this.content.innerHTML = html;
    this.words = countWords(this.content.textContent);
    const { tokens } = decorate(this.content, s, { words: s.voiceFollow });
    this.tokens = tokens;
    this.voice.setTokens(tokens);
    this.root.classList.toggle('voice-mode', !!s.voiceFollow);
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
    const tops = kids.map(k => k.offsetTop);
    const total = this.content.offsetHeight;
    // l'estensione di un blocco arriva fino all'inizio del successivo: così la posizione è continua
    this.blocks = kids.map((k, i) => ({ top: tops[i], h: Math.max(1, (tops[i + 1] ?? total) - tops[i]), heading: /^H[1-3]$/.test(k.tagName) }));
    const heads = this.blocks.filter(b => b.heading);
    this.sections = (heads.length ? heads : this.blocks).map(b => b.top);
    this.maxY = Math.max(1, total - linePx * 0.5);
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
    this.anchor = { i, f: clamp((this.y - bl[i].top) / bl[i].h, 0, 1) };
  }

  get progress() { return clamp(this.y / this.maxY, 0, 1); }
  get voiceOn() { return !!S.get().voiceFollow; }

  /* ---------- Ciclo di animazione ----------
     Ogni finestra visibile (principale, secondo schermo, flottante) fa girare il ciclo:
     così il testo continua a scorrere anche se la finestra principale è coperta. */
  _loop(win) {
    if (win.__gobboLoop) return;
    win.__gobboLoop = true;
    const step = () => {
      if (!this.active || win.closed) { win.__gobboLoop = false; return; }
      this._tick(performance.now());
      win.requestAnimationFrame(step);
    };
    win.requestAnimationFrame(step);
  }

  _tick(now) {
    const gap = now - this._last;
    if (gap < 4) return; // un'altra finestra ha già fatto avanzare questo fotogramma
    const dt = Math.min(0.1, gap / 1000);
    this._last = now;
    let moved = false;
    if (this.glide) {
      const k = this.voiceOn && this.playing ? 5 : 14; // a voce il movimento è più morbido
      const step = Math.abs(this.glide) < 0.5 ? this.glide : this.glide * (1 - Math.exp(-dt * k));
      this.y += step;
      this.glide -= step;
      moved = true;
    }
    if (this.playing) {
      this.elapsed += dt;
      if (!this.voiceOn) {
        this.y += S.get().speed * dt;
        moved = true;
      }
      if (this.y >= this.maxY || (this.voiceOn && this.voice.pos >= this.tokens.length && this.tokens.length)) {
        if (S.get().loop && !this.voiceOn) { this.y = 0; this.glide = 0; }
        else { this.y = Math.min(this.y, this.maxY); this.ended = true; this.pause(); this._toast('Fine dello script'); }
      }
    }
    if (moved) {
      this.y = clamp(this.y, 0, this.maxY);
      this._draw();
    }
    if (this.views.length) {
      this.views = this.views.filter(v => !v.closed || (this._viewClosed(v), false));
      if (moved || this._viewsDirty) {
        this._captureAnchor();
        const a = this.anchor || { i: 0, f: 0 };
        this.views.forEach(v => v.setAnchor(a.i, a.f));
        this._viewsDirty = false;
      }
    }
    if (now - (this._lastUi || 0) > 200) {
      this._lastUi = now;
      this._captureAnchor();
      this._drawUi();
      if (this.playing && now - (this._lastEmit || 0) > 500) this._emit();
    }
  }

  _draw(withUi) {
    this.content.style.transform = `translate3d(0,${-this.y.toFixed(2)}px,0)`;
    this._viewsDirty = true;
    if (withUi) this._drawUi();
  }

  _drawUi() {
    const s = S.get();
    this.ui.bar.style.transform = `scaleX(${this.progress.toFixed(4)})`;
    if (this.ui.speed.ownerDocument.activeElement !== this.ui.speed) this.ui.speed.value = s.speed;
    this.ui.elapsed.textContent = fmtTime(this.elapsed);
    if (this.voiceOn) {
      this.ui.remaining.textContent = Math.round(this.progress * 100) + '%';
      this.ui.wpm.textContent = this.elapsed > 5 && this.voice.pos > 5 ? Math.round(this.voice.pos / this.elapsed * 60) + ' parole/min' : 'a voce';
    } else {
      const rem = s.speed > 0 ? (this.maxY - this.y) / s.speed : Infinity;
      this.ui.remaining.textContent = isFinite(rem) ? '−' + fmtTime(rem) : '−:−−';
      this.ui.wpm.textContent = s.speed > 0 ? Math.round(this.words / (this.maxY / s.speed) * 60) + ' parole/min' : 'fermo';
    }
    this.ui.play.classList.toggle('is-playing', this.playing);
    this.ui.play.title = this.playing ? 'Pausa' : 'Avvia';
    this.ui.voiceBtn.classList.toggle('on', this.voiceOn);
    this.ui.recBtn.classList.toggle('on', this.recorder.active);
    this.ui.outBtn.classList.toggle('on', !!this.output);
    this.ui.pipBtn.classList.toggle('on', !!this.pip);
    if (this.recorder.active) this.ui.recTime.textContent = fmtTime(this.recorder.elapsed);
  }

  /* ---------- Trasporto ---------- */
  play() {
    if (!this.active || this.playing || this._counting) return;
    if (this.ended || this.y >= this.maxY - 1) { this.y = 0; this.ended = false; this.voice.resync(0); this._draw(); }
    const n = S.get().countdown;
    if (n > 0 && this.y < 2) return this._countdown(n);
    this._start();
  }

  _start() {
    if (this.voiceOn) {
      this._syncVoicePos();
      if (!this.voice.start(S.get().voiceLang)) return;
    }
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
    this.voice.stop(true);
    this.ui.heard.textContent = '';
    this.root.classList.remove('is-playing', 'listening');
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
    this._syncVoicePos();
  }

  seek(y, smooth = true) {
    this.ended = false;
    y = clamp(y, 0, this.maxY);
    if (smooth) this.glide = y - this.y;
    else { this.y = y; this.glide = 0; this._draw(true); }
    this._syncVoicePos();
  }

  seekRatio(r) { this.seek(clamp(r, 0, 1) * this.maxY, false); this._emit(); }

  gotoSection(dir) {
    const here = this.y + this.glide;
    let target;
    if (dir > 0) target = this.sections.find(t => t > here + 4);
    else target = [...this.sections].reverse().find(t => t < here - (this.playing && !this.voiceOn ? S.get().speed * 1.5 : 4));
    if (target == null) target = dir > 0 ? this.maxY : 0;
    this.seek(target);
  }

  /* ---------- Scorrimento a voce ---------- */
  _wordTop(i) {
    const tok = this.tokens[Math.min(i, this.tokens.length - 1)];
    return tok ? tok.el.offsetTop : this.maxY;
  }

  _voiceTo(pos) {
    if (!this.playing) return;
    const target = pos >= this.tokens.length ? this.maxY : this._wordTop(pos);
    this.glide = clamp(target, 0, this.maxY) - this.y;
  }

  // dopo uno spostamento manuale, il segnaposto riparte dalla riga sull'indicatore
  _syncVoicePos() {
    if (!this.voiceOn || !this.tokens.length) return;
    const y = this.y + this.glide - 2;
    let lo = 0, hi = this.tokens.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (this.tokens[mid].el.offsetTop < y) lo = mid + 1; else hi = mid; }
    this.voice.resync(lo);
  }

  _voiceStatus(st, detail) {
    const msg = {
      unsupported: 'Questo browser non ha il riconoscimento vocale: usa Edge o Chrome.',
      denied: 'Microfono non autorizzato: consenti l’accesso dal lucchetto nella barra dell’indirizzo.',
      network: 'Il riconoscimento vocale richiede Internet.',
      nomic: 'Nessun microfono trovato.'
    }[st];
    if (msg) { this.pause(); this.hooks.onNotice?.(msg, 'err'); return; }
    this.root.classList.toggle('listening', st === 'listening' || st === 'heard');
    if (st === 'heard') this.ui.heard.textContent = detail ? '… ' + detail : '';
  }

  toggleVoice() {
    if (!voiceSupported) { this.hooks.onNotice?.('Questo browser non ha il riconoscimento vocale: usa Edge o Chrome.', 'err'); return; }
    const was = this.playing;
    this.pause();
    S.set({ voiceFollow: !S.get().voiceFollow });
    this._toast(S.get().voiceFollow ? 'Scorrimento a voce: premi la barra e comincia a leggere' : 'Scorrimento a velocità fissa');
    if (was) this.play();
  }

  /* ---------- Registrazione ---------- */
  async toggleRecording() {
    if (!recorderSupported) { this.hooks.onNotice?.('Questo browser non consente la registrazione.', 'err'); return; }
    if (this.recorder.active) return this.stopRecording();
    const s = S.get();
    try {
      await this.recorder.start({ mode: s.recMode, deviceId: s.recDevice, raw: s.recRaw });
    } catch (err) {
      this.hooks.onNotice?.(err.name === 'NotAllowedError' ? 'Microfono o webcam non autorizzati: consenti l’accesso dal lucchetto nella barra dell’indirizzo.'
        : 'Impossibile avviare la registrazione: ' + (err.message || err.name), 'err');
      return;
    }
    this.root.classList.add('recording');
    this.ui.rec.hidden = false;
    if (s.recMode === 'video') { this.ui.cam.srcObject = this.recorder.stream; this.ui.cam.hidden = false; this.ui.cam.play().catch(() => {}); }
    this._toast(s.recMode === 'video' ? 'Registrazione video avviata' : 'Registrazione audio avviata');
    this._drawUi();
  }

  async stopRecording() {
    const res = await this.recorder.stop();
    this.root.classList.remove('recording');
    this.ui.rec.hidden = true;
    this.ui.cam.hidden = true;
    this.ui.cam.srcObject = null;
    this._drawUi();
    if (!res || !res.blob.size) return;
    const d = new Date(), p = n => String(n).padStart(2, '0');
    const name = `${safeFilename(this.script?.title)} ${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}.${p(d.getMinutes())}.${res.ext}`;
    download(name, res.blob);
    this.hooks.onNotice?.(`Registrazione salvata nei Download: ${name}`);
  }

  /* ---------- Secondo schermo e finestra flottante ---------- */
  _addView(view) {
    this.views.push(view);
    view.render(this.active ? this.script.html : '');
    this._viewsDirty = true;
    if (this.active) this._loop(view.win);
    this._drawUi();
  }

  _viewClosed(view) {
    if (this.output === view) this.output = null;
    if (this.pip === view) this.pip = null;
    this.views = this.views.filter(v => v !== view);
    this._drawUi();
  }

  async toggleOutput() {
    if (this.output) { this.output.close(); this._viewClosed(this.output); return; }
    const win = await openOutputWindow();
    if (!win) { this.hooks.onNotice?.('Il browser ha bloccato la nuova finestra: consenti i popup per questo sito.', 'err'); return; }
    this.output = new View(win, 'output', { onAction: a => this.action(a), onClose: v => this._viewClosed(v) });
    this._addView(this.output);
  }

  async togglePip() {
    if (this.pip) { this.pip.close(); this._viewClosed(this.pip); return; }
    let win;
    try { win = await openPipWindow(); } catch { win = null; }
    if (!win) { this.hooks.onNotice?.('La finestra flottante richiede Edge o Chrome aggiornati.', 'err'); return; }
    this.pip = new View(win, 'pip', { onAction: a => this.action(a), onClose: v => this._viewClosed(v) });
    this._addView(this.pip);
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
      case 'voice': this.toggleVoice(); break;
      case 'record': this.toggleRecording(); break;
      case 'output': this.toggleOutput(); break;
      case 'pip': this.togglePip(); break;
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
    if (!this.hudForcedOff && (!this.playing || this.overlayOpen || this.hud.matches(':hover') || document.activeElement === this.ui.speed)) return;
    this.root.classList.add('hud-off');
  }

  _toast(msg) {
    const t = this.ui.toast;
    t.textContent = msg;
    t.classList.add('show');
    clearTimeout(this._toastTimer);
    this._toastTimer = setTimeout(() => t.classList.remove('show'), 1400);
  }

  /* ---------- Eventi ---------- */
  _bind() {
    this.root.addEventListener('mousemove', () => this._showHud());
    this.hud.addEventListener('click', e => {
      const btn = e.target.closest('[data-act]');
      if (btn) { this.action(btn.dataset.act); btn.blur(); }
    });
    // velocità scritta a mano
    const sp = this.ui.speed;
    sp.addEventListener('change', () => { this.setSpeed(parseFloat(sp.value) || 0, true); });
    sp.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); sp.blur(); } });
    sp.addEventListener('focus', () => sp.select());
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
    window.addEventListener('pagehide', () => this.views.forEach(v => v.close()));
  }

  _onSettings(patch) {
    this.views.forEach(v => v.applySettings());
    if (!this.active) return;
    if (RENDER_KEYS.some(k => k in patch) && this.script) {
      this._render(this.script.html);
      this.views.forEach(v => v.render(this.script.html));
    }
    if (RENDER_KEYS.some(k => k in patch) || LAYOUT_KEYS.some(k => k in patch)) {
      // la variabile CSS è già aggiornata: si rimisura al prossimo fotogramma
      requestAnimationFrame(() => { this.measure(); this._syncVoicePos(); });
    }
    this._drawUi();
    this._emit();
  }

  getState() {
    const s = S.get();
    return {
      active: this.active, playing: this.playing || !!this._counting, speed: s.speed,
      progress: this.active ? this.progress : 0, elapsed: this.elapsed,
      remaining: this.active && s.speed > 0 && !s.voiceFollow ? (this.maxY - this.y) / s.speed : null,
      title: this.script?.title || '', fontSize: s.fontSize, mirrorH: s.mirrorH,
      voice: !!s.voiceFollow, recording: this.recorder.active
    };
  }

  _emit() {
    this._lastEmit = performance.now();
    this.hooks.onState?.(this.getState());
  }
}
