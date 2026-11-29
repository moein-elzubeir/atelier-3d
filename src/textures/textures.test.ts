import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
import { dilateMaskedEdges, segmentFlatLayGarment } from './flatLayProjector';
import { generateFabricBumpPixels } from './pbrMaterials';
import { equalizeAndMakeTileableSwatch, type RgbaImageBuffer } from './swatchExtractor';
import { LruTextureCache } from './texturePipeline';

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
  it('generates distinct deterministic PBR bump maps across fabrics', () => {
    const denim = generateFabricBumpPixels('denim', 32);
    const rib = generateFabricBumpPixels('ribbed_knit', 32);
    expect(denim.length).toBe(32 * 32 * 4);
    expect(Buffer.from(denim).equals(Buffer.from(rib))).toBe(false);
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
});
