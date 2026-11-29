import type * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { DEFAULT_BODY_PROFILES, STARTER_GARMENTS } from '@/types/defaults';
import type { BodyProfile, GarmentItem } from '@/types/domain';
import { circumferenceToEllipseRadii, computeBodyLandmarks } from './bodyLandmarks';
import { resolveOutfitLayering } from './layeringEngine';
import { buildMannequinGeometry } from './mannequinBuilder';
import { defaultMeshRegistry } from './registry';

function assertValidGeometry(geo: THREE.BufferGeometry, label: string): void {
  const pos = geo.getAttribute('position');
  const norm = geo.getAttribute('normal');
  const uv = geo.getAttribute('uv');
  expect(pos, `${label} missing position`).toBeDefined();
  expect(norm, `${label} missing normal`).toBeDefined();
  expect(uv, `${label} missing uv`).toBeDefined();
  expect(pos.count, `${label} empty vertices`).toBeGreaterThan(20);

  for (let i = 0; i < pos.count; i++) {
    expect(Number.isFinite(pos.getX(i)), `${label} NaN x at ${i}`).toBe(true);
    expect(Number.isFinite(pos.getY(i)), `${label} NaN y at ${i}`).toBe(true);
    expect(Number.isFinite(pos.getZ(i)), `${label} NaN z at ${i}`).toBe(true);

    const nx = norm.getX(i);
    const ny = norm.getY(i);
    const nz = norm.getZ(i);
    const nLen = Math.hypot(nx, ny, nz);
    expect(Number.isFinite(nLen), `${label} NaN normal at ${i}`).toBe(true);
    expect(nLen, `${label} zero normal at ${i}`).toBeGreaterThan(0.5);

    const u = uv.getX(i);
    const v = uv.getY(i);
    expect(u, `${label} u out of [0,1]`).toBeGreaterThanOrEqual(0);
    expect(u, `${label} u out of [0,1]`).toBeLessThanOrEqual(1);
    expect(v, `${label} v out of [0,1]`).toBeGreaterThanOrEqual(0);
    expect(v, `${label} v out of [0,1]`).toBeLessThanOrEqual(1);
  }
}

