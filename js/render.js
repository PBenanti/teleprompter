// Preparazione del testo per la lettura: note di regia, voci, parole (per lo scorrimento a voce).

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
const WORD = /[\p{L}\p{N}]+/gu;
export function tokenize(text) {
  const out = [];
  for (const m of text.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').matchAll(WORD)) {
    if (m[0].length > 1 || /\d/.test(m[0])) out.push(m[0]);
  }
  return out;
}

// Avvolge ogni parola in uno <span> e restituisce l'elenco dei «gettoni» da riconoscere.
function wrapWords(root) {
  const doc = root.ownerDocument;
  const walker = doc.createTreeWalker(root, 4, {
    acceptNode: n => (n.parentElement.closest('.tp-note,.tp-spk') ? 2 : 1)
  });
  const nodes = [];
  while (walker.nextNode()) nodes.push(walker.currentNode);
  const tokens = [];
  const RUN = /[\p{L}\p{N}]+(?:['’][\p{L}\p{N}]+)*/gu;
  for (const node of nodes) {
    const text = node.nodeValue;
    let last = 0, any = false;
    const frag = doc.createDocumentFragment();
    for (const m of text.matchAll(RUN)) {
      any = true;
      if (m.index > last) frag.append(text.slice(last, m.index));
      const span = doc.createElement('span');
      span.className = 'w';
      span.textContent = m[0];
      frag.append(span);
      for (const t of tokenize(m[0])) tokens.push({ t, el: span });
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
  return { speakers, tokens: words ? wrapWords(root) : [] };
}
