// Traduzione dell'interfaccia. Le chiavi sono le frasi italiane: dove manca una traduzione
// resta l'italiano. Lingue: italiano (originale), inglese, francese, spagnolo, tedesco.

export const LANGS = [['it', 'Italiano'], ['en', 'English'], ['fr', 'Français'], ['es', 'Español'], ['de', 'Deutsch']];
const KEY = 'tp.lang';

export let lang = 'it';
let dict = {};
let pack = null;
export const missing = new Set(); // frasi chieste e non tradotte (per la diagnosi)

export function chosenLang() {
  try { return localStorage.getItem(KEY) || 'auto'; } catch { return 'auto'; }
}

export function setLang(code) {
  try { localStorage.setItem(KEY, code); } catch { /* non salvabile */ }
}

function detect() {
  const pref = chosenLang();
  if (LANGS.some(l => l[0] === pref)) return pref;
  for (const l of navigator.languages || [navigator.language || 'it']) {
    const code = l.slice(0, 2).toLowerCase();
    if (LANGS.some(x => x[0] === code)) return code;
  }
  return 'en';
}

// Carica la lingua scelta. Va chiamata prima di costruire l'interfaccia.
export async function initLang() {
  lang = detect();
  try {
    pack = await import(`./lang/${lang}.js`);
    dict = pack.ui || {};
  } catch (err) {
    console.warn('Lingua non caricata:', lang, err);
    lang = 'it';
    pack = await import('./lang/it.js');
    dict = {};
  }
  document.documentElement.lang = lang;
  return lang;
}

// Traduce una frase; {nome} viene sostituito con i valori passati.
export function tr(s, vars) {
  let out = dict[s];
  if (out === undefined) { out = s; if (lang !== 'it' && typeof s === 'string' && s.trim().length > 1) missing.add(s); }
  if (vars) out = out.replace(/\{(\w+)\}/g, (m, k) => (k in vars ? vars[k] : m));
  return out;
}

// Traduce solo se la frase è nota (per i testi che potrebbero essere contenuto dell'utente).
export const trKnown = s => (typeof s === 'string' && dict[s] !== undefined ? dict[s] : s);

export const help = () => pack.help;
export const welcome = () => pack.welcome;
export const welcomeTitle = () => pack.welcomeTitle;

// Traduce i testi fissi di una pagina: nodi di testo e attributi title, placeholder, aria-label.
export function translateDom(root = document.body) {
  if (lang === 'it') return;
  const walker = root.ownerDocument.createTreeWalker(root, 4);
  const nodes = [];
  while (walker.nextNode()) nodes.push(walker.currentNode);
  for (const n of nodes) {
    const raw = n.nodeValue, key = raw.trim();
    if (!key || n.parentElement.closest('script,style')) continue;
    if (key.length < 2 && dict[key] === undefined) continue; // le lettere sole si traducono solo se previste (G, C, S)
    if (dict[key] !== undefined) n.nodeValue = raw.replace(key, dict[key]); else missing.add(key);
  }
  for (const el of root.querySelectorAll('[title],[placeholder],[aria-label]')) {
    for (const a of ['title', 'placeholder', 'aria-label']) {
      const v = el.getAttribute(a);
      if (v && dict[v] !== undefined) el.setAttribute(a, dict[v]); else if (v) missing.add(v);
    }
  }
}
