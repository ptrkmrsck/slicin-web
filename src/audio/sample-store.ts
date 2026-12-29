// IndexedDB persistence for the active sample buffer so page refreshes keep
// the user's loaded, resampled, captured, or normalized audio.

import type { LoadedSampleInfo } from './engine';

const DB_NAME = 'slicin_sample_db';
const DB_VERSION = 1;
const STORE_NAME = 'samples';
const ACTIVE_KEY = 'active';

// In-memory cache for instant zero-latency sharing when switching between slicin & keyin
let memorySample: LoadedSampleInfo | null = null;

interface StoredSampleRecord {
  name: string;
  durationMs: number;
  sampleRate: number;
  channels: ArrayBuffer[];
}

function openDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_NAME)) {
          db.createObjectStore(STORE_NAME);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

export async function saveSampleToStore(info: LoadedSampleInfo): Promise<void> {
  memorySample = info;
  const db = await openDb();
  if (!db) return;
  try {
    const record: StoredSampleRecord = {
      name: info.name,
      durationMs: info.durationMs,
      sampleRate: info.sampleRate,
      channels: info.channels.map((ch) =>
        ch.buffer.slice(ch.byteOffset, ch.byteOffset + ch.byteLength) as ArrayBuffer
      ),
    };
    await new Promise<void>((resolve) => {
      const tx = db.transaction(STORE_NAME, 'readwrite');
      tx.objectStore(STORE_NAME).put(record, ACTIVE_KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    });
  } catch {
    // Ignore storage/quota errors
  } finally {
    db.close();
  }
}

export async function loadSampleFromStore(): Promise<LoadedSampleInfo | null> {
  if (memorySample) return memorySample;
  const db = await openDb();
  if (!db) return null;
  try {
    const record = await new Promise<StoredSampleRecord | undefined>((resolve) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const req = tx.objectStore(STORE_NAME).get(ACTIVE_KEY);
      req.onsuccess = () => resolve(req.result as StoredSampleRecord | undefined);
      req.onerror = () => resolve(undefined);
    });
    if (!record || !Array.isArray(record.channels) || record.channels.length === 0) {
      return null;
    }
    if (record.name === 'starter_slicin_120bpm.wav' || record.name === 'starter_slodance_120bpm.wav') {
      return null;
    }
    const channels = record.channels.map((ab) => new Float32Array(ab));
    if (channels[0].length === 0) return null;
    const loaded: LoadedSampleInfo = {
      name: record.name,
      durationMs: record.durationMs,
      sampleRate: record.sampleRate,
      channels,
    };
    memorySample = loaded;
    return loaded;
  } catch {
    return null;
  } finally {
    db.close();
  }
}
