// Preparazione del testo per la lettura: note di regia, voci, parole (per lo scorrimento a voce).
import { digitsToWords, splitNumberWord, expandSymbols } from './numbers.js';

// Evidenzia le [note di regia] tra parentesi quadre.
function markNotes(root) {
  const doc = root.ownerDocument;
  const walker = doc.createTreeWalker(root, 4 /* SHOW_TEXT */);
  const nodes = [];
  while (walker.nextNode()) if (walker.currentNode.nodeValue.includes('[')) nodes.push(walker.currentNode);
  for (const node of nodes) {
    const parts = node.nodeValue.split(/(\[[^\[\]\n]{1,120}\])/g);
    if (parts.length < 2) continue;
    const frag = doc.createDocumentFragment();
    parts.forEach((p, i) => {
      if (!p) return;
      if (i % 2) { const s = doc.createElement('span'); s.className = 'tp-note'; s.textContent = p; frag.append(s); }
      else frag.append(p);
    });
    node.replaceWith(frag);
  }
}

// Un paragrafo che comincia con «NOME:» in maiuscolo appartiene a quella voce.
const SPEAKER = /^\s*([\p{Lu}\p{N}][\p{Lu}\p{N} .'’\-]{1,23}):(?=\s|$)/u;
export function speakerOf(text) {
  const m = SPEAKER.exec(text);
  if (!m || (m[1].match(/\p{Lu}/gu) || []).length < 2) return null;
  return { name: m[1].trim(), length: m[0].length };
}

function markSpeakers(root, s) {
  const doc = root.ownerDocument;
  const order = [];
  const mine = (s.myVoice || '').trim().toUpperCase();
  let current = -1;
  const blocks = [...root.children].flatMap(k => (k.tagName === 'UL' || k.tagName === 'OL') ? [...k.children] : [k]);
  for (const block of blocks) {
    if (/^H[1-3]$/.test(block.tagName)) { current = -1; continue; }
    const sp = speakerOf(block.textContent);
    if (sp) {
      if (!order.includes(sp.name)) order.push(sp.name);
      current = order.indexOf(sp.name);
      // avvolge l'etichetta, anche se è spezzata su più nodi (per esempio in grassetto)
      let left = sp.length;
      const walker = doc.createTreeWalker(block, 4);
      const pieces = [];
      while (left > 0 && walker.nextNode()) {
        const n = walker.currentNode;
        const take = Math.min(left, n.nodeValue.length);
        pieces.push([n, take]);
        left -= take;
      }
      for (const [n, take] of pieces) {
        if (take < n.nodeValue.length) n.splitText(take);
        const span = doc.createElement('span');
        span.className = 'tp-spk';
        n.replaceWith(span);
        span.append(n);
      }
    }
    if (current >= 0) {
      block.dataset.spk = current % 4;
      if (mine && order.includes(mine) && order[current] !== mine) block.classList.add('tp-other');
    }
  }
  return order;
}

/* ---------- Parole ---------- */
// Divide un testo nei «gettoni» da confrontare: minuscole senza accenti, numeri in lettere.
// «soft» segna i gettoni che la voce può rendere in altro modo (numeri, sigle): il confronto li può saltare.
export function tokenizeEx(text, lang = 'it') {
  lang = (lang || 'it').slice(0, 2).toLowerCase();
  const out = [];
  const clean = expandSymbols(text.toLowerCase(), lang).normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  for (const m of clean.matchAll(/\p{L}+|\d+/gu)) {
    const w = m[0];
    if (/\d/.test(w)) { for (const t of digitsToWords(w, lang)) out.push({ t, soft: true }); continue; }
    if (w.length < 2) continue;
    const parts = splitNumberWord(w, lang);
    if (parts) for (const t of parts) out.push({ t, soft: true });
    else out.push({ t: w, soft: false });
  }
  return out;
}
export const tokenize = (text, lang) => tokenizeEx(text, lang).map(x => x.t);

// Avvolge ogni parola in uno <span> e restituisce l'elenco dei gettoni da riconoscere.
function wrapWords(root, lang) {
  const doc = root.ownerDocument;
  const walker = doc.createTreeWalker(root, 4, {
    acceptNode: n => (n.parentElement.closest('.tp-note,.tp-spk') ? 2 : 1)
  });
  const nodes = [];
  while (walker.nextNode()) nodes.push(walker.currentNode);
  const tokens = [];
  // la punteggiatura che segue resta attaccata alla parola, così si attenua insieme a lei
  const RUN = /(?:\d+(?:[.,]\d+)*\s?[%€]?|[\p{L}\p{N}]+(?:['’][\p{L}\p{N}]+)*)[.,;:!?»”"’)\]…]*/gu;
  for (const node of nodes) {
    const text = node.nodeValue;
    // in un testo tutto maiuscolo le maiuscole non indicano sigle
    const mixed = (text.match(/\p{Ll}/gu) || []).length > (text.match(/\p{Lu}/gu) || []).length;
    let last = 0, any = false;
    const frag = doc.createDocumentFragment();
    for (const m of text.matchAll(RUN)) {
      any = true;
      if (m.index > last) frag.append(text.slice(last, m.index));
      const span = doc.createElement('span');
      span.className = 'w';
      span.textContent = m[0];
      frag.append(span);
      // sigle («UE», «l’ONU») e numeri con il loro simbolo («15%») si possono pronunciare in più modi
      const word = m[0].replace(/[.,;:!?»”"’)\]…]+$/, '');
      const loose = /^\d/.test(word) || (mixed && /^(?:\p{L}{1,3}['’])?\p{Lu}{2,5}$/u.test(word));
      for (const t of tokenizeEx(m[0], lang)) tokens.push({ t: t.t, soft: t.soft || loose, el: span });
      last = m.index + m[0].length;
    }
    if (!any) continue;
    if (last < text.length) frag.append(text.slice(last));
    node.replaceWith(frag);
  }
  return tokens;
}

export function decorate(root, s, { words = false } = {}) {
  if (s.markNotes) markNotes(root);
  const speakers = s.speakerColors ? markSpeakers(root, s) : [];
  return { speakers, tokens: words ? wrapWords(root, s.voiceLang) : [] };
}
