// Gobbo — applicazione: libreria, editor, impostazioni, tastiera, telecomando.
import { $, $$, el, uid, clamp, debounce, countWords, sanitizeHtml, textToHtml, htmlToText,
  download, safeFilename, escapeHtml, fmtTime, HILITE } from './util.js';
import * as db from './store.js';
import * as S from './settings.js';
import { importFile, isSupported, ACCEPT } from './importers.js';
import { Prompter } from './prompter.js';
import { RemoteHost } from './remote-host.js';
import { FolderSync, syncSupported } from './sync.js';
import { listMics } from './recorder.js';

export const APP_VERSION = '1.4.0';
const CONTACT = 'info@paolobenanti.com';
const state = { folders: [], scripts: [], folder: 'all', scriptId: null, search: '', sort: 'recent' };
const resume = new Map(); // id script → { ratio, at }
let prompter, remote, sync;

/* ================= Avvio ================= */
init().catch(err => { console.error(err); toast('Errore di avvio: ' + err.message, 'err'); });

async function init() {
  S.applyVars(S.get());
  S.onChange(s => { S.applyVars(s); syncControls(); });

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
    onClose: (script, ratio) => {
      if (updateReady) setTimeout(offerUpdate, 400);
      if (script && ratio > 0.01 && ratio < 0.99) resume.set(script.id, { ratio, at: Date.now() });
      else if (script) resume.delete(script.id);
      closeDrawer();
      $('#editor').focus({ preventScroll: true });
    }
  });
  window.__gobbo = { prompter, state, S, get sync() { return sync; } }; // utile per la diagnosi dalla console

  remote = new RemoteHost({
    getState: () => prompter.getState(),
    getScript: () => prompter.getOutline(),
    onCommand: remoteCommand,
    onStatus: renderRemoteStatus
  });
  sync = new FolderSync({ state, ensureFolder, folderName, changed: onSyncChanged });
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
  initSync();
  initUpdates();
  if ('launchQueue' in window) {
    window.launchQueue.setConsumer(async params => {
      const files = await Promise.all((params.files || []).map(h => h.getFile()));
      if (files.length) importEntries(files.map(file => ({ file, folderName: null })));
    });
  }
}

