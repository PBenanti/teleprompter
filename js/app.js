// Gobbo — applicazione: libreria, editor, impostazioni, tastiera, telecomando.
import { $, $$, el, uid, clamp, debounce, countWords, sanitizeHtml, textToHtml, htmlToText,
  download, safeFilename, escapeHtml, fmtTime, HILITE } from './util.js';
import * as db from './store.js';
import * as S from './settings.js';
import { importFile, isSupported, ACCEPT } from './importers.js';
import { Prompter } from './prompter.js';
import { RemoteHost } from './remote-host.js';

export const APP_VERSION = '1.1.0';
const CONTACT = 'info@paolobenanti.com';
const state = { folders: [], scripts: [], folder: 'all', scriptId: null, search: '', sort: 'recent' };
const resume = new Map(); // id script → { ratio, at }
let prompter, remote;

/* ================= Avvio ================= */
init().catch(err => { console.error(err); toast('Errore di avvio: ' + err.message, 'err'); });

async function init() {
  applyVars(S.get());
  S.onChange(s => { applyVars(s); syncControls(); });

  [state.folders, state.scripts] = await Promise.all([db.getAll('folders'), db.getAll('scripts')]);
  if (!state.scripts.length && !localStorage.getItem('tp.seeded')) await seed();
  localStorage.setItem('tp.seeded', '1');
  state.folder = localStorage.getItem('tp.folder') || 'all';
  if (!['all', 'none'].includes(state.folder) && !state.folders.some(f => f.id === state.folder)) state.folder = 'all';
  state.sort = localStorage.getItem('tp.sort') || 'recent';
  $('#sortSel').value = state.sort;

  prompter = new Prompter($('#prompter'), {
    onState: st => remote?.broadcast(st),
    onSettings: tab => toggleDrawer(tab),
    onClose: (script, ratio) => {
      if (updateReady) setTimeout(offerUpdate, 400);
      if (script && ratio > 0.01 && ratio < 0.99) resume.set(script.id, { ratio, at: Date.now() });
      else if (script) resume.delete(script.id);
      closeDrawer();
      $('#editor').focus({ preventScroll: true });
    }
  });
  window.__gobbo = { prompter, state, S }; // utile per la diagnosi dalla console

  remote = new RemoteHost({
    getState: () => prompter.getState(),
    onCommand: remoteCommand,
    onStatus: renderRemoteStatus
  });
  if (S.get().remoteEnabled) remote.start();

  buildDrawer();
  bindLibrary();
  bindEditor();
  bindKeys();
  bindDrop();
  renderFolders();
  renderList();
  const last = localStorage.getItem('tp.script');
  selectScript(visibleScripts().find(s => s.id === last)?.id ?? visibleScripts()[0]?.id ?? null);

  db.persist();
  initUpdates();
  if ('launchQueue' in window) {
    window.launchQueue.setConsumer(async params => {
      const files = await Promise.all((params.files || []).map(h => h.getFile()));
      if (files.length) importEntries(files.map(file => ({ file, folderName: null })));
    });
  }
}

async function seed() {
  const html = sanitizeHtml(`
    <h2>Benvenuto</h2>
    <p>Questo è uno script di prova. Premi <strong>Avvia prompter</strong> e poi la <strong>barra spaziatrice</strong> per far partire lo scorrimento. La stessa barra lo mette in pausa.</p>
    <p>Con le frecce <strong>su</strong> e <strong>giù</strong> regoli la velocità mentre leggi. Con le frecce <strong>sinistra</strong> e <strong>destra</strong> torni indietro o salti avanti. [pausa] Il tasto <strong>F</strong> attiva lo schermo intero, <strong>M</strong> specchia il testo, <strong>Esc</strong> chiude il prompter.</p>
    <h2>Importare i testi</h2>
    <p>Dalla libreria puoi importare file Word, di testo, Markdown, RTF, OpenDocument e PDF, uno alla volta o una cartella intera. Ogni cartella del PC diventa una cartella dell’app.</p>
    <h2>Sezioni e note</h2>
    <p>I titoli di sezione sono punti di salto: <strong>Pag ↑</strong> e <strong>Pag ↓</strong> portano alla sezione precedente o successiva. Il testo tra parentesi quadre viene mostrato in un altro colore, per le [note di regia] che non vanno lette.</p>
    <p>Carattere, colori, margini e tasti si cambiano dalle Impostazioni, anche mentre il testo scorre.</p>`);
  const s = newScriptObj('Benvenuto in Gobbo', html, null);
  state.scripts.push(s);
  await db.put('scripts', s);
}

/* ================= Variabili CSS ================= */
function applyVars(s) {
  const r = document.documentElement.style;
  const generic = /Georgia|Garamond|Cambria|Times|Palatino|Antiqua/i.test(s.fontFamily) ? 'serif'
    : /Consolas|Courier/i.test(s.fontFamily) ? 'monospace' : 'sans-serif';
  r.setProperty('--tp-font', `"${s.fontFamily.replace(/"/g, '')}", "Segoe UI", system-ui, ${generic}`);
  r.setProperty('--tp-size', s.fontSize + 'px');
  r.setProperty('--tp-size-n', s.fontSize);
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
  r.setProperty('--tp-cue', s.cuePos + '%');
  r.setProperty('--tp-cue-color', s.cueColor);
  r.setProperty('--tp-dim', s.focusDim + '%');
  r.setProperty('--tp-band', s.focusBand + '%');
  const p = $('#prompter');
  p.dataset.cue = s.cueStyle;
  p.classList.toggle('mirror-h', s.mirrorH);
  p.classList.toggle('mirror-v', s.mirrorV);
  p.classList.toggle('no-timer', !s.showTimer);
  p.classList.toggle('no-progress', !s.showProgress);
  p.classList.toggle('hide-cursor', s.hideCursor);
  p.classList.toggle('dimmed', s.focusDim > 0);
}

/* ================= Libreria ================= */
function newScriptObj(title, html, folderId) {
  const now = Date.now();
  return { id: uid(), title, html, folderId: folderId ?? null, created: now, updated: now };
}

const realFolder = () => (['all', 'none'].includes(state.folder) ? null : state.folder);
const current = () => state.scripts.find(s => s.id === state.scriptId) || null;
const folderName = id => state.folders.find(f => f.id === id)?.name;

function visibleScripts() {
  const q = state.search.trim().toLowerCase();
  let list = state.scripts.filter(s =>
    state.folder === 'all' || (state.folder === 'none' ? !s.folderId : s.folderId === state.folder));
  if (q) list = list.filter(s => (s.title + ' ' + (s._text ??= htmlToText(s.html))).toLowerCase().includes(q));
  const coll = new Intl.Collator('it', { numeric: true, sensitivity: 'base' });
  return list.sort(state.sort === 'title' ? (a, b) => coll.compare(a.title, b.title) : (a, b) => b.updated - a.updated);
}

