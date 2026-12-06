// The extension's IndexedDB database: evidence files and drafts. IndexedDB survives service
// worker restarts and is not held to storage.local's 10 MB quota.

const VERSION = 2;
let dbPromise = null;

function open() {
  dbPromise ??= new Promise((resolve, reject) => {
    const req = indexedDB.open('scopedown', VERSION);
    req.onupgradeneeded = () => {
      const d = req.result;
      if (!d.objectStoreNames.contains('files')) d.createObjectStore('files', { keyPath: 'id' });
      if (!d.objectStoreNames.contains('drafts')) d.createObjectStore('drafts', { keyPath: 'id' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => {
      dbPromise = null;
      reject(req.error);
    };
  });
  return dbPromise;
}

// Runs fn on one object store in one transaction and resolves with the request's result once
// the transaction commits. fn may return nothing, for a transaction of several writes.
export async function tx(store, mode, fn) {
  const d = await open();
  return new Promise((resolve, reject) => {
    const t = d.transaction(store, mode);
    const request = fn(t.objectStore(store));
    // A get for a missing id has result undefined; that is the answer, not the request itself.
    t.oncomplete = () => resolve(request?.result);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error || new Error('The browser aborted a ScopeDown storage write, for example because the disk is full.'));
  });
}
