/**
 * Optional persistence of the latest media file in IndexedDB.
 * Limit: 200 MB per file (configurable in config.js).
 */

import { MAX_MEDIA_BYTES, STORAGE_KEYS } from '../config.js';

const DB_NAME = STORAGE_KEYS.mediaDb;
const DB_VERSION = 1;
const STORE_NAME = 'media';
const LAST_KEY = 'last';

/** @type {Promise<IDBDatabase>|null} */
let dbPromise = null;

/**
 * Opens (or creates) the database.
 * @returns {Promise<IDBDatabase>}
 */
function openDatabase() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    if (!('indexedDB' in window)) {
      reject(new Error('IndexedDB is unavailable in this browser.'));
      return;
    }
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.createObjectStore(STORE_NAME);
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => {
      dbPromise = null;
      reject(request.error || new Error('Could not open IndexedDB.'));
    };
    request.onblocked = () => {
      dbPromise = null;
      reject(new Error('IndexedDB is blocked by another tab.'));
    };
  });
  return dbPromise;
}

/**
 * Runs an operation on the `media` store.
 * @template T
 * @param {IDBTransactionMode} mode
 * @param {(store: IDBObjectStore) => IDBRequest<T>} operation
 * @returns {Promise<T>}
 */
async function runRequest(mode, operation) {
  const db = await openDatabase();
  return new Promise((resolve, reject) => {
    let request;
    const transaction = db.transaction(STORE_NAME, mode);
    try {
      request = operation(transaction.objectStore(STORE_NAME));
    } catch (error) {
      reject(error);
      return;
    }
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error('IndexedDB request failed.'));
    transaction.onabort = () => reject(transaction.error || new Error('Transaction aborted.'));
  });
}

/**
 * Saves the latest media file if it is within the size limit.
 * @param {File} file
 * @returns {Promise<{saved: boolean, reason?: string, size: number}>}
 */
export async function saveMediaFile(file) {
  if (!file) return { saved: false, reason: 'missing', size: 0 };
  if (file.size > MAX_MEDIA_BYTES) {
    return { saved: false, reason: 'too-large', size: file.size };
  }
  try {
    const record = {
      name: file.name || 'media',
      type: file.type || 'application/octet-stream',
      size: file.size,
      lastModified: file.lastModified || Date.now(),
      savedAt: Date.now(),
      blob: file,
    };
    await runRequest('readwrite', (store) => store.put(record, LAST_KEY));
    return { saved: true, size: file.size };
  } catch (error) {
    return { saved: false, reason: 'error', size: file.size, error: /** @type {Error} */ (error) };
  }
}

/**
 * Retrieves the latest saved media file.
 * @returns {Promise<{file: File, name: string, size: number, savedAt: number}|null>}
 */
export async function getSavedMedia() {
  try {
    const record = await runRequest('readonly', (store) => store.get(LAST_KEY));
    if (!record || !record.blob) return null;
    const file = new File([record.blob], record.name || 'media', {
      type: record.type || 'application/octet-stream',
      lastModified: record.lastModified || Date.now(),
    });
    return {
      file,
      name: record.name || file.name,
      size: record.size || file.size,
      savedAt: record.savedAt || 0,
    };
  } catch (error) {
    return null;
  }
}

/**
 * Returns metadata for the stored media file.
 * @returns {Promise<{name: string, size: number, savedAt: number, type: string}|null>}
 */
export async function getSavedMediaInfo() {
  try {
    const record = await runRequest('readonly', (store) => store.get(LAST_KEY));
    if (!record) return null;
    return {
      name: record.name || 'media',
      size: Number(record.size) || 0,
      savedAt: Number(record.savedAt) || 0,
      type: record.type || '',
    };
  } catch (error) {
    return null;
  }
}

/**
 * Deletes the stored media file.
 * @returns {Promise<boolean>}
 */
export async function deleteSavedMedia() {
  try {
    await runRequest('readwrite', (store) => store.delete(LAST_KEY));
    return true;
  } catch (error) {
    return false;
  }
}
