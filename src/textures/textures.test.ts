import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
import { STARTER_GARMENTS } from '@/types/defaults';
import type { GarmentItem } from '@/types/domain';
import { dilateMaskedEdges, segmentFlatLayGarment } from './flatLayProjector';
import {
  disposeFabricBumpCache,
  generateFabricBumpPixels,
  getFabricBumpTexture,
} from './pbrMaterials';
import {
  compositeChestGraphicDecalAtlas,
  equalizeAndMakeTileableSwatch,
  findCleanFabricSwatch,
  type RgbaImageBuffer,
} from './swatchExtractor';
import {
  buildFlatLayFrontBackAtlas,
  computeTextureCacheKey,
  LruTextureCache,
} from './texturePipeline';

function makeImage(
  w: number,
  h: number,
  paint: (x: number, y: number) => [number, number, number],
): RgbaImageBuffer {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const [r, g, b] = paint(x, y);
      const o = (y * w + x) * 4;
      data[o] = r;
      data[o + 1] = g;
      data[o + 2] = b;
      data[o + 3] = 255;
    }
  }
  return { width: w, height: h, data };
}

describe('tiered texture pipeline', () => {
  it('generates distinct deterministic PBR bump maps across fabrics and disposes bump cache cleanly', () => {
    const denim = generateFabricBumpPixels('denim', 32);
    const rib = generateFabricBumpPixels('ribbed_knit', 32);
    expect(denim.length).toBe(32 * 32 * 4);
    expect(Buffer.from(denim).equals(Buffer.from(rib))).toBe(false);

    const tex1 = getFabricBumpTexture('denim');
    const disposeSpy = vi.spyOn(tex1, 'dispose');
    expect(getFabricBumpTexture('denim')).toBe(tex1);

    disposeFabricBumpCache();
    expect(disposeSpy).toHaveBeenCalledTimes(1);

    const tex2 = getFabricBumpTexture('denim');
    expect(tex2).not.toBe(tex1);
    disposeFabricBumpCache();
  });

  it('flattens a broad studio lighting gradient during high-pass swatch equalization', () => {
    // Fabric with strong left-to-right shadow gradient (80 -> 200)
    const gradientImg = makeImage(48, 48, (x) => {
      const lum = Math.round(80 + (x / 47) * 120);
      return [lum, lum, lum];
    });

    const res = equalizeAndMakeTileableSwatch(gradientImg, { blurRadius: 8 });
    const leftLum = res.data[(24 * 48 + 8) * 4]!;
    const rightLum = res.data[(24 * 48 + 39) * 4]!;
    // Original spread was 120; high-pass equalization should narrow it dramatically
    expect(Math.abs(rightLum - leftLum)).toBeLessThan(35);
  });

  it('clears enclosed interior holes (trouser leg gap) and trims splayed sleeves to torso core', () => {
    // T-shirt flat-lay on white studio background:
    // Torso: x in [22..42], y in [8..56]
    // Splayed sleeves: x in [6..58], y in [10..20] (short vertical height!)
    // Enclosed white interior hole: x in [29..35], y in [34..46]
    const shirt = makeImage(64, 64, (x, y) => {
      const inHole = x >= 29 && x <= 35 && y >= 34 && y <= 46;
      const inTorso = x >= 22 && x <= 42 && y >= 8 && y <= 56;
      const inSleeves = x >= 6 && x <= 58 && y >= 10 && y <= 20;
      if (!inHole && (inTorso || inSleeves)) {
        return [38, 56, 94]; // navy garment
      }
      return [250, 250, 250]; // white studio backdrop
    });

    const seg = segmentFlatLayGarment(shirt);
    expect(seg.passedSanityCheck).toBe(true);
    // Enclosed interior white island must be cleared to 0
    expect(seg.mask[40 * 64 + 32]).toBe(0);
    // Torso-core rect should trim splayed sleeves (x >= 20, right <= 44)
    expect(seg.torsoCoreRect.x).toBeGreaterThanOrEqual(20);
    expect(seg.torsoCoreRect.x + seg.torsoCoreRect.w).toBeLessThanOrEqual(45);

    // Edge dilation should bleed navy color outward into adjacent background border
    const dilated = dilateMaskedEdges(shirt, seg.mask, 3);
    const outsideIdx = (30 * 64 + 21) * 4;
    expect(dilated.data[outsideIdx]!).toBeLessThan(80);
  });

  it('composites distinct front and back flat-lay torso cores into [0..0.5] and [0.5..1.0] atlas halves', () => {
    const makeFlatLay = (rgb: [number, number, number]) =>
      makeImage(64, 64, (x, y) => {
        const inTorso = x >= 20 && x <= 44 && y >= 8 && y <= 56;
        const inSleeves = x >= 8 && x <= 56 && y >= 10 && y <= 18;
        return inTorso || inSleeves ? rgb : [250, 250, 250];
      });

    const frontImg = makeFlatLay([190, 40, 45]); // crimson front
    const backImg = makeFlatLay([35, 75, 165]); // royal blue back

    const withBack = buildFlatLayFrontBackAtlas(frontImg, backImg, undefined, 64);
    expect(withBack.ok).toBe(true);
    if (withBack.ok) {
      expect(withBack.usedBackImage).toBe(true);
      expect(withBack.atlas.width).toBe(128);
      expect(withBack.atlas.height).toBe(64);
      // u = 0.25 (x = 32) is crimson front
      const fIdx = (32 * 128 + 32) * 4;
      expect(withBack.atlas.data[fIdx]!).toBeGreaterThan(150);
      expect(withBack.atlas.data[fIdx + 2]!).toBeLessThan(80);
      // u = 0.75 (x = 96) is royal blue back
      const bIdx = (32 * 128 + 96) * 4;
      expect(withBack.atlas.data[bIdx]!).toBeLessThan(80);
      expect(withBack.atlas.data[bIdx + 2]!).toBeGreaterThan(130);
    }

    // Without back image: falls back to color-matched equalized swatch in [0.5..1.0]
    const frontOnly = buildFlatLayFrontBackAtlas(frontImg, null, undefined, 64);
    expect(frontOnly.ok).toBe(true);
    if (frontOnly.ok) {
      expect(frontOnly.usedBackImage).toBe(false);
      const bIdx = (32 * 128 + 96) * 4;
      expect(frontOnly.atlas.data[bIdx]!).toBeGreaterThan(140);
      expect(frontOnly.atlas.data[bIdx + 2]!).toBeLessThan(80);
    }
  });

  it('composites a chest graphic decal onto front u ≈ 0.25 while leaving the back panel pure swatch', () => {
    const swatch = makeImage(32, 32, () => [225, 225, 225]); // light heather gray fabric
    const decal = makeImage(32, 32, () => [210, 30, 40]); // bright red chest graphic

    const atlas = compositeChestGraphicDecalAtlas(swatch, decal, {
      atlasWidth: 256,
      atlasHeight: 128,
    });

    // Front chest center (u = 0.25 -> x = 64, y = 44) should show the red decal
    const frontChestIdx = (44 * 256 + 64) * 4;
    expect(atlas.data[frontChestIdx]!).toBeGreaterThan(180);
    expect(atlas.data[frontChestIdx + 1]!).toBeLessThan(70);
    expect(atlas.data[frontChestIdx + 2]!).toBeLessThan(70);

    // Back center (u = 0.75 -> x = 192, y = 44) must remain pure light-gray swatch
    const backCenterIdx = (44 * 256 + 192) * 4;
    expect(atlas.data[backCenterIdx]!).toBeGreaterThan(200);
    expect(atlas.data[backCenterIdx + 1]!).toBeGreaterThan(200);
    expect(atlas.data[backCenterIdx + 2]!).toBeGreaterThan(200);
  });

  it('invalidates computeTextureCacheKey on backImageBlobKey, decalBlobKey, cropRect, decalCropRect, and stays invariant to overrideDeltasCm', () => {
    const baseItem: GarmentItem = {
      ...STARTER_GARMENTS[0]!,
      texture: {
        ...STARTER_GARMENTS[0]!.texture,
        mode: 'tiled_swatch',
        frontImageBlobKey: 'front-1',
        backImageBlobKey: 'back-1',
        decalBlobKey: 'decal-1',
        cropRect: { x: 0.3, y: 0.3, w: 0.3, h: 0.3 },
        decalCropRect: { x: 0.35, y: 0.25, w: 0.3, h: 0.25 },
      },
    };

    const kBase = computeTextureCacheKey(baseItem);
    const kWithOverride = computeTextureCacheKey({
      ...baseItem,
      overrideDeltasCm: { chestGarmentCm: 4, lengthCm: -2 },
    });
    expect(kWithOverride).toBe(kBase);

    const kDiffBack = computeTextureCacheKey({
      ...baseItem,
      texture: { ...baseItem.texture, backImageBlobKey: 'back-2' },
    });
    expect(kDiffBack).not.toBe(kBase);

    const kDiffDecal = computeTextureCacheKey({
      ...baseItem,
      texture: { ...baseItem.texture, decalBlobKey: 'decal-2' },
    });
    expect(kDiffDecal).not.toBe(kBase);

    const kDiffCrop = computeTextureCacheKey({
      ...baseItem,
      texture: { ...baseItem.texture, cropRect: { x: 0.1, y: 0.2, w: 0.4, h: 0.4 } },
    });
    expect(kDiffCrop).not.toBe(kBase);

    const kDiffDecalCrop = computeTextureCacheKey({
      ...baseItem,
      texture: { ...baseItem.texture, decalCropRect: { x: 0.2, y: 0.2, w: 0.25, h: 0.25 } },
    });
    expect(kDiffDecalCrop).not.toBe(kBase);
  });

  it('detects failed matting on low-contrast white-on-white image and signals fallback', () => {
    const whiteOnWhite = makeImage(48, 48, () => [252, 252, 252]);
    const seg = segmentFlatLayGarment(whiteOnWhite);
    expect(seg.passedSanityCheck).toBe(false);
    expect(seg.failureReason).toBeTruthy();
  });

  it('evicts and disposes unreferenced GPU textures strictly in LRU order while preserving active refs', () => {
    const cache = new LruTextureCache(2);
    const t1 = new THREE.DataTexture(new Uint8Array(4), 1, 1);
    const t2 = new THREE.DataTexture(new Uint8Array(4), 1, 1);
    const t3 = new THREE.DataTexture(new Uint8Array(4), 1, 1);
    const s1 = vi.spyOn(t1, 'dispose');
    const s2 = vi.spyOn(t2, 'dispose');

    cache.insertAndAcquire('k1', t1);
    cache.insertAndAcquire('k2', t2);
    // Release k1 so it is evictable; keep k2 actively referenced
    cache.release('k1');
    expect(cache.getRefCount('k1')).toBe(0);
    expect(cache.getRefCount('k2')).toBe(1);

    cache.insertAndAcquire('k3', t3);
    expect(s1).toHaveBeenCalledTimes(1);
    expect(s2).not.toHaveBeenCalled();
    expect(cache.size).toBe(2);

    cache.disposeAll();
    expect(s2).toHaveBeenCalledTimes(1);
  });

  it('locates clean trouser fabric on a full-body editorial photo while rejecting face/backdrop crops', () => {
    // 100x100 simulated standing model on white studio backdrop:
    // Head/skin top center (y 6..20), white shirt (y 20..50), sage-olive trousers (y 52..92, x 32..68)
    const editorial = makeImage(100, 100, (x, y) => {
      if (x >= 44 && x <= 56 && y >= 6 && y <= 20) return [198, 146, 118]; // skin/face
      if (x >= 34 && x <= 66 && y >= 22 && y <= 50) return [242, 240, 236]; // white shirt
      if (x >= 32 && x <= 68 && y >= 52 && y <= 92) return [142, 148, 108]; // sage-olive trousers
      return [250, 250, 250]; // white studio wall
    });

    // Bad crop spanning head + white background must be rejected in favor of clean lower trouser patch
    const res = findCleanFabricSwatch(editorial, 'bottom', { x: 0.35, y: 0.05, w: 0.35, h: 0.35 });
    expect(res.clean).toBe(true);
    expect(res.rect.y).toBeGreaterThanOrEqual(0.5);
    expect(res.sampledHex).toBe('#8e946c');
  });
});
