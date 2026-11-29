import { beforeEach, describe, expect, it } from 'vitest';
import {
  clearAllUserData,
  DB_NAME,
  deleteGarmentTransactional,
  ensureSeeded,
  getBlob,
  getGarment,
  getStorageUsage,
  listGarments,
  listOutfits,
  listProfiles,
  putBlob,
  resetAtelierDbConnection,
  saveGarment,
  saveOutfit,
  saveProfile,
  sweepOrphanBlobs,
} from './db';
import { getCaptureJobState, isCaptureInFlight, setCaptureJobState } from './jobState';
import { getActiveApiKey, loadSettings, saveSettings } from './settings';
import { installChromeMock } from '@/test/chromeMock';
import type { GarmentItem, OutfitLook } from '@/types/domain';

function makeGarment(id: string): GarmentItem {
  return {
    id,
    createdAt: Date.now(),
    url: 'https://shop.example.com/item',
    brand: 'Maison Test',
    title: 'Tailored Wool Shirt',
    priceAmount: 190,
    priceCurrency: 'USD',
    thumbnailBlobKey: `${id}:thumb`,
    category: 'top',
    subType: 'shirt',
    fitIntent: 'regular',
    measurementSource: 'exact_garment',
    defaultSizeLabel: 'M',
    defaultStylingOptions: { tucked: false },
    texture: {
      mode: 'tiled_swatch',
      primaryHex: '#223344',
      fabric: 'wool_suiting',
      patternType: 'solid',
      swatchBlobKey: `${id}:swatch`,
    },
    sizes: [{ sizeLabel: 'M', chestGarmentCm: 108, lengthCm: 72 }],
  };
}

describe('storage layer (IndexedDB + chrome.storage)', () => {
  beforeEach(async () => {
    installChromeMock();
    await resetAtelierDbConnection();
    await new Promise<void>((resolve, reject) => {
      const req = indexedDB.deleteDatabase(DB_NAME);
      req.onsuccess = () => resolve();
      req.onerror = () => reject(req.error);
      req.onblocked = () => resolve();
    });
  });

  it('seeds default body profiles and starter garments idempotently', async () => {
    await ensureSeeded(true);
    await ensureSeeded(true);
    const profiles = await listProfiles();
    const garments = await listGarments();
    expect(profiles.length).toBe(3);
    expect(garments.length).toBeGreaterThanOrEqual(4);
  });

  it('clamps extreme body profile values on save', async () => {
    await ensureSeeded(false);
    const saved = await saveProfile({
      id: 'profile-custom',
      name: 'Extreme',
      frame: 'neutral',
      unitPreference: 'cm',
      heightCm: 160,
      shoulderWidthCm: 99,
      chestCm: 90,
      waistCm: 110,
      hipCm: 105,
      inseamCm: 120,
      armLengthCm: 60,
      skinToneHex: '#d8c2b0',
    });
    expect(saved.shoulderWidthCm).toBe(56);
    expect(saved.inseamCm).toBeLessThanOrEqual(160 * 0.54);
    expect(saved.waistCm).toBe(110); // waist > chest allowed safely
  });

  it('deletes garment, owned blobs, and strips dangling OutfitLook slots atomically', async () => {
    const top = makeGarment('g-top');
    const bottom = { ...makeGarment('g-bottom'), category: 'bottom' as const, subType: 'trousers' as const };
    await saveGarment(top);
    await saveGarment(bottom);
    await putBlob('g-top:thumb', new Blob(['thumb']), 'image/webp');
    await putBlob('g-top:swatch', new Blob(['swatch-bytes']), 'image/webp');
    await putBlob('g-bottom:thumb', new Blob(['keep']), 'image/webp');

    const look: OutfitLook = {
      id: 'look-1',
      name: 'Autumn Layer',
      createdAt: 1,
      updatedAt: 1,
      slots: {
        top: { itemId: 'g-top', sizeLabel: 'M', tucked: true },
        bottom: { itemId: 'g-bottom', sizeLabel: 'M' },
      },
    };
    await saveOutfit(look);

    const res = await deleteGarmentTransactional('g-top');
    expect(res.deletedBlobCount).toBe(2);
    expect(res.updatedOutfitCount).toBe(1);

    expect(await getGarment('g-top')).toBeUndefined();
    expect(await getBlob('g-top:thumb')).toBeUndefined();
    expect(await getBlob('g-top:swatch')).toBeUndefined();
    expect(await getBlob('g-bottom:thumb')).toBeDefined();

    const outfits = await listOutfits();
    expect(outfits[0]?.slots.top).toBeUndefined();
    expect(outfits[0]?.slots.bottom?.itemId).toBe('g-bottom');
  });

  it('sweeps orphaned blobs past grace period while preserving active & recent blobs', async () => {
    const item = makeGarment('g-live');
    await saveGarment(item);
    await putBlob('g-live:thumb', new Blob(['live']), 'image/webp');
    await putBlob('orphan-old', new Blob(['stale']), 'image/webp');

    const removed = await sweepOrphanBlobs(-1);
    expect(removed).toBe(1);
    expect(await getBlob('orphan-old')).toBeUndefined();
    expect(await getBlob('g-live:thumb')).toBeDefined();

    const usage = await getStorageUsage();
    expect(usage.garmentCount).toBe(1);
    expect(usage.blobCount).toBe(1);

    await clearAllUserData();
    expect((await listGarments()).length).toBe(0);
  });

  it('persists BYOK settings in chrome.storage.local and capture lock in chrome.storage.session', async () => {
    const initial = await loadSettings();
    expect(initial.provider).toBe('gemini');
    const updated = await saveSettings({
      provider: 'anthropic',
      apiKeys: { anthropic: 'sk-ant-test-key' },
    });
    expect(getActiveApiKey(updated)).toBe('sk-ant-test-key');

    await setCaptureJobState({
      jobId: 'job-1',
      phase: 'analyzing_llm',
      tabId: 42,
      garmentId: null,
      startedAt: Date.now(),
    });
    const job = await getCaptureJobState();
    expect(isCaptureInFlight(job)).toBe(true);
    expect(isCaptureInFlight({ ...job, startedAt: Date.now() - 120_000 })).toBe(false);
  });
});
