// Importazione: ogni formato viene convertito nell'HTML ridotto usato dall'app.
import { sanitizeHtml, textToHtml, escapeHtml } from './util.js';
import { tr } from './i18n.js';

export const EXTENSIONS = ['docx', 'txt', 'md', 'markdown', 'rtf', 'odt', 'pdf', 'html', 'htm', 'text', 'fountain'];
export const ACCEPT = EXTENSIONS.map(e => '.' + e).join(',');

export const extOf = name => (name.match(/\.([a-z0-9]+)$/i)?.[1] || '').toLowerCase();
export const isSupported = name => EXTENSIONS.includes(extOf(name));
const titleOf = name => name.replace(/\.[a-z0-9]+$/i, '').replace(/[_]+/g, ' ').trim() || tr('Senza titolo');

const loaded = {};
export function loadScript(src) {
  loaded[src] ??= new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = new URL(src, import.meta.url).href;
    s.onload = resolve;
    s.onerror = () => reject(new Error(tr('Impossibile caricare {f}', { f: src })));
    document.head.append(s);
  });
  return loaded[src];
}

export function decodeText(buffer, fallback = 'windows-1252') {
  const bytes = new Uint8Array(buffer);
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes.subarray(2));
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes.subarray(2));
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes).replace(/^\ufeff/, '');
  } catch {
    return new TextDecoder(fallback).decode(bytes);
  }
}