function renderFolders() {
  const nav = $('#folderList');
  const count = id => state.scripts.filter(s => (id === 'all' ? true : id === 'none' ? !s.folderId : s.folderId === id)).length;
  const item = (id, name, fixed) => {
    const node = el('div', { class: 'folder' + (state.folder === id ? ' on' : ''), dataset: { id }, tabindex: 0, role: 'button' },
      el('span', { class: 'f-name', text: name }),
      el('span', { class: 'f-count', text: count(id) }),
      !fixed && el('button', { class: 'f-act', title: 'Rinomina', dataset: { fact: 'rename' }, text: '✎' }),
      !fixed && el('button', { class: 'f-act', title: 'Elimina la cartella', dataset: { fact: 'delete' }, text: '✕' }));
    if (id !== 'all') {
      node.addEventListener('dragover', e => {
        if (e.dataTransfer.types.includes('application/x-tp-script')) { e.preventDefault(); node.classList.add('drop'); }
      });
      node.addEventListener('dragleave', () => node.classList.remove('drop'));
      node.addEventListener('drop', e => {
        node.classList.remove('drop');
        const sid = e.dataTransfer.getData('application/x-tp-script');
        if (sid) { e.preventDefault(); e.stopPropagation(); moveScript(sid, id === 'none' ? null : id); }
      });
    }
    return node;
  };
  const coll = new Intl.Collator('it', { numeric: true, sensitivity: 'base' });
  const folders = [...state.folders].sort((a, b) => coll.compare(a.name, b.name));
  nav.replaceChildren(item('all', 'Tutti gli script', true), item('none', 'Senza cartella', true),
    el('div', { class: 'f-sep', text: 'Cartelle' }), ...folders.map(f => item(f.id, f.name, false)));
  const sel = $('#folderSelect');
  sel.replaceChildren(el('option', { value: '', text: 'Senza cartella' }), ...folders.map(f => el('option', { value: f.id, text: f.name })));
  sel.value = current()?.folderId || '';
  $('#folderTitle').textContent = state.folder === 'all' ? 'Tutti gli script' : state.folder === 'none' ? 'Senza cartella' : folderName(state.folder);
}

function renderList() {
  const list = visibleScripts();
  const ul = $('#scriptList');
  const fmt = new Intl.DateTimeFormat('it', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  ul.replaceChildren(...list.map(s => {
    const text = (s._text ??= htmlToText(s.html));
    const li = el('li', { class: 'row' + (s.id === state.scriptId ? ' on' : ''), dataset: { id: s.id }, draggable: 'true', tabindex: 0 },
      el('strong', { text: s.title || 'Senza titolo' }),
      el('span', { class: 'excerpt', text: text.slice(0, 140) }),
      el('span', { class: 'meta', text: `${fmt.format(s.updated)} · ${countWords(text)} parole` +
        (state.folder === 'all' && s.folderId ? ` · ${folderName(s.folderId) || ''}` : '') }));
    li.addEventListener('dragstart', e => {
      e.dataTransfer.setData('application/x-tp-script', s.id);
      e.dataTransfer.effectAllowed = 'move';
    });
    return li;
  }));
  if (!list.length) {
    ul.append(el('li', { class: 'none', text: state.search ? 'Nessuno script corrisponde alla ricerca.' : 'Questa cartella è vuota.' }));
  }
}

function selectScript(id) {
  saveEditor.flush?.();
  state.scriptId = id;
  const s = current();
  $('#emptyState').hidden = !!s;
  $('#editorWrap').hidden = !s;
  if (s) {
    localStorage.setItem('tp.script', s.id);
    $('#titleInput').value = s.title;
    $('#editor').innerHTML = s.html;
    $('#folderSelect').value = s.folderId || '';
    renderStats();
  }
  $$('#scriptList .row').forEach(r => r.classList.toggle('on', r.dataset.id === id));
}

function setFolder(id) {
  state.folder = id;
  localStorage.setItem('tp.folder', id);
  renderFolders();
  renderList();
  if (!visibleScripts().some(s => s.id === state.scriptId)) selectScript(visibleScripts()[0]?.id ?? null);
}

async function moveScript(id, folderId) {
  const s = state.scripts.find(x => x.id === id);
  if (!s || (s.folderId || null) === (folderId || null)) return;
  s.folderId = folderId || null;
  await db.put('scripts', strip(s));
  renderFolders();
  renderList();
  toast(`Spostato in «${folderId ? folderName(folderId) : 'Senza cartella'}»`);
}

const strip = s => { const { _text, ...rest } = s; return rest; };

async function ensureFolder(name) {
  name = name.trim().slice(0, 120);
  let f = state.folders.find(x => x.name.toLowerCase() === name.toLowerCase());
  if (!f) {
    f = { id: uid(), name, created: Date.now() };
    state.folders.push(f);
    await db.put('folders', f);
  }
  return f;
}

function bindLibrary() {
  $('#folderList').addEventListener('click', async e => {
    const node = e.target.closest('.folder');
    if (!node) return;
    const id = node.dataset.id;
    const act = e.target.closest('[data-fact]')?.dataset.fact;
    const f = state.folders.find(x => x.id === id);
    if (act === 'rename' && f) {
      const name = await ask('Rinomina la cartella', f.name);
      if (name && name.trim()) { f.name = name.trim(); await db.put('folders', f); renderFolders(); renderList(); }
    } else if (act === 'delete' && f) {
      const n = state.scripts.filter(s => s.folderId === id).length;
      const choice = await dialog({
        title: `Eliminare la cartella «${f.name}»?`,
        body: n ? `Contiene ${n} script. Puoi conservarli spostandoli in «Senza cartella» oppure eliminarli insieme alla cartella.` : 'La cartella è vuota.',
        buttons: [{ label: 'Annulla', value: null }, n && { label: 'Elimina anche gli script', value: 'all', kind: 'danger' },
          { label: n ? 'Elimina e conserva gli script' : 'Elimina', value: 'keep', kind: 'primary' }].filter(Boolean)
      });
      if (!choice) return;
      for (const s of state.scripts.filter(x => x.folderId === id)) {
        if (choice === 'all') await db.del('scripts', s.id);
        else { s.folderId = null; await db.put('scripts', strip(s)); }
      }
      if (choice === 'all') state.scripts = state.scripts.filter(x => x.folderId !== id);
      state.folders = state.folders.filter(x => x.id !== id);
      await db.del('folders', id);
      setFolder(state.folder === id ? 'all' : state.folder);
    } else setFolder(id);
  });
  $('#folderList').addEventListener('keydown', e => {
    if ((e.key === 'Enter' || e.key === ' ') && e.target.classList.contains('folder')) { e.preventDefault(); setFolder(e.target.dataset.id); }
  });
  $('#newFolderBtn').onclick = async () => {
    const name = await ask('Nuova cartella', '', 'Nome della cartella');
    if (name && name.trim()) { const f = await ensureFolder(name); setFolder(f.id); }
  };
  $('#scriptList').addEventListener('click', e => {
    const row = e.target.closest('.row');
    if (row) selectScript(row.dataset.id);
  });
  $('#scriptList').addEventListener('dblclick', e => { if (e.target.closest('.row')) openPrompter(); });
  $('#scriptList').addEventListener('keydown', e => {
    const row = e.target.closest('.row');
    if (row && e.key === 'Enter') { selectScript(row.dataset.id); $('#editor').focus(); }
  });
  $('#search').addEventListener('input', e => { state.search = e.target.value; renderList(); });
  $('#sortSel').addEventListener('change', e => { state.sort = e.target.value; localStorage.setItem('tp.sort', state.sort); renderList(); });
  $('#newScriptBtn').onclick = async () => {
    const s = newScriptObj('Nuovo script', '', realFolder());
    state.scripts.push(s);
    await db.put('scripts', s);
    renderFolders(); renderList(); selectScript(s.id);
    $('#titleInput').select();
  };
  $('#fileInput').accept = ACCEPT;
  $('#importBtn').onclick = () => $('#fileInput').click();
  $('#importDirBtn').onclick = () => $('#dirInput').click();
  $('#fileInput').addEventListener('change', e => {
    importEntries([...e.target.files].map(file => ({ file, folderName: null })));
    e.target.value = '';
  });
  $('#dirInput').addEventListener('change', e => {
    importEntries([...e.target.files].map(file => {
      const parts = (file.webkitRelativePath || file.name).split('/');
      return { file, folderName: parts.slice(0, -1).join(' / ') || null };
    }), true);
    e.target.value = '';
  });
  $('#settingsBtn').onclick = () => toggleDrawer('look');
  $('#remoteBtn').onclick = () => toggleDrawer('remote');
  $('#backupBtn').onclick = backupDialog;
  $('#helpBtn').onclick = helpDialog;
  $('#aboutBtn').onclick = aboutDialog;
  $('#backupInput').addEventListener('change', e => { if (e.target.files[0]) restoreBackup(e.target.files[0]); e.target.value = ''; });
}

/* ================= Importazione ================= */
async function importEntries(entries, fromDir = false) {
  entries = entries.filter(x => !/^(~\$|\.)/.test(x.file.name));
  const usable = entries.filter(x => isSupported(x.file.name) || (!fromDir && x.file.type.startsWith('text/')) || /\.doc$/i.test(x.file.name));
  const skipped = entries.length - usable.length;
  if (!usable.length) { toast(entries.length ? 'Nessun file in un formato supportato.' : 'Nessun file da importare.', 'err'); return; }
  const note = toast(`Importazione di ${usable.length} file…`, 'busy', 0);
  const errors = [];
  const created = [];
  let targetFolder = null;
  for (const { file, folderName: fname } of usable) {
    try {
      const { title, html } = await importFile(file);
      const folder = fname ? await ensureFolder(fname) : null;
      const s = newScriptObj(title, html, folder ? folder.id : realFolder());
      state.scripts.push(s);
      created.push(s);
      targetFolder ??= folder;
    } catch (err) {
      errors.push(`${file.name}: ${err.message || err}`);
    }
  }
  if (created.length) await db.putMany('scripts', created);
  note.remove();
  if (targetFolder) { state.folder = targetFolder.id; localStorage.setItem('tp.folder', targetFolder.id); }
  else if (created.length && !visibleScriptsWould(created[0])) state.folder = 'all';
  renderFolders(); renderList();
  if (created.length) selectScript(created[0].id);
  if (errors.length) {
    dialog({
      title: `${created.length} file importati, ${errors.length} non riusciti`,
      body: el('ul', { class: 'errlist' }, errors.map(t => el('li', { text: t }))),
      buttons: [{ label: 'Chiudi', value: true, kind: 'primary' }]
    });
  } else {
    toast(`${created.length === 1 ? 'Importato 1 file' : `Importati ${created.length} file`}` + (skipped ? ` (${skipped === 1 ? '1 ignorato' : skipped + ' ignorati'} perché in altri formati)` : ''));
  }
}
const visibleScriptsWould = s => state.folder === 'all' || (state.folder === 'none' ? !s.folderId : s.folderId === state.folder);

function bindDrop() {
  const overlay = $('#dropOverlay');
  let depth = 0;
  const hasFiles = e => [...(e.dataTransfer?.types || [])].includes('Files');
  window.addEventListener('dragenter', e => { if (hasFiles(e)) { depth++; overlay.hidden = false; } });
  window.addEventListener('dragleave', e => { if (hasFiles(e) && --depth <= 0) { depth = 0; overlay.hidden = true; } });
  window.addEventListener('dragover', e => { if (hasFiles(e)) e.preventDefault(); });
  window.addEventListener('drop', async e => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    depth = 0; overlay.hidden = true;
    if (prompter.active) return;
    const items = [...e.dataTransfer.items].map(i => i.webkitGetAsEntry?.()).filter(Boolean);
    let entries = [];
    if (items.length) {
      for (const it of items) entries.push(...await walkEntry(it, ''));
    } else entries = [...e.dataTransfer.files].map(file => ({ file, folderName: null }));
    importEntries(entries, items.some(i => i.isDirectory));
  });
}

