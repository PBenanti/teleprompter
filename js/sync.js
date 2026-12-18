// Sincronizzazione con una cartella del PC.
// Scegliendo una cartella che sta dentro OneDrive, Dropbox o Google Drive, il programma
// di quel servizio la tiene allineata con il cloud e con gli altri computer: Gobbo deve
// solo leggere e scrivere file lì dentro.
//
// Regole:
//  - ogni script è un file; le sottocartelle corrispondono alle cartelle dell'app;
//  - i file scritti da Gobbo sono .html (aprono anche in Word e nel browser);
//  - i file di altri programmi (.docx, .txt, .md, .rtf, .odt, .pdf) vengono importati e mai
//    modificati né cancellati: se lo script viene cambiato in Gobbo, nasce un .html accanto;
//  - le cancellazioni viaggiano in un piccolo registro (gobbo-sync.json), così un file
//    eliminato su un PC non «resuscita» da un altro.
import { importFile, isSupported, extOf } from './importers.js';
import { sanitizeHtml, escapeHtml, safeFilename, uid } from './util.js';
import * as db from './store.js';
import { tr } from './i18n.js';

export const syncSupported = 'showDirectoryPicker' in globalThis;
const MANIFEST = 'gobbo-sync.json';
const SEP = ' / ';

export class FolderSync {
  constructor(ctx) {
    this.ctx = ctx;           // { state, ensureFolder, folderName, changed() }
    this.dir = null;
    this.status = 'off';      // off | needs-permission | ready | syncing | error
    this.last = null;         // esito dell'ultima sincronizzazione
    this.listeners = new Set();
    this.busy = null;
  }

  onStatus(fn) { this.listeners.add(fn); }
  _set(status, detail) { this.status = status; this.detail = detail || ''; this.listeners.forEach(fn => fn(this)); }

  /* ---------- Collegamento ---------- */
  async init() {
    if (!syncSupported) return;
    this.dir = await db.kvGet('syncDir').catch(() => null);
    if (!this.dir) return;
    const perm = await this._perm(false);
    this._set(perm === 'granted' ? 'ready' : 'needs-permission');
  }

  async _perm(ask) {
    try {
      const opts = { mode: 'readwrite' };
      let p = await this.dir.queryPermission(opts);
      if (p !== 'granted' && ask) p = await this.dir.requestPermission(opts);
      return p;
    } catch { return 'denied'; }
  }

  async link() {
    const dir = await globalThis.showDirectoryPicker({ id: 'gobbo-sync', mode: 'readwrite' });
    this.dir = dir;
    await db.kvSet('syncDir', dir);
    this._set('ready');
    return this.sync(true);
  }

  async unlink() {
    this.dir = null;
    await db.kvDel('syncDir');
    await db.kvDel('syncPending');
    const linked = this.ctx.state.scripts.filter(s => s.sync);
    linked.forEach(s => { delete s.sync; });
    if (linked.length) await db.putMany('scripts', linked.map(strip));
    this.last = null;
    this._set('off');
  }

  // Da chiamare quando uno script collegato viene eliminato nell'app.
  async noteDeleted(script) {
    if (!script.sync || !this.dir) return;
    const pending = (await db.kvGet('syncPending')) || [];
    pending.push({ path: script.sync.path, mtime: script.sync.mtime });
    await db.kvSet('syncPending', pending);
  }

  /* ---------- File ---------- */
  async _scan(dir, prefix = '', depth = 0, out = new Map()) {
    for await (const [name, handle] of dir.entries()) {
      if (/^(\.|~\$)/.test(name) || name === MANIFEST) continue;
      if (handle.kind === 'directory') {
        if (depth < 4) await this._scan(handle, prefix + name + '/', depth + 1, out);
      } else if (isSupported(name)) {
        const file = await handle.getFile();
        out.set(prefix + name, { path: prefix + name, name, handle, file, mtime: file.lastModified, dir, own: /\.html?$/i.test(name) });
      }
    }
    return out;
  }

  async _dirFor(path, create) {
    let d = this.dir;
    for (const part of path.split('/').slice(0, -1)) d = await d.getDirectoryHandle(part, { create });
    return d;
  }

  async _write(path, text) {
    const d = await this._dirFor(path, true);
    const fh = await d.getFileHandle(path.split('/').pop(), { create: true });
    const w = await fh.createWritable();
    await w.write(text);
    await w.close();
    return (await fh.getFile()).lastModified;
  }

  async _remove(path) {
    try {
      const d = await this._dirFor(path, false);
      await d.removeEntry(path.split('/').pop());
    } catch { /* già assente */ }
  }