/* ---------- Markdown (sottoinsieme utile a uno script) ---------- */
function mdInline(s) {
  return escapeHtml(s)
    .replace(/\*\*(.+?)\*\*|__(.+?)__/g, (_, a, b) => `<strong>${a ?? b}</strong>`)
    .replace(/(^|[^\w*])\*(?!\s)(.+?)\*(?!\w)/g, '$1<em>$2</em>')
    .replace(/(^|[^\w_])_(?!\s)(.+?)_(?!\w)/g, '$1<em>$2</em>')
    .replace(/==(.+?)==/g, '<mark>$1</mark>')
    .replace(/!?\[([^\]]+)\]\((?:[^)]+)\)/g, '$1')
    .replace(/`([^`]+)`/g, '$1');
}

export function markdownToHtml(md) {
  const out = [];
  let para = [], list = null;
  const flushP = () => { if (para.length) out.push(`<p>${para.join('<br>')}</p>`); para = []; };
  const flushL = () => { if (list) out.push(`<${list.tag}>${list.items.map(i => `<li>${i}</li>`).join('')}</${list.tag}>`); list = null; };
  for (const raw of md.replace(/\r\n?/g, '\n').split('\n')) {
    const line = raw.trimEnd();
    let m;
    if (!line.trim() || /^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) { flushP(); flushL(); continue; }
    if ((m = line.match(/^\s{0,3}(#{1,6})\s+(.*?)\s*#*$/))) {
      flushP(); flushL();
      const lvl = Math.min(3, m[1].length);
      out.push(`<h${lvl}>${mdInline(m[2])}</h${lvl}>`);
    } else if ((m = line.match(/^\s*(?:[-*+]|(\d+)[.)])\s+(.*)$/))) {
      flushP();
      const tag = m[1] ? 'ol' : 'ul';
      if (!list || list.tag !== tag) { flushL(); list = { tag, items: [] }; }
      list.items.push(mdInline(m[2]));
    } else {
      flushL();
      para.push(mdInline(line.replace(/^\s*>\s?/, '')));
    }
  }
  flushP(); flushL();
  return out.join('');
}

/* ---------- RTF ---------- */
const RTF_SKIP = new Set(['fonttbl', 'colortbl', 'stylesheet', 'info', 'pict', 'header', 'headerl', 'headerr',
  'headerf', 'footer', 'footerl', 'footerr', 'footerf', 'footnote', 'generator', 'themedata', 'colorschememapping',
  'latentstyles', 'datastore', 'object', 'fldinst', 'xmlnstbl', 'listtable', 'listoverridetable', 'rsidtbl',
  'pgdsctbl', 'mmathPr', 'wgrffmtfilter', 'pntext', 'pntxta', 'pntxtb', 'panose', 'falt', 'bkmkstart', 'bkmkend',
  'filetbl', 'revtbl', 'shppict', 'nonshppict', 'themedata', 'operator', 'author', 'title', 'company', 'template',
  'listtext', 'annotation', 'atnid', 'atnauthor', 'userprops', 'xe', 'tc', 'formfield', 'shpinst', 'sp']);
const RTF_CHARS = {
  emdash: '—', endash: '–', lquote: '‘', rquote: '’', ldblquote: '“', rdblquote: '”', bullet: '•',
  tab: '\t', emspace: ' ', enspace: ' ', qmspace: ' ', '~': '\u00a0', _: '-'
};

export function rtfToHtml(rtf) {
  let decoder = new TextDecoder('windows-1252');
  const paragraphs = [];
  let runs = [];
  const stack = [];
  let st = { skip: false, b: false, i: false, u: false, uc: 1 };
  let pendingSkip = 0;
  const add = text => {
    if (st.skip || !text) return;
    const last = runs[runs.length - 1];
    if (last && last.b === st.b && last.i === st.i && last.u === st.u) last.text += text;
    else runs.push({ text, b: st.b, i: st.i, u: st.u });
  };
  const endPar = () => {
    if (st.skip) return;
    const html = runs.map(r => {
      let h = escapeHtml(r.text).replace(/\n/g, '<br>');
      if (!r.text.trim()) return h;
      if (r.u) h = `<u>${h}</u>`;
      if (r.i) h = `<em>${h}</em>`;
      if (r.b) h = `<strong>${h}</strong>`;
      return h;
    }).join('');
    if (html.trim()) paragraphs.push(`<p>${html}</p>`);
    runs = [];
  };
  const n = rtf.length;
  let i = 0;
  while (i < n) {
    const ch = rtf[i];
    if (ch === '{') { stack.push({ ...st }); i++; continue; }
    if (ch === '}') { st = stack.pop() || st; i++; continue; }
    if (ch === '\r' || ch === '\n') { i++; continue; }
    if (ch !== '\\') {
      if (pendingSkip > 0) pendingSkip--; else add(ch);
      i++;
      continue;
    }
    const next = rtf[i + 1];
    if (next === '\\' || next === '{' || next === '}') {
      if (pendingSkip > 0) pendingSkip--; else add(next);
      i += 2; continue;
    }
    if (next === '*') { st.skip = true; i += 2; continue; }
    if (next === "'") {
      const byte = parseInt(rtf.substr(i + 2, 2), 16);
      if (pendingSkip > 0) pendingSkip--;
      else if (!isNaN(byte)) add(decoder.decode(new Uint8Array([byte])));
      i += 4; continue;
    }
    if (next === '\n' || next === '\r') { endPar(); i += 2; continue; }
    if (next === '~' || next === '_') { add(RTF_CHARS[next]); i += 2; continue; }
    if (next === '-' || next === '|' || next === ':') { i += 2; continue; }
    const m = /^([a-zA-Z]+)(-?\d+)? ?/.exec(rtf.slice(i + 1, i + 48));
    if (!m) { i += 2; continue; }
    i += 1 + m[0].length;
    const word = m[1];
    const param = m[2] === undefined ? null : parseInt(m[2], 10);
    if (RTF_SKIP.has(word)) { st.skip = true; continue; }
    switch (word) {
      case 'par': case 'sect': case 'page': case 'row': endPar(); break;
      case 'line': add('\n'); break;
      case 'cell': add(' '); break;
      case 'b': st.b = param !== 0; break;
      case 'i': st.i = param !== 0; break;
      case 'ul': st.u = param !== 0; break;
      case 'ulnone': st.u = false; break;
      case 'plain': st.b = st.i = st.u = false; break;
      case 'uc': st.uc = param ?? 1; break;
      case 'u': {
        if (param !== null) add(String.fromCharCode(param < 0 ? param + 65536 : param));
        pendingSkip = st.uc;
        break;
      }
      case 'ansicpg':
        try { decoder = new TextDecoder('windows-' + param); } catch { /* resta cp1252 */ }
        break;
      default:
        if (RTF_CHARS[word]) add(RTF_CHARS[word]);
    }
  }
  endPar();
  return paragraphs.join('');
}

/* ---------- ODT ---------- */
async function odtToHtml(buffer) {
  await loadScript('../vendor/jszip.min.js');
  const zip = await window.JSZip.loadAsync(buffer);
  const entry = zip.file('content.xml');
  if (!entry) throw new Error(tr('File ODT non valido'));
  const xml = new DOMParser().parseFromString(await entry.async('string'), 'application/xml');
  const styles = {};
  for (const s of xml.getElementsByTagName('style:style')) {
    const tp = s.getElementsByTagName('style:text-properties')[0];
    if (!tp) continue;
    const ul = tp.getAttribute('style:text-underline-style');
    styles[s.getAttribute('style:name')] = {
      b: tp.getAttribute('fo:font-weight') === 'bold',
      i: tp.getAttribute('fo:font-style') === 'italic',
      u: !!ul && ul !== 'none'
    };
  }
  const wrap = (html, style) => {
    if (!style || !html.trim()) return html;
    if (style.u) html = `<u>${html}</u>`;
    if (style.i) html = `<em>${html}</em>`;
    if (style.b) html = `<strong>${html}</strong>`;
    return html;
  };
  const inline = node => {
    let h = '';
    for (const c of node.childNodes) {
      if (c.nodeType === 3) { h += escapeHtml(c.nodeValue); continue; }
      if (c.nodeType !== 1) continue;
      switch (c.nodeName) {
        case 'text:s': h += ' '.repeat(parseInt(c.getAttribute('text:c') || '1', 10)); break;
        case 'text:tab': h += '\t'; break;
        case 'text:line-break': h += '<br>'; break;
        case 'text:span': h += wrap(inline(c), styles[c.getAttribute('text:style-name')]); break;
        case 'text:note': case 'office:annotation': case 'draw:frame': case 'text:bookmark-ref': break;
        default: h += inline(c);
      }
    }
    return h;
  };
  const out = [];
  const block = node => {
    for (const c of node.children) {
      const style = styles[c.getAttribute('text:style-name')];
      if (c.nodeName === 'text:h') {
        const lvl = clampLevel(c.getAttribute('text:outline-level'));
        out.push(`<h${lvl}>${inline(c)}</h${lvl}>`);
      } else if (c.nodeName === 'text:p') {
        out.push(`<p>${wrap(inline(c), style)}</p>`);
      } else if (c.nodeName === 'text:list') {
        const items = [...c.children].filter(x => x.nodeName === 'text:list-item')
          .map(li => `<li>${[...li.getElementsByTagName('text:p')].map(inline).join('<br>')}</li>`);
        out.push(`<ul>${items.join('')}</ul>`);
      } else if (!['text:sequence-decls', 'office:forms', 'text:tracked-changes'].includes(c.nodeName)) {
        block(c);
      }
    }
  };
  const body = xml.getElementsByTagName('office:text')[0];
  if (!body) throw new Error(tr('File ODT senza testo'));
  block(body);
  return out.join('');
}
const clampLevel = v => Math.min(3, Math.max(1, parseInt(v || '1', 10) || 1));

/* ---------- PDF (estrazione del testo, al meglio possibile) ---------- */
let pdfjs;
async function pdfToHtml(buffer) {
  if (!pdfjs) {
    pdfjs = await import('../vendor/pdf.min.mjs');
    pdfjs.GlobalWorkerOptions.workerSrc = new URL('../vendor/pdf.worker.min.mjs', import.meta.url).href;
  }
  const pdf = await pdfjs.getDocument({ data: buffer }).promise;
  const lines = [];
  for (let p = 1; p <= pdf.numPages; p++) {
    const page = await pdf.getPage(p);
    const content = await page.getTextContent();
    let cur = null;
    for (const item of content.items) {
      if (!('str' in item)) continue;
      const y = item.transform[5];
      const h = item.height || Math.abs(item.transform[3]) || 10;
      if (cur && Math.abs(cur.y - y) > h * 0.6 && cur.text.trim()) { lines.push(cur); cur = null; }
      if (!cur) cur = { text: '', y, h, page: p };
      cur.text += item.str;
      if (item.hasEOL) { lines.push(cur); cur = null; }
    }
    if (cur) lines.push(cur);
  }
  const clean = lines.map(l => ({ ...l, text: l.text.replace(/\s+/g, ' ').trim() }))
    .filter(l => l.text && !/^[-–—\s]*\d{1,4}[-–—\s]*$/.test(l.text));
  if (!clean.length) throw new Error(tr('Il PDF non contiene testo estraibile (forse è una scansione)'));
  const gaps = [];
  for (let k = 1; k < clean.length; k++) {
    if (clean[k].page === clean[k - 1].page) gaps.push(clean[k - 1].y - clean[k].y);
  }
  const pos = gaps.filter(g => g > 0).sort((a, b) => a - b);
  const typical = pos.length ? pos[Math.floor(pos.length / 2)] : 14;
  const paras = [];
  let buf = '';
  for (let k = 0; k < clean.length; k++) {
    const l = clean[k], prev = clean[k - 1];
    let brk = false;
    if (prev) {
      if (l.page === prev.page) brk = (prev.y - l.y) > typical * 1.45 || (prev.y - l.y) < -typical;
      else brk = /[.!?:»”"…]$/.test(prev.text);
    }
    if (brk && buf) { paras.push(buf); buf = ''; }
    if (buf && /[\p{Ll}]-$/u.test(buf) && /^\p{Ll}/u.test(l.text)) buf = buf.slice(0, -1) + l.text;
    else buf += (buf ? ' ' : '') + l.text;
  }
  if (buf) paras.push(buf);
  return paras.map(p => `<p>${escapeHtml(p)}</p>`).join('');
}

/* ---------- Ingresso unico ---------- */
export async function importFile(file) {
  const ext = extOf(file.name);
  const buffer = await file.arrayBuffer();
  let html;
  switch (ext) {
    case 'docx': {
      await loadScript('../vendor/mammoth.browser.min.js');
      const res = await window.mammoth.convertToHtml({ arrayBuffer: buffer }, {
        styleMap: ["p[style-name='Title'] => h1:fresh", "p[style-name='Titolo'] => h1:fresh",
          "p[style-name='Subtitle'] => h2:fresh", "p[style-name='Sottotitolo'] => h2:fresh", 'u => u'],
        includeDefaultStyleMap: true
      });
      html = res.value;
      break;
    }
    case 'md': case 'markdown': html = markdownToHtml(decodeText(buffer)); break;
    case 'rtf': html = rtfToHtml(new TextDecoder('latin1').decode(buffer)); break;
    case 'odt': html = await odtToHtml(buffer); break;
    case 'pdf': html = await pdfToHtml(buffer); break;
    case 'html': case 'htm': html = decodeText(buffer); break;
    case 'doc':
      throw new Error(tr('Il vecchio formato .doc non è leggibile dal browser: salvalo come .docx da Word'));
    default:
      if (!isSupported(file.name) && !file.type.startsWith('text/')) throw new Error(tr('Formato non supportato'));
      html = textToHtml(decodeText(buffer));
  }
  html = sanitizeHtml(html);
  if (!html) throw new Error(tr('Il file non contiene testo'));
  return { title: titleOf(file.name), html };
}