/* ================= Script di benvenuto ================= */
const SEED_VERSION = 2;
const SEED_TITLE = 'Benvenuto in Gobbo';
const WELCOME = `
<h2>Benvenuto</h2>
<p>Questo script è anche il manuale: lo puoi leggere qui oppure far scorrere nel prompter, per provare i comandi mentre li incontri. Premi <strong>Avvia prompter</strong> e poi la <strong>barra spaziatrice</strong>: la stessa barra mette in pausa.</p>
<p>Il tasto <strong>F</strong> attiva e disattiva lo schermo intero, <strong>Esc</strong> chiude il prompter e ti riporta al testo. [pausa]</p>
<h2>Velocità e spostamenti</h2>
<p>Le frecce <strong>su</strong> e <strong>giù</strong> cambiano la velocità mentre leggi; con <strong>Maiusc</strong> il passo è più ampio. Nella barra dei comandi puoi anche fare clic sul numero della velocità e scriverlo. In Impostazioni, alla voce Scorrimento, puoi indicare quanti minuti deve durare lo script e lasciare che la velocità si calcoli da sé.</p>
<p>Le frecce <strong>sinistra</strong> e <strong>destra</strong> tornano indietro o saltano avanti; la rotella del mouse sposta il testo a mano; <strong>Home</strong> riporta all’inizio.</p>
<h2>Seguire la voce</h2>
<p>Con il tasto <strong>V</strong> il testo smette di scorrere a velocità fissa e segue te: avanza alla parola che pronunci, aspetta se ti fermi o improvvisi, riprende quando torni sul testo. Serve il microfono e la connessione a Internet. Le [note tra parentesi quadre] non vengono attese, perché non vanno lette.</p>
<h2>Sezioni e note di regia</h2>
<p>I titoli come questo sono punti di salto: <strong>Pag ↑</strong> e <strong>Pag ↓</strong> portano alla sezione precedente o successiva. Per crearne uno, metti il cursore su una riga e premi il pulsante Sezione sopra il testo. Ciò che scrivi tra parentesi quadre compare in un altro colore: [respira] [sorridi] [sigla].</p>
<h2>Più voci</h2>
<p>Se al microfono siete in più d’uno, comincia ogni battuta con il nome in maiuscolo seguito dai due punti. Ogni voce prende un colore.</p>
<p>PAOLO: Questa è la mia battuta, e la riconosco dal colore prima ancora di leggerla.</p>
<p>OSPITE: E questa è la mia. In Impostazioni, alla voce Studio, puoi indicare qual è la tua voce: le altre vengono attenuate.</p>
<h2>Importare e ordinare i testi</h2>
<p>Dalla libreria importi file Word, di testo, Markdown, RTF, OpenDocument e PDF, uno alla volta o una cartella intera, anche trascinandoli sulla finestra. Ogni cartella del PC diventa una cartella dell’app; uno script si sposta trascinandolo su una cartella.</p>
<h2>Sincronizzazione</h2>
<p>Con il pulsante Sincronizzazione scegli una cartella del PC che stia dentro OneDrive, Dropbox o Google Drive. Da quel momento gli script vengono salvati lì come file e i documenti che metti in quella cartella compaiono in Gobbo, su tutti i computer che la condividono.</p>
<h2>Secondo schermo e finestra flottante</h2>
<p>Il tasto <strong>O</strong> apre una finestra con il solo testo, da portare su un altro monitor o sul vetro: i comandi restano qui e lo specchio si regola a parte. Il tasto <strong>P</strong> apre invece una finestrella sempre in primo piano, da tenere accanto alla webcam o sopra il programma con cui registri.</p>
<h2>Registrazione</h2>
<p>Il tasto <strong>R</strong> avvia e ferma la registrazione della voce, o di voce e webcam se lo scegli nelle impostazioni. Al termine il file arriva nella cartella Download.</p>
<h2>Telecomando</h2>
<p>In Impostazioni, alla voce Telecomando, compare un codice da inquadrare con il telefono: da lì avvii, fermi, cambi velocità e sposti il testo. Funzionano anche i telecomandi per presentazioni.</p>
<h2>Aspetto</h2>
<p>Carattere, colori, margini, indicatore di lettura e specchio si cambiano dalle Impostazioni, anche mentre il testo scorre: il tasto <strong>S</strong> le apre. Quando hai trovato la combinazione giusta, salvala come profilo e la richiami con un clic. Il tasto <strong>M</strong> specchia il testo, <strong>+</strong> e <strong>−</strong> cambiano la dimensione del carattere.</p>
<p>L’elenco completo dei comandi è nella Guida, in basso a sinistra nella libreria. Buona lettura.</p>`;