  async _readManifest() {
    try {
      const fh = await this.dir.getFileHandle(MANIFEST);
      const data = JSON.parse(await (await fh.getFile()).text());
      return { v: 1, deleted: data.deleted && typeof data.deleted === 'object' ? data.deleted : {} };
    } catch { return { v: 1, deleted: {} }; }
  }

  _pathFor(script, taken) {
    const folder = script.folderId ? this.ctx.folderName(script.folderId) : '';
    const dirs = folder ? folder.split(SEP).map(p => safeFilename(p)).join('/') + '/' : '';
    const base = dirs + safeFilename(script.title);
    let path = base + '.html';
    for (let n = 2; taken.has(path.toLowerCase()); n++) path = `${base} (${n}).html`;
    return path;
  }

  /* ---------- Sincronizzazione ---------- */
  sync(askPermission = false) {
    this.busy ??= this._sync(askPermission).finally(() => { this.busy = null; });
    return this.busy;
  }

  async _sync(ask) {
    if (!this.dir) return null;
    if ((await this._perm(ask)) !== 'granted') { this._set('needs-permission'); return null; }
    this._set('syncing');
    const { state } = this.ctx;
    const res = { imported: 0, updated: 0, written: 0, removed: 0, conflicts: 0, errors: [] };
    try {
      const files = await this._scan(this.dir);
      const man = await this._readManifest();
      let manDirty = false;
      const dirtyScripts = new Set();
      const byPath = new Map(state.scripts.filter(s => s.sync).map(s => [s.sync.path, s]));

      // 1. cancellazioni fatte qui dall'ultima volta
      const pending = (await db.kvGet('syncPending')) || [];
      for (const p of pending) {
        const f = files.get(p.path);
        if (f && f.own) { await this._remove(p.path); files.delete(p.path); res.removed++; }
        man.deleted[p.path] = f ? f.mtime : (p.mtime || Date.now());
        manDirty = true;
      }
      if (pending.length) await db.kvDel('syncPending');

      // 2. dal disco all'app
      for (const f of files.values()) {
        const tomb = man.deleted[f.path];
        if (tomb != null) {
          if (f.mtime <= tomb + 2000) { // eliminato altrove (o file originale ormai superato)
            const s = byPath.get(f.path);
            if (s && s.updated <= s.sync.at) { await this._dropScript(s); byPath.delete(f.path); res.removed++; }
            else if (s) { delete s.sync; dirtyScripts.add(s); byPath.delete(f.path); }
            if (f.own) await this._remove(f.path);
            continue;
          }
          delete man.deleted[f.path]; manDirty = true; // modificato dopo la cancellazione: torna valido
        }
        const s = byPath.get(f.path);
        if (s && f.mtime <= s.sync.mtime + 1500) continue; // invariato
        try {
          const parsed = await this._parse(f);
          // stesso script già presente qui e mai collegato (per esempio quello di benvenuto): lo si aggancia
          const twin = !s && state.scripts.find(x => !x.sync && x.title === parsed.title && x.html === parsed.html);
          if (twin) {
            twin.sync = { path: f.path, mtime: f.mtime, at: Date.now() };
            twin.updated = Math.min(twin.updated, twin.sync.at);
            dirtyScripts.add(twin);
          } else if (!s) {
            const dirPath = f.path.split('/').slice(0, -1).join(SEP);
            const folder = dirPath ? await this.ctx.ensureFolder(dirPath) : null;
            const now = Date.now();
            const ns = { id: uid(), title: parsed.title, html: parsed.html, folderId: folder ? folder.id : null, created: now, updated: now, sync: { path: f.path, mtime: f.mtime, at: now } };
            if (parsed.target) ns.target = parsed.target;
            state.scripts.push(ns);
            dirtyScripts.add(ns);
            res.imported++;
          } else {
            if (s.updated > s.sync.at && s.html !== parsed.html) {
              // modificato sia qui sia altrove: si tengono entrambe le versioni
              const now = Date.now();
              const copy = { id: uid(), title: tr('{t} (copia in conflitto)', { t: s.title }), html: s.html, folderId: s.folderId, created: now, updated: now };
              state.scripts.push(copy);
              dirtyScripts.add(copy);
              res.conflicts++;
            }
            const now = Date.now();
            s.html = parsed.html;
            if (f.own) s.title = parsed.title;
            if (parsed.target !== undefined) { if (parsed.target) s.target = parsed.target; else delete s.target; }
            delete s._text;
            s.updated = now;
            s.sync = { path: f.path, mtime: f.mtime, at: now };
            dirtyScripts.add(s);
            res.updated++;
          }
        } catch (err) { res.errors.push(`${f.path}: ${err.message || err}`); }
      }

      // 3. script collegati il cui file non c'è più
      for (const [path, s] of byPath) {
        if (files.has(path)) continue;
        if (man.deleted[path] != null && s.updated <= s.sync.at) { await this._dropScript(s); res.removed++; }
        else { delete s.sync; dirtyScripts.add(s); } // verrà riscritto: nessuna perdita per un file sparito per errore
      }

      // 4. dall'app al disco
      const taken = new Set([...files.keys()].map(p => p.toLowerCase()));
      for (const s of state.scripts) {
        if (!s.html) continue;
        const own = s.sync && /\.html?$/i.test(s.sync.path);
        const changed = !s.sync || s.updated > s.sync.at;
        let wanted = null;
        if (own) {
          taken.delete(s.sync.path.toLowerCase());
          wanted = this._pathFor(s, taken);
          taken.add(s.sync.path.toLowerCase());
        }
        const moved = own && wanted.toLowerCase() !== s.sync.path.toLowerCase();
        if (!changed && !moved) continue;
        try {
          const old = s.sync;
          const path = own ? wanted : this._pathFor(s, taken);
          const mtime = await this._write(path, fileHtml(s));
          taken.add(path.toLowerCase());
          if (old && old.path !== path) {
            if (/\.html?$/i.test(old.path)) await this._remove(old.path);
            man.deleted[old.path] = files.get(old.path)?.mtime ?? Date.now(); // l'originale non viene più importato
            manDirty = true;
          }
          if (man.deleted[path] != null) { delete man.deleted[path]; manDirty = true; }
          s.sync = { path, mtime, at: Date.now() };
          dirtyScripts.add(s);
          res.written++;
        } catch (err) { res.errors.push(`${s.title}: ${err.message || err}`); }
      }

      if (manDirty) {
        // il registro non cresce all'infinito: si tengono le voci dell'ultimo anno
        const limit = Date.now() - 365 * 864e5;
        for (const [k, v] of Object.entries(man.deleted)) if (v < limit) delete man.deleted[k];
        await this._write(MANIFEST, JSON.stringify(man, null, 1));
      }
      const live = [...dirtyScripts].filter(s => state.scripts.includes(s));
      if (live.length) await db.putMany('scripts', live.map(strip));
      res.at = Date.now();
      res.total = state.scripts.filter(s => s.sync).length;
      this.last = res;
      this._set(res.errors.length ? 'error' : 'ready', res.errors[0]);
      if (res.imported || res.updated || res.removed || res.conflicts) this.ctx.changed(res);
      return res;
    } catch (err) {
      this.last = { ...res, at: Date.now(), errors: [String(err.message || err)] };
      this._set('error', String(err.message || err));
      return this.last;
    }
  }

