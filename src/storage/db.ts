import { openDB, type DBSchema, type IDBPDatabase } from 'idb';
import { DEFAULT_BODY_PROFILES, STARTER_GARMENTS } from '@/types/defaults';
import {
  clampBodyProfile,
  type BodyProfile,
  type GarmentCategory,
  type GarmentItem,
  type OutfitLook,
  type OutfitSlotName,
} from '@/types/domain';

export interface StoredBlobRecord {
  key: string;
  blob: Blob;
  mimeType: string;
  byteSize: number;
  createdAt: number;
}

export interface StudioRenderRecord {
  hash: string;
  blobKey: string;
  blueprintBlobKey: string;
  meshBlobKey?: string;
  meshProvider?: string;
  createdAt: number;
  viewAngle: 'front' | 'three_quarter' | 'side' | 'back';
  provider: string;
  model: string;
  outfitSummary: string;
}

interface AtelierDBSchema extends DBSchema {
  profiles: {
    key: string;
    value: BodyProfile;
  };
  garments: {
    key: string;
    value: GarmentItem;
    indexes: {
      'by-category': GarmentCategory;
      'by-brand': string;
      'by-created': number;
    };
  };
  outfits: {
    key: string;
    value: OutfitLook;
    indexes: {
      'by-updated': number;
    };
  };
  blobs: {
    key: string;
    value: StoredBlobRecord;
  };
  studioRenders: {
    key: string;
    value: StudioRenderRecord;
    indexes: {
      'by-created': number;
    };
  };
}

export const DB_NAME = 'atelier-3d-db';
export const DB_VERSION = 2;

let dbPromise: Promise<IDBPDatabase<AtelierDBSchema>> | null = null;

