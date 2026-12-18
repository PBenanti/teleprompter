// Registrazione di audio (o audio e video dalla webcam) durante la lettura.

const pick = list => list.find(t => globalThis.MediaRecorder?.isTypeSupported(t)) || '';

export const recorderSupported = !!(globalThis.MediaRecorder && navigator.mediaDevices?.getUserMedia);

export async function listMics() {
  try {
    const devices = await navigator.mediaDevices.enumerateDevices();
    return devices.filter(d => d.kind === 'audioinput' && d.deviceId);
  } catch { return []; }
}

export class Recorder {
  constructor() { this.active = false; this.started = 0; }

  get elapsed() { return this.active ? (performance.now() - this.started) / 1000 : 0; }

  async start({ mode = 'audio', deviceId = '', raw = true } = {}) {
    if (this.active) return;
    const audio = {
      deviceId: deviceId ? { ideal: deviceId } : undefined,
      // per una voce da podcast si lascia il segnale com'è, senza i filtri da videochiamata
      echoCancellation: !raw, noiseSuppression: !raw, autoGainControl: !raw
    };
    const video = mode === 'video' ? { width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate: { ideal: 30 } } : false;
    this.stream = await navigator.mediaDevices.getUserMedia({ audio, video });
    this.mode = mode;
    const type = mode === 'video'
      ? pick(['video/mp4;codecs=avc1,mp4a.40.2', 'video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm'])
      : pick(['audio/webm;codecs=opus', 'audio/mp4;codecs=mp4a.40.2', 'audio/webm']);
    this.type = type;
    this.chunks = [];
    this.mr = new MediaRecorder(this.stream, {
      mimeType: type || undefined, audioBitsPerSecond: 192000,
      videoBitsPerSecond: mode === 'video' ? 8000000 : undefined
    });
    this.mr.ondataavailable = e => { if (e.data.size) this.chunks.push(e.data); };
    this.mr.start(1000);
    this.started = performance.now();
    this.active = true;
  }

  async stop() {
    if (!this.active) return null;
    const mr = this.mr;
    await new Promise(resolve => { mr.onstop = resolve; try { mr.stop(); } catch { resolve(); } });
    this.stream.getTracks().forEach(t => t.stop());
    this.active = false;
    const type = (mr.mimeType || this.type || '').split(';')[0] || (this.mode === 'video' ? 'video/webm' : 'audio/webm');
    const ext = type.includes('mp4') ? (this.mode === 'video' ? 'mp4' : 'm4a') : 'webm';
    const blob = new Blob(this.chunks, { type });
    this.chunks = [];
    this.stream = null;
    return { blob, ext, mode: this.mode };
  }
}
