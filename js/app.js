// Gobbo — applicazione: libreria, editor, impostazioni, tastiera, telecomando.
import { $, $$, el, uid, clamp, debounce, countWords, sanitizeHtml, textToHtml, htmlToText,
  download, safeFilename, escapeHtml, fmtTime, HILITE } from './util.js';
import * as db from './store.js';
import * as S from './settings.js';
import { importFile, isSupported, ACCEPT } from './importers.js';
import { Prompter } from './prompter.js';
import { RemoteHost } from './remote-host.js';
import { FolderSync, syncSupported } from './sync.js';
import { listMics, listCams, meterPos } from './recorder.js';
import { Mixer, mixConfig, FEATURES, FEATURE_DEFAULTS, has as mixHas } from './mixer.js';
import { Panel, topPanel } from './panels.js';
import { Pads } from './gamepad.js';
import { toDocx } from './docx-export.js';
import { PACE_LANGS, paceKey, countSyllables, detectLang, spokenText } from './pace.js';
import { tr, trKnown, lang, initLang, translateDom, LANGS, chosenLang, setLang, missing, help as helpContent, welcome, welcomeTitle } from './i18n.js';

export const APP_VERSION = '1.9.0';
const CONTACT = 'info@paolobenanti.com';
const state = { folders: [], scripts: [], folder: 'all', scriptId: null, search: '', sort: 'recent' };
const resume = new Map(); // id script → { ratio, at }
let prompter, remote, sync;

/* ================= Avvio ================= */
init().catch(err => { console.error(err); toast(tr('Errore di avvio: {e}', { e: err.message }), 'err'); });

async function init() {
  await initLang();
  translateDom(document.body);
  document.title = tr('Gobbo · Teleprompter');
  // alla prima apertura in un'altra lingua, anche lo scorrimento a voce parte in quella lingua
  if (lang !== 'it' && !localStorage.getItem('tp.settings.v1')) S.set({ voiceLang: { en: 'en-US', fr: 'fr-FR', es: 'es-ES', de: 'de-DE' }[lang] }, { silent: true });
  const langSel = $('#langSel');
  langSel.replaceChildren(el('option', { value: 'auto', text: 'Automatica' }), ...LANGS.map(([v, n]) => el('option', { value: v, raw: n })));
  langSel.value = chosenLang();
  langSel.onchange = () => { saveEditor.flush(); setLang(langSel.value); location.reload(); };
  S.applyVars(S.get());
  S.onChange((s, patch) => { S.applyVars(s); syncControls(); if (Object.keys(patch).some(k => k.startsWith('pace'))) renderStats(); });

  [state.folders, state.scripts] = await Promise.all([db.getAll('folders'), db.getAll('scripts')]);
  await seed();
  state.folder = localStorage.getItem('tp.folder') || 'all';
  if (!['all', 'none'].includes(state.folder) && !state.folders.some(f => f.id === state.folder)) state.folder = 'all';
  state.sort = localStorage.getItem('tp.sort') || 'recent';
  $('#sortSel').value = state.sort;

  prompter = new Prompter($('#prompter'), {
    onState: st => remote?.broadcast(st),
    onSettings: tab => toggleDrawer(tab),
    onNotice: (msg, kind) => toast(msg, kind, 6500),
    onScript: () => remote?.broadcastScript(),
    onFinished: calibratePace,
    mixer,
    onMic: () => mixerPanel.toggle(),
    onLayout: () => layoutDialog(),
    onRec: () => { if (mixerPanel.isOpen) drawMixer(); },
    onClose: (script, ratio) => {
      // i pannelli aperti adesso si riapriranno al prossimo avvio del prompter
      S.set({ panels: { settings: { ...panelStore('settings').get(), open: settingsPanel.isOpen }, mixer: { ...panelStore('mixer').get(), open: mixerPanel.isOpen } } });
      mixerPanel.close();
      if (updateReady) setTimeout(offerUpdate, 400);
      renderStats();
      if (script && ratio > 0.01 && ratio < 0.99) resume.set(script.id, { ratio, at: Date.now() });
      else if (script) resume.delete(script.id);
      closeDrawer();
      $('#editor').focus({ preventScroll: true });
    }
  });
  window.__gobbo = { prompter, state, S, lang, missing, mixer, get sync() { return sync; } }; // utile per la diagnosi dalla console

  remote = new RemoteHost({
    getState: () => prompter.getState(),
    getScript: () => prompter.getOutline(),
    onCommand: remoteCommand,
    onStatus: renderRemoteStatus
  });
  sync = new FolderSync({ state, ensureFolder, folderName, changed: onSyncChanged });
  if (S.get().remoteEnabled) remote.start();

  buildPanels();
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
  initSync();
  initPads();
  watchDevices();
  initUpdates();
  if ('launchQueue' in window) {
    window.launchQueue.setConsumer(async params => {
      const files = await Promise.all((params.files || []).map(h => h.getFile()));
      if (files.length) importEntries(files.map(file => ({ file, folderName: null })));
    });
  }
}

/* ================= Script di benvenuto ================= */
const SEED_VERSION = 5;

// Lo script di benvenuto è il manuale nella lingua dell'interfaccia (il testo sta in js/lang/).
async function seed(force = false) {
  const seen = +localStorage.getItem('tp.seeded') || 0;
  // quello originale, mai toccato, viene sostituito: a ogni aggiornamento e al cambio di lingua
  const old = state.scripts.find(s => (s.seed || s.title === 'Benvenuto in Gobbo') && s.created === s.updated);
  const stale = old && (old.seedLang || 'it') !== lang;
  if (!force && seen >= SEED_VERSION && !stale) return null;
  localStorage.setItem('tp.seeded', SEED_VERSION);
  const html = sanitizeHtml(welcome());
  const now = Date.now();
  if (old) {
    Object.assign(old, { title: welcomeTitle(), html, seed: SEED_VERSION, seedLang: lang, created: now, updated: now });
    delete old._text;
    await db.put('scripts', strip(old));
    return old;
  }
  // chi ha già modificato o eliminato il proprio non ne riceve un altro a ogni aggiornamento
  if (!force && seen > 0) return null;
  const s = { ...newScriptObj(welcomeTitle(), html, null), seed: SEED_VERSION, seedLang: lang };
  state.scripts.push(s);
  await db.put('scripts', s);
  return s;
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
  const coll = new Intl.Collator(lang, { numeric: true, sensitivity: 'base' });
  return list.sort(state.sort === 'title' ? (a, b) => coll.compare(a.title, b.title) : (a, b) => b.updated - a.updated);
}