export function getAtelierDb(): Promise<IDBPDatabase<AtelierDBSchema>> {
  if (!dbPromise) {
    dbPromise = openDB<AtelierDBSchema>(DB_NAME, DB_VERSION, {
      upgrade(db) {
        if (!db.objectStoreNames.contains('profiles')) {
          db.createObjectStore('profiles', { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains('garments')) {
          const store = db.createObjectStore('garments', { keyPath: 'id' });
          store.createIndex('by-category', 'category');
          store.createIndex('by-brand', 'brand');
          store.createIndex('by-created', 'createdAt');
        }
        if (!db.objectStoreNames.contains('outfits')) {
          const store = db.createObjectStore('outfits', { keyPath: 'id' });
          store.createIndex('by-updated', 'updatedAt');
        }
        if (!db.objectStoreNames.contains('blobs')) {
          db.createObjectStore('blobs', { keyPath: 'key' });
        }
        if (!db.objectStoreNames.contains('studioRenders')) {
          const store = db.createObjectStore('studioRenders', { keyPath: 'hash' });
          store.createIndex('by-created', 'createdAt');
        }
      },
    });
  }
  return dbPromise;
}

export async function resetAtelierDbConnection(): Promise<void> {
  if (dbPromise) {
    const db = await dbPromise;
    db.close();
    dbPromise = null;
  }
}

export function collectGarmentBlobKeys(item: GarmentItem): string[] {
  const keys = [
    item.thumbnailBlobKey,
    item.texture.frontImageBlobKey,
    item.texture.backImageBlobKey,
    item.texture.swatchBlobKey,
    item.texture.decalBlobKey,
  ];
  return Array.from(new Set(keys.filter((k): k is string => Boolean(k))));
}

export async function ensureSeeded(seedStarterGarments = true): Promise<void> {
  const db = await getAtelierDb();
  const existingProfiles = await db.count('profiles');
  if (existingProfiles === 0) {
    const tx = db.transaction('profiles', 'readwrite');
    for (const profile of DEFAULT_BODY_PROFILES) {
      await tx.store.put(clampBodyProfile(profile));
    }
    await tx.done;
  }
  if (seedStarterGarments) {
    const existingGarments = await db.count('garments');
    if (existingGarments === 0) {
      const tx = db.transaction('garments', 'readwrite');
      for (const item of STARTER_GARMENTS) {
        await tx.store.put(item);
      }
      await tx.done;
    }
  }
}

export async function listProfiles(): Promise<BodyProfile[]> {
  const db = await getAtelierDb();
  return db.getAll('profiles');
}

export async function saveProfile(profile: BodyProfile): Promise<BodyProfile> {
  const db = await getAtelierDb();
  const clamped = clampBodyProfile(profile);
  await db.put('profiles', clamped);
  return clamped;
}

export async function listGarments(): Promise<GarmentItem[]> {
  const db = await getAtelierDb();
  const all = await db.getAllFromIndex('garments', 'by-created');
  return all.reverse();
}

export async function getGarment(id: string): Promise<GarmentItem | undefined> {
  const db = await getAtelierDb();
  return db.get('garments', id);
}

export async function saveGarment(item: GarmentItem): Promise<void> {
  const db = await getAtelierDb();
  await db.put('garments', item);
}

export async function putBlob(key: string, blob: Blob, mimeType?: string): Promise<StoredBlobRecord> {
  const db = await getAtelierDb();
  const record: StoredBlobRecord = {
    key,
    blob,
    mimeType: mimeType || blob.type || 'application/octet-stream',
    byteSize: blob.size,
    createdAt: Date.now(),
  };
  await db.put('blobs', record);
  return record;
}

export async function getBlob(key: string): Promise<StoredBlobRecord | undefined> {
  const db = await getAtelierDb();
  return db.get('blobs', key);
}

export async function listOutfits(): Promise<OutfitLook[]> {
  const db = await getAtelierDb();
  const all = await db.getAllFromIndex('outfits', 'by-updated');
  return all.reverse();
}

export async function saveOutfit(outfit: OutfitLook): Promise<void> {
  const db = await getAtelierDb();
  await db.put('outfits', outfit);
}

export async function deleteOutfit(outfitId: string): Promise<void> {
  const db = await getAtelierDb();
  await db.delete('outfits', outfitId);
}

/**
 * Atomically deletes a garment, all blobs owned by it, and strips dangling slot references
 * from every saved OutfitLook in a single readwrite transaction.
 */
export async function deleteGarmentTransactional(garmentId: string): Promise<{
  deletedBlobCount: number;
  updatedOutfitCount: number;
}> {
  const db = await getAtelierDb();
  const tx = db.transaction(['garments', 'blobs', 'outfits'], 'readwrite');
  const garmentStore = tx.objectStore('garments');
  const blobStore = tx.objectStore('blobs');
  const outfitStore = tx.objectStore('outfits');

  const garment = await garmentStore.get(garmentId);
  if (!garment) {
    await tx.done;
    return { deletedBlobCount: 0, updatedOutfitCount: 0 };
  }

  const blobKeys = collectGarmentBlobKeys(garment);
  await garmentStore.delete(garmentId);

  let deletedBlobCount = 0;
  for (const key of blobKeys) {
    const exists = await blobStore.getKey(key);
    if (exists !== undefined) {
      await blobStore.delete(key);
      deletedBlobCount += 1;
    }
  }

  const outfits = await outfitStore.getAll();
  let updatedOutfitCount = 0;
  const slotNames: OutfitSlotName[] = ['top', 'bottom', 'dress', 'outerwear', 'footwear'];

  for (const outfit of outfits) {
    let changed = false;
    const nextSlots = { ...outfit.slots };
    for (const slot of slotNames) {
      if (nextSlots[slot]?.itemId === garmentId) {
        delete nextSlots[slot];
        changed = true;
      }
    }
    if (changed) {
      await outfitStore.put({
        ...outfit,
        slots: nextSlots,
        updatedAt: Date.now(),
      });
      updatedOutfitCount += 1;
    }
  }

  await tx.done;
  return { deletedBlobCount, updatedOutfitCount };
}

const MAX_CACHED_STUDIO_RENDERS = 30;

export async function getStudioRender(hash: string): Promise<StudioRenderRecord | undefined> {
  const db = await getAtelierDb();
  return db.get('studioRenders', hash);
}

/**
 * Persists a photoreal look render record + enforces LRU eviction of oldest cached renders
 * (and their orphaned blobs) beyond `maxEntries`.
 */
export async function saveStudioRender(
  record: StudioRenderRecord,
  maxEntries = MAX_CACHED_STUDIO_RENDERS,
): Promise<void> {
  const db = await getAtelierDb();
  const tx = db.transaction(['studioRenders', 'blobs'], 'readwrite');
  const renderStore = tx.objectStore('studioRenders');
  const blobStore = tx.objectStore('blobs');

  await renderStore.put(record);
  const all = await renderStore.index('by-created').getAll();
  if (all.length > maxEntries) {
    const excess = all.slice(0, all.length - maxEntries);
    for (const old of excess) {
      if (old.hash === record.hash) continue;
      await renderStore.delete(old.hash);
      if (old.blobKey !== record.blobKey) {
        await blobStore.delete(old.blobKey);
      }
      if (old.blueprintBlobKey && old.blueprintBlobKey !== record.blueprintBlobKey) {
        await blobStore.delete(old.blueprintBlobKey);
      }
      if (old.meshBlobKey && old.meshBlobKey !== record.meshBlobKey) {
        await blobStore.delete(old.meshBlobKey);
      }
    }
  }
  await tx.done;
}

export async function attachMeshBlobToStudioRender(
  hash: string,
  meshBlobKey: string,
  meshProvider: string,
): Promise<void> {
  const db = await getAtelierDb();
  const tx = db.transaction(['studioRenders', 'blobs'], 'readwrite');
  const renderStore = tx.objectStore('studioRenders');
  const existing = await renderStore.get(hash);
  if (existing) {
    const oldMeshKey = existing.meshBlobKey;
    await renderStore.put({
      ...existing,
      meshBlobKey,
      meshProvider,
    });
    if (oldMeshKey && oldMeshKey !== meshBlobKey) {
      await tx.objectStore('blobs').delete(oldMeshKey);
    }
  }
  await tx.done;
}

export async function clearStudioRenders(): Promise<void> {
  const db = await getAtelierDb();
  const tx = db.transaction(['studioRenders', 'blobs'], 'readwrite');
  const renderStore = tx.objectStore('studioRenders');
  const blobStore = tx.objectStore('blobs');
  const all = await renderStore.getAll();
  for (const r of all) {
    await blobStore.delete(r.blobKey);
    if (r.blueprintBlobKey) await blobStore.delete(r.blueprintBlobKey);
    if (r.meshBlobKey) await blobStore.delete(r.meshBlobKey);
  }
  await renderStore.clear();
  await tx.done;
}

/**
 * Deletes blobs in the `blobs` store that are not referenced by any saved garment, profile, or cached studio render.
 * Protects recently written in-flight capture blobs younger than `gracePeriodMs`.
 */
export async function sweepOrphanBlobs(gracePeriodMs = 60_000): Promise<number> {
  const db = await getAtelierDb();
  const tx = db.transaction(['garments', 'profiles', 'studioRenders', 'blobs'], 'readwrite');
  const [garments, profiles, renders] = await Promise.all([
    tx.objectStore('garments').getAll(),
    tx.objectStore('profiles').getAll(),
    tx.objectStore('studioRenders').getAll(),
  ]);
  const referenced = new Set<string>();
  for (const g of garments) {
    for (const key of collectGarmentBlobKeys(g)) {
      referenced.add(key);
    }
  }
  for (const p of profiles) {
    if (p.customMannequinBlobKey) {
      referenced.add(p.customMannequinBlobKey);
    }
  }
  for (const r of renders) {
    if (r.blobKey) referenced.add(r.blobKey);
    if (r.blueprintBlobKey) referenced.add(r.blueprintBlobKey);
    if (r.meshBlobKey) referenced.add(r.meshBlobKey);
  }

  const allBlobs = await tx.objectStore('blobs').getAll();
  const cutoff = Date.now() - gracePeriodMs;
  let removed = 0;
  for (const record of allBlobs) {
    if (!referenced.has(record.key) && record.createdAt <= cutoff) {
      await tx.objectStore('blobs').delete(record.key);
      removed += 1;
    }
  }
  await tx.done;
  return removed;
}

export async function getStorageUsage(): Promise<{
  garmentCount: number;
  outfitCount: number;
  blobCount: number;
  blobBytes: number;
  quotaBytes?: number;
  usageBytes?: number;
}> {
  const db = await getAtelierDb();
  const [garmentCount, outfitCount, blobs] = await Promise.all([
    db.count('garments'),
    db.count('outfits'),
    db.getAll('blobs'),
  ]);
  const blobBytes = blobs.reduce((sum, b) => sum + b.byteSize, 0);
  let quotaBytes: number | undefined;
  let usageBytes: number | undefined;
  if (typeof navigator !== 'undefined' && navigator.storage?.estimate) {
    try {
      const est = await navigator.storage.estimate();
      quotaBytes = est.quota;
      usageBytes = est.usage;
    } catch {
      // Ignore estimate errors in restricted contexts
    }
  }
  return {
    garmentCount,
    outfitCount,
    blobCount: blobs.length,
    blobBytes,
    quotaBytes,
    usageBytes,
  };
}

export async function clearAllUserData(): Promise<void> {
  const db = await getAtelierDb();
  const tx = db.transaction(['garments', 'outfits', 'studioRenders', 'blobs'], 'readwrite');
  await Promise.all([
    tx.objectStore('garments').clear(),
    tx.objectStore('outfits').clear(),
    tx.objectStore('studioRenders').clear(),
    tx.objectStore('blobs').clear(),
  ]);
  await tx.done;
}
