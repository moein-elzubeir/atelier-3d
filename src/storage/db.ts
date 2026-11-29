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
}

export const DB_NAME = 'atelier-3d-db';
export const DB_VERSION = 1;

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

/**
 * Deletes blobs in the `blobs` store that are not referenced by any saved garment.
 * Protects recently written in-flight capture blobs younger than `gracePeriodMs`.
 */
export async function sweepOrphanBlobs(gracePeriodMs = 60_000): Promise<number> {
  const db = await getAtelierDb();
  const tx = db.transaction(['garments', 'profiles', 'blobs'], 'readwrite');
  const [garments, profiles] = await Promise.all([
    tx.objectStore('garments').getAll(),
    tx.objectStore('profiles').getAll(),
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
  const tx = db.transaction(['garments', 'outfits', 'blobs'], 'readwrite');
  await Promise.all([
    tx.objectStore('garments').clear(),
    tx.objectStore('outfits').clear(),
    tx.objectStore('blobs').clear(),
  ]);
  await tx.done;
}
