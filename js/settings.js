// Impostazioni (localStorage) e scorciatoie da tastiera configurabili.
import { tr } from './i18n.js';

const KEY = 'tp.settings.v1';

export const FONTS = [
  'Segoe UI', 'Arial', 'Verdana', 'Tahoma', 'Calibri', 'Trebuchet MS', 'Bahnschrift', 'Franklin Gothic Medium',
  'Georgia', 'Garamond', 'Cambria', 'Times New Roman', 'Palatino Linotype', 'Book Antiqua',
  'Consolas', 'Courier New', 'Helvetica Neue', 'system-ui'
];

export const DEFAULTS = {
  // carattere
  fontFamily: 'Segoe UI', fontSize: 64, fontWeight: 600, lineHeight: 1.4, letterSpacing: 0,
  paraSpacing: 0.7, align: 'left', uppercase: false,
  // colori
  textColor: '#ffffff', bgColor: '#000000', headingColor: '#ffb000', notesColor: '#7fb4ff', markNotes: true,
  // margini (percentuale della larghezza)
  marginLeft: 10, marginRight: 10, linkMargins: true,
  // indicatore di lettura
  cueStyle: 'arrow', cuePos: 35, cueColor: '#ffb000', focusDim: 0, focusBand: 30,
  // specchio
  mirrorH: false, mirrorV: false,
  // scorrimento
  speed: 40, speedStep: 1, speedBigStep: 5, jump: 30, countdown: 0, loop: false,
  // schermo
  autoFullscreen: true, showTimer: true, showProgress: true, hideCursor: true, wakeLock: true, clickToggle: true,
  // telecomando
  remoteEnabled: false,
  // scorrimento a voce
  voiceFollow: false, voiceMode: 'follow', voiceLang: 'it-IT', voiceGain: 5, gateSens: 5, dimRead: true,
  // andature per stimare le durate, in sillabe al minuto, una per lingua (vedi pace.js);
  // i valori iniziali presumono che lo stesso contenuto richieda circa lo stesso tempo in ogni lingua
  paceIt: 310, paceEn: 215, paceFr: 260, paceEs: 310, paceDe: 260, paceN: {}, autoPace: true,
  // voci (più persone al microfono)
  speakerColors: true, speakerMode: 'label', spk0: '#ffb000', spk1: '#5ec8ff', spk2: '#7dff9a', spk3: '#ff8fb1', myVoice: '',
  // secondo schermo e finestra flottante
  outMirrorH: false, outMirrorV: false, pipScale: 0.45,
  // registrazione
  recMode: 'audio', recFormat: 'wav', recStereo: false, recDevice: '', recDeviceLabel: '', recRaw: true,
  // telecamera
  camDevice: '', camDeviceLabel: '', camRes: '1080', camFps: 30, camWav: true, camShow: true, camMirror: true,
  camBox: { x: 0.83, y: 0.66, w: 0.15 },
  // mixer
  gain1: 0, gain2: 0, mute1: false, mute2: false, monitor: false, monitorVol: 0.7,
  mic2On: false, mic2Device: '', mic2DeviceLabel: '', micSplit: true,
  mixFeatures: { meter: true, devices: true, gain: true, mute: true, monitor: false, second: false, camera: true },
  // disposizione: che cosa si fa, su quanti schermi, dove stanno i pannelli
  workMode: 'audio', screens: 1, autoOutput: false, reserveRight: 0,
  panels: { settings: { x: 0.70, y: 0.03, w: 0.29, h: 0.86, open: false }, mixer: { x: 0.42, y: 0.03, w: 0.27, h: 0.6, open: false } },
  layouts: [], layoutName: '',
  // profili di formato salvati
  presets: [],
  keys: {}
};

