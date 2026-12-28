/** @type {Promise<IDBDatabase> | undefined} */
let opening;

function openStore() {
  if (!opening) {
    opening = new Promise((resolve, reject) => {
      const request = indexedDB.open("searchingfortruth_study_passages", 1);
      request.onupgradeneeded = () => request.result.createObjectStore("plans");
      request.onsuccess = () => {
        const db = request.result;
        db.onversionchange = () => {
          db.close();
          opening = undefined;
        };
        resolve(db);
      };
      request.onerror = () => reject(request.error);
    }).catch((error) => {
      opening = undefined;
      throw error;
    });
  }
  return opening;
}

/** @param {IDBTransactionMode} mode @param {(store: IDBObjectStore) => IDBRequest} action */
async function useStore(mode, action) {
  const db = await openStore();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction("plans", mode);
    const request = action(transaction.objectStore("plans"));
    transaction.oncomplete = () => resolve(request.result);
    transaction.onabort = () => reject(transaction.error || request.error);
  });
}

export function readStudyPassages(id) {
  return useStore("readonly", (store) => store.get(id));
}

export function saveStudyPassages(id, passages) {
  return useStore("readwrite", (store) => store.put(passages, id));
}

export function deleteStudyPassages(id) {
  return useStore("readwrite", (store) => store.delete(id));
}

export function clearStudyPassages() {
  return useStore("readwrite", (store) => store.clear());
}