async function walkEntry(entry, path) {
  if (entry.isFile) {
    const file = await new Promise((res, rej) => entry.file(res, rej));
    return [{ file, folderName: path || null }];
  }
  const reader = entry.createReader();
  const out = [];
  const here = path ? `${path} / ${entry.name}` : entry.name;
  for (;;) {
    const batch = await new Promise((res, rej) => reader.readEntries(res, rej));
    if (!batch.length) break;
    for (const child of batch) out.push(...await walkEntry(child, here));
  }
  return out;
}

/* ================= Editor ================= */
const saveEditor = debounce(async () => {
  const s = current();
  if (!s) return;
  const html = sanitizeHtml($('#editor').innerHTML);
  const title = $('#titleInput').value.trim() || 'Senza titolo';
  if (html === s.html && title === s.title) return;
  s.html = html; s.title = title; s.updated = Date.now(); delete s._text;
  await db.put('scripts', strip(s));
  $('#saveState').textContent = 'Salvato';
  renderList();
  renderStats();
}, 500);

function renderStats() {
  const words = countWords($('#editor').innerText || '');
  $('#stats').textContent = `${words} parole · circa ${fmtTime(words / 150 * 60)} a 150 parole al minuto`;
}

function bindEditor() {
  const ed = $('#editor');
  try { document.execCommand('defaultParagraphSeparator', false, 'p'); } catch { /* non supportato */ }
  const dirty = () => { $('#saveState').textContent = 'Modifiche in corso…'; saveEditor(); };
  ed.addEventListener('input', dirty);
  $('#titleInput').addEventListener('input', dirty);
  $('#titleInput').addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); ed.focus(); } });
  ed.addEventListener('paste', e => {
    e.preventDefault();
    const html = e.clipboardData.getData('text/html');
    const text = e.clipboardData.getData('text/plain');
    const clean = html ? sanitizeHtml(html) : textToHtml(text);
    const single = !html && !/\n/.test(text.trim());
    document.execCommand('insertHTML', false, single ? escapeHtml(text) : clean);
  });
  $('.ed-tools').addEventListener('mousedown', e => { if (e.target.closest('[data-cmd]')) e.preventDefault(); });
  $('.ed-tools').addEventListener('click', e => {
    const cmd = e.target.closest('[data-cmd]')?.dataset.cmd;
    if (!cmd) return;
    ed.focus();
    if (cmd === 'mark') toggleMark();
    else if (cmd === 'heading') {
      const block = closestBlock();
      document.execCommand('formatBlock', false, block && block.tagName === 'H2' ? 'p' : 'h2');
    } else if (cmd === 'clear') clearFormat();
    else document.execCommand(cmd);
    dirty();
  });
  $('#folderSelect').addEventListener('change', e => { if (current()) moveScript(current().id, e.target.value || null); });
  $('#startBtn').onclick = () => openPrompter();
  $('#dupBtn').onclick = async () => {
    saveEditor.flush();
    const s = current();
    const copy = newScriptObj(s.title + ' (copia)', s.html, s.folderId);
    state.scripts.push(copy);
    await db.put('scripts', copy);
    renderFolders(); renderList(); selectScript(copy.id);
  };
  $('#exportBtn').onclick = () => {
    saveEditor.flush();
    const s = current();
    download(safeFilename(s.title) + '.txt', '\ufeff' + htmlToText(s.html).replace(/\n/g, '\r\n'));
  };
  $('#deleteBtn').onclick = async () => {
    const s = current();
    const ok = await dialog({
      title: `Eliminare «${s.title}»?`, body: 'Lo script viene cancellato da questo browser e non si può recuperare.',
      buttons: [{ label: 'Annulla', value: false }, { label: 'Elimina', value: true, kind: 'danger' }]
    });
    if (!ok) return;
    state.scripts = state.scripts.filter(x => x.id !== s.id);
    state.scriptId = null;
    await db.del('scripts', s.id);
    renderFolders(); renderList();
    selectScript(visibleScripts()[0]?.id ?? null);
  };
  window.addEventListener('beforeunload', () => saveEditor.flush());
}

