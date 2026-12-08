import type { RecordedClip } from '../types/studio';

const DB_NAME = 'procam-reel-studio';
const CLIP_STORE = 'clips';
const CHUNK_STORE = 'chunks';
const DB_VERSION = 2;

let dbPromise: Promise<IDBDatabase> | null = null;

function openDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      dbPromise = null;
      reject(new Error('IndexedDB unavailable'));
      return;
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(CLIP_STORE)) {
        db.createObjectStore(CLIP_STORE, { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains(CHUNK_STORE)) {
        db.createObjectStore(CHUNK_STORE, { keyPath: ['clipId', 'seq'] });
      }
    };
    req.onsuccess = () => {
      const db = req.result;
      db.onversionchange = () => {
        db.close();
        dbPromise = null;
      };
      resolve(db);
    };
    req.onerror = () => {
      dbPromise = null;
      reject(req.error);
    };
    req.onblocked = () => {
      dbPromise = null;
      reject(new Error('IndexedDB blocked'));
    };
  });
  return dbPromise;
}

export async function putChunk(clipId: string, seq: number, blob: Blob): Promise<void> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(CHUNK_STORE, 'readwrite');
    tx.objectStore(CHUNK_STORE).put({ clipId, seq, blob });
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new Error('Chunk write aborted'));
  });
}

export async function getChunks(clipId: string): Promise<Blob[]> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(CHUNK_STORE, 'readonly');
    const range = IDBKeyRange.bound([clipId, 0], [clipId, Number.MAX_SAFE_INTEGER]);
    const req = tx.objectStore(CHUNK_STORE).getAll(range);
    req.onsuccess = () => {
      const rows = (req.result || []) as Array<{ seq: number; blob: Blob }>;
      rows.sort((a, b) => a.seq - b.seq);
      resolve(rows.map((r) => r.blob));
    };
    req.onerror = () => reject(req.error);
  });
}

export async function clearChunks(clipId: string): Promise<void> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(CHUNK_STORE, 'readwrite');
    const store = tx.objectStore(CHUNK_STORE);
    const range = IDBKeyRange.bound([clipId, 0], [clipId, Number.MAX_SAFE_INTEGER]);
    const req = store.getAllKeys(range);
    req.onsuccess = () => {
      (req.result || []).forEach((key) => store.delete(key));
    };
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function saveClip(clip: RecordedClip): Promise<void> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(CLIP_STORE, 'readwrite');
    tx.objectStore(CLIP_STORE).put(clip);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error || new Error('Clip save aborted'));
  });
}

export async function listClips(): Promise<RecordedClip[]> {
  try {
    const db = await openDb();
    return await new Promise((resolve, reject) => {
      const tx = db.transaction(CLIP_STORE, 'readonly');
      const req = tx.objectStore(CLIP_STORE).getAll();
      req.onsuccess = () => {
        const items = (req.result || []) as RecordedClip[];
        items.sort((a, b) => b.date - a.date);
        resolve(items);
      };
      req.onerror = () => reject(req.error);
    });
  } catch {
    return [];
  }
}

export async function deleteClipById(id: string): Promise<void> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(CLIP_STORE, 'readwrite');
    tx.objectStore(CLIP_STORE).delete(id);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function pruneOrphanedChunks(activeClipId: string | null, maxAgeMs = 3_600_000): Promise<number> {
  try {
    const db = await openDb();
    return await new Promise((resolve) => {
      const tx = db.transaction(CHUNK_STORE, 'readwrite');
      const store = tx.objectStore(CHUNK_STORE);
      const req = store.getAllKeys();
      let removed = 0;
      const now = Date.now();
      req.onsuccess = () => {
        const keys = (req.result || []) as Array<[string, number]>;
        for (const key of keys) {
          const clipId = Array.isArray(key) ? String(key[0] || '') : '';
          if (!clipId || clipId === activeClipId) continue;
          const tsPrefix = Number(clipId.split('-')[0]);
          if (Number.isFinite(tsPrefix) && tsPrefix > 0 && now - tsPrefix > maxAgeMs) {
            store.delete(key);
            removed += 1;
          }
        }
      };
      tx.oncomplete = () => resolve(removed);
      tx.onerror = () => resolve(0);
      tx.onabort = () => resolve(0);
    });
  } catch {
    return 0;
  }
}
