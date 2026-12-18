// Raccoglie l'audio grezzo del microfono e lo passa alla pagina a blocchi (per il file WAV).
class PcmTap extends AudioWorkletProcessor {
  constructor(options) {
    super();
    this.size = options?.processorOptions?.size || 4096;
    this.buffers = [];
    this.fill = 0;
  }

  process(inputs) {
    const input = inputs[0];
    if (!input || !input.length) return true;
    const frames = input[0].length;
    if (!this.buffers.length) this.buffers = input.map(() => new Float32Array(this.size));
    let offset = 0;
    while (offset < frames) {
      const n = Math.min(frames - offset, this.size - this.fill);
      for (let c = 0; c < this.buffers.length; c++) {
        this.buffers[c].set((input[c] || input[0]).subarray(offset, offset + n), this.fill);
      }
      this.fill += n;
      offset += n;
      if (this.fill === this.size) {
        this.port.postMessage(this.buffers, this.buffers.map(b => b.buffer));
        this.buffers = input.map(() => new Float32Array(this.size));
        this.fill = 0;
      }
    }
    return true;
  }
}
registerProcessor('pcm-tap', PcmTap);