function closestBlock() {
  let n = getSelection().anchorNode;
  while (n && n !== $('#editor')) {
    if (n.nodeType === 1 && /^(P|H[1-3]|LI)$/.test(n.tagName)) return n;
    n = n.parentNode;
  }
  return null;
}

function toggleMark() {
  const sel = getSelection();
  if (!sel.rangeCount || sel.isCollapsed) return;
  let n = sel.anchorNode;
  const inside = (n.nodeType === 1 ? n : n.parentElement).closest('mark');
  if (inside && $('#editor').contains(inside)) { inside.replaceWith(...inside.childNodes); return; }
  document.execCommand('styleWithCSS', false, true);
  document.execCommand('hiliteColor', false, HILITE);
  document.execCommand('styleWithCSS', false, false);
  // normalizza subito in <mark>
  const range = saveCaret();
  $('#editor').innerHTML = sanitizeHtml($('#editor').innerHTML);
  restoreCaret(range);
}

function clearFormat() {
  const sel = getSelection();
  if (!sel.rangeCount) return;
  const range = sel.getRangeAt(0);
  for (const block of $$('#editor > *')) {
    if (!range.intersectsNode(block)) continue;
    const items = block.matches('ul,ol') ? [...block.children] : [block];
    for (const it of items) {
      it.querySelectorAll('br').forEach(b => b.replaceWith('\n'));
      const html = escapeHtml(it.textContent).replace(/\n/g, '<br>');
      if (/^H[1-3]$/.test(it.tagName)) { const p = el('p'); p.innerHTML = html; it.replaceWith(p); }
      else it.innerHTML = html;
    }
  }
}

// posizione del cursore come distanza in caratteri, per ripristinarla dopo una riscrittura
function saveCaret() {
  const sel = getSelection();
  if (!sel.rangeCount) return null;
  const r = sel.getRangeAt(0).cloneRange();
  r.selectNodeContents($('#editor'));
  r.setEnd(sel.focusNode, sel.focusOffset);
  return r.toString().length;
}
function restoreCaret(offset) {
  if (offset == null) return;
  const walker = document.createTreeWalker($('#editor'), NodeFilter.SHOW_TEXT);
  let left = offset;
  while (walker.nextNode()) {
    const len = walker.currentNode.nodeValue.length;
    if (left <= len) { getSelection().collapse(walker.currentNode, left); return; }
    left -= len;
  }
}

/* ================= Prompter ================= */
function openPrompter(opts = {}) {
  saveEditor.flush();
  const s = current();
  if (!s) { toast('Seleziona prima uno script.', 'err'); return false; }
  if (!s.html) { toast('Lo script è vuoto.', 'err'); return false; }
  const r = resume.get(s.id);
  const ratio = r && Date.now() - r.at < 10 * 60 * 1000 ? r.ratio : null;
  document.activeElement?.blur();
  prompter.open(s, { ...opts, resume: ratio });
  if (ratio != null) toast('Ripreso dal punto in cui eri. Premi Home per tornare all’inizio.');
  return true;
}

const REMOTE_OK = new Set(['toggle', 'play', 'pause', 'faster', 'slower', 'fasterBig', 'slowerBig', 'setSpeed',
  'back', 'forward', 'scrollBy', 'seekRatio', 'prevSection', 'nextSection', 'top', 'end', 'fontUp', 'fontDown',
  'mirror', 'marginUp', 'marginDown', 'resetTimer']);

function remoteCommand(action, value) {
  if (!REMOTE_OK.has(action)) return;
  if (!prompter.active) {
    // dal telecomando si può aprire lo script selezionato (senza schermo intero: il browser lo concede solo a un gesto sul PC)
    if (['toggle', 'play'].includes(action) && openPrompter({ fullscreen: false })) setTimeout(() => prompter.play(), 300);
    return;
  }
  prompter.action(action, { value });
}

/* ================= Tastiera ================= */
let recording = null; // azione in attesa di un tasto

function bindKeys() {
  document.addEventListener('keydown', e => {
    if (recording) {
      e.preventDefault(); e.stopPropagation();
      if (e.key === 'Escape') { recording = null; renderKeys(); return; }
      const id = S.recordId(e);
      if (!id) return;
      const keys = structuredClone(S.get().keys);
      let stolen = null;
      for (const [a, list] of Object.entries(keys)) {
        if (list.includes(id) && a !== recording) { keys[a] = list.filter(k => k !== id); stolen = a; }
      }
      if (!keys[recording].includes(id)) keys[recording].push(id);
      const was = recording;
      recording = null;
      S.set({ keys });
      renderKeys();
      if (stolen) toast(`«${S.keyLabel(id)}» era assegnato a «${actionLabel(stolen)}»: ora vale per «${actionLabel(was)}».`);
      return;
    }
    if ($('#dlg').open) return;
    const t = e.target;
    const typing = t.isContentEditable || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' ||
      (t.tagName === 'INPUT' && !['range', 'checkbox', 'color', 'radio', 'button'].includes(t.type));
    if (!prompter.active) {
      if (e.key === 'Escape' && !$('#drawer').hidden) { closeDrawer(); return; }
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); openPrompter(); }
      return;
    }
    if (typing) { if (e.key === 'Escape') t.blur(); return; }
    const action = S.actionFor(e);
    if (!action) return;
    e.preventDefault();
    if (action === 'exit' && !$('#drawer').hidden) { closeDrawer(); return; }
    prompter.action(action, { repeat: e.repeat });
  }, true);
  // la barra spaziatrice non deve «premere» il pulsante che ha il fuoco
  document.addEventListener('keyup', e => {
    if (prompter.active && e.code === 'Space' && e.target.tagName === 'BUTTON') e.preventDefault();
  }, true);
}

