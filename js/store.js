// Archivio locale: cartelle e script in IndexedDB (restano nel browser di questo PC).

const DB_NAME = 'teleprompter';
const DB_VERSION = 1;
let dbPromise;

function open() {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains('folders')) db.createObjectStore('folders', { keyPath: 'id' });
        if (!db.objectStoreNames.contains('scripts')) {
          db.createObjectStore('scripts', { keyPath: 'id' }).createIndex('folderId', 'folderId');
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }
  return dbPromise;
}

async function tx(store, mode, fn) {
  const db = await open();
  return new Promise((resolve, reject) => {
    const t = db.transaction(store, mode);
    const result = fn(t.objectStore(store));
    t.oncomplete = () => resolve(result && 'result' in result ? result.result : undefined);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error);
  });
}

export const getAll = store => tx(store, 'readonly', s => s.getAll());
export const put = (store, obj) => tx(store, 'readwrite', s => s.put(obj));
export const del = (store, id) => tx(store, 'readwrite', s => s.delete(id));
export const putMany = (store, list) => tx(store, 'readwrite', s => { list.forEach(o => s.put(o)); });
export const clear = store => tx(store, 'readwrite', s => s.clear());

// Chiede al browser di non cancellare i dati quando lo spazio scarseggia.
export function persist() {
  return navigator.storage?.persist?.().catch(() => false);
}