function renderFolders() {
  const nav = $('#folderList');
  const count = id => state.scripts.filter(s => (id === 'all' ? true : id === 'none' ? !s.folderId : s.folderId === id)).length;
  const item = (id, name, fixed) => {
    const node = el('div', { class: 'folder' + (state.folder === id ? ' on' : ''), dataset: { id }, tabindex: 0, role: 'button' },
      el('span', { class: 'f-name', [fixed ? 'text' : 'raw']: name }),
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
  const coll = new Intl.Collator(lang, { numeric: true, sensitivity: 'base' });
  const folders = [...state.folders].sort((a, b) => coll.compare(a.name, b.name));
  nav.replaceChildren(item('all', 'Tutti gli script', true), item('none', 'Senza cartella', true),
    el('div', { class: 'f-sep', text: 'Cartelle' }), ...folders.map(f => item(f.id, f.name, false)));
  const sel = $('#folderSelect');
  sel.replaceChildren(el('option', { value: '', text: 'Senza cartella' }), ...folders.map(f => el('option', { value: f.id, raw: f.name })));
  sel.value = current()?.folderId || '';
  $('#folderTitle').textContent = state.folder === 'all' ? tr('Tutti gli script') : state.folder === 'none' ? tr('Senza cartella') : folderName(state.folder);
}

function renderList() {
  const list = visibleScripts();
  const ul = $('#scriptList');
  const fmt = new Intl.DateTimeFormat(lang, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  ul.replaceChildren(...list.map(s => {
    const text = (s._text ??= htmlToText(s.html));
    const li = el('li', { class: 'row' + (s.id === state.scriptId ? ' on' : ''), dataset: { id: s.id }, draggable: 'true', tabindex: 0 },
      el('strong', s.title ? { raw: s.title } : { text: 'Senza titolo' }),
      el('span', { class: 'excerpt', raw: text.slice(0, 140) }),
      el('span', { class: 'meta', raw: `${fmt.format(s.updated)} · ` + tr('{n} parole', { n: countWords(text) }) +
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
    $('#targetInput').value = s.target ? fmtTime(s.target) : '';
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
  s.updated = Date.now();
  await db.put('scripts', strip(s));
  syncSoon();
  renderFolders();
  renderList();
  toast(tr('Spostato in «{f}»', { f: folderId ? folderName(folderId) : tr('Senza cartella') }));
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
        title: tr('Eliminare la cartella «{n}»?', { n: f.name }),
        body: n ? tr('Contiene {n} script. Puoi conservarli spostandoli in «Senza cartella» oppure eliminarli insieme alla cartella.', { n }) : 'La cartella è vuota.',
        buttons: [{ label: 'Annulla', value: null }, n && { label: 'Elimina anche gli script', value: 'all', kind: 'danger' },
          { label: n ? 'Elimina e conserva gli script' : 'Elimina', value: 'keep', kind: 'primary' }].filter(Boolean)
      });
      if (!choice) return;
      for (const s of state.scripts.filter(x => x.folderId === id)) {
        if (choice === 'all') { await sync.noteDeleted(s); await db.del('scripts', s.id); }
        else { s.folderId = null; s.updated = Date.now(); await db.put('scripts', strip(s)); }
      }
      syncSoon();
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
    const s = newScriptObj(tr('Nuovo script'), '', realFolder());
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
  $('#mixerBtn').onclick = () => mixerPanel.toggle();
  $('#layoutBtn').onclick = () => layoutDialog();
  $('#layoutInput').addEventListener('change', e => { if (e.target.files[0]) importLayout(e.target.files[0]); e.target.value = ''; });
  $('#backupBtn').onclick = backupDialog;
  $('#helpBtn').onclick = () => helpDialog();
  $('#syncBtn').onclick = syncDialog;
  $('#aboutBtn').onclick = aboutDialog;
  $('#backupInput').addEventListener('change', e => { if (e.target.files[0]) restoreBackup(e.target.files[0]); e.target.value = ''; });
}

/* ================= Importazione ================= */
async function importEntries(entries, fromDir = false) {
  entries = entries.filter(x => !/^(~\$|\.)/.test(x.file.name));
  const usable = entries.filter(x => isSupported(x.file.name) || (!fromDir && x.file.type.startsWith('text/')) || /\.doc$/i.test(x.file.name));
  const skipped = entries.length - usable.length;
  if (!usable.length) { toast(entries.length ? 'Nessun file in un formato supportato.' : 'Nessun file da importare.', 'err'); return; }
  const note = toast(tr('Importazione di {n} file…', { n: usable.length }), 'busy', 0);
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
  syncSoon();
  note.remove();
  if (targetFolder) { state.folder = targetFolder.id; localStorage.setItem('tp.folder', targetFolder.id); }
  else if (created.length && !visibleScriptsWould(created[0])) state.folder = 'all';
  renderFolders(); renderList();
  if (created.length) selectScript(created[0].id);
  if (errors.length) {
    dialog({
      title: tr('File importati: {a}; non riusciti: {b}', { a: created.length, b: errors.length }),
      body: el('ul', { class: 'errlist' }, errors.map(t => el('li', { raw: t }))),
      buttons: [{ label: 'Chiudi', value: true, kind: 'primary' }]
    });
  } else {
    toast(tr('File importati: {n}', { n: created.length }) + (skipped ? ' ' + tr('(ignorati perché in altri formati: {n})', { n: skipped }) : ''));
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
  const title = $('#titleInput').value.trim() || tr('Senza titolo');
  if (html === s.html && title === s.title) return;
  s.html = html; s.title = title; s.updated = Date.now(); delete s._text;
  await db.put('scripts', strip(s));
  $('#saveState').textContent = tr('Salvato');
  renderList();
  renderStats();
  syncSoon();
}, 500);

// Lingua in cui è scritto uno script: quella scelta a mano, altrimenti quella riconosciuta, altrimenti quella dell'interfaccia.
const LANG_NAMES = { it: 'Italiano', en: 'Inglese', fr: 'Francese', es: 'Spagnolo', de: 'Tedesco' };
function scriptLang(s, text) {
  if (s?.lang && PACE_LANGS.includes(s.lang)) return s.lang;
  return detectLang(text ?? htmlToText(s?.html || '')) || (PACE_LANGS.includes(lang) ? lang : 'it');
}
const spokenWords = text => countWords(spokenText(text));

function parseTarget(v) {
  v = v.trim().replace(',', '.');
  if (!v) return null;
  const m = v.match(/^(\d+):(\d{1,2})(?::(\d{1,2}))?$/);
  const secs = m ? (m[3] !== undefined ? +m[1] * 3600 + +m[2] * 60 + +m[3] : +m[1] * 60 + +m[2]) : parseFloat(v) * 60;
  return secs > 0 && isFinite(secs) ? Math.round(secs) : null;
}

function renderStats() {
  const ed = $('#editor'), st = S.get(), cur = current();
  // textContent, non innerText: quest'ultimo è vuoto quando l'editor è nascosto dal prompter
  const blockText = b => (b.tagName === 'UL' || b.tagName === 'OL' ? [...b.children].map(li => li.textContent).join('\n') : b.textContent);
  // si leggono anche i nodi di testo sciolti: un testo appena digitato non è ancora dentro un paragrafo
  const all = [...ed.childNodes].map(n => (n.nodeType === 1 ? blockText(n) : n.nodeValue || '')).join('\n');
  const tl = scriptLang(cur, all);
  const pace = st[paceKey(tl)];
  const secs = text => countSyllables(text, tl) / pace * 60;
  // durata di ogni sezione accanto al suo titolo (è un attributo: non entra nel testo salvato)
  let head = null, buf = '';
  const flush = () => { if (head) { const t = secs(buf); if (t >= 0.5) head.dataset.time = fmtTime(t); else delete head.dataset.time; } };
  for (const b of ed.children) {
    if (/^H[1-3]$/.test(b.tagName)) { flush(); head = b; buf = ''; } else buf += blockText(b) + '\n';
  }
  flush();
  const words = spokenWords(all);
  const est = secs(all), goal = cur?.target || 0;
  const stats = $('#stats');
  stats.replaceChildren(tr('{n} parole · circa {t} · {lang}, {wpm} parole al minuto',
    { n: words, t: fmtTime(est), lang: tr(LANG_NAMES[tl]), wpm: est > 0 ? Math.round(words / est * 60) : 0 }));
  if (goal) {
    const diff = est - goal;
    stats.append(' · ', diff > goal * 0.03
      ? el('span', { class: 'over', raw: tr('sfori di {t}: servirebbero {wpm} parole al minuto', { t: fmtTime(diff), wpm: Math.ceil(words / goal * 60) }) })
      : el('span', { class: 'okay', raw: tr('entro l’obiettivo, margine di {t}', { t: fmtTime(Math.max(0, -diff)) }) }));
  }
  const sel = $('#textLang');
  sel.options[0].textContent = tr('Automatica') + (cur?.lang ? '' : ` (${tr(LANG_NAMES[tl])})`);
  sel.value = cur?.lang || '';
}

// Una lettura completa, dall'inizio alla fine e senza salti, serve a tarare l'andatura di quella lingua.
function calibratePace(script, elapsed) {
  const st = S.get();
  if (!st.autoPace || !script) return;
  const text = htmlToText(script.html), tl = scriptLang(script, text), key = paceKey(tl);
  const measured = countSyllables(text, tl) / (elapsed / 60);
  if (!(measured > st[key] * 0.5 && measured < st[key] * 2)) return; // misura inverosimile: non la si usa
  const n = st.paceN?.[tl] || 0;
  const weight = n === 0 ? 0.6 : Math.max(0.25, 1 / (n + 1)); // la prima lettura pesa molto, le successive affinano
  const next = Math.round(st[key] + (measured - st[key]) * weight);
  S.set({ [key]: next, paceN: { ...(st.paceN || {}), [tl]: n + 1 } });
  toast(tr('Andatura ({lang}) aggiornata a {n} sillabe al minuto, dalla lettura appena conclusa in {t}.', { lang: tr(LANG_NAMES[tl]), n: next, t: fmtTime(elapsed) }), '', 7000);
}

function bindEditor() {
  const ed = $('#editor');
  ed.dataset.placeholder = tr('Scrivi o incolla qui il testo da leggere…');
  try { document.execCommand('defaultParagraphSeparator', false, 'p'); } catch { /* non supportato */ }
  const dirty = () => { $('#saveState').textContent = tr('Modifiche in corso…'); saveEditor(); };
  ed.addEventListener('input', dirty);
  ed.addEventListener('input', debounce(renderStats, 350));
  $('#targetInput').addEventListener('change', async e => {
    const s = current();
    if (!s) return;
    s.target = parseTarget(e.target.value);
    if (!s.target) delete s.target;
    e.target.value = s.target ? fmtTime(s.target) : '';
    s.updated = Date.now();
    await db.put('scripts', strip(s));
    renderStats();
    syncSoon();
  });
  $('#targetInput').addEventListener('keydown', e => { if (e.key === 'Enter') e.target.blur(); });
  const tlSel = $('#textLang');
  tlSel.replaceChildren(el('option', { value: '', text: 'Automatica' }), ...PACE_LANGS.map(l => el('option', { value: l, text: LANG_NAMES[l] })));
  tlSel.addEventListener('change', async () => {
    const s = current();
    if (!s) return;
    if (tlSel.value) s.lang = tlSel.value; else delete s.lang;
    await db.put('scripts', strip(s));
    renderStats();
  });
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
    const copy = newScriptObj(tr('{t} (copia)', { t: s.title }), s.html, s.folderId);
    state.scripts.push(copy);
    await db.put('scripts', copy);
    renderFolders(); renderList(); selectScript(copy.id);
  };
  $('#exportBtn').onclick = async () => {
    saveEditor.flush();
    const s = current();
    const kind = await dialog({
      title: 'Esporta lo script', body: 'Word conserva titoli, grassetti, corsivi ed evidenziazioni; il file di testo contiene solo le parole.',
      buttons: [{ label: 'Annulla', value: null }, { label: 'Testo (.txt)', value: 'txt' }, { label: 'Word (.docx)', value: 'docx', kind: 'primary' }]
    });
    if (kind === 'txt') download(safeFilename(s.title) + '.txt', '\ufeff' + htmlToText(s.html).replace(/\n/g, '\r\n'));
    else if (kind === 'docx') {
      try { download(safeFilename(s.title) + '.docx', await toDocx(s)); } catch (err) { toast(tr('Esportazione non riuscita: {e}', { e: err.message }), 'err'); }
    }
  };
  $('#deleteBtn').onclick = async () => {
    const s = current();
    const ok = await dialog({
      title: tr('Eliminare «{t}»?', { t: s.title }), body: 'Lo script viene cancellato da questo browser e non si può recuperare.',
      buttons: [{ label: 'Annulla', value: false }, { label: 'Elimina', value: true, kind: 'danger' }]
    });
    if (!ok) return;
    state.scripts = state.scripts.filter(x => x.id !== s.id);
    state.scriptId = null;
    await sync.noteDeleted(s);
    await db.del('scripts', s.id);
    syncSoon();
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
  showLayoutPanels();
  if (ratio != null) toast('Ripreso dal punto in cui eri. Premi Home per tornare all’inizio.');
  return true;
}

const REMOTE_OK = new Set(['toggle', 'play', 'pause', 'faster', 'slower', 'fasterBig', 'slowerBig', 'setSpeed',
  'back', 'forward', 'scrollBy', 'seekRatio', 'prevSection', 'nextSection', 'top', 'end', 'fontUp', 'fontDown',
  'mirror', 'marginUp', 'marginDown', 'resetTimer', 'voice', 'record']);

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
      if (id) assignKey(id);
      return;
    }
    if ($('#dlg').open) return;
    const t = e.target;
    const typing = t.isContentEditable || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' ||
      (t.tagName === 'INPUT' && !['range', 'checkbox', 'color', 'radio', 'button'].includes(t.type));
    if (!prompter.active) {
      if (e.key === 'Escape' && topPanel()) { topPanel().close(); return; }
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); openPrompter(); }
      return;
    }
    if (typing) { if (e.key === 'Escape') t.blur(); return; }
    const action = S.actionFor(e);
    if (!action) return;
    e.preventDefault();
    if (action === 'exit' && topPanel()) { topPanel().close(); return; }
    prompter.action(action, { repeat: e.repeat });
  }, true);
  // la barra spaziatrice non deve «premere» il pulsante che ha il fuoco
  document.addEventListener('keyup', e => {
    if (prompter.active && e.code === 'Space' && e.target.tagName === 'BUTTON') e.preventDefault();
  }, true);
}

const actionLabel = id => tr(S.ACTIONS.find(a => a[0] === id)?.[1] || id);

// assegna un tasto o un pulsante del controller all'azione in attesa
function assignKey(id) {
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
  if (stolen) toast(tr('«{k}» era assegnato a «{a}»: ora vale per «{b}».', { k: S.keyLabel(id), a: actionLabel(stolen), b: actionLabel(was) }));
}

/* ================= Mixer ================= */
const RES_OPTIONS = [['720', '720p (HD)'], ['1080', '1080p (Full HD)'], ['max', 'Il massimo che la telecamera offre']];
const FPS_OPTIONS = [24, 25, 30, 60];
// impostazioni che cambiano la struttura del pannello o i dispositivi aperti
const MIX_STRUCT = ['recDevice', 'mic2On', 'mic2Device', 'recRaw', 'recStereo', 'micSplit', 'recMode', 'workMode', 'camDevice', 'camRes', 'camFps', 'mixFeatures', 'camMirror', 'camWav'];
const mixer = new Mixer();
let settingsPanel, mixerPanel, mixUi = null, mixRaf = 0, mixSeq = 0, mixErr = '';

const panelStore = id => ({
  get: () => ({ ...S.DEFAULTS.panels[id], ...(S.get().panels?.[id] || {}) }),
  set: (g, silent) => S.set({ panels: { ...S.get().panels, [id]: g } }, { silent })
});

function buildPanels() {
  settingsPanel = new Panel($('#drawer'), {
    id: 'settings', handle: $('#drawerBar'), min: [340, 260], ...panelStore('settings'),
    onClose: () => { recording = null; document.activeElement?.blur?.(); }
  });
  mixerPanel = new Panel($('#mixerPanel'), {
    id: 'mixer', handle: $('#mixerPanel > header'), min: [300, 200], ...panelStore('mixer'),
    onOpen: () => { connectMixer(); drawMixer(); cancelAnimationFrame(mixRaf); mixRaf = requestAnimationFrame(mixTick); },
    onClose: () => { cancelAnimationFrame(mixRaf); mixer.release('panel'); mixUi = null; document.activeElement?.blur?.(); }
  });
  $('#mixerClose').onclick = () => mixerPanel.close();
  $('#mixerCfg').onclick = mixerConfigDialog;
  $('#mixerLayout').onclick = () => layoutDialog();
  mixer.onChange = () => { if (mixerPanel.isOpen) drawMixer(); };
  S.onChange((s, patch) => {
    if (!mixerPanel.isOpen) return;
    if (MIX_STRUCT.some(k => k in patch)) { connectMixer(); drawMixer(); } else syncMixer();
  });
  navigator.mediaDevices?.addEventListener?.('devicechange', () => { if (mixerPanel.isOpen) drawMixer(); });
  // dopo una scelta da un menu il fuoco torna al prompter, così i tasti continuano a comandarlo
  $('#mixerBody').addEventListener('change', e => { if (prompter.active && e.target.tagName === 'SELECT') e.target.blur(); });
}

function openMixer() { mixerPanel.open(); }

function connectMixer() {
  mixErr = '';
  mixer.use('panel', mixConfig(S.get())).then(() => mixer.apply(S.get()), err => {
    mixErr = err.name === 'NotAllowedError' ? tr('Microfono o webcam non autorizzati: consenti l’accesso dal lucchetto nella barra dell’indirizzo.')
      : tr('Dispositivi non disponibili: {e}', { e: err.message || err.name });
    if (mixerPanel.isOpen) drawMixer();
  });
}

const fmtDb = v => (v > 0 ? '+' : v < 0 ? '−' : '') + Math.abs(v) + ' dB';

async function drawMixer() {
  const seq = ++mixSeq;
  const [mics, cams] = await Promise.all([listMics(), listCams()]);
  if (seq !== mixSeq || !mixerPanel.isOpen) return;
  const s = S.get(), f = k => mixHas(s, k), recOn = prompter.recorder.active, body = $('#mixerBody');
  const ui = { strips: [], sync: [] };
  const lock = recOn ? { disabled: true, title: tr('Non si cambia durante la registrazione') } : {};
  const check = (on, label, change, attrs = {}) => {
    const input = el('input', { type: 'checkbox', ...(on ? { checked: true } : {}), ...attrs });
    input.addEventListener('change', () => change(input.checked));
    return el('label', { class: 'fld check' }, input, el('span', { text: label }));
  };
  const select = (value, options, change, attrs = {}) => {
    const sel = el('select', attrs, options.map(([v, l, raw]) => el('option', { value: v, ...(raw ? { raw: l } : { text: l }) })));
    sel.value = value;
    if (sel.value !== String(value)) sel.value = options[0][0];
    sel.addEventListener('change', () => change(sel.value));
    return sel;
  };
  const strip = i => {
    const n = i + 1, inp = mixer.inputs[i], st = { i };
    const devKey = i ? 'mic2Device' : 'recDevice', labKey = devKey + 'Label';
    const opts = [['', i ? 'Il primo altro microfono collegato' : 'Microfono predefinito del sistema'], ...mics.map((m, k) => [m.deviceId, m.label || tr('Microfono {n}', { n: k + 1 }), true])];
    if (s[devKey] && !mics.some(m => m.deviceId === s[devKey])) opts.push([s[devKey], (s[labKey] || tr('Microfono scelto')) + ' · ' + tr('non collegato'), true]);
    const node = el('section', { class: 'strip' },
      el('h3', {}, el('span', { text: i ? 'Microfono 2' : 'Microfono 1' }), inp && el('small', { raw: inp.label + (mixer.split ? ' · ' + tr(i ? 'canale destro' : 'canale sinistro') : '') })),
      f('devices') && select(s[devKey], opts, v => S.set({ [devKey]: v, [labKey]: mics.find(m => m.deviceId === v)?.label || '' }), { class: 'wide', ...lock }),
      f('meter') && el('div', { class: 'meter' }, st.bar = el('i'), st.hold = el('b')),
      (f('gain') || f('mute')) && el('div', { class: 'strip-row' },
        f('gain') && (st.gain = el('input', { type: 'range', min: -24, max: 24, step: 1, 'aria-label': tr('Guadagno'), title: tr('Guadagno: doppio clic per tornare a 0 dB') })),
        f('gain') && (st.gainVal = el('b', { class: 'gain-val' })),
        f('mute') && (st.mute = el('button', { class: 'btn small mute', type: 'button', text: 'Muto' }))));
    if (st.gain) {
      st.gain.addEventListener('input', () => S.set({ ['gain' + n]: Number(st.gain.value) }));
      st.gain.addEventListener('dblclick', () => S.set({ ['gain' + n]: 0 }));
    }
    if (st.mute) st.mute.onclick = () => { S.set({ ['mute' + n]: !S.get()['mute' + n] }); st.mute.blur(); };
    Object.assign(st, { peak: -100, heldAt: 0 });
    ui.strips.push(st);
    return node;
  };
  const parts = [];
  if (mixErr) parts.push(el('p', { class: 'mic-verdict hot', raw: mixErr }));
  if (s.workMode === 'read') {
    parts.push(el('p', { class: 'note', text: 'La disposizione attuale è «solo lettura»: i comandi di registrazione sono nascosti nel prompter.' }),
      el('button', { class: 'btn small', type: 'button', text: 'Attiva la registrazione audio', onclick: () => S.set({ workMode: 'audio', recMode: 'audio' }) }));
  }
  parts.push(strip(0));
  const two = f('second') && s.mic2On;
  if (two && (mixer.inputs.length > 1 || !mixer.open)) parts.push(strip(1));
  if (f('meter')) parts.push(el('div', { class: 'meter-scale' }, ['−60', '−48', '−36', '−24', '−12', '0 dB'].map(t => el('span', { raw: t }))), ui.verdict = el('p', { class: 'mic-verdict' }));
  if (f('second')) {
    parts.push(check(s.mic2On, 'Usa un secondo microfono', v => S.set({ mic2On: v }), lock));
    if (two && mixer.open && mixer.noSecond) parts.push(el('p', { class: 'mic-verdict low', text: 'Non trovo un secondo microfono collegato.' }));
    if (two) parts.push(el('label', { class: 'fld' }, el('span', { text: 'Tracce' }),
      select(s.micSplit ? 'split' : 'mix', [['split', 'Separate: 1 a sinistra, 2 a destra'], ['mix', 'Mescolate in una sola']], v => S.set({ micSplit: v === 'split' }), lock)));
  }
  if (f('monitor')) {
    const vol = el('input', { type: 'range', min: 0, max: 1, step: 0.05, 'aria-label': tr('Volume dell’ascolto') });
    vol.addEventListener('input', () => S.set({ monitorVol: Number(vol.value) }));
    ui.sync.push(st => { vol.value = st.monitorVol; vol.disabled = !st.monitor; });
    parts.push(el('section', { class: 'strip' }, check(s.monitor, 'Ascolto in cuffia', v => S.set({ monitor: v })), vol,
      el('p', { class: 'note', text: 'Usa le cuffie: con le casse il microfono riprende il proprio suono e fischia.' })));
  }
  if (f('camera') && s.workMode !== 'read') {
    const video = s.recMode === 'video';
    const cam = [check(video, 'Registra anche il video', v => S.set({ recMode: v ? 'video' : 'audio', workMode: v ? 'video' : 'audio' }), lock)];
    if (video) {
      const opts = [['', 'Telecamera predefinita'], ...cams.map((c, k) => [c.deviceId, c.label || tr('Telecamera {n}', { n: k + 1 }), true])];
      if (s.camDevice && !cams.some(c => c.deviceId === s.camDevice)) opts.push([s.camDevice, (s.camDeviceLabel || tr('Telecamera scelta')) + ' · ' + tr('non collegata'), true]);
      const preview = el('video', { class: 'cam-preview' + (s.camMirror ? ' mirror' : ''), muted: true, playsinline: true });
      preview.muted = true;
      if (mixer.camStream) { preview.srcObject = mixer.camStream; preview.play().catch(() => {}); }
      const v = mixer.videoInfo;
      cam.push(select(s.camDevice, opts, id => S.set({ camDevice: id, camDeviceLabel: cams.find(c => c.deviceId === id)?.label || '' }), { class: 'wide', ...lock }),
        preview,
        el('div', { class: 'cam-opts' },
          el('label', {}, tr('Risoluzione'), select(s.camRes, RES_OPTIONS, r => S.set({ camRes: r }), lock)),
          el('label', {}, tr('Fotogrammi al secondo'), select(s.camFps, FPS_OPTIONS.map(x => [x, String(x), true]), r => S.set({ camFps: Number(r) }), lock))),
        v && el('p', { class: 'note', raw: (mixer.camFell ? tr('La telecamera scelta non è collegata: sto usando quella predefinita.') + ' ' : '') +
          tr('La telecamera fornisce {w} × {h} a {f} fotogrammi al secondo.', { w: v.width || '?', h: v.height || '?', f: Math.round(v.frameRate || 0) }) }),
        check(s.camWav, 'Salva anche l’audio in un file WAV separato', x => S.set({ camWav: x }), lock));
    }
    parts.push(el('section', { class: 'strip' }, el('h3', {}, el('span', { text: 'Telecamera' })), cam));
  }
  ui.info = el('small', { class: 'mix-info' });
  ui.rec = prompter.active && s.workMode !== 'read' ? el('button', { class: 'btn small rec-btn', type: 'button', onclick: e => { e.target.blur(); prompter.toggleRecording(); } }) : null;
  parts.push(el('div', { class: 'mix-foot' }, ui.info, ui.rec));
  const scroll = body.scrollTop;
  body.replaceChildren(...parts.filter(Boolean));
  body.scrollTop = scroll;
  mixUi = ui;
  syncMixer();
}

// valori che cambiano senza ridisegnare il pannello
function syncMixer() {
  if (!mixUi) return;
  const s = S.get();
  for (const st of mixUi.strips) {
    const n = st.i + 1;
    if (st.gain) { st.gain.value = s['gain' + n] || 0; st.gainVal.textContent = fmtDb(s['gain' + n] || 0); }
    if (st.mute) st.mute.classList.toggle('on', !!s['mute' + n]);
  }
  mixUi.sync.forEach(fn => fn(s));
}

function mixTick() {
  if (!mixerPanel.isOpen) return;
  mixRaf = requestAnimationFrame(mixTick);
  const ui = mixUi;
  if (!ui) return;
  const now = performance.now();
  let loud = -100, live = false;
  for (const st of ui.strips) {
    if (!st.bar || !mixer.inputs[st.i]) continue;
    const m = mixer.level(st.i);
    if (m.peak > st.peak || now - st.heldAt > 1200) { st.peak = m.peak; st.heldAt = now; }
    st.bar.style.clipPath = `inset(0 ${(100 - meterPos(m.rms + 6) * 100).toFixed(1)}% 0 0)`;
    st.hold.style.left = (meterPos(st.peak) * 100).toFixed(1) + '%';
    st.bar.parentElement.classList.toggle('muted', !!m.muted);
    if (!m.muted) { loud = Math.max(loud, st.peak); live = true; }
  }
  if (ui.verdict) {
    if (now - (ui.loudAt || 0) > 2500 || loud > (ui.loud ?? -100)) { ui.loud = loud; ui.loudAt = now; }
    const kind = !mixer.open ? '' : !live ? 'low' : ui.loud > -2 ? 'hot' : ui.loud < -28 ? 'low' : 'good';
    const text = !mixer.open ? '' : !live ? tr('Microfoni in muto: non si registra alcun suono.') : tr(kind === 'hot' ? 'Troppo forte: il segnale distorce. Allontanati o abbassa il guadagno del microfono.'
      : kind === 'low' ? 'Livello basso: parla, oppure avvicinati o alza il guadagno del microfono.' : 'Livello buono.');
    if (ui.verdict.textContent !== text) { ui.verdict.className = 'mic-verdict ' + kind; ui.verdict.textContent = text; }
  }
  const info = mixer.open ? `${mixer.ctx.sampleRate} Hz · ${tr(mixer.split ? 'due canali separati' : mixer.channels > 1 ? 'stereo' : 'mono')}` : '';
  if (ui.info.textContent !== info) ui.info.textContent = info;
  if (ui.rec) {
    const on = prompter.recorder.active;
    const label = on ? '■ ' + tr('Ferma') + ' · ' + fmtTime(prompter.recorder.elapsed) : '● ' + tr('Registra');
    if (ui.rec.textContent !== label) { ui.rec.textContent = label; ui.rec.classList.toggle('on', on); }
  }
}

// Configuratore del mixer: quali funzioni servono. Quelle escluse spariscono dal pannello e non agiscono.
async function mixerConfigDialog() {
  const cur = { ...FEATURE_DEFAULTS, ...(S.get().mixFeatures || {}) };
  const rows = FEATURES.map(([id, name, desc]) => {
    const input = el('input', { type: 'checkbox', ...(cur[id] ? { checked: true } : {}) });
    input.addEventListener('change', () => { cur[id] = input.checked; });
    return el('label', { class: 'feat' }, input, el('span', {}, el('b', { text: name }), el('small', { text: desc })));
  });
  const ok = await dialog({
    title: 'Configura il mixer', wide: true,
    body: el('div', {}, el('p', { text: 'Scegli le funzioni che ti servono: il pannello mostra solo quelle. Una funzione esclusa non agisce (guadagno a 0 dB, nessun muto, niente ascolto, un solo microfono).' }), el('div', { class: 'feats' }, rows)),
    buttons: [{ label: 'Annulla', value: null }, { label: 'Applica', value: true, kind: 'primary' }]
  });
  if (ok) S.set({ mixFeatures: cur });
}

// Un microfono o una telecamera collegati o scollegati mentre l'app è aperta vengono segnalati.
function watchDevices() {
  if (!navigator.mediaDevices?.addEventListener) return;
  const kinds = [
    { list: listMics, key: 'recDevice', label: 'recDeviceLabel', fresh: 'Nuovo microfono: {n}', use: 'Usalo', used: 'Microfono per la registrazione: {n}',
      gone: 'Il microfono scelto è stato scollegato: finché non torna si userà quello predefinito.' },
    { list: listCams, key: 'camDevice', label: 'camDeviceLabel', fresh: 'Nuova telecamera: {n}', use: 'Usala', used: 'Telecamera per la registrazione: {n}',
      gone: 'La telecamera scelta è stata scollegata: finché non torna si userà quella predefinita.' }
  ];
  kinds.forEach(k => { k.list().then(d => { k.known = new Set(d.map(x => x.deviceId)); }); });
  navigator.mediaDevices.addEventListener('devicechange', async () => {
    for (const k of kinds) {
      const devs = await k.list(), now = new Set(devs.map(x => x.deviceId));
      if (k.known) {
        const added = devs.filter(d => !k.known.has(d.deviceId) && d.label);
        const chosen = S.get()[k.key];
        if (chosen && k.known.has(chosen) && !now.has(chosen)) toast(tr(k.gone), 'err', 7000);
        else if (added.length && !$('#dlg').open && !prompter.recorder.active) {
          const d = added[0], id = 'devToast-' + k.key;
          const adopt = () => S.set({ [k.key]: d.deviceId, [k.label]: d.label });
          $('#' + id)?.remove();
          $('#toasts').append(el('div', { class: 'toast action', id },
            el('span', { raw: tr(k.fresh, { n: d.label }) }),
            el('button', { class: 'btn small primary', text: k.use, onclick: e => { adopt(); e.target.closest('.toast').remove(); toast(tr(k.used, { n: d.label })); } }),
            el('button', { class: 'btn small', text: 'Prova…', onclick: e => { e.target.closest('.toast').remove(); adopt(); openMixer(); } }),
            el('button', { class: 'btn small', text: 'No', onclick: e => e.target.closest('.toast').remove() })));
          setTimeout(() => $('#' + id)?.remove(), 15000);
        }
      }
      k.known = now;
    }
  });
}

/* ================= Disposizioni ================= */
// Una disposizione dice che cosa si fa (leggere, registrare audio, registrare audio e video), su quanti schermi,
// quali pannelli si aprono con il prompter e dove stanno. Si salva con un nome e si condivide come file.
const LAYOUT_KEYS = ['workMode', 'recMode', 'screens', 'autoOutput', 'autoFullscreen', 'reserveRight', 'panels', 'camShow', 'camBox', 'camMirror',
  'mixFeatures', 'mic2On', 'micSplit', 'monitor', 'recFormat', 'camWav', 'camRes', 'camFps'];
const LAYOUT_DEVICES = [['recDevice', 'recDeviceLabel', listMics], ['mic2Device', 'mic2DeviceLabel', listMics], ['camDevice', 'camDeviceLabel', listCams]];
const WORK_MODES = [['read', 'Solo lettura'], ['audio', 'Registro l’audio'], ['video', 'Registro audio e video']];

function suggestLayout(mode, screens) {
  const two = screens === 2, rec = mode !== 'read', s = S.get();
  const w = two ? 0.38 : 0.27, x = 1 - w - 0.01;
  return {
    workMode: mode, recMode: mode === 'video' ? 'video' : 'audio', screens, autoOutput: two, autoFullscreen: !two,
    reserveRight: rec ? Math.round((w + 0.02) * 100) : 0,
    panels: {
      settings: { x: 0.01, y: 0.03, w: two ? 0.3 : 0.27, h: 0.84, open: false },
      mixer: { x, y: 0.03, w, h: mode === 'video' ? 0.84 : 0.52, open: rec }
    },
    camShow: false, camBox: s.camBox, camMirror: s.camMirror,
    mixFeatures: { ...FEATURE_DEFAULTS, ...(s.mixFeatures || {}), camera: mode === 'video' },
    mic2On: s.mic2On, micSplit: s.micSplit, monitor: s.monitor, recFormat: s.recFormat, camWav: s.camWav, camRes: s.camRes, camFps: s.camFps
  };
}

function describeLayout(d) {
  const out = [];
  out.push(d.workMode === 'read' ? 'Nel prompter restano solo i comandi di lettura: registrazione e mixer sono nascosti.'
    : d.workMode === 'video' ? 'Il tasto R registra audio e video; nel mixer ci sono telecamera e anteprima.' : 'Il tasto R registra l’audio; nel mixer ci sono livello, guadagno e muto.');
  if (d.autoOutput) out.push('All’avvio il testo si apre sul secondo schermo, a tutto schermo; questo schermo diventa il banco dei comandi.');
  else out.push(d.autoFullscreen ? 'Il prompter si apre a schermo intero su questo schermo.' : 'Il prompter si apre in finestra su questo schermo.');
  const open = ['mixer', 'settings'].filter(k => d.panels?.[k]?.open);
  if (open.length) out.push(open.length === 2 ? 'Mixer e impostazioni si aprono insieme al prompter, nelle posizioni del disegno.' : open[0] === 'mixer' ? 'Il mixer si apre insieme al prompter, nella posizione del disegno.' : 'Le impostazioni si aprono insieme al prompter, nella posizione del disegno.');
  if (d.reserveRight) out.push(tr('Il testo lascia libero il {n}% a destra, così i pannelli non lo coprono.', { n: d.reserveRight }));
  if (d.workMode === 'video' && d.camShow) out.push('Durante la registrazione compare l’anteprima della telecamera.');
  return out.map(t => el('li', { raw: tr(t) }));
}

// disegno in piccolo della disposizione
function layoutSketch(d) {
  const s = S.get(), box = (cls, g, label) => el('div', { class: 'lay-box ' + cls, style: `left:${g.x * 100}%;top:${g.y * 100}%;width:${g.w * 100}%;height:${g.h * 100}%` }, label && el('span', { text: label }));
  const text = right => el('div', { class: 'lay-text', style: `left:${s.marginLeft}%;right:${right}%` });
  const main = el('div', { class: 'lay-screen' }, text(s.marginRight + (d.reserveRight || 0)), el('div', { class: 'lay-hud' }));
  if (d.workMode === 'video' && d.camShow) main.append(box('cam', { ...d.camBox, h: (d.camBox.w || 0.15) * 1.0 }, 'Telecamera'));
  if (d.panels?.settings?.open) main.append(box('panel', d.panels.settings, 'Impostazioni'));
  if (d.panels?.mixer?.open) main.append(box('panel mix', d.panels.mixer, 'Mixer'));
  const screens = [el('figure', {}, main, el('figcaption', { text: d.autoOutput ? 'Schermo 1: comandi' : 'Schermo' }))];
  if (d.autoOutput) screens.push(el('figure', {}, el('div', { class: 'lay-screen' }, text(s.marginRight)), el('figcaption', { text: 'Schermo 2: solo testo' })));
  return el('div', { class: 'lay-sketch' }, screens);
}

function captureLayout(withLook) {
  const s = S.get(), data = {};
  for (const k of LAYOUT_KEYS) data[k] = structuredClone(s[k]);
  // i pannelli aperti adesso sono quelli che si riapriranno
  if (prompter.active) for (const [id, p] of [['settings', settingsPanel], ['mixer', mixerPanel]]) data.panels[id] = { ...panelStore(id).get(), open: p.isOpen };
  data.devices = Object.fromEntries(LAYOUT_DEVICES.map(([k, l]) => [k, s[k] ? s[l] : '']));
  if (withLook) data.look = Object.fromEntries(S.LOOK_KEYS.map(k => [k, s[k]]));
  return data;
}

// Accetta solo le voci previste e del tipo giusto: un file ricevuto da altri non deve poter scrivere altro.
function cleanLayout(data) {
  if (!data || typeof data !== 'object') return null;
  const D = S.DEFAULTS, out = {};
  const same = (a, b) => typeof a === typeof b && Array.isArray(a) === Array.isArray(b);
  for (const k of LAYOUT_KEYS) if (k in data && same(data[k], D[k])) out[k] = data[k];
  if (!['read', 'audio', 'video'].includes(out.workMode)) return null;
  const num = (v, lo, hi, def) => (typeof v === 'number' && isFinite(v) ? clamp(v, lo, hi) : def);
  if (out.panels) {
    out.panels = Object.fromEntries(['settings', 'mixer'].map(id => {
      const g = out.panels[id] || {}, d = D.panels[id];
      return [id, { x: num(g.x, 0, 1, d.x), y: num(g.y, 0, 1, d.y), w: num(g.w, 0.1, 1, d.w), h: num(g.h, 0.1, 1, d.h), open: !!g.open }];
    }));
  }
  if (out.camBox) out.camBox = { x: num(out.camBox.x, 0, 1, 0.83), y: num(out.camBox.y, 0, 1, 0.66), w: num(out.camBox.w, 0.08, 0.7, 0.15) };
  if (out.mixFeatures) out.mixFeatures = Object.fromEntries(FEATURES.map(([id]) => [id, out.mixFeatures[id] !== false && (out.mixFeatures[id] === true || FEATURE_DEFAULTS[id])]));
  if ('reserveRight' in out) out.reserveRight = num(out.reserveRight, 0, 60, 0);
  out.screens = out.screens === 2 ? 2 : 1;
  if (data.devices && typeof data.devices === 'object') out.devices = Object.fromEntries(LAYOUT_DEVICES.map(([k]) => [k, String(data.devices[k] || '').slice(0, 200)]));
  if (data.look && typeof data.look === 'object') {
    out.look = {};
    for (const k of S.LOOK_KEYS) if (k in data.look && same(data.look[k], D[k])) out.look[k] = data.look[k];
  }
  return out;
}

async function applyLayout(data, name = '') {
  const patch = { layoutName: name };
  for (const k of LAYOUT_KEYS) if (k in data) patch[k] = structuredClone(data[k]);
  if (data.look) Object.assign(patch, data.look);
  // i dispositivi si ritrovano per nome: su un altro PC, o se non sono collegati, restano quelli attuali
  const missingDev = [];
  for (const [k, l, list] of LAYOUT_DEVICES) {
    const want = data.devices?.[k];
    if (!want) continue;
    const found = (await list()).find(d => d.label === want);
    if (found) { patch[k] = found.deviceId; patch[l] = found.label; } else missingDev.push(want);
  }
  S.set(patch);
  if (prompter.active) {
    showLayoutPanels();
    if (patch.autoOutput && !prompter.output) prompter.toggleOutput();
  }
  toast(name ? tr('Disposizione «{n}» applicata.', { n: name }) : tr('Disposizione applicata.'));
  if (missingDev.length) toast(tr('Dispositivi non collegati, lasciati quelli attuali: {n}', { n: missingDev.join(', ') }), 'err', 8000);
}

// apre o chiude i pannelli come dice la disposizione in uso
function showLayoutPanels() {
  for (const [id, p] of [['settings', settingsPanel], ['mixer', mixerPanel]]) {
    const g = panelStore(id).get();
    if (g.open && !(id === 'mixer' && S.get().workMode === 'read')) { if (p.isOpen) p.place(); else if (id === 'settings') toggleDrawer(); else p.open(); } else p.close();
  }
}

async function layoutDialog() {
  const s = S.get();
  const extended = !!window.screen?.isExtended;
  const pick = { mode: s.workMode, screens: extended ? 2 : s.screens || 1 };
  const sketch = el('div'), notes = el('ul', { class: 'lay-notes' });
  const close = v => { $('#dlg').close(); return v; };
  const redraw = () => { const d = suggestLayout(pick.mode, pick.screens); sketch.replaceChildren(layoutSketch(d)); notes.replaceChildren(...describeLayout(d)); };
  const radios = (name, options, key) => el('div', { class: 'seg' }, options.map(([v, label]) => {
    const input = el('input', { type: 'radio', name, value: v, ...(pick[key] === v ? { checked: true } : {}) });
    input.addEventListener('change', () => { pick[key] = v; redraw(); });
    return el('label', {}, input, el('span', { text: label }));
  }));
  let after = null;
  const saved = s.layouts || [];
  const list = saved.length ? saved.map((l, i) => el('div', { class: 'lay-row' + (l.name === s.layoutName ? ' on' : '') },
    el('b', { raw: l.name }),
    el('small', { raw: tr(WORK_MODES.find(m => m[0] === l.data.workMode)?.[1] || '') + ' · ' + tr(l.data.screens === 2 ? 'due schermi' : 'uno schermo') }),
    el('button', { class: 'btn small primary', type: 'button', text: 'Applica', onclick: () => { after = () => applyLayout(l.data, l.name); close(); } }),
    el('button', { class: 'btn small', type: 'button', text: 'Aggiorna', title: 'Sostituisci con la disposizione attuale', onclick: () => { after = () => saveLayout(l.name, !!l.data.look); close(); } }),
    el('button', { class: 'btn small', type: 'button', text: 'Condividi', title: 'Scarica il file da passare a un altro PC o a un’altra persona', onclick: () => shareLayout(l) }),
    el('button', { class: 'btn small', type: 'button', text: 'Elimina', onclick: () => { after = async () => { S.set({ layouts: S.get().layouts.filter((_, k) => k !== i) }); layoutDialog(); }; close(); } })))
    : [el('p', { class: 'note', text: 'Nessuna disposizione salvata. Sistema pannelli e opzioni come preferisci, poi salva con un nome: per esempio «Studio di casa» o «Lavoro».' })];
  redraw();
  const dlgDone = dialog({
    title: 'Disposizioni', wide: true, huge: true,
    body: el('div', { class: 'layouts' },
      el('div', {},
        el('h3', { text: 'Suggeriscimi una disposizione' }),
        el('p', { class: 'note', text: 'Di’ che cosa fai e su quanti schermi: Gobbo propone dove mettere testo, mixer e pannelli. Poi puoi spostare tutto e salvare.' }),
        el('label', { class: 'lay-q', text: 'Che cosa fai' }), radios('laymode', WORK_MODES, 'mode'),
        el('label', { class: 'lay-q', text: 'Schermi' }), radios('layscr', [[1, 'Uno schermo'], [2, 'Due schermi']], 'screens'),
        extended && el('p', { class: 'note', text: 'È collegato un secondo schermo.' }),
        sketch, notes,
        el('button', { class: 'btn primary', type: 'button', text: 'Applica questa disposizione', onclick: () => { after = () => applyLayout(suggestLayout(pick.mode, pick.screens)); close(); } })),
      el('div', {},
        el('h3', { text: 'Le mie disposizioni' }),
        el('div', { class: 'lay-list' }, list),
        el('div', { class: 'lay-actions' },
          el('button', { class: 'btn small', type: 'button', text: 'Salva la disposizione attuale…', onclick: () => { after = () => saveLayout(); close(); } }),
          el('button', { class: 'btn small', type: 'button', text: 'Importa da file…', onclick: () => { close(); $('#layoutInput').click(); } })),
        el('p', { class: 'note', text: 'Una disposizione ricorda: che cosa registri, quanti schermi, quali pannelli si aprono e dove, l’anteprima della telecamera, le funzioni del mixer e i nomi di microfoni e telecamera. Gli script e i tasti non ne fanno parte.' }))),
    buttons: [{ label: 'Chiudi', value: null }]
  });
  await dlgDone;
  if (after) await after();
}

async function saveLayout(fixedName, look) {
  let name = fixedName, withLook = !!look;
  if (!name) {
    const input = el('input', { type: 'checkbox' });
    const field = el('input', { type: 'text', value: S.get().layoutName || '', placeholder: tr('es. Studio di casa') });
    const ok = await dialog({
      title: 'Salva la disposizione',
      body: el('div', {}, el('p', { text: 'Dalle un nome che riconoscerai: per esempio «Teleprompter 1», «Studio di casa», «Lavoro».' }), field,
        el('label', { class: 'fld check' }, input, el('span', { text: 'Includi anche carattere, colori e margini' }))),
      buttons: [{ label: 'Annulla', value: null }, { label: 'Salva', value: true, kind: 'primary' }]
    });
    name = ok ? field.value.trim().slice(0, 60) : '';
    withLook = input.checked;
    if (!name) { if (ok) toast('Serve un nome per salvare la disposizione.', 'err'); return layoutDialog(); }
  }
  const layouts = (S.get().layouts || []).filter(l => l.name !== name);
  layouts.push({ name, data: captureLayout(withLook) });
  layouts.sort((a, b) => a.name.localeCompare(b.name));
  S.set({ layouts, layoutName: name });
  toast(tr('Disposizione «{n}» salvata.', { n: name }));
  layoutDialog();
}

function shareLayout(l) {
  download(`${safeFilename(l.name)}.gobbo-disposizione.json`, JSON.stringify({ app: 'gobbo', kind: 'layout', version: 1, name: l.name, data: l.data }, null, 1), 'application/json');
  toast('File della disposizione scaricato: chi lo riceve lo apre da Disposizioni › Importa da file.', '', 7000);
}

async function importLayout(file) {
  let obj = null;
  try { obj = JSON.parse(await file.text()); } catch { /* non è JSON */ }
  const data = obj && obj.app === 'gobbo' && obj.kind === 'layout' ? cleanLayout(obj.data) : null;
  if (!data) { toast('Il file non è una disposizione di Gobbo.', 'err'); return; }
  let name = String(obj.name || file.name.replace(/\.gobbo-disposizione\.json$|\.json$/i, '')).trim().slice(0, 60) || tr('Disposizione importata');
  const names = new Set((S.get().layouts || []).map(l => l.name));
  if (names.has(name)) { let n = 2; while (names.has(`${name} (${n})`)) n++; name = `${name} (${n})`; }
  const layouts = [...(S.get().layouts || []), { name, data }].sort((a, b) => a.name.localeCompare(b.name));
  S.set({ layouts });
  toast(tr('Disposizione «{n}» importata: la trovi in «Le mie disposizioni».', { n: name }), '', 6000);
  layoutDialog();
}

/* ================= Pedali e controller ================= */
function initPads() {
  new Pads({
    onConnect: (name, on) => toast(tr(on ? 'Controller collegato: {n}' : 'Controller scollegato: {n}', { n: name.replace(/\s*\(.*\)\s*$/, '').slice(0, 40) })),
    onButton: (i, repeat) => {
      if (recording) { if (!repeat) assignKey('pad:' + i); return; }
      if ($('#dlg').open) return;
      const action = S.padAction(i);
      if (!action) return;
      if (!prompter.active) { if (!repeat && action === 'toggle') openPrompter({ fullscreen: false }); return; }
      if (action === 'exit' && topPanel()) { topPanel().close(); return; }
      prompter.action(action, { repeat });
    },
    onAxis: (v, dt) => { if (prompter.active) prompter.moveBy(v * 900 * dt, false); }
  });
}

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
    { h: 'Profili di formato' },
    { t: 'profiles' },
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
  studio: [
    { h: 'Scorrimento a voce' },
    { k: 'voiceFollow', t: 'check', label: 'Il testo segue la mia voce (tasto V)' },
    { k: 'voiceMode', t: 'select', label: 'Come', options: [['follow', 'Segue le parole che leggo'], ['gate', 'Scorre mentre parlo, fermo se taccio']] },
    { k: 'voiceGain', t: 'range', label: 'Prontezza nel seguire le parole', min: 1, max: 10, step: 1 },
    { k: 'dimRead', t: 'check', label: 'Attenua le parole già lette' },
    { k: 'gateSens', t: 'range', label: 'Sensibilità del microfono («scorre mentre parlo»)', min: 1, max: 10, step: 1 },
    { k: 'voiceLang', t: 'select', label: 'Lingua in cui leggo', options: [['it-IT', 'Italiano'], ['en-US', 'Inglese (Stati Uniti)'], ['en-GB', 'Inglese (Regno Unito)'], ['fr-FR', 'Francese'], ['de-DE', 'Tedesco'], ['es-ES', 'Spagnolo'], ['pt-PT', 'Portoghese'], ['la', 'Latino']] },
    { t: 'note', text: '«Segue le parole»: il testo scorre alla tua andatura e aspetta quando ti fermi o improvvisi. Richiede Edge o Chrome e Internet, perché l’audio viene interpretato dal servizio vocale del browser. Una prontezza bassa dà un movimento più morbido, una alta un inseguimento più stretto.' },
    { t: 'note', text: '«Scorre mentre parlo»: il testo va alla velocità impostata finché sente la voce e si ferma nel silenzio. Non riconosce le parole, funziona senza Internet e l’audio non lascia il PC.' },
    { h: 'Più voci' },
    { k: 'speakerColors', t: 'check', label: 'Colora le voci (paragrafi che iniziano con NOME:)' },
    { k: 'speakerMode', t: 'select', label: 'Che cosa colorare', options: [['label', 'Solo il nome'], ['line', 'Tutta la battuta']] },
    { k: 'spk0', t: 'color', label: 'Prima voce' },
    { k: 'spk1', t: 'color', label: 'Seconda voce' },
    { k: 'spk2', t: 'color', label: 'Terza voce' },
    { k: 'spk3', t: 'color', label: 'Quarta voce' },
    { k: 'myVoice', t: 'text', label: 'La mia voce (attenua le altre)', placeholder: 'es. PAOLO' },
    { h: 'Secondo schermo' },
    { t: 'note', text: 'Una finestra con il solo testo, da portare su un altro monitor o sul vetro del gobbo, mentre i comandi restano su questo schermo.' },
    { k: 'outMirrorH', t: 'check', label: 'Specchia il secondo schermo in orizzontale' },
    { k: 'outMirrorV', t: 'check', label: 'Capovolgi il secondo schermo in verticale' },
    { t: 'button', label: 'Apri o chiudi il secondo schermo (tasto O)', run: () => prompter.toggleOutput() },
    { h: 'Finestra flottante' },
    { t: 'note', text: 'Una finestrella sempre in primo piano, da tenere vicino alla webcam o sopra il programma con cui registri.' },
    { k: 'pipScale', t: 'range', label: 'Grandezza del testo nella finestrella', min: 0.2, max: 1, step: 0.05 },
    { t: 'button', label: 'Apri o chiudi la finestra flottante (tasto P)', run: () => { if (prompter.active) prompter.togglePip(); else toast('Apri prima il prompter su uno script.', 'err'); } },
    { h: 'Registrazione' },
    { k: 'recMode', t: 'select', label: 'Che cosa registrare (tasto R)', options: [['audio', 'Solo audio'], ['video', 'Audio e video dalla webcam']] },
    { k: 'recFormat', t: 'select', label: 'Formato dell’audio', options: [['wav', 'WAV non compresso (per il montaggio)'], ['compressed', 'Compresso (file piccolo)']] },
    { k: 'recStereo', t: 'check', label: 'Registra in stereo (se il microfono lo consente)' },
    { k: 'recDevice', t: 'mic', label: 'Microfono' },
    { k: 'camDevice', t: 'mic', kind: 'cam', label: 'Telecamera' },
    { t: 'button', label: 'Apri il mixer: microfoni, livelli e telecamera (tasto X)', run: () => openMixer() },
    { t: 'button', label: 'Disposizioni: che cosa registri, schermi e pannelli…', run: () => layoutDialog() },
    { k: 'camRes', t: 'select', label: 'Risoluzione del video', options: RES_OPTIONS },
    { k: 'camFps', t: 'select', label: 'Fotogrammi al secondo', num: true, options: FPS_OPTIONS.map(f => [f, String(f)]) },
    { k: 'camWav', t: 'check', label: 'Con il video, salva anche l’audio in un file WAV separato' },
    { k: 'camShow', t: 'check', label: 'Mostra l’anteprima della telecamera durante la registrazione (tasto C)' },
    { k: 'camMirror', t: 'check', label: 'Anteprima a specchio (il filmato non viene specchiato)' },
    { k: 'recRaw', t: 'check', label: 'Audio al naturale, senza i filtri da videochiamata' },
    { t: 'note', text: 'Al termine i file vengono salvati nella cartella Download con il titolo dello script e l’ora. Il WAV è a 16 bit e occupa circa 6 MB al minuto in mono. Il filmato contiene audio compresso; con il WAV separato hai anche la traccia pulita per il montaggio.' }
  ],
  scroll: [
    { h: 'Velocità' },
    { k: 'speed', t: 'range', label: 'Velocità (pixel al secondo)', min: 0, max: 300, step: 1 },
    { t: 'fit' },
    { k: 'speedStep', t: 'range', label: 'Passo dei tasti ↑ ↓', min: 1, max: 10, step: 1 },
    { k: 'speedBigStep', t: 'range', label: 'Passo con Maiusc', min: 2, max: 50, step: 1 },
    { k: 'jump', t: 'range', label: 'Salto dei tasti ← →', min: 5, max: 100, step: 5, unit: '% dello schermo' },
    { h: 'Andatura di lettura' },
    { t: 'note', text: 'Le durate si stimano contando le sillabe e applicando l’andatura della lingua in cui lo script è scritto, riconosciuta in automatico. I valori iniziali presumono che lo stesso contenuto richieda all’incirca lo stesso tempo in ogni lingua.' },
    ...PACE_LANGS.map(l => ({ k: paceKey(l), t: 'range', label: LANG_NAMES[l], min: 120, max: 480, step: 5, unit: ' sillabe/min' })),
    { k: 'autoPace', t: 'check', label: 'Aggiorna l’andatura dalle mie letture complete' },
    { t: 'button', label: 'Ripristina le andature predefinite', run: () => S.set({ ...Object.fromEntries(PACE_LANGS.map(l => [paceKey(l), S.DEFAULTS[paceKey(l)]])), paceN: {} }) },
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
    // cursore più casella: il valore si può anche scrivere
    const input = el('input', { type: 'range', min: def.min, max: def.max, step: def.step });
    const num = el('input', { type: 'number', min: def.min, max: def.max, step: def.step, 'aria-label': def.label });
    const decimals = (String(def.step).split('.')[1] || '').length;
    input.addEventListener('input', () => change(parseFloat(input.value)));
    num.addEventListener('change', () => {
      const v = clamp(parseFloat(num.value), def.min, def.max);
      if (!isNaN(v)) change(+v.toFixed(decimals)); else num.value = S.get()[def.k];
    });
    num.addEventListener('keydown', e => { if (e.key === 'Enter') num.blur(); });
    controls.push(st => { input.value = st[def.k]; if (document.activeElement !== num) num.value = (+st[def.k]).toFixed(decimals); });
    return el('div', { class: 'fld range' }, el('span', { text: def.label }),
      el('span', { class: 'numbox' }, num, def.unit && el('small', { text: def.unit.trim() })), input);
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
      const coll = new Intl.Collator(lang);
      input.replaceChildren(...all.sort(coll.compare).map(f => el('option', { value: f, raw: f, style: `font-family:"${f}"` })));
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
          toast(tr('{n} famiglie di caratteri disponibili nell’elenco.', { n: fams.length }));
        } catch { toast('Il browser non ha concesso l’accesso ai caratteri installati.', 'err'); }
      }
    });
    return el('div', { class: 'fld-group' }, el('label', { class: 'fld' }, el('span', { text: def.label }), input), more);
  }
  if (def.t === 'text') {
    const input = el('input', { type: 'text', placeholder: def.placeholder || '' });
    input.addEventListener('change', () => change(input.value.trim()));
    input.addEventListener('keydown', e => { if (e.key === 'Enter') input.blur(); });
    controls.push(st => { if (document.activeElement !== input) input.value = st[def.k] || ''; });
    return el('label', { class: 'fld text' }, el('span', { text: def.label }), input);
  }
  if (def.t === 'note') return el('p', { class: 'note', text: def.text });
  if (def.t === 'button') return el('button', { class: 'btn small', type: 'button', text: def.label, onclick: def.run });
  if (def.t === 'mic') {
    const input = el('select');
    const cam = def.kind === 'cam';
    const fill = async () => {
      const devs = await (cam ? listCams() : listMics());
      input.replaceChildren(el('option', { value: '', text: cam ? 'Telecamera predefinita' : 'Microfono predefinito' }),
        ...devs.map((m, i) => el('option', { value: m.deviceId, raw: m.label || tr(cam ? 'Telecamera {n}' : 'Microfono {n}', { n: i + 1 }) })));
      input.value = S.get()[def.k];
      if (input.value !== S.get()[def.k]) input.value = '';
    };
    input.addEventListener('change', () => change(input.value));
    input.addEventListener('pointerdown', fill, { once: true });
    controls.push(() => { fill(); });
    navigator.mediaDevices?.addEventListener('devicechange', fill); // un microfono collegato ora compare subito
    return el('label', { class: 'fld' }, el('span', { text: def.label }), input);
  }
  if (def.t === 'profiles') {
    const box = el('div', { class: 'profiles' });
    const draw = st => {
      box.replaceChildren(
        ...(st.presets || []).map((p, i) => el('span', { class: 'profile' },
          el('button', { type: 'button', title: 'Applica questo profilo', raw: p.name, onclick: () => { S.set({ ...p.values }); toast(tr('Profilo «{n}» applicato.', { n: p.name })); } }),
          el('button', { type: 'button', class: 'x', title: 'Elimina il profilo', text: '×', onclick: () => S.set({ presets: S.get().presets.filter((_, k) => k !== i) }) }))),
        el('button', {
          type: 'button', class: 'btn small', text: 'Salva l’aspetto attuale come profilo…',
          onclick: async () => {
            const name = (await ask('Nome del profilo', '', 'per esempio: Podcast, Video con il vetro'))?.trim();
            if (!name) return;
            const cur = S.get();
            const values = Object.fromEntries(S.LOOK_KEYS.map(k => [k, cur[k]]));
            S.set({ presets: [...(cur.presets || []).filter(p => p.name !== name), { name, values }] });
            toast(tr('Profilo «{n}» salvato.', { n: name }));
          }
        }));
    };
    controls.push(draw);
    return box;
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
      toast(tr('Velocità {v}: lo script dura circa {t}.', { v, t: fmtTime(prompter.maxY / v) }));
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
    el('p', { class: 'note', text: 'Premi + accanto a un’azione e poi il tasto da assegnarle. Funzionano anche i telecomandi per presentazioni, che di solito inviano Pag ↑ e Pag ↓. Pedali e controller si assegnano allo stesso modo.' }),
    el('div', { class: 'keys' }, S.ACTIONS.map(([id, label]) => el('div', { class: 'key-row' + (recording === id ? ' rec' : '') },
      el('span', { text: label }),
      el('span', { class: 'chips' },
        (keys[id] || []).map(k => el('button', {
          class: 'chip', title: 'Togli questo tasto', raw: S.keyLabel(k) + ' ×',
          onclick: () => { const next = structuredClone(S.get().keys); next[id] = next[id].filter(x => x !== k); S.set({ keys: next }); renderKeys(); }
        })),
        recording === id ? el('em', { text: 'premi un tasto… (Esc annulla)' })
          : el('button', { class: 'chip add', title: 'Assegna un tasto', text: '+', onclick: e => { recording = id; e.target.blur(); renderKeys(); } }))))),
    el('button', { class: 'btn small', text: 'Ripristina i tasti predefiniti', onclick: () => { S.set({ keys: S.defaultKeys() }); renderKeys(); } }));
}

