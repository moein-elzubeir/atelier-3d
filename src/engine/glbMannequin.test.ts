import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { DEFAULT_BODY_PROFILES, STARTER_GARMENTS } from '@/types/defaults';
import {
  deformGlbMannequin,
  extractBodyLandmarksFromGlb,
  parseGlbMannequinBuffer,
} from './glbMannequin';
import { resolveOutfitLayering } from './layeringEngine';
import { defaultMeshRegistry } from './registry';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const modelsDir = path.resolve(__dirname, '../../public/models');

function readGlbArrayBuffer(filename: string): ArrayBuffer {
  const buf = fs.readFileSync(path.join(modelsDir, filename));
  const ab = new ArrayBuffer(buf.byteLength);
  new Uint8Array(ab).set(buf);
  return ab;
}

describe('GLB sculpted mannequin pipeline', () => {
  it('parses all 3 bundled CC0 MakeHuman GLBs into clean normalized BufferGeometries', async () => {
    for (const file of [
      'mannequin-feminine.glb',
      'mannequin-masculine.glb',
      'mannequin-neutral.glb',
    ]) {
      const parsed = await parseGlbMannequinBuffer(readGlbArrayBuffer(file));
      const pos = parsed.geometry.getAttribute('position');
      expect(pos.count).toBeGreaterThan(10_000);
      expect(parsed.metrics.heightM).toBeGreaterThan(1.5);
      expect(parsed.metrics.heightM).toBeLessThan(2.0);
      expect(parsed.metrics.crotchY).toBeGreaterThan(0.6);
      parsed.geometry.dispose();
    }
  });

  it('deforms the sculpted GLB live from BodyProfile cm sliders without NaNs', async () => {
    const base = await parseGlbMannequinBuffer(readGlbArrayBuffer('mannequin-feminine.glb'));
    const tallProfile = {
      ...DEFAULT_BODY_PROFILES[1]!,
      heightCm: 184,
      chestCm: 104,
      waistCm: 84,
      hipCm: 112,
      inseamCm: 86,
    };

    const deformed = deformGlbMannequin(base, tallProfile, 0.075);
    deformed.computeBoundingBox();
    const bb = deformed.boundingBox!;
    expect(bb.max.y).toBeGreaterThan(1.86);
    expect(bb.max.y).toBeLessThan(2.0);

    const pos = deformed.getAttribute('position');
    for (let i = 0; i < pos.count; i += 25) {
      expect(Number.isFinite(pos.getX(i))).toBe(true);
      expect(Number.isFinite(pos.getY(i))).toBe(true);
      expect(Number.isFinite(pos.getZ(i))).toBe(true);
    }

    // Extract surface-sampled landmarks and build garments cleanly around the GLB surface
    const landmarks = extractBodyLandmarksFromGlb(deformed, tallProfile, 0.075);
    expect(landmarks.torsoRings.length).toBeGreaterThanOrEqual(12);
    expect(landmarks.footCenterOffsetXM).toBeGreaterThan(0.08);
    expect(landmarks.rightArm.lengthM).toBeGreaterThan(0.38);

    // Every sculpted torso vertex between hip and chest (excluding relaxed forearms outside torso gap)
    // must sit strictly inside the extracted enclosing ellipse, and waist must stay cleanly tailored.
    const waistRing = landmarks.sampleTorsoAtY(landmarks.waistY);
    expect(waistRing.rx).toBeLessThan(0.2);
    let maxTorsoNorm = 0;
    for (let i = 0; i < pos.count; i++) {
      const y = pos.getY(i);
      if (y < landmarks.hipY || y > landmarks.chestY) continue;
      const ring = landmarks.sampleTorsoAtY(y);
      const x = Math.abs(pos.getX(i));
      if (x > ring.rx + 0.025) continue; // skip relaxed forearms outside torso-to-arm gap
      const norm = Math.hypot(x / ring.rx, (pos.getZ(i) - (ring.zOffset ?? 0)) / ring.rz);
      if (norm > maxTorsoNorm) maxTorsoNorm = norm;
    }
    expect(maxTorsoNorm).toBeLessThan(1.0);

    const garments = new Map(STARTER_GARMENTS.map((g) => [g.id, g]));
    const scene = resolveOutfitLayering(
      tallProfile,
      garments,
      {
        top: { itemId: 'starter-tee', sizeLabel: 'M', tucked: false },
        bottom: { itemId: 'starter-trousers', sizeLabel: 'M' },
        outerwear: { itemId: 'starter-blazer', sizeLabel: 'M', openFront: true },
        footwear: { itemId: 'starter-heel', sizeLabel: 'EU 38' },
      },
      landmarks,
    );

    for (const item of scene.items) {
      const out = await defaultMeshRegistry.buildGarment(
        landmarks,
        item.fit,
        item.item,
        item.layerContext,
      );
      expect(out.geometry.getAttribute('position').count).toBeGreaterThan(50);
      out.geometry.dispose();
    }

    deformed.dispose();
    base.geometry.dispose();
  });
});