// Azioni: [id, etichetta, tasti predefiniti]
export const ACTIONS = [
  ['toggle', 'Avvia / pausa', ['Space']],
  ['faster', 'Più veloce', ['ArrowUp']],
  ['slower', 'Più lento', ['ArrowDown']],
  ['fasterBig', 'Molto più veloce', ['Shift+ArrowUp']],
  ['slowerBig', 'Molto più lento', ['Shift+ArrowDown']],
  ['back', 'Torna indietro', ['ArrowLeft']],
  ['forward', 'Vai avanti', ['ArrowRight']],
  ['prevSection', 'Sezione precedente', ['PageUp']],
  ['nextSection', 'Sezione successiva', ['PageDown']],
  ['top', 'Torna all’inizio', ['Home']],
  ['end', 'Vai alla fine', ['End']],
  ['fullscreen', 'Schermo intero', ['KeyF']],
  ['mirror', 'Specchia orizzontalmente', ['KeyM']],
  ['fontUp', 'Carattere più grande', ['key:+', 'NumpadAdd']],
  ['fontDown', 'Carattere più piccolo', ['key:-', 'NumpadSubtract']],
  ['marginUp', 'Margini più larghi', ['Ctrl+ArrowRight']],
  ['marginDown', 'Margini più stretti', ['Ctrl+ArrowLeft']],
  ['cueUp', 'Indicatore più in alto', ['Alt+ArrowUp']],
  ['cueDown', 'Indicatore più in basso', ['Alt+ArrowDown']],
  ['resetTimer', 'Azzera il cronometro', ['KeyT']],
  ['voice', 'Scorrimento a voce sì / no', ['KeyV']],
  ['record', 'Avvia / ferma la registrazione', ['KeyR']],
  ['cam', 'Mostra / nascondi l’anteprima della telecamera', ['KeyC']],
  ['mixer', 'Apri / chiudi il mixer', ['KeyX']],
  ['output', 'Apri / chiudi il secondo schermo', ['KeyO']],
  ['pip', 'Apri / chiudi la finestra flottante', ['KeyP']],
  ['hud', 'Mostra / nascondi i comandi', ['KeyH']],
  ['settings', 'Impostazioni', ['KeyS']],
  ['edit', 'Modifica lo script', ['KeyE']],
  ['exit', 'Esci dal prompter', ['Escape']]
];

// Pulsanti predefiniti di pedali e controller (numerazione standard dei gamepad)
export const PAD_DEFAULTS = { toggle: ['pad:0', 'pad:9'], back: ['pad:14'], forward: ['pad:15'], faster: ['pad:12'], slower: ['pad:13'],
  prevSection: ['pad:4'], nextSection: ['pad:5'], top: ['pad:8'] };

export const defaultKeys = () => Object.fromEntries(ACTIONS.map(([id, , keys]) => [id, [...keys, ...(PAD_DEFAULTS[id] || [])]]));

let settings = load();
const listeners = new Set();

function load() {
  let saved = {};
  try { saved = JSON.parse(localStorage.getItem(KEY) || '{}') || {}; } catch { /* impostazioni illeggibili */ }
  const keys = { ...defaultKeys(), ...(saved.keys || {}) };
  // chi aveva già personalizzato i tasti riceve una volta i pulsanti predefiniti del controller
  if (saved.keys && !saved.padInit) {
    for (const [id, pads] of Object.entries(PAD_DEFAULTS)) keys[id] = [...new Set([...(keys[id] || []), ...pads])];
  }
  // chi aveva scelto un'andatura in parole al minuto la ritrova, in proporzione, in tutte le lingue
  const scaled = {};
  if (saved.readWpm && saved.paceIt === undefined) {
    for (const k of ['paceIt', 'paceEn', 'paceFr', 'paceEs', 'paceDe']) scaled[k] = Math.round(DEFAULTS[k] * saved.readWpm / 150 / 5) * 5;
  }
  return { ...DEFAULTS, ...scaled, ...saved, padInit: true, keys };
}

export const get = () => settings;

export function set(patch, { silent = false } = {}) {
  settings = { ...settings, ...patch };
  try { localStorage.setItem(KEY, JSON.stringify(settings)); } catch { /* spazio esaurito */ }
  if (!silent) listeners.forEach(fn => fn(settings, patch));
}

export function reset(keepKeys = true) {
  const keys = keepKeys ? settings.keys : defaultKeys();
  settings = { ...DEFAULTS, remoteEnabled: settings.remoteEnabled, presets: settings.presets, keys };
  localStorage.setItem(KEY, JSON.stringify(settings));
  listeners.forEach(fn => fn(settings, settings));
}

export function onChange(fn) { listeners.add(fn); return () => listeners.delete(fn); }

// Chiavi che compongono un «profilo di formato»
export const LOOK_KEYS = ['fontFamily', 'fontSize', 'fontWeight', 'lineHeight', 'letterSpacing', 'paraSpacing', 'align',
  'uppercase', 'textColor', 'bgColor', 'headingColor', 'notesColor', 'markNotes', 'marginLeft', 'marginRight',
  'linkMargins', 'cueStyle', 'cuePos', 'cueColor', 'focusDim', 'focusBand', 'mirrorH', 'mirrorV', 'speed'];

