// Numeri e simboli → parole, per confrontare ciò che è scritto con ciò che viene pronunciato.
// «2026», «duemilaventisei» e «duemila ventisei» diventano la stessa sequenza: due · mila · venti · sei.

const IT_U = ['zero', 'uno', 'due', 'tre', 'quattro', 'cinque', 'sei', 'sette', 'otto', 'nove', 'dieci', 'undici', 'dodici',
  'tredici', 'quattordici', 'quindici', 'sedici', 'diciassette', 'diciotto', 'diciannove'];
const IT_T = ['', '', 'venti', 'trenta', 'quaranta', 'cinquanta', 'sessanta', 'settanta', 'ottanta', 'novanta'];
const EN_U = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve',
  'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen'];
const EN_T = ['', '', 'twenty', 'thirty', 'forty', 'fifty', 'sixty', 'seventy', 'eighty', 'ninety'];

function itNum(n) {
  if (n < 20) return [IT_U[n]];
  if (n < 100) return n % 10 ? [IT_T[Math.floor(n / 10)], IT_U[n % 10]] : [IT_T[n / 10]];
  if (n < 1000) { const h = Math.floor(n / 100), r = n % 100; return [...(h > 1 ? [IT_U[h]] : []), 'cento', ...(r ? itNum(r) : [])]; }
  if (n < 1e6) { const t = Math.floor(n / 1000), r = n % 1000; return [...(t === 1 ? ['mille'] : [...itNum(t), 'mila']), ...(r ? itNum(r) : [])]; }
  if (n < 1e9) { const m = Math.floor(n / 1e6), r = n % 1e6; return [...(m === 1 ? ['un', 'milione'] : [...itNum(m), 'milioni']), ...(r ? itNum(r) : [])]; }
  const b = Math.floor(n / 1e9), r = n % 1e9;
  return [...(b === 1 ? ['un', 'miliardo'] : [...itNum(b), 'miliardi']), ...(r ? itNum(r) : [])];
}

function enNum(n) {
  if (n < 20) return [EN_U[n]];
  if (n < 100) return n % 10 ? [EN_T[Math.floor(n / 10)], EN_U[n % 10]] : [EN_T[n / 10]];
  if (n < 1000) { const r = n % 100; return [EN_U[Math.floor(n / 100)], 'hundred', ...(r ? enNum(r) : [])]; }
  for (const [v, w] of [[1e9, 'billion'], [1e6, 'million'], [1e3, 'thousand']]) {
    if (n >= v) { const r = n % v; return [...enNum(Math.floor(n / v)), w, ...(r ? enNum(r) : [])]; }
  }
  return [];
}

const SPELL = { it: itNum, en: enNum };
const DIGIT = { it: IT_U, en: EN_U };

export function digitsToWords(digits, lang) {
  const spell = SPELL[lang];
  if (!spell) return [digits];
  // codici, numeri con zeri iniziali o lunghissimi si leggono cifra per cifra
  if (digits.length > 12 || (digits.length > 1 && digits[0] === '0')) return [...digits].map(d => DIGIT[lang][+d]);
  return spell(parseInt(digits, 10));
}

/* ---------- Numeri italiani scritti in lettere ---------- */
const IT_MORPH = [...IT_U.slice(1), ...IT_T.slice(2), 'cento', 'mille', 'mila', 'milione', 'milioni', 'miliardo', 'miliardi', 'un']
  .sort((a, b) => b.length - a.length);
// «ventuno», «trentotto»: la decina perde la vocale davanti a uno e otto
const IT_ELIDED = Object.fromEntries(IT_T.slice(2).map(t => [t.slice(0, -1), t]));

function segmentIt(word, out = []) {
  if (!word) return out;
  for (const m of IT_MORPH) {
    if (word.startsWith(m)) { const r = segmentIt(word.slice(m.length), [...out, m]); if (r) return r; }
  }
  for (const [short, full] of Object.entries(IT_ELIDED)) {
    if (word.startsWith(short) && /^(uno|otto)/.test(word.slice(short.length))) {
      const r = segmentIt(word.slice(short.length), [...out, full]);
      if (r) return r;
    }
  }
  return null;
}

// Restituisce le parti di un numero scritto in lettere («ventisette» → venti, sette), o null.
export function splitNumberWord(word, lang) {
  if (lang !== 'it' || word.length < 6) return null;
  const parts = segmentIt(word);
  return parts && parts.length > 1 ? parts : null;
}

// Simboli e separatori delle migliaia, prima della divisione in parole.
export function expandSymbols(text, lang) {
  if (lang === 'it') {
    return text.replace(/(\d{1,3}(?:\.\d{3})+)(?!\d)/g, m => m.replace(/\./g, ''))
      .replace(/%/g, ' per cento ').replace(/€/g, ' euro ').replace(/&/g, ' e ').replace(/\+/g, ' più ');
  }
  if (lang === 'en') {
    return text.replace(/(\d{1,3}(?:,\d{3})+)(?!\d)/g, m => m.replace(/,/g, ''))
      .replace(/%/g, ' percent ').replace(/&/g, ' and ').replace(/\+/g, ' plus ');
  }
  return text;
}
