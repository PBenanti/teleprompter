// Impostazioni (localStorage) e scorciatoie da tastiera configurabili.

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
  ['hud', 'Mostra / nascondi i comandi', ['KeyH']],
  ['settings', 'Impostazioni', ['KeyS']],
  ['edit', 'Modifica lo script', ['KeyE']],
  ['exit', 'Esci dal prompter', ['Escape']]
];

export const defaultKeys = () => Object.fromEntries(ACTIONS.map(([id, , keys]) => [id, [...keys]]));

let settings = load();
const listeners = new Set();

function load() {
  let saved = {};
  try { saved = JSON.parse(localStorage.getItem(KEY) || '{}') || {}; } catch { /* impostazioni illeggibili */ }
  return { ...DEFAULTS, ...saved, keys: { ...defaultKeys(), ...(saved.keys || {}) } };
}

export const get = () => settings;

export function set(patch, { silent = false } = {}) {
  settings = { ...settings, ...patch };
  try { localStorage.setItem(KEY, JSON.stringify(settings)); } catch { /* spazio esaurito */ }
  if (!silent) listeners.forEach(fn => fn(settings, patch));
}

export function reset(keepKeys = true) {
  const keys = keepKeys ? settings.keys : defaultKeys();
  settings = { ...DEFAULTS, remoteEnabled: settings.remoteEnabled, keys };
  localStorage.setItem(KEY, JSON.stringify(settings));
  listeners.forEach(fn => fn(settings, settings));
}

export function onChange(fn) { listeners.add(fn); return () => listeners.delete(fn); }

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

export function keyLabel(id) {
  const parts = id.split('+');
  let base = parts.pop();
  if (id.endsWith('key:+')) { base = 'key:+'; parts.pop(); }
  let label;
  if (base.startsWith('key:')) label = base.slice(4).toUpperCase();
  else if (LABELS[base]) label = LABELS[base];
  else if (base.startsWith('Key')) label = base.slice(3);
  else if (base.startsWith('Digit')) label = base.slice(5);
  else if (base.startsWith('Numpad')) label = 'Num ' + base.slice(6);
  else label = base;
  const mods = parts.map(m => ({ Ctrl: 'Ctrl', Alt: 'Alt', Shift: 'Maiusc' }[m] || m));
  return [...mods, label].join(' + ');
}