function showTab(name) {
  $$('#drawerTabs button').forEach(b => b.classList.toggle('on', b.dataset.tab === name));
  $$('#drawerBody .tab').forEach(t => { t.hidden = t.dataset.tab !== name; });
  $('#preview').hidden = prompter?.active || name !== 'look';
  if (name !== 'keys' && recording) { recording = null; renderKeys(); }
}

function toggleDrawer(tab) {
  const cur = $('#drawerTabs .on')?.dataset.tab;
  if (settingsPanel.isOpen && (!tab || tab === cur)) return closeDrawer();
  settingsPanel.open();
  showTab(tab || cur || 'look');
}

function closeDrawer() { settingsPanel.close(); }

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
    el('p', { class: 'note', text: 'Attiva il telecomando, inquadra il codice con la fotocamera del telefono e si apre la pagina dei comandi: avvio e pausa, velocità, salti, dimensione del carattere. Serve una connessione a Internet su entrambi i dispositivi. Il collegamento è diretto e cifrato: il testo dello script viene mostrato sul telefono ma non passa da alcun server.' }),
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
  const text = !on ? tr('Il telecomando è spento.')
    : status === 'connecting' ? tr('Collegamento al servizio in corso…')
      : status === 'error' ? detail
        : status === 'ready' ? (count ? tr('Pronto · dispositivi collegati: {n}', { n: count }) : tr('Pronto: inquadra il codice con il telefono.'))
          : '';
  remoteUi.status.textContent = text + (on && local ? ' ' + tr('Attenzione: l’app è aperta da questo PC in locale, quindi il telefono non può raggiungere la pagina dei comandi. Usa la versione pubblicata online.') : '');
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