  async _parse(f) {
    if (f.own) {
      const text = await f.file.text();
      const doc = new DOMParser().parseFromString(text, 'text/html');
      const html = sanitizeHtml(doc.body ? doc.body.innerHTML : text);
      if (!html) throw new Error(tr('file vuoto'));
      const fromGobbo = doc.querySelector('meta[name="generator"]')?.content === 'Gobbo';
      const title = (fromGobbo && doc.title.trim()) || f.name.replace(/\.html?$/i, '');
      const target = fromGobbo ? parseInt(doc.querySelector('meta[name="gobbo-target"]')?.content, 10) || null : undefined;
      return { title, html, target };
    }
    return importFile(f.file);
  }

  async _dropScript(s) {
    const { state } = this.ctx;
    state.scripts = state.scripts.filter(x => x !== s);
    await db.del('scripts', s.id);
  }
}

const strip = s => { const { _text, ...rest } = s; return rest; };

function fileHtml(s) {
  return `<!DOCTYPE html>\n<html lang="it">\n<head>\n<meta charset="utf-8">\n<meta name="generator" content="Gobbo">\n<title>${escapeHtml(s.title || 'Senza titolo')}</title>\n${s.target ? `<meta name="gobbo-target" content="${s.target}">\n` : ''}` +
    `<style>body{font:18px/1.6 Georgia,serif;max-width:42em;margin:2em auto;padding:0 1em}h1,h2,h3{font-family:Segoe UI,Arial,sans-serif}</style>\n</head>\n<body>\n${s.html.replace(/<\/(p|h[1-3]|ul|ol)>/g, '</$1>\n')}</body>\n</html>\n`;
}
export { extOf };
