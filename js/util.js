// Funzioni di utilità condivise: DOM, sanificazione HTML, testo.

import { tr } from './i18n.js';

// traduce conservando gli spazi ai bordi («Cartella: » → «Folder: »)
const trSpaced = s => { const m = /^(\s*)([\s\S]*?)(\s*)$/.exec(s); return m[2].length > 1 ? m[1] + tr(m[2]) + m[3] : s; };

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

export function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === 'class') node.className = v;
    else if (k === 'text') node.textContent = typeof v === 'string' ? trSpaced(v) : v; // testo dell'interfaccia: tradotto
    else if (k === 'raw') node.textContent = v;                                        // contenuto dell'utente: mai tradotto
    else if ((k === 'title' || k === 'placeholder' || k === 'aria-label') && typeof v === 'string') node.setAttribute(k, tr(v));
    else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
    else if (k === 'dataset') Object.assign(node.dataset, v);
    else node.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat()) {
    if (c == null || c === false) continue;
    node.append(c.nodeType ? c : document.createTextNode(typeof c === 'string' ? trSpaced(c) : String(c)));
  }
  return node;
}

export const uid = () =>
  Date.now().toString(36) + Math.random().toString(36).slice(2, 8);

export const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

export function debounce(fn, ms) {
  let t;
  const wrapped = (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); };
  wrapped.flush = (...a) => { clearTimeout(t); fn(...a); };
  return wrapped;
}

export function fmtTime(sec) {
  if (!isFinite(sec) || sec < 0) sec = 0;
  sec = Math.round(sec);
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
  const mm = String(m).padStart(h ? 2 : 1, '0'), ss = String(s).padStart(2, '0');
  return h ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}

export function escapeHtml(s) {
  return s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}