describe('parametric 3D engine & layering', () => {
  it('never produces NaN radii in circumferenceToEllipseRadii across extreme inputs', () => {
    for (const c of [0.01, 0.5, 1.8, NaN, -5]) {
      for (const k of [0.1, 0.72, 2.5, NaN]) {
        const { rx, rz } = circumferenceToEllipseRadii(c, k);
        expect(Number.isFinite(rx) && rx > 0).toBe(true);
        expect(Number.isFinite(rz) && rz >= rx * 0.35).toBe(true);
      }
    }
  });

  it('builds valid mannequin geometry across default and extreme body profiles (waist > chest, heels)', () => {
    const extremeProfile: BodyProfile = {
      ...DEFAULT_BODY_PROFILES[0]!,
      heightCm: 158,
      chestCm: 92,
      waistCm: 112,
      hipCm: 118,
      inseamCm: 95, // clamped automatically to 0.54 * 158
    };

    for (const profile of [...DEFAULT_BODY_PROFILES, extremeProfile]) {
      const landmarks = computeBodyLandmarks(profile, 0.075);
      const mannequin = buildMannequinGeometry(landmarks);
      assertValidGeometry(mannequin, `mannequin:${profile.id}`);
      // Ensure inner thighs never intersect across x = 0
      expect(landmarks.legCenterOffsetXM).toBeGreaterThan(landmarks.thighRadiusM);
      mannequin.dispose();
    }
  });

  it('builds valid meshes for all 5 garment categories + enforces non-clipping render envelope', async () => {
    const profile = DEFAULT_BODY_PROFILES[0]!;
    const dressItem: GarmentItem = {
      id: 'test-dress',
      createdAt: 1,
      url: 'https://example.com/dress',
      brand: 'Atelier',
      title: 'Midi Slip Dress',
      category: 'dress',
      subType: 'dress_midi',
      fitIntent: 'regular',
      measurementSource: 'exact_garment',
      neckline: 'scoop',
      sleeveStyle: 'sleeveless',
      defaultSizeLabel: 'M',
      defaultStylingOptions: {},
      texture: { mode: 'solid_pbr', primaryHex: '#883344', fabric: 'silk_satin', patternType: 'solid' },
      sizes: [{ sizeLabel: 'M', chestGarmentCm: 98, waistGarmentCm: 82, hipGarmentCm: 105, lengthCm: 116 }],
    };

    const heelItem: GarmentItem = {
      ...STARTER_GARMENTS[3]!,
      id: 'test-heel',
      subType: 'heel',
    };

    const garments = new Map<string, GarmentItem>(
      [...STARTER_GARMENTS, dressItem, heelItem].map((g) => [g.id, g]),
    );

    // Outfit 1: tucked tee + pleated trousers + open-front blazer + heels
    const scene = resolveOutfitLayering(profile, garments, {
      top: { itemId: 'starter-tee', sizeLabel: 'L', tucked: true },
      bottom: { itemId: 'starter-trousers', sizeLabel: 'M' },
      outerwear: { itemId: 'starter-blazer', sizeLabel: 'S', openFront: true },
      footwear: { itemId: 'test-heel', sizeLabel: 'EU 41' },
    });

    // Slimmer blazer (S = 108cm) over oversized tee (L = 120cm) triggers conflict warning!
    expect(scene.allLayeringConflicts.length).toBeGreaterThan(0);

    const builtBySlot = new Map<string, Awaited<ReturnType<typeof defaultMeshRegistry.buildGarment>>>();
    for (const resolved of scene.items) {
      const out = await defaultMeshRegistry.buildGarment(
        scene.body,
        resolved.fit,
        resolved.item,
        resolved.layerContext,
      );
      assertValidGeometry(out.geometry, `slot:${resolved.slot}`);
      builtBySlot.set(resolved.slot, out);
    }

    // Verify open-front blazer has dual-shell material groups (0 = outer, 1 = lining)
    const blazerOut = builtBySlot.get('outerwear')!;
    expect(blazerOut.hasDualShellLining).toBe(true);
    const matIndices = new Set(blazerOut.geometry.groups.map((g) => g.materialIndex));
    expect(matIndices.has(0)).toBe(true);
    expect(matIndices.has(1)).toBe(true);

    // Verify strict non-clipping radial ordering: outerRenderR > topRenderR > bodyR at chestY
    const topOut = builtBySlot.get('top')!;
    const chestY = scene.body.chestY;
    const bodyChest = scene.body.sampleTorsoAtY(chestY);
    const topChest = topOut.renderEnvelopeAtY!(chestY);
    const outerChest = blazerOut.renderEnvelopeAtY!(chestY);
    expect(topChest.rx).toBeGreaterThan(bodyChest.rx);
    expect(outerChest.rx).toBeGreaterThan(topChest.rx);

    for (const out of builtBySlot.values()) out.geometry.dispose();

    // Outfit 2: midi dress + closed outerwear + loafer
    const dressScene = resolveOutfitLayering(profile, garments, {
      dress: { itemId: 'test-dress', sizeLabel: 'M' },
      outerwear: { itemId: 'starter-blazer', sizeLabel: 'M', openFront: false },
      footwear: { itemId: 'starter-loafer', sizeLabel: 'EU 41' },
    });
    for (const resolved of dressScene.items) {
      const out = await defaultMeshRegistry.buildGarment(
        dressScene.body,
        resolved.fit,
        resolved.item,
        resolved.layerContext,
      );
      assertValidGeometry(out.geometry, `dressScene:${resolved.slot}`);
      out.geometry.dispose();
    }
  });
});
