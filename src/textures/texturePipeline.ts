import * as THREE from 'three';
import { getBlob } from '@/storage/db';
import type { GarmentItem } from '@/types/domain';
import { dilateMaskedEdges, segmentFlatLayGarment } from './flatLayProjector';
import { createFabricMaterial, createLiningMaterial } from './pbrMaterials';
import {
  cropRgbaBuffer,
  equalizeAndMakeTileableSwatch,
  type RgbaImageBuffer,
} from './swatchExtractor';

export interface CachedTextureEntry {
  key: string;
  texture: THREE.Texture;
  refCount: number;
  lastUsedAt: number;
}

/**
 * Reference-counted LRU cache for GPU textures.
 * Prevents both premature disposal when switching Side Panel tabs and unbounded VRAM growth.
 */
export class LruTextureCache {
  private readonly entries = new Map<string, CachedTextureEntry>();
  private readonly maxEntries: number;
  private tick = 0;

  constructor(maxEntries = 12) {
    this.maxEntries = Math.max(2, maxEntries);
  }

  get size(): number {
    return this.entries.size;
  }

  acquire(key: string): THREE.Texture | null {
    const entry = this.entries.get(key);
    if (!entry) return null;
    entry.refCount += 1;
    entry.lastUsedAt = ++this.tick;
    return entry.texture;
  }

  insertAndAcquire(key: string, texture: THREE.Texture): THREE.Texture {
    const existing = this.entries.get(key);
    if (existing) {
      existing.refCount += 1;
      existing.lastUsedAt = ++this.tick;
      return existing.texture;
    }
    this.entries.set(key, {
      key,
      texture,
      refCount: 1,
      lastUsedAt: ++this.tick,
    });
    this.evictIfNeeded();
    return texture;
  }

  release(key: string): void {
    const entry = this.entries.get(key);
    if (!entry) return;
    entry.refCount = Math.max(0, entry.refCount - 1);
    entry.lastUsedAt = ++this.tick;
    this.evictIfNeeded();
  }

  getRefCount(key: string): number {
    return this.entries.get(key)?.refCount ?? 0;
  }

  private evictIfNeeded(): void {
    if (this.entries.size <= this.maxEntries) return;
    const evictable = Array.from(this.entries.values())
      .filter((e) => e.refCount === 0)
      .sort((a, b) => a.lastUsedAt - b.lastUsedAt);

    for (const candidate of evictable) {
      if (this.entries.size <= this.maxEntries) break;
      candidate.texture.dispose();
      this.entries.delete(candidate.key);
    }
  }

  disposeAll(): void {
    for (const entry of this.entries.values()) {
      entry.texture.dispose();
    }
    this.entries.clear();
  }
}

export const sharedTextureCache = new LruTextureCache(12);

async function blobToRgbaBuffer(blob: Blob, maxEdge = 512): Promise<RgbaImageBuffer | null> {
  if (typeof createImageBitmap !== 'function' || typeof document === 'undefined') {
    return null;
  }
  try {
    const bitmap = await createImageBitmap(blob);
    const scale = Math.min(1, maxEdge / Math.max(bitmap.width, bitmap.height));
    const width = Math.max(16, Math.round(bitmap.width * scale));
    const height = Math.max(16, Math.round(bitmap.height * scale));

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      bitmap.close();
      return null;
    }
    ctx.drawImage(bitmap, 0, 0, width, height);
    bitmap.close();
    const imgData = ctx.getImageData(0, 0, width, height);
    return { width, height, data: imgData.data };
  } catch {
    return null;
  }
}

function rgbaBufferToThreeTexture(
  buf: RgbaImageBuffer,
  repeat: boolean,
): THREE.DataTexture {
  const tex = new THREE.DataTexture(
    new Uint8Array(buf.data.buffer, buf.data.byteOffset, buf.data.byteLength),
    buf.width,
    buf.height,
    THREE.RGBAFormat,
  );
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.flipY = true;
  if (repeat) {
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(3, 3);
  } else {
    tex.wrapS = THREE.ClampToEdgeWrapping;
    tex.wrapT = THREE.ClampToEdgeWrapping;
  }
  tex.needsUpdate = true;
  return tex;
}

export interface BuiltGarmentMaterials {
  outerMaterial: THREE.MeshStandardMaterial;
  liningMaterial: THREE.MeshStandardMaterial;
  cacheKey: string | null;
  effectiveMode: 'tiled_swatch' | 'flat_lay_projected' | 'solid_pbr';
  fallbackNote?: string;
}