export function countWords(text) {
  const m = text.trim().match(/[\p{L}\p{N}]+(?:['’\-][\p{L}\p{N}]+)*/gu);
  return m ? m.length : 0;
}

/* ---------- Sanificazione ----------
   Gli script sono salvati come HTML ridotto a un piccolo insieme di tag
   senza attributi: nessun contenuto importato può eseguire codice. */

const KEEP = new Set(['P', 'BR', 'STRONG', 'EM', 'U', 'MARK', 'H1', 'H2', 'H3', 'UL', 'OL', 'LI']);
const RENAME = {
  B: 'STRONG', I: 'EM', DIV: 'P', SECTION: 'P', ARTICLE: 'P', BLOCKQUOTE: 'P', PRE: 'P',
  H4: 'H3', H5: 'H3', H6: 'H3', TR: 'P', DT: 'P', DD: 'P', FIGCAPTION: 'P', CAPTION: 'P'
};
const DROP = new Set(['SCRIPT', 'STYLE', 'HEAD', 'TITLE', 'META', 'LINK', 'SVG', 'MATH', 'IFRAME',
  'OBJECT', 'EMBED', 'IMG', 'PICTURE', 'VIDEO', 'AUDIO', 'CANVAS', 'NOSCRIPT', 'TEMPLATE',
  'BUTTON', 'INPUT', 'SELECT', 'TEXTAREA', 'FORM', 'NAV']);
const BLOCK = new Set(['P', 'H1', 'H2', 'H3', 'UL', 'OL']);
export const HILITE = '#ffe066';
const HILITE_RGB = 'rgb(255, 224, 102)';

function cleanInto(src, dst, doc) {
  for (const child of src.childNodes) {
    if (child.nodeType === 3) {
      dst.append(doc.createTextNode(child.nodeValue.replace(/\u00ad/g, '')));
      continue;
    }
    if (child.nodeType !== 1) continue;
    let tag = child.tagName.toUpperCase();
    if (DROP.has(tag)) continue;
    tag = RENAME[tag] || tag;
    const st = child.style || {};
    const wrappers = [];
    if (tag === 'SPAN' || tag === 'FONT' || tag === 'A') {
      const w = st.fontWeight;
      if (w === 'bold' || w === 'bolder' || parseInt(w, 10) >= 600) wrappers.push('STRONG');
      if (st.fontStyle === 'italic') wrappers.push('EM');
      if ((st.textDecorationLine || st.textDecoration || '').includes('underline') && tag !== 'A') wrappers.push('U');
    } else if (tag === 'STRONG' && (st.fontWeight === 'normal' || st.fontWeight === '400')) {
      tag = 'SPAN'; // il «b» neutro di Google Docs
    }
    const bg = st.backgroundColor;
    if (bg === HILITE_RGB || bg === HILITE) wrappers.push('MARK'); // evidenziatore dell'editor
    let target = dst;
    if (KEEP.has(tag)) wrappers.unshift(tag);
    for (const w of wrappers) {
      const n = doc.createElement(w);
      target.append(n);
      target = n;
    }
    cleanInto(child, target, doc);
    if (tag === 'TD' || tag === 'TH') dst.append(doc.createTextNode(' '));
  }
}

// Porta al primo livello i blocchi annidati e raggruppa in <p> il testo sciolto.
function flatten(container, doc) {
  const out = [];
  let run = null;
  const pushInline = (node, like) => {
    if (!run) { run = doc.createElement(like || 'P'); out.push(run); }
    run.append(node);
  };
  const walk = (parent, like) => {
    for (const node of [...parent.childNodes]) {
      const isBlock = node.nodeType === 1 && BLOCK.has(node.tagName);
      if (!isBlock) { pushInline(node, like); continue; }
      run = null;
      if (node.tagName === 'UL' || node.tagName === 'OL') {
        for (const li of [...node.querySelectorAll('li')]) {
          for (const inner of [...li.querySelectorAll('p,h1,h2,h3')]) {
            inner.after(doc.createElement('br'));
            inner.replaceWith(...inner.childNodes);
          }
        }
        for (const stray of [...node.childNodes]) if (stray.nodeType !== 1 || stray.tagName !== 'LI') stray.remove();
        out.push(node);
      } else if (node.querySelector('p,h1,h2,h3,ul,ol')) {
        walk(node, node.tagName);
      } else {
        out.push(node);
      }
      run = null;
    }
  };
  walk(container, 'P');
  return out;
}

function trimBlock(block) {
  // elimina <br> e spazi iniziali e finali
  const edge = first => (first ? block.firstChild : block.lastChild);
  for (const first of [true, false]) {
    let n;
    while ((n = edge(first))) {
      if (n.nodeType === 1 && n.tagName === 'BR') n.remove();
      else if (n.nodeType === 3 && !n.nodeValue.trim()) n.remove();
      else break;
    }
  }
}

export function sanitizeHtml(html) {
  const doc = new DOMParser().parseFromString(`<body>${html}</body>`, 'text/html');
  const tmp = doc.createElement('div');
  cleanInto(doc.body, tmp, doc);
  const blocks = flatten(tmp, doc);
  const res = doc.createElement('div');
  for (const b of blocks) {
    if (b.tagName !== 'UL' && b.tagName !== 'OL') trimBlock(b);
    if (!b.textContent.trim()) continue;
    res.append(b);
  }
  return res.innerHTML;
}

export function textToHtml(text) {
  const norm = text.replace(/\r\n?/g, '\n').replace(/\u000c/g, '\n\n');
  return norm.split(/\n{2,}/)
    .map(p => p.replace(/^\n+|\n+$/g, ''))
    .filter(p => p.trim())
    .map(p => `<p>${escapeHtml(p).replace(/\n/g, '<br>')}</p>`)
    .join('');
}

export function htmlToText(html) {
  const doc = new DOMParser().parseFromString(`<body>${html}</body>`, 'text/html');
  doc.body.querySelectorAll('br').forEach(b => b.replaceWith('\n'));
  doc.body.querySelectorAll('li').forEach(li => li.prepend('• '));
  return [...doc.body.querySelectorAll('p,h1,h2,h3,li')]
    .map(b => b.textContent.trim()).filter(Boolean).join('\n\n');
}

export function download(filename, data, type = 'text/plain;charset=utf-8') {
  const url = URL.createObjectURL(data instanceof Blob ? data : new Blob([data], { type }));
  const a = el('a', { href: url, download: filename });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

export function safeFilename(name) {
  return (name || 'script').replace(/[\\/:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120) || 'script';
}
