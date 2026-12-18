// Pannelli flottanti: si spostano dalla testata, si ridimensionano dall'angolo, restano aperti in parallelo
// sopra la libreria e sopra il prompter. Posizione e misura sono frazioni della finestra, così valgono su ogni schermo.
import { clamp } from './util.js';

let top = 70;
const all = new Map();

export class Panel {
  constructor(node, { id, handle, min = [300, 220], get, set, onOpen, onClose }) {
    Object.assign(this, { node, id, min, get, set, onOpen, onClose });
    all.set(id, this);
    node.classList.add('fpanel');
    node.hidden = true;
    node.append(Object.assign(document.createElement('i'), { className: 'fp-size' }));
    let drag = null;
    const start = (e, size) => {
      if (!size && e.target.closest('button, input, select, a, label')) return;
      e.preventDefault();
      const r = node.getBoundingClientRect();
      drag = { size, dx: e.clientX - r.left, dy: e.clientY - r.top, left: r.left, top: r.top, id: e.pointerId, el: e.currentTarget };
      e.currentTarget.setPointerCapture(e.pointerId);
      node.classList.add('dragging');
    };
    const move = e => {
      if (!drag) return;
      const W = innerWidth, H = innerHeight, g = { ...this.get() };
      if (drag.size) { g.w = clamp(e.clientX - drag.left, min[0], W) / W; g.h = clamp(e.clientY - drag.top, min[1], H) / H; }
      else { g.x = clamp(e.clientX - drag.dx, -node.offsetWidth + 80, W - 80) / W; g.y = clamp(e.clientY - drag.dy, 0, H - 40) / H; }
      this.set(g, true);
      this.place();
    };
    const end = () => { if (!drag) return; drag = null; node.classList.remove('dragging'); this.set({ ...this.get() }, false); };
    for (const [target, size] of [[handle, false], [node.querySelector('.fp-size'), true]]) {
      target.addEventListener('pointerdown', e => start(e, size));
      target.addEventListener('pointermove', move);
      target.addEventListener('pointerup', end);
      target.addEventListener('pointercancel', end);
    }
    handle.classList.add('fp-handle');
    node.addEventListener('pointerdown', () => this.front(), true);
    addEventListener('resize', () => this.isOpen && this.place());
  }

  get isOpen() { return !this.node.hidden; }

  front() { this.node.style.zIndex = ++top; }

  place() {
    const g = this.get(), W = innerWidth, H = innerHeight, n = this.node;
    const w = clamp(g.w * W, Math.min(this.min[0], W), W), h = clamp(g.h * H, Math.min(this.min[1], H), H);
    n.style.width = w + 'px';
    n.style.height = h + 'px';
    n.style.left = clamp(g.x * W, 0, Math.max(0, W - w)) + 'px';
    n.style.top = clamp(g.y * H, 0, Math.max(0, H - h)) + 'px';
  }

  open() {
    if (this.isOpen) { this.front(); return; }
    this.node.hidden = false;
    this.place();
    this.front();
    this.onOpen?.();
  }

  close() {
    if (!this.isOpen) return;
    this.node.hidden = true;
    this.onClose?.();
  }

  toggle() { if (this.isOpen) this.close(); else this.open(); }
}

export const panels = all;
// il pannello aperto più in primo piano (per Esc)
export const topPanel = () => [...all.values()].filter(p => p.isOpen).sort((a, b) => (+b.node.style.zIndex || 0) - (+a.node.style.zIndex || 0))[0] || null;
