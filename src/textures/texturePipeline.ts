import * as THREE from 'three';
import { getBlob } from '@/storage/db';
import type { GarmentItem, NormalizedRect } from '@/types/domain';
import { dilateMaskedEdges, segmentFlatLayGarment } from './flatLayProjector';
import { createFabricMaterial, createLiningMaterial } from './pbrMaterials';
import {
  compositeChestGraphicDecalAtlas,
  compositeFrontBackAtlas,
  cropRgbaBuffer,
  equalizeAndMakeTileableSwatch,
  findCleanFabricSwatch,
  tileRgbaBuffer,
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

function formatRectKey(rect?: NormalizedRect): string {
  if (!rect) return 'auto';
  return `${rect.x.toFixed(2)},${rect.y.toFixed(2)},${rect.w.toFixed(2)},${rect.h.toFixed(2)}`;
}

export function computeTextureCacheKey(item: GarmentItem): string {
  const t = item.texture;
  const crop = formatRectKey(t.cropRect);
  const decalCrop = t.decalCropRect ? formatRectKey(t.decalCropRect) : 'none';
  return [
    item.id,
    t.mode,
    t.fabric,
    t.patternType,
    t.primaryHex,
    t.swatchBlobKey ?? '',
    t.frontImageBlobKey ?? '',
    t.backImageBlobKey ?? '',
    t.decalBlobKey ?? '',
    crop,
    decalCrop,
  ].join(':');
}

export type FlatLayAtlasResult =
  | { ok: true; atlas: RgbaImageBuffer; usedBackImage: boolean }
  | { ok: false; failureReason: string };

/**
 * Pure front+back flat-lay atlas builder:
 *   - Composites segmented/dilated front torso-core into u ∈ [0, 0.5]
 *   - Composites segmented/dilated back torso-core (when available and sane) into u ∈ [0.5, 1.0],
 *     or falls back to an equalized fabric swatch extracted from the front garment core.
 */
export function buildFlatLayFrontBackAtlas(
  frontRgba: RgbaImageBuffer,
  backRgba?: RgbaImageBuffer | null,
  fallbackCropRect?: NormalizedRect,
  panelSize = 256,
): FlatLayAtlasResult {
  const segFront = segmentFlatLayGarment(frontRgba);
  if (!segFront.passedSanityCheck) {
    return {
      ok: false,
      failureReason: segFront.failureReason ?? 'Front flat-lay segmentation failed sanity check',
    };
  }

  const dilatedFront = dilateMaskedEdges(frontRgba, segFront.mask, 10);
  const frontCore = cropRgbaBuffer(dilatedFront, {
    x: segFront.torsoCoreRect.x / frontRgba.width,
    y: segFront.torsoCoreRect.y / frontRgba.height,
    w: segFront.torsoCoreRect.w / frontRgba.width,
    h: segFront.torsoCoreRect.h / frontRgba.height,
  });

  let backPanel: RgbaImageBuffer | null = null;
  let usedBackImage = false;
  if (backRgba) {
    const segBack = segmentFlatLayGarment(backRgba);
    if (segBack.passedSanityCheck) {
      const dilatedBack = dilateMaskedEdges(backRgba, segBack.mask, 10);
      backPanel = cropRgbaBuffer(dilatedBack, {
        x: segBack.torsoCoreRect.x / backRgba.width,
        y: segBack.torsoCoreRect.y / backRgba.height,
        w: segBack.torsoCoreRect.w / backRgba.width,
        h: segBack.torsoCoreRect.h / backRgba.height,
      });
      usedBackImage = true;
    }
  }

  if (!backPanel) {
    // Derive color-matched equalized swatch from the lower-center torso core (avoids mirroring chest logos)
    const swatchRect = fallbackCropRect ?? { x: 0.28, y: 0.52, w: 0.44, h: 0.34 };
    const swatchPatch = cropRgbaBuffer(frontCore, swatchRect);
    const tileable = equalizeAndMakeTileableSwatch(swatchPatch);
    backPanel = tileRgbaBuffer(tileable, panelSize, panelSize, 2, 2);
  }

  const atlas = compositeFrontBackAtlas(frontCore, backPanel, panelSize, panelSize);
  return { ok: true, atlas, usedBackImage };
}

/**
 * Resolves the tiered smart texture pipeline for a garment:
 *   - Default: high-pass equalized `tiled_swatch` + PBR fabric finish (with chest graphic decal compositing when applicable)
 *   - Opt-in: Sobel-guarded front+back torso-core `flat_lay_projected` atlas (falls back to tiled_swatch/solid_pbr on sanity failure)
 *   - Fallback: `solid_pbr` with exact color + weave bump map
 */
export async function buildGarmentMaterials(
  item: GarmentItem,
  cache: LruTextureCache = sharedTextureCache,
): Promise<BuiltGarmentMaterials> {
  const t = item.texture;
  const liningMaterial = createLiningMaterial(t.liningHex, t.primaryHex);

  const loadPhotoRgba = async (key: string | undefined): Promise<RgbaImageBuffer | null> => {
    if (!key) return null;
    const rec = await getBlob(key);
    return rec ? blobToRgbaBuffer(rec.blob, 512) : null;
  };

  if (t.mode === 'solid_pbr') {
    let resolvedHex = t.primaryHex;
    // If the LLM fell back to neutral #444444 on a captured item, refine color from clean garment patch
    if (resolvedHex.toLowerCase() === '#444444' && (t.swatchBlobKey ?? t.frontImageBlobKey)) {
      const rgba = await loadPhotoRgba(t.swatchBlobKey ?? t.frontImageBlobKey);
      if (rgba) {
        const swatch = findCleanFabricSwatch(rgba, item.category, t.cropRect);
        if (swatch.clean) resolvedHex = swatch.sampledHex;
      }
    }
    return {
      outerMaterial: createFabricMaterial({ fabric: t.fabric, primaryHex: resolvedHex }),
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

  const rgba = await loadPhotoRgba(blobKey);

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
  let resolvedSolidHex = t.primaryHex;

  if (t.mode === 'flat_lay_projected') {
    if (item.category === 'bottom' || item.category === 'footwear') {
      effectiveMode = 'tiled_swatch';
      fallbackNote = 'Flat-lay projection skipped for bottoms/footwear';
    } else {
      const backRgba = await loadPhotoRgba(t.backImageBlobKey);
      const atlasResult = buildFlatLayFrontBackAtlas(rgba, backRgba, t.cropRect, 256);
      if (atlasResult.ok) {
        finalTex = rgbaBufferToThreeTexture(atlasResult.atlas, false);
      } else {
        effectiveMode = 'tiled_swatch';
        fallbackNote = atlasResult.failureReason;
      }
    }
  }

  if (!finalTex && effectiveMode === 'tiled_swatch') {
    const swatchCheck = findCleanFabricSwatch(rgba, item.category, t.cropRect);
    if (swatchCheck.clean && t.primaryHex.toLowerCase() === '#444444') {
      resolvedSolidHex = swatchCheck.sampledHex;
    }

    // For auto-captured solid garments OR contaminated on-model crops (backdrop/skin/multi-garment),
    // render crisp procedural PBR fabric tinted to the exact garment color instead of smearing the photo.
    const preferSolidPbr =
      !swatchCheck.clean || (t.patternType === 'solid' && !t.cropRect);

    if (preferSolidPbr) {
      effectiveMode = 'solid_pbr';
      if (swatchCheck.clean) {
        resolvedSolidHex = swatchCheck.sampledHex;
      }
      fallbackNote = swatchCheck.clean
        ? 'Rendered solid garment with sampled PBR fabric weave'
        : 'Photo crop contained studio backdrop or model skin; rendered clean PBR fabric';
    } else {
      const patch = cropRgbaBuffer(rgba, swatchCheck.rect);
      const tileable = equalizeAndMakeTileableSwatch(patch);

      if (t.patternType === 'graphic' && (t.decalCropRect || t.decalBlobKey)) {
        let decalSource: RgbaImageBuffer | null = rgba;
        if (t.decalBlobKey && t.decalBlobKey !== blobKey) {
          decalSource = (await loadPhotoRgba(t.decalBlobKey)) ?? rgba;
        }
        const decalPatch =
          decalSource && t.decalCropRect
            ? cropRgbaBuffer(decalSource, t.decalCropRect)
            : decalSource;
        if (decalPatch) {
          const decalAtlas = compositeChestGraphicDecalAtlas(tileable, decalPatch);
          finalTex = rgbaBufferToThreeTexture(decalAtlas, false);
        }
      }

      if (!finalTex) {
        finalTex = rgbaBufferToThreeTexture(tileable, true);
      }
    }
  }

  if (!finalTex) {
    return {
      outerMaterial: createFabricMaterial({ fabric: t.fabric, primaryHex: resolvedSolidHex }),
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
      primaryHex: resolvedSolidHex,
      map: finalTex,
    }),
    liningMaterial,
    cacheKey,
    effectiveMode,
    fallbackNote,
  };
}