const actionLabel = id => S.ACTIONS.find(a => a[0] === id)?.[1] || id;

/* ================= Pannello delle impostazioni ================= */
const controls = []; // funzioni che riallineano i controlli ai valori correnti

const PRESETS = [
  ['Bianco su nero', { textColor: '#ffffff', bgColor: '#000000' }],
  ['Giallo su nero', { textColor: '#ffe45c', bgColor: '#000000' }],
  ['Verde su nero', { textColor: '#7dff9a', bgColor: '#000000' }],
  ['Nero su bianco', { textColor: '#111111', bgColor: '#ffffff' }],
  ['Seppia', { textColor: '#3b2f1e', bgColor: '#f3e9d2' }]
];

const SCHEMA = {
  look: [
    { h: 'Carattere' },
    { k: 'fontFamily', t: 'font', label: 'Tipo di carattere' },
    { k: 'fontSize', t: 'range', label: 'Dimensione', min: 16, max: 240, step: 1, unit: ' px' },
    { k: 'fontWeight', t: 'select', label: 'Spessore', num: true, options: [[300, 'Leggero'], [400, 'Normale'], [600, 'Semigrassetto'], [700, 'Grassetto'], [900, 'Nero']] },
    { k: 'lineHeight', t: 'range', label: 'Interlinea', min: 1, max: 2.6, step: 0.05 },
    { k: 'letterSpacing', t: 'range', label: 'Spaziatura tra le lettere', min: -0.03, max: 0.25, step: 0.01, unit: ' em' },
    { k: 'paraSpacing', t: 'range', label: 'Distanza tra i paragrafi', min: 0, max: 3, step: 0.1, unit: ' righe' },
    { k: 'align', t: 'select', label: 'Allineamento', options: [['left', 'A sinistra'], ['center', 'Centrato'], ['justify', 'Giustificato'], ['right', 'A destra']] },
    { k: 'uppercase', t: 'check', label: 'Tutto maiuscolo' },
    { h: 'Colori' },
    { t: 'presets' },
    { k: 'textColor', t: 'color', label: 'Testo' },
    { k: 'bgColor', t: 'color', label: 'Sfondo' },
    { k: 'headingColor', t: 'color', label: 'Titoli di sezione' },
    { k: 'markNotes', t: 'check', label: 'Colora le [note tra parentesi quadre]' },
    { k: 'notesColor', t: 'color', label: 'Colore delle note' },
    { h: 'Margini' },
    { k: 'marginLeft', t: 'range', label: 'Margine sinistro', min: 0, max: 45, step: 1, unit: '%' },
    { k: 'marginRight', t: 'range', label: 'Margine destro', min: 0, max: 45, step: 1, unit: '%' },
    { k: 'linkMargins', t: 'check', label: 'Tieni uguali i due margini' },
    { h: 'Indicatore di lettura' },
    { k: 'cueStyle', t: 'select', label: 'Forma', options: [['arrow', 'Freccia'], ['line', 'Linea'], ['both', 'Freccia e linea'], ['none', 'Nessuno']] },
    { k: 'cuePos', t: 'range', label: 'Altezza sullo schermo', min: 5, max: 90, step: 1, unit: '%' },
    { k: 'cueColor', t: 'color', label: 'Colore' },
    { k: 'focusDim', t: 'range', label: 'Attenua il testo lontano dall’indicatore', min: 0, max: 90, step: 5, unit: '%' },
    { k: 'focusBand', t: 'range', label: 'Ampiezza della fascia di lettura', min: 10, max: 80, step: 2, unit: '%' },
    { h: 'Specchio' },
    { k: 'mirrorH', t: 'check', label: 'Specchia in orizzontale (vetro del gobbo)' },
    { k: 'mirrorV', t: 'check', label: 'Capovolgi in verticale' },
    { t: 'reset' }
  ],
  scroll: [
    { h: 'Velocità' },
    { k: 'speed', t: 'range', label: 'Velocità (pixel al secondo)', min: 0, max: 300, step: 1 },
    { t: 'fit' },
    { k: 'speedStep', t: 'range', label: 'Passo dei tasti ↑ ↓', min: 1, max: 10, step: 1 },
    { k: 'speedBigStep', t: 'range', label: 'Passo con Maiusc', min: 2, max: 50, step: 1 },
    { k: 'jump', t: 'range', label: 'Salto dei tasti ← →', min: 5, max: 100, step: 5, unit: '% dello schermo' },
    { h: 'Avvio e fine' },
    { k: 'countdown', t: 'range', label: 'Conto alla rovescia all’inizio', min: 0, max: 10, step: 1, unit: ' s' },
    { k: 'loop', t: 'check', label: 'Alla fine ricomincia da capo' },
    { k: 'autoFullscreen', t: 'check', label: 'Apri subito a schermo intero' },
    { h: 'Schermo' },
    { k: 'showTimer', t: 'check', label: 'Mostra cronometro e tempo rimanente' },
    { k: 'showProgress', t: 'check', label: 'Mostra la barra di avanzamento' },
    { k: 'hideCursor', t: 'check', label: 'Nascondi il puntatore durante la lettura' },
    { k: 'clickToggle', t: 'check', label: 'Un clic sul testo avvia o ferma' },
    { k: 'wakeLock', t: 'check', label: 'Impedisci lo spegnimento dello schermo' }
  ]
};

function buildDrawer() {
  const body = $('#drawerBody');
  for (const [tab, defs] of Object.entries(SCHEMA)) {
    body.append(el('section', { class: 'tab', dataset: { tab } }, defs.map(field)));
  }
  body.append(el('section', { class: 'tab', dataset: { tab: 'keys' }, id: 'keysTab' }));
  body.append(buildRemoteTab());
  renderKeys();
  $('#drawerTabs').addEventListener('click', e => { const t = e.target.dataset.tab; if (t) showTab(t); });
  $('#drawerClose').onclick = closeDrawer;
  // dopo una scelta da un menu il fuoco torna al prompter, così i tasti continuano a comandarlo
  body.addEventListener('change', e => { if (prompter.active && e.target.tagName === 'SELECT') e.target.blur(); });
  showTab('look');
  syncControls();
}