/* ================= Sincronizzazione ================= */
let syncTimer;

function initSync() {
  sync.onStatus(renderSyncStatus);
  sync.init().then(() => {
    if (sync.status === 'ready') sync.sync();
    else if (sync.status === 'needs-permission') {
      $('#toasts').append(el('div', { class: 'toast action', id: 'syncToast' },
        el('span', { raw: tr('La sincronizzazione con «{n}» attende il tuo consenso.', { n: sync.dir.name }) }),
        el('button', { class: 'btn small primary', text: 'Riattiva', onclick: async e => { e.target.closest('.toast').remove(); await sync.sync(true); } }),
        el('button', { class: 'btn small', text: 'Non ora', onclick: e => e.target.closest('.toast').remove() })));
    }
  });
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') syncSoon(800); });
  setInterval(() => syncSoon(0), 5 * 60 * 1000);
}

function syncSoon(ms = 4000) {
  if (!sync?.dir || sync.status === 'needs-permission') return;
  clearTimeout(syncTimer);
  syncTimer = setTimeout(() => {
    if (prompter.active) return syncSoon(15000); // mai durante la lettura
    sync.sync();
  }, ms);
}

function onSyncChanged(res) {
  renderFolders();
  renderList();
  const cur = current();
  if (!cur) { state.scriptId = null; selectScript(visibleScripts()[0]?.id ?? null); }
  else if (!prompter.active) { $('#titleInput').value = cur.title; $('#editor').innerHTML = cur.html; renderStats(); }
  const parts = [['imported', 'Script nuovi: {n}'], ['updated', 'Aggiornati: {n}'], ['removed', 'Rimossi: {n}'],
    ['conflicts', 'In conflitto (conservate entrambe le versioni): {n}']].filter(([k]) => res[k]).map(([k, s]) => tr(s, { n: res[k] }));
    
  if (parts.length) toast(tr('Sincronizzazione') + ' — ' + parts.join(' · '));
}

