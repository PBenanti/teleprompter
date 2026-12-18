// Pedali e controller: tutto ciò che il sistema vede come «gamepad».
// I pulsanti si assegnano alle azioni come i tasti (identificativi «pad:0», «pad:1», …);
// la levetta sinistra, se c'è, sposta il testo a mano.

export class Pads {
  constructor({ onButton, onAxis, onConnect }) {
    this.onButton = onButton;
    this.onAxis = onAxis;
    this.onConnect = onConnect || (() => {});
    this.state = new Map(); // «indice del controller:pulsante» → { since, lastRepeat }
    this.timer = null;
    if (!('getGamepads' in navigator)) return;
    window.addEventListener('gamepadconnected', e => { this.onConnect(e.gamepad.id, true); this._start(); });
    window.addEventListener('gamepaddisconnected', e => {
      this.onConnect(e.gamepad.id, false);
      if (![...navigator.getGamepads()].some(Boolean)) this._stop();
    });
  }

  _start() {
    if (this.timer) return;
    this.last = performance.now();
    this.timer = setInterval(() => this._poll(), 33);
  }

  _stop() { clearInterval(this.timer); this.timer = null; this.state.clear(); }

  _poll() {
    const now = performance.now(), dt = Math.min(0.2, (now - this.last) / 1000);
    this.last = now;
    for (const pad of navigator.getGamepads()) {
      if (!pad) continue;
      pad.buttons.forEach((b, i) => {
        const key = pad.index + ':' + i;
        const held = this.state.get(key);
        const down = b.pressed || b.value > 0.5;
        if (down && !held) { this.state.set(key, { since: now, rep: now }); this.onButton(i, false); }
        else if (down && held && now - held.since > 420 && now - held.rep > 130) { held.rep = now; this.onButton(i, true); }
        else if (!down && held) this.state.delete(key);
      });
      // levetta sinistra, asse verticale
      const y = pad.axes[1] || 0;
      if (Math.abs(y) > 0.2) this.onAxis((y - Math.sign(y) * 0.2) / 0.8, dt);
    }
  }
}