function field(def) {
  if (def.h) return el('h3', { text: def.h });
  const s = S.get();
  const change = v => {
    const patch = { [def.k]: v };
    if (S.get().linkMargins && def.k === 'marginLeft') patch.marginRight = v;
    if (S.get().linkMargins && def.k === 'marginRight') patch.marginLeft = v;
    if (def.k === 'linkMargins' && v) patch.marginRight = S.get().marginLeft;
    S.set(patch);
  };
  if (def.t === 'range') {
    const input = el('input', { type: 'range', min: def.min, max: def.max, step: def.step });
    const out = el('output');
    const decimals = (String(def.step).split('.')[1] || '').length;
    const fmt = v => (+v).toFixed(decimals).replace('.', ',') + (def.unit || '');
    input.addEventListener('input', () => change(parseFloat(input.value)));
    controls.push(st => { input.value = st[def.k]; out.textContent = fmt(st[def.k]); });
    return el('label', { class: 'fld range' }, el('span', { text: def.label }), out, input);
  }
  if (def.t === 'check') {
    const input = el('input', { type: 'checkbox' });
    input.addEventListener('change', () => change(input.checked));
    controls.push(st => { input.checked = !!st[def.k]; });
    return el('label', { class: 'fld check' }, input, el('span', { text: def.label }));
  }
  if (def.t === 'color') {
    const input = el('input', { type: 'color' });
    input.addEventListener('input', () => change(input.value));
    controls.push(st => { input.value = st[def.k]; });
    return el('label', { class: 'fld color' }, el('span', { text: def.label }), input);
  }
  if (def.t === 'select') {
    const input = el('select', {}, def.options.map(([v, l]) => el('option', { value: v, text: l })));
    input.addEventListener('change', () => change(def.num ? Number(input.value) : input.value));
    controls.push(st => { input.value = st[def.k]; });
    return el('label', { class: 'fld' }, el('span', { text: def.label }), input);
  }
  if (def.t === 'font') {
    const input = el('select');
    const fill = () => {
      let extra = [];
      try { extra = JSON.parse(localStorage.getItem('tp.localFonts') || '[]'); } catch { /* elenco non valido */ }
      const all = [...new Set([...S.FONTS, ...extra, S.get().fontFamily])];
      const coll = new Intl.Collator('it');
      input.replaceChildren(...all.sort(coll.compare).map(f => el('option', { value: f, text: f, style: `font-family:"${f}"` })));
      input.value = S.get().fontFamily;
    };
    input.addEventListener('change', () => change(input.value));
    controls.push(fill);
    const more = 'queryLocalFonts' in window && el('button', {
      class: 'btn small', type: 'button', text: 'Elenca tutti i caratteri installati nel PC',
      onclick: async () => {
        try {
          const fonts = await window.queryLocalFonts();
          const fams = [...new Set(fonts.map(f => f.family))];
          localStorage.setItem('tp.localFonts', JSON.stringify(fams));
          fill();
          toast(`${fams.length} famiglie di caratteri disponibili nell’elenco.`);
        } catch { toast('Il browser non ha concesso l’accesso ai caratteri installati.', 'err'); }
      }
    });
    return el('div', { class: 'fld-group' }, el('label', { class: 'fld' }, el('span', { text: def.label }), input), more);
  }
  if (def.t === 'presets') {
    return el('div', { class: 'presets' }, PRESETS.map(([name, p]) =>
      el('button', { type: 'button', style: `color:${p.textColor};background:${p.bgColor}`, text: name, onclick: () => S.set(p) })));
  }
  if (def.t === 'reset') {
    return el('button', {
      class: 'btn small', type: 'button', text: 'Ripristina aspetto e scorrimento predefiniti',
      onclick: async () => {
        const ok = await dialog({ title: 'Ripristinare le impostazioni predefinite?', body: 'Carattere, colori, margini e scorrimento tornano ai valori iniziali. I tasti restano come sono.',
          buttons: [{ label: 'Annulla', value: false }, { label: 'Ripristina', value: true, kind: 'primary' }] });
        if (ok) S.reset(true);
      }
    });
  }
  if (def.t === 'fit') {
    const input = el('input', { type: 'number', min: 0.5, max: 600, step: 0.5, placeholder: 'minuti' });
    const go = () => {
      const min = parseFloat(input.value);
      if (!prompter.active) { toast('Apri prima il prompter: la durata dipende dall’impaginazione sullo schermo.', 'err'); return; }
      if (!(min > 0)) return;
      const v = clamp(Math.round(prompter.maxY / (min * 60)), 1, 400);
      prompter.setSpeed(v);
      toast(`Velocità ${v}: lo script dura circa ${fmtTime(prompter.maxY / v)}.`);
    };
    return el('div', { class: 'fld fit' }, el('span', { text: 'Fai durare lo script' }), input,
      el('button', { class: 'btn small', type: 'button', text: 'Calcola la velocità', onclick: go }));
  }
  return null;
}

function syncControls() { const s = S.get(); controls.forEach(fn => fn(s)); }

function renderKeys() {
  const tab = $('#keysTab');
  if (!tab) return;
  const keys = S.get().keys;
  tab.replaceChildren(
    el('p', { class: 'note', text: 'Premi + accanto a un’azione e poi il tasto da assegnarle. Funzionano anche i telecomandi per presentazioni, che di solito inviano Pag ↑ e Pag ↓.' }),
    el('div', { class: 'keys' }, S.ACTIONS.map(([id, label]) => el('div', { class: 'key-row' + (recording === id ? ' rec' : '') },
      el('span', { text: label }),
      el('span', { class: 'chips' },
        (keys[id] || []).map(k => el('button', {
          class: 'chip', title: 'Togli questo tasto', text: S.keyLabel(k) + ' ×',
          onclick: () => { const next = structuredClone(S.get().keys); next[id] = next[id].filter(x => x !== k); S.set({ keys: next }); renderKeys(); }
        })),
        recording === id ? el('em', { text: 'premi un tasto… (Esc annulla)' })
          : el('button', { class: 'chip add', title: 'Assegna un tasto', text: '+', onclick: e => { recording = id; e.target.blur(); renderKeys(); } }))))),
    el('button', { class: 'btn small', text: 'Ripristina i tasti predefiniti', onclick: () => { S.set({ keys: S.defaultKeys() }); renderKeys(); } }));
}

function showTab(name) {
  $$('#drawerTabs button').forEach(b => b.classList.toggle('on', b.dataset.tab === name));
  $$('#drawerBody .tab').forEach(t => { t.hidden = t.dataset.tab !== name; });
  $('#preview').hidden = prompter?.active || name === 'keys' || name === 'remote';
  if (name !== 'keys' && recording) { recording = null; renderKeys(); }
}

function toggleDrawer(tab) {
  const d = $('#drawer');
  const cur = $('#drawerTabs .on')?.dataset.tab;
  if (!d.hidden && (!tab || tab === cur)) return closeDrawer();
  d.hidden = false;
  document.body.classList.add('drawer-open');
  if (prompter) prompter.overlayOpen = true;
  showTab(tab || cur || 'look');
}

function closeDrawer() {
  $('#drawer').hidden = true;
  document.body.classList.remove('drawer-open');
  recording = null;
  if (prompter) prompter.overlayOpen = false;
  document.activeElement?.blur?.();
}

/* ================= Telecomando ================= */
let remoteUi = {};

