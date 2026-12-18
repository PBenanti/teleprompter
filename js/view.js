// Viste secondarie del testo: secondo schermo (finestra a parte) e finestra flottante.
// Sono pilotate direttamente dal prompter della finestra principale.
import * as S from './settings.js';
import { decorate } from './render.js';
import { tr } from './i18n.js';

export const STAGE_HTML = `
  <div class="tp-stage">
    <div class="tp-viewport"><div class="tp-content"></div></div>
    <div class="tp-dim"></div>
    <div class="tp-cue-line"></div>
    <div class="tp-cue-arrow"></div>
  </div>`;

export class View {
  constructor(win, kind, { onAction, onClose } = {}) {
    this.win = win;
    this.doc = win.document;
    this.kind = kind;
    this.root = this.doc.querySelector('#prompter');
    this.viewport = this.root.querySelector('.tp-viewport');
    this.content = this.root.querySelector('.tp-content');
    this.hint = this.doc.querySelector('.out-hint');
    if (this.hint) {
      this.hint.innerHTML = tr('Trascina questa finestra sul secondo schermo, poi premi <b>F</b> (o fai doppio clic) per lo schermo intero.<br>Il testo è comandato dalla finestra principale di Gobbo.');
      this.doc.title = tr('Gobbo · Secondo schermo');
    }
    this.blocks = [];
    this.anchor = { i: 0, f: 0 };
    this.y = 0;
    this.gone = false;
    new win.ResizeObserver(() => this.measure()).observe(this.viewport);
    this.doc.addEventListener('keydown', e => {
      const action = S.actionFor(e);
      if (!action) return;
      e.preventDefault();
      if (action === 'fullscreen' && kind === 'output') this.toggleFullscreen();
      else if (!e.repeat || /faster|slower|back|forward|font|margin|cue/.test(action)) onAction?.(action, e);
    });
    if (kind === 'output') {
      this.doc.addEventListener('dblclick', () => this.toggleFullscreen());
      this.doc.addEventListener('fullscreenchange', () => this.root.classList.toggle('is-fullscreen', !!this.doc.fullscreenElement));
    }
    win.addEventListener('pagehide', () => { this.gone = true; onClose?.(this); });
    this.applySettings();
  }

  get closed() { return this.gone || this.win.closed; }

  toggleFullscreen() {
    if (this.doc.fullscreenElement) this.doc.exitFullscreen().catch(() => {});
    else this.doc.documentElement.requestFullscreen({ navigationUI: 'hide' }).catch(() => {});
  }

  applySettings() {
    const s = S.get();
    const o = this.kind === 'pip' ? { scale: s.pipScale, mirrorH: false, mirrorV: false }
      : { mirrorH: s.outMirrorH, mirrorV: s.outMirrorV };
    S.applyVars(s, this.doc, this.root, o);
    this.win.requestAnimationFrame(() => this.measure());
  }

  render(html) {
    this.content.innerHTML = html || '';
    if (html) decorate(this.content, S.get());
    if (this.hint) this.hint.hidden = !!html && !!this.doc.fullscreenElement;
    this.root.classList.toggle('empty', !html);
    this.measure();
  }

  measure() {
    if (this.closed) return;
    const vh = this.viewport.clientHeight;
    const cs = this.win.getComputedStyle(this.content);
    const linePx = parseFloat(cs.lineHeight) || parseFloat(cs.fontSize) * 1.4;
    this.content.style.top = Math.round(vh * S.get().cuePos / 100 - linePx / 2) + 'px';
    const kids = [...this.content.children].flatMap(k => (k.tagName === 'UL' || k.tagName === 'OL') ? [...k.children] : [k]);
    const tops = kids.map(k => k.offsetTop);
    const total = this.content.offsetHeight;
    this.blocks = tops.map((top, i) => ({ top, h: Math.max(1, (tops[i + 1] ?? total) - top) }));
    this.setAnchor(this.anchor.i, this.anchor.f);
  }

  setAnchor(i, f) {
    this.anchor = { i, f };
    const b = this.blocks[i];
    this.y = b ? b.top + f * b.h : 0;
    this.content.style.transform = `translate3d(0,${-this.y.toFixed(2)}px,0)`;
  }

  close() {
    this.gone = true;
    try { this.win.close(); } catch { /* già chiusa */ }
  }
}

// Apre il secondo schermo: una finestra pulita, da trascinare sull'altro monitor.
export async function openOutputWindow() {
  let features = 'popup,width=1280,height=720';
  try {
    // se il browser lo consente, la finestra nasce già sull'altro schermo
    if ('getScreenDetails' in window) {
      const d = await window.getScreenDetails();
      const other = d.screens.find(sc => sc !== d.currentScreen);
      if (other) features = `popup,left=${other.availLeft},top=${other.availTop},width=${other.availWidth},height=${other.availHeight}`;
    }
  } catch { /* permesso negato: si apre una finestra normale */ }
  const win = window.open('output.html', 'gobbo-output', features);
  if (!win) return null;
  await new Promise(resolve => {
    const ready = () => win.document.readyState === 'complete' && win.document.querySelector('#prompter');
    if (ready()) return resolve();
    win.addEventListener('load', resolve, { once: true });
    const poll = setInterval(() => { if (win.closed || ready()) { clearInterval(poll); resolve(); } }, 100);
  });
  return win.closed ? null : win;
}

// Apre la finestra flottante, sempre in primo piano sopra le altre applicazioni.
export async function openPipWindow() {
  if (!('documentPictureInPicture' in window)) return null;
  const win = await window.documentPictureInPicture.requestWindow({ width: 560, height: 300 });
  const doc = win.document;
  doc.documentElement.lang = 'it';
  doc.title = 'Gobbo';
  const link = doc.createElement('link');
  link.rel = 'stylesheet';
  link.href = new URL('css/app.css', location.href).href;
  const loaded = new Promise(resolve => { link.onload = link.onerror = resolve; setTimeout(resolve, 2500); });
  doc.head.append(link);
  doc.body.className = 'view-body';
  doc.body.innerHTML = `<div id="prompter" class="view pip">${STAGE_HTML}</div>`;
  await loaded;
  return win;
}