export function computeTextureCacheKey(item: GarmentItem): string {
  const t = item.texture;
  const crop = t.cropRect ? `${t.cropRect.x.toFixed(2)},${t.cropRect.y.toFixed(2)},${t.cropRect.w.toFixed(2)},${t.cropRect.h.toFixed(2)}` : 'auto';
  return `${item.id}:${t.mode}:${t.fabric}:${t.primaryHex}:${t.swatchBlobKey ?? ''}:${t.frontImageBlobKey ?? ''}:${crop}`;
}

/**
 * Resolves the tiered smart texture pipeline for a garment:
 *   - Default: high-pass equalized `tiled_swatch` + PBR fabric finish
 *   - Opt-in: Sobel-guarded torso-core `flat_lay_projected` (falls back to tiled_swatch/solid_pbr on sanity failure)
 *   - Fallback: `solid_pbr` with exact color + weave bump map
 */
export async function buildGarmentMaterials(
  item: GarmentItem,
  cache: LruTextureCache = sharedTextureCache,
): Promise<BuiltGarmentMaterials> {
  const t = item.texture;
  const liningMaterial = createLiningMaterial(t.liningHex, t.primaryHex);

  if (t.mode === 'solid_pbr') {
    return {
      outerMaterial: createFabricMaterial({ fabric: t.fabric, primaryHex: t.primaryHex }),
      liningMaterial,
      cacheKey: null,
      effectiveMode: 'solid_pbr',
    };
  }

  const cacheKey = computeTextureCacheKey(item);
  const existing = cache.acquire(cacheKey);
  if (existing) {
    return {
      outerMaterial: createFabricMaterial({
        fabric: t.fabric,
        primaryHex: t.primaryHex,
        map: existing,
      }),
      liningMaterial,
      cacheKey,
      effectiveMode: t.mode,
    };
  }

  const blobKey =
    t.mode === 'flat_lay_projected'
      ? (t.frontImageBlobKey ?? t.swatchBlobKey)
      : (t.swatchBlobKey ?? t.frontImageBlobKey);

  const blobRecord = blobKey ? await getBlob(blobKey) : undefined;
  const rgba = blobRecord ? await blobToRgbaBuffer(blobRecord.blob, 512) : null;

  if (!rgba) {
    return {
      outerMaterial: createFabricMaterial({ fabric: t.fabric, primaryHex: t.primaryHex }),
      liningMaterial,
      cacheKey: null,
      effectiveMode: 'solid_pbr',
    };
  }

  let finalTex: THREE.Texture | null = null;
  let effectiveMode: 'tiled_swatch' | 'flat_lay_projected' | 'solid_pbr' = t.mode;
  let fallbackNote: string | undefined;

  if (t.mode === 'flat_lay_projected') {
    const seg = segmentFlatLayGarment(rgba);
    if (seg.passedSanityCheck) {
      const dilated = dilateMaskedEdges(rgba, seg.mask, 10);
      const coreCrop = cropRgbaBuffer(dilated, {
        x: seg.torsoCoreRect.x / rgba.width,
        y: seg.torsoCoreRect.y / rgba.height,
        w: seg.torsoCoreRect.w / rgba.width,
        h: seg.torsoCoreRect.h / rgba.height,
      });
      finalTex = rgbaBufferToThreeTexture(coreCrop, false);
    } else {
      effectiveMode = 'tiled_swatch';
      fallbackNote = seg.failureReason;
    }
  }

  if (!finalTex && effectiveMode === 'tiled_swatch') {
    const cropRect = t.cropRect ?? { x: 0.34, y: 0.34, w: 0.32, h: 0.32 };
    const patch = cropRgbaBuffer(rgba, cropRect);
    const tileable = equalizeAndMakeTileableSwatch(patch);
    finalTex = rgbaBufferToThreeTexture(tileable, true);
  }

  if (!finalTex) {
    return {
      outerMaterial: createFabricMaterial({ fabric: t.fabric, primaryHex: t.primaryHex }),
      liningMaterial,
      cacheKey: null,
      effectiveMode: 'solid_pbr',
      fallbackNote,
    };
  }

  cache.insertAndAcquire(cacheKey, finalTex);
  return {
    outerMaterial: createFabricMaterial({
      fabric: t.fabric,
      primaryHex: t.primaryHex,
      map: finalTex,
    }),
    liningMaterial,
    cacheKey,
    effectiveMode,
    fallbackNote,
  };
}