function buildRemoteTab() {
  const enable = el('input', { type: 'checkbox' });
  enable.addEventListener('change', () => {
    S.set({ remoteEnabled: enable.checked });
    enable.checked ? remote.start() : remote.stop();
    renderRemoteStatus(remote.status, remote.detail, remote.count);
  });
  controls.push(st => { enable.checked = !!st.remoteEnabled; });
  remoteUi = {
    status: el('p', { class: 'remote-status' }),
    qr: el('div', { class: 'qr' }),
    link: el('input', { type: 'text', readonly: true }),
    box: el('div', { class: 'remote-box' })
  };
  remoteUi.box.append(remoteUi.qr,
    el('div', { class: 'linkrow' }, remoteUi.link,
      el('button', { class: 'btn small', text: 'Copia', onclick: async () => { await navigator.clipboard.writeText(remoteUi.link.value); toast('Indirizzo copiato.'); } })),
    el('button', {
      class: 'btn small', text: 'Genera un nuovo codice', title: 'I telefoni già collegati dovranno inquadrare il nuovo codice',
      onclick: () => { remote.stop(); remote.newId(); remote.start(); }
    }));
  return el('section', { class: 'tab', dataset: { tab: 'remote' } },
    el('h3', { text: 'Dal telefono o dal tablet' }),
    el('p', { class: 'note', text: 'Attiva il telecomando, inquadra il codice con la fotocamera del telefono e si apre la pagina dei comandi: avvio e pausa, velocità, salti, dimensione del carattere. Serve una connessione a Internet su entrambi i dispositivi; il collegamento è diretto e il testo dello script non lascia il PC.' }),
    el('label', { class: 'fld check' }, enable, el('span', { text: 'Attiva il telecomando' })),
    remoteUi.status, remoteUi.box,
    el('h3', { text: 'Da un’altra finestra di questo PC' }),
    el('p', { class: 'note', text: 'Con due schermi puoi tenere il testo su uno e i comandi sull’altro. Non richiede Internet.' }),
    el('button', { class: 'btn small', text: 'Apri il pannello dei comandi', onclick: () => window.open('remote.html#local', 'gobbo-remote', 'width=420,height=760') }));
}

function renderRemoteStatus(status, detail, count) {
  const on = S.get().remoteEnabled;
  $('#remoteDot').className = 'dot ' + (!on ? '' : status === 'ready' ? (count ? 'live' : 'ready') : status === 'error' ? 'err' : 'wait');
  if (!remoteUi.status) return;
  remoteUi.box.hidden = !on;
  const local = ['localhost', '127.0.0.1', ''].includes(location.hostname);
  const text = !on ? 'Il telecomando è spento.'
    : status === 'connecting' ? 'Collegamento al servizio in corso…'
      : status === 'error' ? detail
        : status === 'ready' ? (count ? `Pronto · ${count === 1 ? '1 dispositivo collegato' : count + ' dispositivi collegati'}` : 'Pronto: inquadra il codice con il telefono.')
          : '';
  remoteUi.status.textContent = text + (on && local ? ' Attenzione: l’app è aperta da questo PC in locale, quindi il telefono non può raggiungere la pagina dei comandi. Usa la versione pubblicata online.' : '');
  if (on && remoteUi.link.value !== remote.url) {
    remoteUi.link.value = remote.url;
    try {
      const qr = window.qrcode(0, 'M');
      qr.addData(remote.url);
      qr.make();
      remoteUi.qr.innerHTML = qr.createSvgTag({ cellSize: 5, margin: 3, scalable: true });
    } catch { remoteUi.qr.textContent = ''; }
  }
}

/* ================= Backup ================= */
function backupDialog() {
  dialog({
    title: 'Backup e ripristino',
    body: 'Gli script restano nel browser di questo PC. Il backup è un file unico con cartelle, script e impostazioni: serve per metterli al sicuro o per portarli su un altro computer.',
    buttons: [{ label: 'Chiudi', value: null }, { label: 'Ripristina da file…', value: 'in' }, { label: 'Scarica il backup', value: 'out', kind: 'primary' }]
  }).then(v => {
    if (v === 'out') {
      saveEditor.flush();
      const data = { app: 'gobbo', version: 1, exported: new Date().toISOString(), folders: state.folders, scripts: state.scripts.map(strip), settings: S.get() };
      download(`gobbo-backup-${new Date().toISOString().slice(0, 10)}.json`, JSON.stringify(data), 'application/json');
    } else if (v === 'in') $('#backupInput').click();
  });
}

async function restoreBackup(file) {
  let data;
  try { data = JSON.parse(await file.text()); } catch { data = null; }
  if (!data || data.app !== 'gobbo' || !Array.isArray(data.scripts)) { toast('Il file non è un backup di Gobbo.', 'err'); return; }
  const ok = await dialog({
    title: 'Ripristinare il backup?',
    body: `Contiene ${data.scripts.length} script e ${(data.folders || []).length} cartelle. Verranno aggiunti a quelli presenti; gli script con lo stesso identificativo saranno sostituiti.`,
    buttons: [{ label: 'Annulla', value: false }, { label: 'Ripristina', value: true, kind: 'primary' }]
  });
  if (!ok) return;
  const str = (v, d = '') => (typeof v === 'string' ? v : d);
  const folders = (data.folders || []).filter(f => f && typeof f.id === 'string').map(f => ({ id: f.id, name: str(f.name, 'Cartella').slice(0, 120), created: +f.created || Date.now() }));
  const ids = new Set([...state.folders.map(f => f.id), ...folders.map(f => f.id)]);
  const scripts = data.scripts.filter(s => s && typeof s.id === 'string').map(s => ({
    id: s.id, title: str(s.title, 'Senza titolo').slice(0, 300), html: sanitizeHtml(str(s.html)),
    folderId: ids.has(s.folderId) ? s.folderId : null, created: +s.created || Date.now(), updated: +s.updated || Date.now()
  }));
  await db.putMany('folders', folders);
  await db.putMany('scripts', scripts);
  [state.folders, state.scripts] = await Promise.all([db.getAll('folders'), db.getAll('scripts')]);
  state.scriptId = null;
  setFolder('all');
  toast(`Ripristinati ${scripts.length} script.`);
}

/* ================= Aggiornamenti ================= */
// L'app, anche installata, controlla da sola se online c'è una versione nuova:
// all'avvio, quando la finestra torna in primo piano e ogni sei ore.
let updateReady = false, touched = false, manualCheck = null, lastCheck = 0;
const swOk = () => 'serviceWorker' in navigator && (location.protocol === 'https:' || ['localhost', '127.0.0.1'].includes(location.hostname));

