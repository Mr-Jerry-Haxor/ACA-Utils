export async function workbookStorage(scope, snapshot) {
  const db = await new Promise((resolve, reject) => {
    const request = indexedDB.open('aca-gsep-workbook', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('worksheets');
    request.onerror = () => reject(request.error);
    request.onsuccess = () => resolve(request.result);
  });
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction('worksheets', snapshot ? 'readwrite' : 'readonly');
      const store = tx.objectStore('worksheets');
      const request = snapshot ? store.put(snapshot, scope) : store.get(scope);
      tx.oncomplete = () => resolve(request.result);
      tx.onabort = () => reject(tx.error ?? new Error('Workbook storage was interrupted.'));
    });
  } finally {
    db.close();
  }
}


export async function workbookStorageBatch(entries) {
  const db = await new Promise((resolve, reject) => {
    const request = indexedDB.open('aca-gsep-workbook', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('worksheets');
    request.onerror = () => reject(request.error);
    request.onsuccess = () => resolve(request.result);
  });
  try {
    await new Promise((resolve, reject) => {
      const tx = db.transaction('worksheets', 'readwrite');
      const store = tx.objectStore('worksheets');
      for (const [key, value] of entries) {
        if (value === null) store.delete(key);
        else store.put(value, key);
      }
      tx.oncomplete = resolve;
      tx.onabort = () => reject(tx.error ?? new Error('Workbook update was interrupted.'));
    });
  } finally { db.close(); }
}