async function seed(force = false) {
  const seen = +localStorage.getItem('tp.seeded') || 0;
  if (!force && seen >= SEED_VERSION) return null;
  localStorage.setItem('tp.seeded', SEED_VERSION);
  const html = sanitizeHtml(WELCOME);
  const now = Date.now();
  // chi ha ancora lo script di benvenuto originale, mai toccato, lo riceve aggiornato
  const old = state.scripts.find(s => s.title === SEED_TITLE && (s.seed || s.created === s.updated));
  if (old) {
    Object.assign(old, { html, seed: SEED_VERSION, created: now, updated: now });
    delete old._text;
    await db.put('scripts', strip(old));
    return old;
  }
  const s = { ...newScriptObj(SEED_TITLE, html, null), seed: SEED_VERSION };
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
  s.updated = Date.now();
  await db.put('scripts', strip(s));
  syncSoon();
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
  syncSoon();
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
  syncSoon();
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
    { k: 'recRaw', t: 'check', label: 'Audio al naturale, senza i filtri da videochiamata' },
    { t: 'note', text: 'Al termine il file viene salvato nella cartella Download con il titolo dello script e l’ora. Il WAV è a 16 bit e occupa circa 6 MB al minuto in mono; il video usa sempre audio compresso.' }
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
    const fill = async () => {
      const mics = await listMics();
      input.replaceChildren(el('option', { value: '', text: 'Microfono predefinito' }),
        ...mics.map((m, i) => el('option', { value: m.deviceId, text: m.label || `Microfono ${i + 1}` })));
      input.value = S.get().recDevice;
      if (input.value !== S.get().recDevice) input.value = '';
    };
    input.addEventListener('change', () => change(input.value));
    input.addEventListener('pointerdown', fill, { once: true });
    controls.push(() => { if (!input.options.length) fill(); });
    return el('label', { class: 'fld' }, el('span', { text: def.label }), input);
  }
  if (def.t === 'profiles') {
    const box = el('div', { class: 'profiles' });
    const draw = st => {
      box.replaceChildren(
        ...(st.presets || []).map((p, i) => el('span', { class: 'profile' },
          el('button', { type: 'button', title: 'Applica questo profilo', text: p.name, onclick: () => { S.set({ ...p.values }); toast(`Profilo «${p.name}» applicato.`); } }),
          el('button', { type: 'button', class: 'x', title: 'Elimina il profilo', text: '×', onclick: () => S.set({ presets: S.get().presets.filter((_, k) => k !== i) }) }))),
        el('button', {
          type: 'button', class: 'btn small', text: 'Salva l’aspetto attuale come profilo…',
          onclick: async () => {
            const name = (await ask('Nome del profilo', '', 'per esempio: Podcast, Video con il vetro'))?.trim();
            if (!name) return;
            const cur = S.get();
            const values = Object.fromEntries(S.LOOK_KEYS.map(k => [k, cur[k]]));
            S.set({ presets: [...(cur.presets || []).filter(p => p.name !== name), { name, values }] });
            toast(`Profilo «${name}» salvato.`);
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
  $('#preview').hidden = prompter?.active || name !== 'look';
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

/* ================= Sincronizzazione ================= */
let syncTimer;

function initSync() {
  sync.onStatus(renderSyncStatus);
  sync.init().then(() => {
    if (sync.status === 'ready') sync.sync();
    else if (sync.status === 'needs-permission') {
      $('#toasts').append(el('div', { class: 'toast action', id: 'syncToast' },
        el('span', { text: `La sincronizzazione con «${sync.dir.name}» attende il tuo consenso.` }),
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
  const n = (k, one, many) => res[k] && (res[k] === 1 ? one : `${res[k]} ${many}`);
  const parts = [n('imported', '1 script nuovo', 'script nuovi'), n('updated', '1 aggiornato', 'aggiornati'), n('removed', '1 rimosso', 'rimossi'),
    n('conflicts', '1 in conflitto (conservate entrambe le versioni)', 'in conflitto (conservate entrambe le versioni)')].filter(Boolean);
  if (parts.length) toast('Sincronizzazione: ' + parts.join(', ') + '.');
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
  const fmt = new Intl.DateTimeFormat('it', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  const body = el('div', { class: 'syncbox' },
    el('p', { text: 'Scegli una cartella di questo PC che si trovi dentro OneDrive, Dropbox o Google Drive (per esempio OneDrive › Documenti › Gobbo). Gobbo vi salva ogni script come file e importa i documenti che vi trova; a portarli nel cloud e sugli altri computer pensa il programma del servizio, che deve essere installato sul PC.' }),
    linked && el('p', {}, 'Cartella collegata: ', el('strong', { text: sync.dir.name }), '. ',
      sync.status === 'needs-permission' ? 'In attesa del tuo consenso: premi «Sincronizza ora».'
        : last ? `Ultima sincronizzazione alle ${fmt.format(last.at)}: ${last.total ?? 0} script allineati.` : 'Non ancora sincronizzata in questa sessione.'),
    linked && last?.errors?.length ? el('ul', { class: 'errlist' }, last.errors.slice(0, 8).map(t => el('li', { text: t }))) : null,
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
      if (res) toast(`Cartella «${sync.dir.name}» collegata: ${res.total} script allineati.`);
    } catch (err) { if (err.name !== 'AbortError') toast('Impossibile collegare la cartella: ' + err.message, 'err'); }
  } else if (choice === 'now') {
    saveEditor.flush();
    $('#syncToast')?.remove();
    const res = await sync.sync(true);
    if (res && !res.errors.length) toast(`Sincronizzazione completata: ${res.total} script allineati.`);
    else if (res) toast('Sincronizzazione con errori: ' + res.errors[0], 'err', 7000);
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
  const k = id => (keys[id] || []).map(x => S.keyLabel(x)).join(' oppure ') || '—';
  const sec = (title, ...children) => el('section', {}, el('h3', { text: title }), ...children);
  const p = (...c) => el('p', {}, ...c);
  const li = items => el('ul', {}, items.map(t => el('li', {}, ...(Array.isArray(t) ? t : [t]))));
  const b = t => el('strong', { text: t });
  const kb = id => el('kbd', { text: k(id) });
  const rows = S.ACTIONS.map(([id, label]) => el('tr', {}, el('td', { text: label }),
    el('td', {}, (keys[id] || []).map(x => el('kbd', { text: S.keyLabel(x) })))));
  const sections = [
    sec('Per cominciare',
      p('Gobbo ha due schermate. La ', b('libreria'), ' raccoglie gli script, ordinati in cartelle, e li lascia scrivere e correggere. Il ', b('prompter'), ' li fa scorrere a tutto schermo per la lettura.'),
      li([
        ['Seleziona uno script e premi ', b('Avvia prompter'), ' (oppure Ctrl + Invio, o doppio clic sullo script).'],
        ['Premi ', kb('toggle'), ' per avviare e fermare lo scorrimento.'],
        ['Premi ', kb('exit'), ' per tornare alla libreria. Se rientri entro dieci minuti, il testo riparte dal punto in cui eri.']
      ])),
    sec('Scrivere e importare',
      li([
        ['Il testo si scrive o si incolla nell’editor e viene salvato da solo. I pulsanti sopra il testo danno grassetto, corsivo, sottolineato, evidenziatore; ', b('Sezione'), ' trasforma la riga in un titolo; ', b('Pulisci'), ' toglie la formattazione dai paragrafi selezionati.'],
        [b('Importa file'), ' accetta Word (.docx), testo (.txt), Markdown (.md), RTF, OpenDocument (.odt), PDF con testo selezionabile e HTML. Il vecchio formato .doc va prima salvato come .docx. Nei PDF i capoversi vengono ricostruiti e possono risultare imprecisi.'],
        [b('Importa cartella'), ' prende tutti i file di una cartella del PC; le sottocartelle diventano cartelle dell’app. Si possono anche trascinare file e cartelle sulla finestra.'],
        ['Uno script cambia cartella trascinandolo su di essa oppure dal menu ', b('Cartella'), ' sopra il testo. ', b('Duplica'), ', ', b('Esporta .txt'), ' ed ', b('Elimina'), ' stanno sulla stessa riga.'],
        ['I ', b('titoli di sezione'), ' sono punti di salto durante la lettura. Il testo tra ', b('[parentesi quadre]'), ' è una nota di regia: compare in un altro colore e lo scorrimento a voce non la attende.']
      ])),
    sec('Durante la lettura',
      li([
        ['Velocità: ', kb('faster'), ' e ', kb('slower'), '; a passi ampi con ', kb('fasterBig'), ' e ', kb('slowerBig'), '. Si può anche fare clic sul numero nella barra dei comandi e scriverlo.'],
        ['Spostamenti: ', kb('back'), ' e ', kb('forward'), ' per piccoli salti, ', kb('prevSection'), ' e ', kb('nextSection'), ' per le sezioni, ', kb('top'), ' e ', kb('end'), ' per inizio e fine.'],
        ['Con il mouse: la rotella sposta il testo, un clic avvia o ferma, il trascinamento lo fa scorrere a mano; un clic sulla barra sottile in alto porta a quel punto dello script.'],
        ['La barra dei comandi in basso scompare durante la lettura e torna muovendo il mouse; ', kb('hud'), ' la nasconde o la mostra del tutto.'],
        ['Cronometro, tempo rimanente e parole al minuto sono nella barra; ', kb('resetTimer'), ' azzera il cronometro.'],
        ['In ', b('Impostazioni › Scorrimento'), ' si regolano il passo dei tasti, il conto alla rovescia iniziale, la ripetizione a ciclo e si può calcolare la velocità dalla durata desiderata («Fai durare lo script»).']
      ])),
    sec('Scorrimento a voce',
      p('Con ', kb('voice'), ' (o il pulsante ', b('Voce'), ') il testo segue chi legge invece di scorrere a velocità fissa. In Impostazioni › Studio si sceglie fra due modi.'),
      li([
        [b('Segue le parole che leggo'), ': premi la barra spaziatrice e comincia a leggere. Il testo scorre in modo continuo alla tua andatura, rallenta e si ferma se taci o improvvisi, riprende quando torni sul testo. La «prontezza» regola quanto strettamente ti insegue: più bassa, più morbido.'],
        [b('Scorre mentre parlo'), ': il testo va alla velocità impostata finché sente la voce e si ferma nel silenzio. Non riconosce le parole, quindi non ti aspetta se improvvisi, ma funziona senza Internet e l’audio non lascia il PC. La sensibilità del microfono si regola nella stessa scheda.'],
        'Se ti sposti a mano, l’ascolto riparte dalla riga che sta sull’indicatore.',
        'La lingua di lettura si sceglie in Impostazioni › Studio.',
        'Per seguire le parole servono Edge o Chrome, un microfono e la connessione a Internet: l’audio viene interpretato dal servizio vocale del browser, non sul PC. Al primo uso il browser chiede il permesso per il microfono.',
        'Numeri e sigle vengono capiti comunque siano scritti: «2026», «duemilaventisei», «15%» e «UE» non fermano il testo.',
        'Funziona meglio con un microfono vicino e un ambiente silenzioso. Le parole straniere e i nomi propri rari possono non essere riconosciuti: il testo rallenta e riparte alle parole successive.'
      ])),
    sec('Più voci',
      li([
        ['Comincia ogni battuta con il nome in maiuscolo seguito dai due punti, per esempio ', b('PAOLO:'), ' oppure ', b('OSPITE 1:'), '. Ogni voce prende un colore; i paragrafi senza nome appartengono alla voce precedente.'],
        ['In ', b('Impostazioni › Studio'), ' si scelgono i colori, se colorare solo il nome o tutta la battuta, e qual è la propria voce: le altre vengono attenuate.']
      ])),
    sec('Secondo schermo',
      li([
        [kb('output'), ' (o il pulsante ', b('Schermo 2'), ') apre una finestra con il solo testo. Trascinala sull’altro monitor e premi F, o fai doppio clic, per lo schermo intero.'],
        'I comandi restano sulla finestra principale; i tasti funzionano da entrambe.',
        'Lo specchio del secondo schermo si regola a parte (Impostazioni › Studio): così chi comanda legge dritto e il vetro riceve il testo rovesciato.',
        'Se il browser chiede il permesso di gestire le finestre su più schermi, concedendolo la finestra nasce già sul secondo monitor.'
      ])),
    sec('Finestra flottante',
      li([
        [kb('pip'), ' (o il pulsante ', b('Flottante'), ') apre una finestrella che resta sempre sopra le altre applicazioni: va messa vicino alla webcam o sopra il programma con cui si registra.'],
        'Si ridimensiona trascinandone i bordi; la grandezza del testo al suo interno si regola in Impostazioni › Studio.',
        'Finché è aperta, il testo continua a scorrere anche se la finestra principale è coperta. Richiede Edge o Chrome.'
      ])),
    sec('Registrazione',
      li([
        [kb('record'), ' (o il pulsante ', b('Rec'), ') avvia e ferma la registrazione; un indicatore rosso in alto a destra mostra la durata.'],
        'In Impostazioni › Studio si sceglie se registrare solo l’audio o anche il video della webcam, quale microfono usare e se lasciare l’audio al naturale (consigliato per la voce) o applicare i filtri da videochiamata.',
        'Al termine il file viene salvato nella cartella Download con il titolo dello script, la data e l’ora. L’audio è un WAV non compresso a 16 bit, adatto al montaggio e alla masterizzazione (circa 6 MB al minuto in mono); in alternativa si può scegliere un file compresso, più piccolo. Il video è MP4 o WebM secondo il browser, con audio compresso.'
      ])),
    sec('Sincronizzazione con OneDrive, Dropbox e Google Drive',
      li([
        ['Premi ', b('Sincronizzazione'), ' e scegli una cartella del PC che si trovi dentro OneDrive, Dropbox o Google Drive. Il programma di quel servizio deve essere installato sul computer: è lui a portare i file nel cloud.'],
        'Ogni script viene salvato lì come file .html (si apre anche con Word e con il browser); ogni cartella dell’app diventa una sottocartella.',
        'I documenti che metti in quella cartella da qualunque dispositivo (.docx, .txt, .md e gli altri formati) compaiono in Gobbo. Non vengono mai modificati né cancellati: se cambi lo script in Gobbo, accanto nasce un .html con la versione nuova.',
        'Se lo stesso script viene modificato su due computer prima che si allineino, Gobbo conserva entrambe le versioni e ne segnala una come «copia in conflitto».',
        'L’allineamento avviene all’apertura, dopo ogni modifica e ogni cinque minuti; mai durante la lettura. Alla riapertura il browser può chiedere di confermare l’accesso alla cartella.',
        ['Per mettere al sicuro tutto in un solo file resta ', b('Backup e ripristino'), '.']
      ])),
    sec('Aspetto e profili',
      li([
        ['In ', b('Impostazioni › Aspetto'), ' (tasto ', kb('settings'), ' durante la lettura) si regolano carattere, dimensione, spessore, interlinea, allineamento, colori, margini, indicatore di lettura e specchio. Ogni valore si può trascinare o scrivere nella casella.'],
        [b('Profili di formato'), ': salva l’aspetto attuale con un nome e richiamalo con un clic, per esempio uno per il podcast e uno per il video con il vetro.'],
        ['Da tastiera: ', kb('fontUp'), ' e ', kb('fontDown'), ' per il carattere, ', kb('marginUp'), ' e ', kb('marginDown'), ' per i margini, ', kb('cueUp'), ' e ', kb('cueDown'), ' per l’altezza dell’indicatore, ', kb('mirror'), ' per lo specchio.']
      ])),
    sec('Telecomando',
      li([
        ['In ', b('Impostazioni › Telecomando'), ' attiva il collegamento e inquadra il codice con il telefono: si apre la pagina dei comandi. Serve Internet su entrambi i dispositivi; il collegamento è diretto e cifrato, senza server in mezzo.'],
        'Dal telefono si avvia e si ferma, si regolano velocità e carattere, si salta tra le sezioni, si attivano lo scorrimento a voce e la registrazione. Il testo che scorre è visibile anche sul telefono: trascinandolo lo si sposta a mano. Secondo schermo e finestra flottante si aprono solo dal PC, perché il browser lo consente soltanto a un gesto fatto lì.',
        'Dalla stessa scheda si apre un pannello dei comandi in un’altra finestra di questo PC, senza Internet.',
        'I telecomandi per presentazioni funzionano come una tastiera: di solito inviano Pag ↑ e Pag ↓, che puoi assegnare all’azione che preferisci.'
      ])),
    sec('Tutti i tasti',
      p('Ogni tasto si può cambiare in Impostazioni › Tasti: premi + accanto all’azione e poi il tasto desiderato.'),
      el('table', {}, rows)),
    sec('Installazione, aggiornamenti e dati',
      li([
        'Per avere Gobbo come programma di Windows: in Edge o Chrome usa l’icona di installazione nella barra dell’indirizzo, oppure il menu del browser (in Edge: App › Installa Gobbo). L’app installata funziona anche senza connessione.',
        'Gli aggiornamenti arrivano da soli: all’apertura l’app controlla se c’è una versione nuova e si ricarica; se la stai usando compare un avviso, mai durante la lettura. La versione si legge in «Informazioni su Gobbo».',
        'Script e impostazioni restano nel browser di questo PC. Cancellare i dati di navigazione del sito li elimina: usa la sincronizzazione o il backup per non perderli.'
      ]),
      el('p', {}, el('button', {
        class: 'btn small', type: 'button', text: 'Ricrea lo script di benvenuto',
        onclick: async () => {
          const s = await seed(true);
          $('#dlg').close();
          state.folder = 'all';
          renderFolders(); renderList(); selectScript(s.id);
          toast('Script di benvenuto aggiornato.');
        }
      })))
  ];
  const nav = el('nav', { class: 'help-nav' }, sections.map((s, i) => {
    s.id = 'help-' + i;
    return el('button', { type: 'button', text: s.querySelector('h3').textContent, onclick: () => s.scrollIntoView({ behavior: 'smooth', block: 'start' }) });
  }));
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
