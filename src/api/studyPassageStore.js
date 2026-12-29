const PASSAGES = "plans";
const METADATA = "planMetadata";
const MIGRATION = 0;

/** @type {Promise<IDBDatabase> | undefined} */
let opening;

function openStore() {
  if (!opening) {
    opening = new Promise((resolve, reject) => {
      const request = indexedDB.open("searchingfortruth_study_passages", 2);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(PASSAGES)) db.createObjectStore(PASSAGES);
        db.createObjectStore(METADATA);
      };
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

/** @param {string[]} stores @param {IDBTransactionMode} mode
 * @param {(tx: IDBTransaction, setResult: (value: any) => void, abort: (error: Error) => void) => void} action
 */
async function transact(stores, mode, action) {
  const db = await openStore();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(stores, mode);
    let result;
    let failure;
    tx.oncomplete = () => resolve(result);
    tx.onabort = () => reject(failure || tx.error || new Error("The study storage transaction was interrupted."));
    action(tx, (value) => { result = value; }, (error) => {
      failure = error;
      tx.abort();
    });
  });
}

/** @param {string} name @param {IDBTransactionMode} mode @param {(store: IDBObjectStore) => IDBRequest} action */
function useStore(name, mode, action) {
  return transact([name], mode, (tx, setResult) => {
    const request = action(tx.objectStore(name));
    request.onsuccess = () => setResult(request.result);
  });
}

// Commit both lists before the caller removes legacy copies. Version 1 already
// stored some generated passages here, so preserve those if they exist.
export function migrateStudyPlans(legacyPlans, legacyPassages) {
  const byPlan = new Map();
  for (const verse of legacyPassages) {
    const group = byPlan.get(verse.plan_id) || [];
    group.push(verse);
    byPlan.set(verse.plan_id, group);
  }
  return transact([METADATA, PASSAGES], "readwrite", (tx, setResult) => {
    const metadata = tx.objectStore(METADATA);
    const passages = tx.objectStore(PASSAGES);
    const check = metadata.get(MIGRATION);
    check.onsuccess = () => {
      if (check.result) {
        setResult(false);
        return;
      }
      for (const plan of legacyPlans) {
        metadata.put(plan, plan.id);
        const legacy = byPlan.get(plan.id);
        if (!legacy?.length) continue;
        const saved = passages.get(plan.id);
        saved.onsuccess = () => {
          if (saved.result === undefined) passages.put(legacy, plan.id);
        };
      }
      metadata.put(true, MIGRATION);
      setResult(true);
    };
  });
}

export function listStudyPlans() {
  return useStore(METADATA, "readonly", (store) => store.getAll()).then((rows) => rows.filter((row) => row !== true));
}

export function readStudyPlan(id) {
  return useStore(METADATA, "readonly", (store) => store.get(id)).then((record) => record === true ? undefined : record);
}

export function createStudyPlan(record) {
  return useStore(METADATA, "readwrite", (store) => store.add(record, record.id));
}

// Apply updates and deletions to the latest record in the same transaction.
export function changeStudyPlan(id, change) {
  return transact([METADATA, PASSAGES], "readwrite", (tx, setResult, abort) => {
    const metadata = tx.objectStore(METADATA);
    const request = metadata.get(id);
    request.onsuccess = () => {
      try {
        const updated = change(request.result === true ? undefined : request.result);
        if (updated) metadata.put(updated, id);
        else {
          metadata.delete(id);
          tx.objectStore(PASSAGES).delete(id);
        }
        setResult(updated);
      } catch (error) {
        abort(error);
      }
    };
  });
}

export function readStudyPassages(id) {
  return useStore(PASSAGES, "readonly", (store) => store.get(id));
}

export function saveStudyPassages(id, passages, missingPlan) {
  return transact([METADATA, PASSAGES], "readwrite", (tx, _setResult, abort) => {
    const request = tx.objectStore(METADATA).get(id);
    request.onsuccess = () => {
      if (!request.result || request.result === true) {
        abort(missingPlan());
        return;
      }
      tx.objectStore(PASSAGES).put(passages, id);
    };
  });
}

export function clearStudyPassages() {
  return transact([METADATA, PASSAGES], "readwrite", (tx) => {
    const metadata = tx.objectStore(METADATA);
    metadata.clear();
    metadata.put(true, MIGRATION);
    tx.objectStore(PASSAGES).clear();
  });
}
