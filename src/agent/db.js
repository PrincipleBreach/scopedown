// The extension's IndexedDB database: evidence files and drafts. IndexedDB survives service
// worker restarts and is not held to storage.local's 10 MB quota.

// Keeps one connection to a database and hands out transactions on it. The browser can close a
// connection at any time (it cleared the site's storage, or found the files damaged). A closed one
// throws on every use, so it is dropped and the database is opened again.
export function database(name, version, upgrade) {
  let opening = null;
  const open = () => {
    opening ??= new Promise((resolve, reject) => {
      const req = indexedDB.open(name, version);
      req.onupgradeneeded = () => upgrade(req.result);
      req.onsuccess = () => {
        const d = req.result;
        const drop = () => { opening = null; };
        d.onclose = drop;
        d.onversionchange = () => { drop(); d.close(); };
        resolve(d);
      };
      req.onerror = () => {
        opening = null;
        reject(req.error);
      };
    });
    return opening;
  };
  return async function transaction(store, mode = 'readonly') {
    const used = open();
    try {
      return (await used).transaction(store, mode);
    } catch (e) {
      // Nothing ran yet: transaction() itself refused, so a second try cannot repeat a write.
      if (e?.name !== 'InvalidStateError') throw e;
      if (opening === used) opening = null;
      return (await open()).transaction(store, mode);
    }
  };
}

const transaction = database('scopedown', 2, (d) => {
  if (!d.objectStoreNames.contains('files')) d.createObjectStore('files', { keyPath: 'id' });
  if (!d.objectStoreNames.contains('drafts')) d.createObjectStore('drafts', { keyPath: 'id' });
});

// Runs fn on one object store in one transaction and resolves with the request's result once
// the transaction commits. fn may return nothing, for a transaction of several writes.
export async function tx(store, mode, fn) {
  const t = await transaction(store, mode);
  return new Promise((resolve, reject) => {
    const request = fn(t.objectStore(store));
    // A get for a missing id has result undefined; that is the answer, not the request itself.
    t.oncomplete = () => resolve(request?.result);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error || new Error('The browser aborted a ScopeDown storage write, for example because the disk is full.'));
  });
}