function renderSyncStatus() {
  $('#syncDot').className = 'dot ' + ({ ready: 'live', syncing: 'wait', 'needs-permission': 'ready', error: 'err' }[sync.status] || '');
}

async function syncDialog() {
  if (!syncSupported) {
    return dialog({ title: 'Sincronizzazione', body: 'La sincronizzazione con una cartella richiede Edge o Chrome su un computer: questo browser non la consente. Resta disponibile «Backup e ripristino».', buttons: [{ label: 'Chiudi', value: null, kind: 'primary' }] });
  }
  const linked = !!sync.dir;
  const last = sync.last;
  const fmt = new Intl.DateTimeFormat(lang, { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  const body = el('div', { class: 'syncbox' },
    el('p', { text: 'Scegli una cartella di questo PC che si trovi dentro OneDrive, Dropbox o Google Drive (per esempio OneDrive › Documenti › Gobbo). Gobbo vi salva ogni script come file e importa i documenti che vi trova; a portarli nel cloud e sugli altri computer pensa il programma del servizio, che deve essere installato sul PC.' }),
    linked && el('p', {}, 'Cartella collegata: ', el('strong', { raw: sync.dir.name }), '. ',
      sync.status === 'needs-permission' ? 'In attesa del tuo consenso: premi «Sincronizza ora».'
        : last ? tr('Ultima sincronizzazione alle {t}: script allineati {n}.', { t: fmt.format(last.at), n: last.total ?? 0 }) : 'Non ancora sincronizzata in questa sessione.'),
    linked && last?.errors?.length ? el('ul', { class: 'errlist' }, last.errors.slice(0, 8).map(t => el('li', { raw: t }))) : null,
    el('p', { class: 'note', text: 'I documenti di Word e degli altri programmi non vengono mai modificati né cancellati: se cambi in Gobbo uno script nato da un .docx, accanto compare un file .html con la versione nuova. Ogni cartella dell’app diventa una sottocartella.' }));
  const choice = await dialog({
    title: 'Sincronizzazione con OneDrive, Dropbox o Google Drive', wide: true, body,
    buttons: linked
      ? [{ label: 'Chiudi', value: null }, { label: 'Scollega', value: 'unlink', kind: 'danger' }, { label: 'Cambia cartella…', value: 'pick' }, { label: 'Sincronizza ora', value: 'now', kind: 'primary' }]
      : [{ label: 'Chiudi', value: null }, { label: 'Scegli la cartella…', value: 'pick', kind: 'primary' }]
  });
  if (choice === 'pick') {
    saveEditor.flush();
    try {
      const res = await sync.link();
      if (res) toast(tr('Cartella «{n}» collegata: script allineati {t}.', { n: sync.dir.name, t: res.total }));
    } catch (err) { if (err.name !== 'AbortError') toast(tr('Impossibile collegare la cartella: {e}', { e: err.message }), 'err'); }
  } else if (choice === 'now') {
    saveEditor.flush();
    $('#syncToast')?.remove();
    const res = await sync.sync(true);
    if (res && !res.errors.length) toast(tr('Sincronizzazione completata: script allineati {n}.', { n: res.total }));
    else if (res) toast(tr('Sincronizzazione con errori: {e}', { e: res.errors[0] }), 'err', 7000);
    else toast('Il browser non ha concesso l’accesso alla cartella.', 'err');
  } else if (choice === 'unlink') {
    const ok = await dialog({ title: 'Scollegare la cartella?', body: 'Gli script restano sia in Gobbo sia nella cartella; semplicemente non verranno più allineati.',
      buttons: [{ label: 'Annulla', value: false }, { label: 'Scollega', value: true, kind: 'primary' }] });
    if (ok) { await sync.unlink(); toast('Cartella scollegata.'); }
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
    body: tr('Contiene {a} script e {b} cartelle. Verranno aggiunti a quelli presenti; gli script con lo stesso identificativo saranno sostituiti.', { a: data.scripts.length, b: (data.folders || []).length }),
    buttons: [{ label: 'Annulla', value: false }, { label: 'Ripristina', value: true, kind: 'primary' }]
  });
  if (!ok) return;
  const str = (v, d = '') => (typeof v === 'string' ? v : d);
  const folders = (data.folders || []).filter(f => f && typeof f.id === 'string').map(f => ({ id: f.id, name: str(f.name, 'Cartella').slice(0, 120), created: +f.created || Date.now() }));
  const ids = new Set([...state.folders.map(f => f.id), ...folders.map(f => f.id)]);
  const scripts = data.scripts.filter(s => s && typeof s.id === 'string').map(s => ({
    id: s.id, title: str(s.title, 'Senza titolo').slice(0, 300), html: sanitizeHtml(str(s.html)),
    folderId: ids.has(s.folderId) ? s.folderId : null, created: +s.created || Date.now(), updated: +s.updated || Date.now(),
    ...(+s.target > 0 ? { target: Math.round(+s.target) } : {})
  }));
  await db.putMany('folders', folders);
  await db.putMany('scripts', scripts);
  [state.folders, state.scripts] = await Promise.all([db.getAll('folders'), db.getAll('scripts')]);
  state.scriptId = null;
  setFolder('all');
  toast(tr('Script ripristinati: {n}.', { n: scripts.length }));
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
      status.textContent = tr('Controllo in corso…');
      const res = await new Promise(resolve => {
        manualCheck = resolve;
        checkUpdates(true);
        setTimeout(() => resolve({ error: 'tempo scaduto' }), 20000);
      });
      status.textContent = tr(res.error ? 'Controllo non riuscito: verifica la connessione.'
        : res.changed ? 'Trovata una versione nuova: ricarica per usarla.' : 'Hai già l’ultima versione.');
    }
  });
  dialog({
    title: 'Informazioni su Gobbo',
    body: el('div', { class: 'about' },
      el('img', { src: 'icons/icon-rounded.svg', width: 84, height: 84, alt: '' }),
      el('div', {},
        el('p', { class: 'about-name' }, el('strong', { raw: 'Gobbo' }), ' · ' + tr('teleprompter · versione {v}', { v: APP_VERSION })),
        el('p', { text: 'Ideato e realizzato da Paolo Benanti.' }),
        el('p', { text: '© 2026 Paolo Benanti. Tutti i diritti riservati.' }),
        el('p', {}, 'L’uso è libero e gratuito per scopi personali e amatoriali, senza fini di lucro. Ogni uso commerciale o professionale richiede una licenza: ',
          el('a', { href: 'mailto:' + CONTACT, raw: CONTACT }), '.'),
        el('p', { class: 'note' }, 'Testo completo della licenza nel file ',
          el('a', { href: 'https://github.com/PBenanti/teleprompter/blob/main/LICENSE', target: '_blank', rel: 'noopener', text: 'LICENSE' }),
          '. Gobbo include le librerie mammoth.js, JSZip, PDF.js, PeerJS e qrcode-generator, dei rispettivi autori e con le rispettive licenze.'),
        el('p', { class: 'about-update' }, checkBtn, status))),
    buttons: [{ label: 'Chiudi', value: true, kind: 'primary' }], wide: true
  });
}

