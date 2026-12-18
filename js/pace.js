// Stima delle durate, coerente fra le lingue: si contano le sillabe (non le parole)
// e si applica l'andatura della lingua in cui il testo è scritto.
import { digitsToWords, expandSymbols } from './numbers.js';

export const PACE_LANGS = ['it', 'en', 'fr', 'es', 'de'];
export const paceKey = l => 'pace' + l[0].toUpperCase() + l[1];

const VOWELS = 'aeiouyàáâäãåæèéêëìíîïòóôöõœùúûü';
const GROUPS = new RegExp(`[${VOWELS}]+`, 'g');

// Sillabe di una parola: gruppi di vocali, con le correzioni più comuni per le vocali mute.
function wordSyllables(w, lang) {
  let n = (w.match(GROUPS) || []).length;
  if (!n) return Math.min(w.length, 4); // sigle senza vocali («PDF»): si pronunciano lettera per lettera
  if (n > 1) {
    if (lang === 'en') {
      if (/[^aeiouy]e$/.test(w) && !/[^aeiouy]le$/.test(w)) n--;            // «time», ma non «table»
      else if (/[^aeioutd]ed$/.test(w) || /[^aeiousxzh]es$/.test(w)) n--;   // «walked», «times»
    } else if (lang === 'fr') {
      if (/[^aeiouyéèêàâîôûù]es?$/.test(w)) n--;                             // «e» muta finale
    }
  }
  return n;
}

// Toglie ciò che non si legge: [note di regia] e nomi delle voci a inizio riga.
export const spokenText = text => text.replace(/\[[^\[\]\n]{1,120}\]/g, ' ').replace(/^\s*[\p{Lu}\p{N}][\p{Lu}\p{N} .'’\-]{1,23}:/gmu, ' ');

export function countSyllables(text, lang) {
  let total = 0;
  for (const m of expandSymbols(spokenText(text).toLowerCase(), lang).matchAll(/\p{L}+|\d+/gu)) {
    const w = m[0];
    if (/\d/.test(w)) {
      const words = digitsToWords(w, lang);
      total += words[0] === w ? Math.max(1, w.length * 2) : words.reduce((a, x) => a + wordSyllables(x, lang), 0);
    } else total += wordSyllables(w, lang);
  }
  return total;
}

/* ---------- Riconoscimento della lingua ---------- */
const COMMON = {
  it: 'il lo gli di del della che è per con non una sono come più anche ma si da al nel alla dei questo essere ha',
  en: 'the of and to is that it for with as was on are this be by not or have from at you we which',
  fr: 'le les des du et est une que qui dans pour pas sur au avec ce elle nous vous ne se plus sont cette',
  es: 'el los las del y que es una por con no para se lo su al como más pero sus este son muy también',
  de: 'der die das und ist nicht ein eine zu den mit von für auf dem des sich auch es ich wir sie als bei'
};
const SETS = Object.fromEntries(Object.entries(COMMON).map(([l, s]) => [l, new Set(s.split(' '))]));

// Restituisce la lingua più probabile, oppure null se il testo è troppo breve o ambiguo.
export function detectLang(text) {
  const words = spokenText(text).toLowerCase().match(/\p{L}+/gu) || [];
  if (words.length < 12) return null;
  const score = Object.fromEntries(PACE_LANGS.map(l => [l, 0]));
  for (const w of words) for (const l of PACE_LANGS) if (SETS[l].has(w)) score[l]++;
  const ranked = PACE_LANGS.slice().sort((a, b) => score[b] - score[a]);
  const best = score[ranked[0]];
  return best >= 3 && best > score[ranked[1]] * 1.25 ? ranked[0] : null;
}

// Durata stimata in secondi.
export function estimateSeconds(text, lang, settings) {
  const pace = settings[paceKey(lang)] || settings.paceIt;
  return countSyllables(text, lang) / pace * 60;
}
