// Motore del prompter: scorrimento, comandi, cronometro, voce, registrazione, viste secondarie.
import { $, clamp, fmtTime, countWords, download, safeFilename } from './util.js';
import * as S from './settings.js';
import { tr } from './i18n.js';
import { decorate } from './render.js';
import { View, openOutputWindow, openPipWindow } from './view.js';
import { VoiceFollower, VoiceGate, voiceSupported } from './voice.js';
import { Recorder, recorderSupported, meterPos } from './recorder.js';
import { mixConfig } from './mixer.js';

const REPEATABLE = new Set(['faster', 'slower', 'fasterBig', 'slowerBig', 'back', 'forward',
  'fontUp', 'fontDown', 'marginUp', 'marginDown', 'cueUp', 'cueDown']);
const LAYOUT_KEYS = ['fontFamily', 'fontSize', 'fontWeight', 'lineHeight', 'letterSpacing', 'paraSpacing',
  'align', 'uppercase', 'marginLeft', 'marginRight', 'cuePos', 'reserveRight'];
const RENDER_KEYS = ['markNotes', 'speakerColors', 'myVoice', 'voiceFollow', 'voiceMode', 'voiceLang', 'dimRead'];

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
      target: $('.tp-target', root), rec: $('.tp-rec', root), level: $('.tp-level i', root), recTime: $('.tp-rec b', root), cam: $('.tp-cam', root), cambox: $('.tp-cambox', root),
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
    this.mixer = hooks.mixer;
    this.voice = new VoiceFollower({
      onAdvance: pos => this._voiceTo(pos),
      onStatus: (st, detail) => this._voiceStatus(st, detail)
    });
    this.gate = new VoiceGate();
    // stato dello scorrimento a voce: traguardo, andatura stimata, velocità attuale
    this.v = { target: 0, last: -1e9, pace: 40, speed: 0, samples: [] };
    this._tick = this._tick.bind(this);
    this._bind();
    this._bindCam();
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
    // per tarare l'andatura serve sapere se la lettura è partita dall'inizio ed è proseguita senza salti
    this.run = { fromTop: resume == null, jumped: false, manual: 0 };
    this.ui.title.textContent = script.title || tr('Senza titolo');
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
    this.hooks.onScript?.();
    this.root.dataset.mode = S.get().workMode;
    // disposizione a due schermi: il testo va subito sul secondo
    if (S.get().autoOutput && !this.output) this.toggleOutput();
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
    this.hooks.onScript?.();
    this.hooks.onClose?.(this.script, ratio);
  }

  setHtml(html) { // testo modificato mentre il prompter è aperto
    if (!this.active) return;
    this._render(html);
    this.views.forEach(v => v.render(html));
    this.measure();
    this.hooks.onScript?.();
  }

  // Testo dello script a blocchi, per mostrarlo sul telecomando.
  getOutline() {
    if (!this.active) return null;
    const s = S.get();
    const kids = [...this.content.children].flatMap(k => (k.tagName === 'UL' || k.tagName === 'OL') ? [...k.children] : [k]);
    return {
      title: this.script?.title || '',
      colors: [s.spk0, s.spk1, s.spk2, s.spk3],
      blocks: kids.map(k => ({ t: k.textContent, h: /^H[1-3]$/.test(k.tagName) ? 1 : 0, s: k.dataset.spk ?? null }))
    };
  }

  _render(html) {
    const s = S.get();
    this.content.innerHTML = html;
    this.words = countWords(this.content.textContent);
    const { tokens } = decorate(this.content, s, { words: s.voiceFollow && s.voiceMode !== 'gate' });
    this.tokens = tokens;
    this.voice.lang = s.voiceLang;
    this.voice.setTokens(tokens);
    // tutte le parole in ordine, comprese quelle di una lettera che il riconoscimento non conta
    this.wordEls = tokens.length ? [...this.content.querySelectorAll('.w')] : [];
    const order = new Map(this.wordEls.map((el, i) => [el, i]));
    this.tokSpan = tokens.map(t => order.get(t.el));
    this._readTo = 0;
    this._markRead(this.voice.pos);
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
    this.linePx = linePx;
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
  get followOn() { const s = S.get(); return !!s.voiceFollow && s.voiceMode !== 'gate'; }
  get gateOn() { const s = S.get(); return !!s.voiceFollow && s.voiceMode === 'gate'; }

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
      const step = Math.abs(this.glide) < 0.5 ? this.glide : this.glide * (1 - Math.exp(-dt * 14));
      this.y += step;
      this.glide -= step;
      moved = true;
    }
    if (this.playing) {
      this.elapsed += dt;
      if (this.followOn) moved = this._followStep(dt, now) || moved;
      else if (this.gateOn) moved = this._gateStep(dt, now) || moved;
      else {
        this.y += S.get().speed * dt;
        moved = true;
      }
      const done = this.followOn
        ? this.tokens.length > 0 && this.voice.pos >= this.tokens.length && this.maxY - this.y < this.linePx
        : this.y >= this.maxY;
      if (done) {
        if (S.get().loop && !this.voiceOn) { this.y = 0; this.glide = 0; }
        else {
          this.y = Math.min(this.y, this.maxY); this.ended = true; this.pause(); this._toast('Fine dello script');
          if (this.run.fromTop && !this.run.jumped && this.elapsed >= 30) this.hooks.onFinished?.(this.script, this.elapsed);
          this.run.fromTop = false;
        }
      }
    }
    if (moved) {
      this.y = clamp(this.y, 0, this.maxY);
      this._draw();
    }
    if (this.meter) {
      // livello del microfono accanto all'indicatore di registrazione; rosso se il segnale satura
      const m = this.meter.read();
      if (m.peak > -1) this._clipAt = now;
      this.ui.level.style.transform = `scaleX(${meterPos(m.peak).toFixed(3)})`;
      this.ui.rec.classList.toggle('clip', now - this._clipAt < 1500);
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
      // i telecomandi ricevono la posizione mentre il testo si muove, anche a mano o in pausa
      if ((this.playing || this._moved) && now - (this._lastEmit || 0) > (this.playing ? 500 : 250)) { this._moved = false; this._emit(); }
    }
  }

  _draw(withUi) {
    this.content.style.transform = `translate3d(0,${-this.y.toFixed(2)}px,0)`;
    this._viewsDirty = true;
    this._moved = true;
    if (withUi) this._drawUi();
  }

  _drawUi() {
    const s = S.get();
    this.ui.bar.style.transform = `scaleX(${this.progress.toFixed(4)})`;
    if (this.ui.speed.ownerDocument.activeElement !== this.ui.speed) this.ui.speed.value = s.speed;
    this.ui.elapsed.textContent = fmtTime(this.elapsed);
    // tempo-obiettivo dello script: rosso se lo si è superato, ambra se a questa andatura lo si supererà
    const goal = this.script?.target || 0;
    this.ui.target.textContent = goal ? '/ ' + fmtTime(goal) : '';
    const left = s.speed > 0 && !this.voiceOn ? (this.maxY - this.y) / s.speed : 0;
    this.ui.elapsed.classList.toggle('over', goal > 0 && this.elapsed > goal);
    this.ui.elapsed.classList.toggle('late', goal > 0 && this.elapsed <= goal && this.elapsed + left > goal + 5);
    if (this.followOn) {
      this.ui.remaining.textContent = Math.round(this.progress * 100) + '%';
      this.ui.wpm.textContent = this.elapsed > 5 && this.voice.pos > 5 ? Math.round(this.voice.pos / this.elapsed * 60) + ' ' + tr('parole/min') : tr('a voce');
    } else {
      const rem = s.speed > 0 ? (this.maxY - this.y) / s.speed : Infinity;
      this.ui.remaining.textContent = isFinite(rem) ? '−' + fmtTime(rem) : '−:−−';
      this.ui.wpm.textContent = s.speed > 0 ? Math.round(this.words / (this.maxY / s.speed) * 60) + ' ' + tr('parole/min') : tr('fermo');
    }
    this.ui.play.classList.toggle('is-playing', this.playing);
    this.ui.play.title = tr(this.playing ? 'Pausa' : 'Avvia');
    this.ui.voiceBtn.classList.toggle('on', this.voiceOn);
    this.ui.recBtn.classList.toggle('on', this.recorder.active);
    this.ui.outBtn.classList.toggle('on', !!this.output);
    this.ui.pipBtn.classList.toggle('on', !!this.pip);
    if (this.recorder.active) this.ui.recTime.textContent = fmtTime(this.recorder.elapsed);
  }

  /* ---------- Trasporto ---------- */
  play() {
    if (!this.active || this.playing || this._counting) return;
    if (this.ended || this.y >= this.maxY - 1) {
      this.y = 0; this.ended = false; this.elapsed = 0; this.voice.resync(0); this._draw();
      this.run = { fromTop: true, jumped: false, manual: 0 };
    }
    const n = S.get().countdown;
    if (n > 0 && this.y < 2) return this._countdown(n);
    this._start();
  }

  _start() {
    this.v.speed = 0;
    if (this.followOn) {
      this._syncVoicePos();
      // andatura di partenza: 150 parole al minuto, poi si adegua a chi legge
      this.v.pace = 2.5 * this.maxY / Math.max(1, this.tokens.length);
      if (!this.voice.start(S.get().voiceLang)) return;
    } else if (this.gateOn) {
      this.gate.start(S.get().recDevice).catch(err => {
        this.pause();
        this.hooks.onNotice?.(err.name === 'NotAllowedError' ? 'Microfono non autorizzato: consenti l’accesso dal lucchetto nella barra dell’indirizzo.' : 'Microfono non disponibile.', 'err');
      });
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
    this.gate.stop();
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
    if (!quiet) this._toast(tr('Velocità {v}', { v }));
  }

  moveBy(px, smooth = true) {
    this.ended = false;
    this.run.manual += Math.abs(px);
    if (this.run.manual > 3 * (this.linePx || 90)) this.run.jumped = true;
    if (smooth) this.glide = clamp(this.glide + px, -this.y - 1, this.maxY - this.y + 1);
    else { this.y = clamp(this.y + px, 0, this.maxY); this.glide = 0; this._draw(); }
    this._syncVoicePos();
  }

  seek(y, smooth = true) {
    this.ended = false;
    y = clamp(y, 0, this.maxY);
    if (y < 2) this.run = { fromTop: true, jumped: false, manual: 0 }; else this.run.jumped = true;
    if (smooth) this.glide = y - this.y;
    else { this.y = y; this.glide = 0; this._draw(true); }
    this._syncVoicePos();
  }

  seekRatio(r) { this.seek(clamp(r, 0, 1) * this.maxY, false); this._emit(); }

  gotoSection(dir) {
    const here = this.y + this.glide;
    let target;
    if (dir > 0) target = this.sections.find(t => t > here + 4);
    else target = [...this.sections].reverse().find(t => t < here - (this.playing && !this.followOn ? S.get().speed * 1.5 : 4));
    if (target == null) target = dir > 0 ? this.maxY : 0;
    this.seek(target);
  }

  /* ---------- Scorrimento a voce ---------- */
  // Posizione «continua» di una parola: avanza anche dentro la riga, non solo a capo.
  _contY(pos) {
    if (pos >= this.tokens.length) return this.maxY;
    const el = this.tokens[pos].el;
    const frac = el.offsetLeft / Math.max(1, this.content.clientWidth);
    return clamp(el.offsetTop + (frac - 0.4) * this.linePx, 0, this.maxY);
  }

  // Attenua le parole già pronunciate, per ritrovare il punto dopo aver alzato gli occhi.
  _markRead(pos) {
    const W = this.wordEls || [], from = this._readTo || 0;
    const to = !S.get().dimRead ? 0 : pos >= this.tokens.length ? W.length : this.tokSpan[pos];
    if (to > from) for (let i = from; i < to; i++) W[i].classList.add('read');
    else for (let i = to; i < from && i < W.length; i++) W[i].classList.remove('read');
    this._readTo = to;
  }

  // Il riconoscimento ha raggiunto una nuova parola: aggiorna traguardo e andatura.
  _voiceTo(pos) {
    this._markRead(pos);
    if (!this.playing) return;
    const v = this.v, now = performance.now();
    const t = this._contY(pos);
    if (t <= v.target + 0.5 && t > v.target - this.linePx * 2) return;
    v.target = t;
    v.last = now;
    v.samples.push({ t: now, y: t });
    while (v.samples.length > 1 && v.samples[0].t < now - 5000) v.samples.shift();
    const a = v.samples[0];
    if (now - a.t >= 1200 && t > a.y) v.pace += ((t - a.y) / (now - a.t) * 1000 - v.pace) * 0.35;
    v.pace = clamp(v.pace, 8, 500);
  }

  // Scorre in modo continuo all'andatura di chi legge; il riconoscimento corregge soltanto.
  _followStep(dt, now) {
    if (this.glide) return false; // spostamento manuale in corso
    const v = this.v, gain = S.get().voiceGain;
    const since = (now - v.last) / 1000;
    if (since > 2.5) v.samples.length = 0; // una pausa non deve falsare l'andatura
    // tra un riconoscimento e l'altro si presume che la lettura prosegua, ma per poco
    const est = Math.min(this.maxY, v.target + (v.last < 0 ? 0 : v.pace * Math.min(since, 0.7)));
    const err = est - this.y;
    const speaking = since < 0.9;
    let want = (speaking ? v.pace : 0) + (0.4 + gain * 0.2) * err;
    if (err > -2 * this.linePx) want = Math.max(0, want);            // niente piccoli passi indietro
    if (!speaking && Math.abs(err) < 0.25 * this.linePx) want = 0;   // zona morta: da fermi non si aggiusta
    // un capoverso o un titolo spostano il traguardo di colpo: lo si raggiunge con calma, salvo salti lunghi
    const top = err > 4 * this.linePx ? Math.max(260, err * 1.5) : Math.max(110, v.pace * 2.2);
    want = clamp(want, -600, top);
    v.speed += (want - v.speed) * (1 - Math.exp(-dt * (2 + gain * 0.5)));
    if (want === 0 && Math.abs(v.speed) < 0.5) { v.speed = 0; return false; }
    this.y += v.speed * dt;
    return true;
  }

  // «Parlo, scorre»: velocità fissa finché si sente la voce, fermo nel silenzio.
  _gateStep(dt, now) {
    const s = S.get(), v = this.v;
    const speaking = this.gate.poll(now, s.gateSens);
    this.root.classList.toggle('listening', speaking);
    const want = speaking ? s.speed : 0;
    v.speed += (want - v.speed) * (1 - Math.exp(-dt * (speaking ? 6 : 4)));
    if (v.speed < 0.3 && !speaking) { v.speed = 0; return false; }
    this.y += v.speed * dt;
    return true;
  }

  // dopo uno spostamento manuale, il segnaposto riparte dalla riga sull'indicatore
  _syncVoicePos() {
    if (!this.followOn || !this.tokens.length) return;
    const y = this.y + this.glide - 2;
    let lo = 0, hi = this.tokens.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (this.tokens[mid].el.offsetTop < y) lo = mid + 1; else hi = mid; }
    this.voice.resync(lo);
    this._markRead(lo);
    Object.assign(this.v, { target: this.y + this.glide, last: -1e9, speed: 0 });
    this.v.samples.length = 0;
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
    if (!voiceSupported && S.get().voiceMode !== 'gate' && !S.get().voiceFollow) { this.hooks.onNotice?.('Questo browser non ha il riconoscimento vocale: usa Edge o Chrome, oppure la modalità «Scorre mentre parlo».', 'err'); return; }
    const was = this.playing;
    this.pause();
    S.set({ voiceFollow: !S.get().voiceFollow });
    this._toast(!S.get().voiceFollow ? 'Scorrimento a velocità fissa' : S.get().voiceMode === 'gate' ? 'Scorre mentre parli: premi la barra e comincia' : 'Il testo segue le parole: premi la barra e comincia a leggere');
    if (was) this.play();
  }

  /* ---------- Registrazione ---------- */
  async toggleRecording() {
    if (!recorderSupported) { this.hooks.onNotice?.('Questo browser non consente la registrazione.', 'err'); return; }
    if (this.recorder.active) return this.stopRecording();
    if (this._recStarting) return;
    this._recStarting = true;
    const s = S.get(), rec = this.recorder, mixer = this.mixer;
    const mode = mixConfig(s).video ? 'video' : 'audio';
    try {
      await mixer.use('rec', mixConfig(s));
      mixer.locked = true; // durante la registrazione i dispositivi non si cambiano
      mixer.apply(s);
      await rec.start({ mode, format: s.recFormat, sideWav: s.camWav, mixer });
    } catch (err) {
      mixer.locked = false;
      mixer.release('rec');
      this._recStarting = false;
      this.hooks.onNotice?.(err.name === 'NotAllowedError' ? 'Microfono o webcam non autorizzati: consenti l’accesso dal lucchetto nella barra dell’indirizzo.'
        : tr('Impossibile avviare la registrazione: {e}', { e: err.message || err.name }), 'err');
      return;
    }
    this._recStarting = false;
    this.root.classList.add('recording');
    this.ui.rec.hidden = false;
    this.meter = mixer;
    this._clipAt = -1e9;
    const mic = mixer.micLabel || tr('Microfono predefinito');
    if (mixer.inputs[0]?.fell) this.hooks.onNotice?.(tr('Il microfono scelto non è collegato: registro con quello predefinito ({m}).', { m: mixer.inputs[0].label }), 'err');
    if (mixer.noSecond) this.hooks.onNotice?.('Secondo microfono non trovato: registro con uno solo.', 'err');
    let what = mic;
    if (mode === 'video') {
      const v = rec.videoInfo || {}, cam = mixer.camLabel || tr('Telecamera predefinita');
      if (mixer.camFell) this.hooks.onNotice?.(tr('La telecamera scelta non è collegata: registro con quella predefinita ({m}).', { m: cam }), 'err');
      this.ui.cam.srcObject = mixer.camStream;
      this.ui.cam.play().catch(() => {});
      this.ui.cambox.style.aspectRatio = v.width && v.height ? `${v.width} / ${v.height}` : '16 / 9';
      what += ` · ${cam} (${v.width || '?'}×${v.height || '?'}, ${Math.round(v.frameRate || 0)} fps)`;
    }
    this._placeCam();
    this._toast(tr(mode === 'video' ? 'Registrazione video avviata' : 'Registrazione audio avviata') + ' · ' + what);
    this._drawUi();
    this.hooks.onRec?.(true);
  }

  async stopRecording() {
    const res = await this.recorder.stop();
    this.meter = null;
    this.mixer.locked = false;
    this.mixer.release('rec');
    this.hooks.onRec?.(false);
    this.root.classList.remove('recording');
    this.ui.rec.hidden = true;
    this.ui.cam.srcObject = null;
    this._placeCam();
    this._drawUi();
    const files = (res?.files || []).filter(f => f.blob.size);
    if (!files.length) return;
    const d = new Date(), p = n => String(n).padStart(2, '0');
    const base = `${safeFilename(this.script?.title)} ${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}.${p(d.getMinutes())}.${p(d.getSeconds())}`;
    const names = files.map(f => `${base}.${f.ext}`);
    files.forEach((f, i) => setTimeout(() => download(names[i], f.blob), i * 400)); // filmato e WAV hanno lo stesso nome
    this.hooks.onNotice?.(names.length > 1 ? tr('File salvati nei Download: {a} e {b}', { a: names[0], b: names[1] })
      : tr('Registrazione salvata nei Download: {n}', { n: names[0] }), '', 8000);
  }

  /* ---------- Anteprima della telecamera: si sposta, si ridimensiona, si nasconde ---------- */
  _placeCam() {
    const s = S.get(), box = this.ui.cambox;
    const show = this.recorder.active && this.recorder.mode === 'video' && s.camShow;
    box.hidden = !show;
    if (!show) return;
    const W = this.root.clientWidth, H = this.root.clientHeight, b = s.camBox || {};
    const w = clamp((b.w || 0.15) * W, 120, W * 0.7);
    box.style.width = w + 'px';
    box.classList.toggle('mirror', !!s.camMirror);
    const h = box.offsetHeight || w * 9 / 16;
    box.style.left = clamp((b.x ?? 0.83) * W, 0, Math.max(0, W - w)) + 'px';
    box.style.top = clamp((b.y ?? 0.66) * H, 0, Math.max(0, H - h)) + 'px';
  }

  _bindCam() {
    const box = this.ui.cambox;
    let drag = null;
    box.addEventListener('pointerdown', e => {
      if (e.target.closest('.cam-x')) return;
      e.preventDefault(); e.stopPropagation();
      const r = box.getBoundingClientRect();
      drag = { size: !!e.target.closest('.cam-size'), dx: e.clientX - r.left, dy: e.clientY - r.top, left: r.left };
      box.setPointerCapture(e.pointerId);
    });
    box.addEventListener('pointermove', e => {
      if (!drag) return;
      const W = this.root.clientWidth, H = this.root.clientHeight, b = { ...(S.get().camBox || {}) };
      if (drag.size) b.w = clamp((e.clientX - drag.left) / W, 0.08, 0.7);
      else { b.x = clamp((e.clientX - drag.dx) / W, 0, 0.95); b.y = clamp((e.clientY - drag.dy) / H, 0, 0.95); }
      S.set({ camBox: b }, { silent: true });
      this._placeCam();
    });
    const end = () => { if (drag) { drag = null; S.set({ camBox: { ...S.get().camBox } }); } };
    box.addEventListener('pointerup', end);
    box.addEventListener('pointercancel', end);
    box.querySelector('.cam-x').addEventListener('click', () => this.toggleCam());
  }

  toggleCam() {
    if (!(this.recorder.active && this.recorder.mode === 'video')) { this._toast('L’anteprima compare durante la registrazione video.'); return; }
    S.set({ camShow: !S.get().camShow });
    this._toast(S.get().camShow ? 'Anteprima della telecamera visibile' : 'Anteprima della telecamera nascosta (la registrazione continua)');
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
      case 'fontUp': S.set({ fontSize: clamp(s.fontSize + 2, 16, 240) }); this._toast(tr('Carattere {n} px', { n: S.get().fontSize })); break;
      case 'fontDown': S.set({ fontSize: clamp(s.fontSize - 2, 16, 240) }); this._toast(tr('Carattere {n} px', { n: S.get().fontSize })); break;
      case 'marginUp': this._margins(1); break;
      case 'marginDown': this._margins(-1); break;
      case 'cueUp': S.set({ cuePos: clamp(s.cuePos - 1, 5, 90) }); break;
      case 'cueDown': S.set({ cuePos: clamp(s.cuePos + 1, 5, 90) }); break;
      case 'resetTimer': this.elapsed = 0; this._toast('Cronometro azzerato'); break;
      case 'voice': this.toggleVoice(); break;
      case 'record': this.toggleRecording(); break;
      case 'mic': case 'mixer': this.hooks.onMic?.(); break;
      case 'layout': this.hooks.onLayout?.(); break;
      case 'cam': this.toggleCam(); break;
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
    this._toast(tr('Margini {l}% · {r}%', { l, r }));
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
    if (!this.hudForcedOff && (!this.playing || this.hud.matches(':hover') || document.activeElement === this.ui.speed)) return;
    this.root.classList.add('hud-off');
  }

  _toast(msg) {
    const t = this.ui.toast;
    t.textContent = tr(msg);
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

    new ResizeObserver(() => { if (this.active) { this.measure(); this._placeCam(); } }).observe(this.viewport);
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
    this.mixer.apply(S.get());
    this.root.dataset.mode = S.get().workMode;
    if ('camShow' in patch || 'camBox' in patch || 'camMirror' in patch) this._placeCam();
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
      voice: !!s.voiceFollow, recording: this.recorder.active, recElapsed: this.recorder.elapsed,
      a: this.active && this.anchor ? [this.anchor.i, +this.anchor.f.toFixed(3)] : null
    };
  }

  _emit() {
    this._lastEmit = performance.now();
    this.hooks.onState?.(this.getState());
  }
}