/* ================= Guida ================= */
// Il testo della guida sta nei file di lingua. Nelle frasi, **così** è grassetto e {k:azione} è il tasto assegnato.
function richText(str, keys) {
  const out = [];
  for (const part of str.split(/(\*\*[^*]+\*\*|\{k:\w+\})/g)) {
    if (!part) continue;
    if (part.startsWith('**')) out.push(el('strong', { raw: part.slice(2, -2) }));
    else if (part.startsWith('{k:')) out.push(el('kbd', { raw: (keys[part.slice(3, -1)] || []).map(x => S.keyLabel(x)).join(' / ') || '—' }));
    else out.push(document.createTextNode(part));
  }
  return out;
}

function helpDialog() {
  const keys = S.get().keys;
  const sections = helpContent().map((sec, i) => {
    const node = el('section', { id: 'help-' + i }, el('h3', { raw: sec.title }));
    if (sec.intro) node.append(el('p', {}, ...richText(sec.intro, keys)));
    if (sec.items) node.append(el('ul', {}, sec.items.map(t => el('li', {}, ...richText(t, keys)))));
    if (sec.keys) {
      node.append(el('table', {}, S.ACTIONS.map(([id, label]) => el('tr', {}, el('td', { text: label }),
        el('td', {}, (keys[id] || []).map(x => el('kbd', { raw: S.keyLabel(x) })))))));
    }
    if (sec.reseed) {
      node.append(el('p', {}, el('button', {
        class: 'btn small', type: 'button', text: 'Ricrea lo script di benvenuto',
        onclick: async () => {
          const s = await seed(true);
          $('#dlg').close();
          state.folder = 'all';
          renderFolders(); renderList(); selectScript(s.id);
          toast('Script di benvenuto aggiornato.');
        }
      })));
    }
    return node;
  });
  const nav = el('nav', { class: 'help-nav' }, sections.map(s =>
    el('button', { type: 'button', raw: s.querySelector('h3').textContent, onclick: () => s.scrollIntoView({ behavior: 'smooth', block: 'start' }) })));
  dialog({
    title: 'Guida di Gobbo', wide: true, huge: true,
    body: el('div', { class: 'help2' }, nav, el('div', { class: 'help-body' }, sections)),
    buttons: [{ label: 'Chiudi', value: true, kind: 'primary' }]
  });
}

/* ================= Finestre di dialogo e avvisi ================= */
function dialog({ title, body, buttons, input, wide, huge }) {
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
    dlg.className = (wide ? 'wide' : '') + (huge ? ' huge' : '');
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