// Applica le impostazioni a un documento (finestra principale, secondo schermo o finestra flottante).
export function applyVars(s, doc = document, root = doc.querySelector('#prompter'), o = {}) {
  const r = doc.documentElement.style;
  const scale = o.scale || 1;
  const generic = /Georgia|Garamond|Cambria|Times|Palatino|Antiqua/i.test(s.fontFamily) ? 'serif'
    : /Consolas|Courier/i.test(s.fontFamily) ? 'monospace' : 'sans-serif';
  r.setProperty('--tp-font', `"${s.fontFamily.replace(/"/g, '')}", "Segoe UI", system-ui, ${generic}`);
  r.setProperty('--tp-size', (s.fontSize * scale).toFixed(1) + 'px');
  r.setProperty('--tp-weight', s.fontWeight);
  r.setProperty('--tp-lh', s.lineHeight);
  r.setProperty('--tp-ls', s.letterSpacing + 'em');
  r.setProperty('--tp-para', s.paraSpacing);
  r.setProperty('--tp-align', s.align);
  r.setProperty('--tp-upper', s.uppercase ? 'uppercase' : 'none');
  r.setProperty('--tp-fg', s.textColor);
  r.setProperty('--tp-bg', s.bgColor);
  r.setProperty('--tp-head', s.headingColor);
  r.setProperty('--tp-note', s.notesColor);
  r.setProperty('--tp-ml', s.marginLeft + '%');
  r.setProperty('--tp-mr', s.marginRight + '%');
  r.setProperty('--tp-reserve', (doc === document ? s.reserveRight || 0 : 0) + '%'); // solo la finestra principale fa posto ai pannelli
  r.setProperty('--tp-cue', s.cuePos + '%');
  r.setProperty('--tp-cue-color', s.cueColor);
  r.setProperty('--tp-dim', s.focusDim + '%');
  r.setProperty('--tp-band', s.focusBand + '%');
  for (let i = 0; i < 4; i++) r.setProperty('--spk' + i, s['spk' + i]);
  if (!root) return;
  root.dataset.cue = s.cueStyle;
  root.classList.toggle('mirror-h', o.mirrorH ?? s.mirrorH);
  root.classList.toggle('mirror-v', o.mirrorV ?? s.mirrorV);
  root.classList.toggle('no-timer', !s.showTimer);
  root.classList.toggle('no-progress', !s.showProgress);
  root.classList.toggle('hide-cursor', s.hideCursor);
  root.classList.toggle('dimmed', s.focusDim > 0);
  root.classList.toggle('spk-line', s.speakerMode === 'line');
}

/* ---------- Tasti ---------- */
const PHYSICAL = /^(Space|Arrow|Page|Home|End|Escape|Enter|Tab|Backspace|Delete|Insert|F\d|Numpad|Key|Digit|Media|Browser|Audio)/;

// Restituisce gli identificativi con cui un evento può corrispondere a una scorciatoia.
export function eventIds(e) {
  const mods = (e.ctrlKey || e.metaKey ? 'Ctrl+' : '') + (e.altKey ? 'Alt+' : '');
  const ids = [];
  if (e.code) ids.push(mods + (e.shiftKey ? 'Shift+' : '') + e.code);
  if (e.key && e.key.length === 1 && e.key !== ' ') ids.push(mods + 'key:' + e.key.toLowerCase());
  return ids;
}

// Identificativo da registrare quando l'utente assegna un tasto.
export function recordId(e) {
  if (['Shift', 'Control', 'Alt', 'Meta', 'AltGraph'].includes(e.key)) return null;
  const ids = eventIds(e);
  if (PHYSICAL.test(e.code) || ids.length === 1) return ids[0];
  return ids[1];
}

export function actionFor(e) {
  const ids = eventIds(e);
  for (const [action, keys] of Object.entries(settings.keys)) {
    if (keys.some(k => ids.includes(k))) return action;
  }
  return null;
}

const LABELS = {
  Space: 'Barra spaziatrice', ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→',
  PageUp: 'Pag ↑', PageDown: 'Pag ↓', Home: 'Home', End: 'Fine', Escape: 'Esc', Enter: 'Invio',
  Backspace: 'Backspace', Delete: 'Canc', Insert: 'Ins', Tab: 'Tab', NumpadAdd: 'Num +',
  NumpadSubtract: 'Num −', NumpadMultiply: 'Num ×', NumpadDivide: 'Num ÷', NumpadEnter: 'Num Invio',
  NumpadDecimal: 'Num .'
};

const PAD_NAMES = { 12: '↑', 13: '↓', 14: '←', 15: '→' };
export const padAction = i => Object.entries(settings.keys).find(([, keys]) => keys.includes('pad:' + i))?.[0] || null;

export function keyLabel(id) {
  if (id.startsWith('pad:')) { const n = +id.slice(4); return tr('Controller') + ' ' + (PAD_NAMES[n] || n + 1); }
  const parts = id.split('+');
  let base = parts.pop();
  if (id.endsWith('key:+')) { base = 'key:+'; parts.pop(); }
  let label;
  if (base.startsWith('key:')) label = base.slice(4).toUpperCase();
  else if (LABELS[base]) label = tr(LABELS[base]);
  else if (base.startsWith('Key')) label = base.slice(3);
  else if (base.startsWith('Digit')) label = base.slice(5);
  else if (base.startsWith('Numpad')) label = 'Num ' + base.slice(6);
  else label = base;
  const mods = parts.map(m => ({ Ctrl: 'Ctrl', Alt: 'Alt', Shift: tr('Maiusc') }[m] || m));
  return [...mods, label].join(' + ');
}