function initUpdates() {
  if (!swOk()) return;
  const sw = navigator.serviceWorker;
  const hadController = !!sw.controller;
  sw.register('sw.js', { updateViaCache: 'none' }).catch(() => {});
  for (const ev of ['pointerdown', 'keydown']) window.addEventListener(ev, () => { touched = true; }, { once: true, capture: true });
  sw.addEventListener('message', e => {
    if (e.data?.type === 'updated') { updateReady = true; offerUpdate(); }
    if (e.data?.type === 'checked' && manualCheck) { manualCheck(e.data); manualCheck = null; }
  });
  // un nuovo service worker ha preso il controllo: i file in cache sono già quelli nuovi
  sw.addEventListener('controllerchange', () => { if (hadController) { updateReady = true; offerUpdate(); } });
  sw.ready.then(() => setTimeout(checkUpdates, 1500));
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') checkUpdates(); });
  setInterval(checkUpdates, 6 * 3600 * 1000);
}

async function checkUpdates(force = false) {
  if (!swOk() || !navigator.onLine) return;
  if (!force && Date.now() - lastCheck < 20 * 60 * 1000) return;
  lastCheck = Date.now();
  const reg = await navigator.serviceWorker.ready;
  reg.update().catch(() => {});
  reg.active?.postMessage('check');
}

function offerUpdate() {
  if (!updateReady || prompter?.active || $('#dlg').open) return; // mai durante la lettura
  // appena aperta e non ancora toccata: si ricarica da sola (una sola volta, per sicurezza)
  if (!touched && !sessionStorage.getItem('tp.autoReloaded')) {
    sessionStorage.setItem('tp.autoReloaded', '1');
    location.reload();
    return;
  }
  if ($('#updateToast')) return;
  $('#toasts').append(el('div', { class: 'toast action', id: 'updateToast' },
    el('span', { text: 'È disponibile una versione aggiornata di Gobbo.' }),
    el('button', { class: 'btn small primary', text: 'Ricarica ora', onclick: () => { saveEditor.flush(); location.reload(); } }),
    el('button', { class: 'btn small', text: 'Più tardi', title: 'Verrà applicata alla prossima apertura', onclick: e => e.target.closest('.toast').remove() })));
}

function aboutDialog() {
  const status = el('span', { class: 'note', text: '' });
  const checkBtn = swOk() && el('button', {
    class: 'btn small', type: 'button', text: 'Cerca aggiornamenti',
    onclick: async () => {
      status.textContent = 'Controllo in corso…';
      const res = await new Promise(resolve => {
        manualCheck = resolve;
        checkUpdates(true);
        setTimeout(() => resolve({ error: 'tempo scaduto' }), 20000);
      });
      status.textContent = res.error ? 'Controllo non riuscito: verifica la connessione.'
        : res.changed ? 'Trovata una versione nuova: ricarica per usarla.' : 'Hai già l’ultima versione.';
    }
  });
  dialog({
    title: 'Informazioni su Gobbo',
    body: el('div', { class: 'about' },
      el('img', { src: 'icons/icon-rounded.svg', width: 84, height: 84, alt: '' }),
      el('div', {},
        el('p', { class: 'about-name' }, el('strong', { text: 'Gobbo' }), ` · teleprompter · versione ${APP_VERSION}`),
        el('p', { text: 'Ideato e realizzato da Paolo Benanti.' }),
        el('p', { text: '© 2026 Paolo Benanti. Tutti i diritti riservati.' }),
        el('p', {}, 'L’uso è libero e gratuito per scopi personali e amatoriali, senza fini di lucro. Ogni uso commerciale o professionale richiede una licenza: ',
          el('a', { href: 'mailto:' + CONTACT, text: CONTACT }), '.'),
        el('p', { class: 'note' }, 'Testo completo della licenza nel file ',
          el('a', { href: 'https://github.com/PBenanti/teleprompter/blob/main/LICENSE', target: '_blank', rel: 'noopener', text: 'LICENSE' }),
          '. Gobbo include le librerie mammoth.js, JSZip, PDF.js, PeerJS e qrcode-generator, dei rispettivi autori e con le rispettive licenze.'),
        el('p', { class: 'about-update' }, checkBtn, status))),
    buttons: [{ label: 'Chiudi', value: true, kind: 'primary' }], wide: true
  });
}

/* ================= Guida ================= */
function helpDialog() {
  const keys = S.get().keys;
  const rows = S.ACTIONS.map(([id, label]) => el('tr', {}, el('td', { text: label }),
    el('td', {}, (keys[id] || []).map(k => el('kbd', { text: S.keyLabel(k) })))));
  dialog({
    title: 'Guida rapida',
    wide: true,
    body: el('div', { class: 'help' },
      el('p', { text: 'Seleziona uno script e premi «Avvia prompter» (oppure Ctrl + Invio, o doppio clic sullo script). Durante la lettura valgono questi tasti, tutti modificabili in Impostazioni › Tasti:' }),
      el('table', {}, rows),
      el('p', { text: 'Con il mouse: la rotella sposta il testo, un clic avvia o ferma, il trascinamento lo fa scorrere a mano. I comandi in basso scompaiono durante la lettura e tornano muovendo il mouse.' }),
      el('p', { text: 'Formati importabili: Word (.docx), testo (.txt), Markdown (.md), RTF, OpenDocument (.odt), PDF con testo selezionabile, HTML. Il vecchio .doc va prima salvato come .docx.' }),
      el('p', { text: 'Per averlo come programma di Windows: in Edge o Chrome apri il menu del browser e scegli «Installa Gobbo» (in Edge: App › Installa questo sito come app). Una volta installata, l’app funziona anche senza connessione.' })),
    buttons: [{ label: 'Chiudi', value: true, kind: 'primary' }]
  });
}

/* ================= Finestre di dialogo e avvisi ================= */
function dialog({ title, body, buttons, input, wide }) {
  return new Promise(resolve => {
    const dlg = $('#dlg');
    let result = null;
    const field = input && el('input', { type: 'text', value: input.value || '', placeholder: input.placeholder || '' });
    const form = el('form', { method: 'dialog' },
      el('h2', { text: title }),
      body && (typeof body === 'string' ? el('p', { text: body }) : body),
      field,
      el('div', { class: 'dlg-actions' }, buttons.map(b => el('button', {
        class: 'btn ' + (b.kind || ''), type: b.kind === 'primary' ? 'submit' : 'button', text: b.label,
        onclick: () => { result = field && b.value === true ? field.value : b.value; dlg.close(); }
      }))));
    form.addEventListener('submit', e => {
      e.preventDefault();
      const primary = buttons.find(b => b.kind === 'primary');
      result = field ? field.value : primary?.value;
      dlg.close();
    });
    dlg.className = wide ? 'wide' : '';
    dlg.replaceChildren(form);
    dlg.onclose = () => { resolve(result); if (updateReady) setTimeout(offerUpdate, 250); };
    dlg.showModal();
    if (field) { field.focus(); field.select(); }
  });
}

const ask = (title, value = '', placeholder = '') => dialog({
  title, input: { value, placeholder },
  buttons: [{ label: 'Annulla', value: null }, { label: 'OK', value: true, kind: 'primary' }]
});

function toast(msg, kind = '', ms = 3800) {
  const node = el('div', { class: 'toast ' + kind, text: msg });
  $('#toasts').append(node);
  if (ms) setTimeout(() => node.remove(), ms);
  return node;
}
