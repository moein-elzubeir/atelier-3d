import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { DEFAULT_BODY_PROFILES, STARTER_GARMENTS } from '@/types/defaults';
import type { BodyProfile, GarmentItem } from '@/types/domain';
import { circumferenceToEllipseRadii, computeBodyLandmarks } from './bodyLandmarks';
import { resolveOutfitLayering } from './layeringEngine';
import { buildMannequinGeometry } from './mannequinBuilder';
import { buildDualShellOpenFront, buildLimbTube, loftRingsToGeometry } from './meshUtils';
import { buildSleevesGeometry } from './garments/topBuilder';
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

  it('maps front_back_atlas UVs with front-center at u ≈ 0.25 and back-center at u ≈ 0.75', () => {
    const geo = loftRingsToGeometry(
      [
        { y: 0.8, rx: 0.18, rz: 0.14 },
        { y: 1.2, rx: 0.19, rz: 0.15 },
      ],
      { radialSegments: 36, uvMode: 'front_back_atlas' },
    );
    const pos = geo.getAttribute('position');
    const uv = geo.getAttribute('uv');

    let foundFront = false;
    let foundBack = false;
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i);
      const z = pos.getZ(i);
      const u = uv.getX(i);
      if (Math.abs(x) < 0.005 && z > 0.1) {
        expect(u).toBeCloseTo(0.25, 2);
        foundFront = true;
      }
      if (Math.abs(x) < 0.005 && z < -0.1) {
        expect(u).toBeCloseTo(0.75, 2);
        foundBack = true;
      }
    }
    expect(foundFront).toBe(true);
    expect(foundBack).toBe(true);
    geo.dispose();
  });

  it('produces outward face & cap normals on loftRingsToGeometry, buildLimbTube, and buildDualShellOpenFront', () => {
    // 1. loftRingsToGeometry caps
    const cappedCylinder = loftRingsToGeometry(
      [
        { y: 0, rx: 0.15, rz: 0.15 },
        { y: 0.5, rx: 0.15, rz: 0.15 },
      ],
      { radialSegments: 24, capBottom: true, capTop: true },
    );
    const cPos = cappedCylinder.getAttribute('position');
    const cNorm = cappedCylinder.getAttribute('normal');
    // Second-to-last vertex is bottom cap center, last vertex is top cap center
    const bottomCenterIdx = cPos.count - 2;
    const topCenterIdx = cPos.count - 1;
    expect(cNorm.getY(bottomCenterIdx)).toBeLessThan(-0.5);
    expect(cNorm.getY(topCenterIdx)).toBeGreaterThan(0.5);
    cappedCylinder.dispose();

    // 2. buildLimbTube caps
    const dir = new THREE.Vector3(0.3, -0.95, 0.05).normalize();
    const tube = buildLimbTube({
      origin: [0.2, 1.3, 0],
      direction: [dir.x, dir.y, dir.z],
      stations: [
        { distM: 0, radiusM: 0.06 },
        { distM: 0.4, radiusM: 0.05 },
      ],
      radialSegments: 16,
      capStart: true,
      capEnd: true,
    });
    const tPos = tube.getAttribute('position');
    const tNorm = tube.getAttribute('normal');
    const startCapIdx = tPos.count - 2;
    const endCapIdx = tPos.count - 1;
    const startN = new THREE.Vector3(tNorm.getX(startCapIdx), tNorm.getY(startCapIdx), tNorm.getZ(startCapIdx));
    const endN = new THREE.Vector3(tNorm.getX(endCapIdx), tNorm.getY(endCapIdx), tNorm.getZ(endCapIdx));
    expect(startN.dot(dir.clone().negate())).toBeGreaterThan(0.5);
    expect(endN.dot(dir)).toBeGreaterThan(0.5);
    tube.dispose();

    // 3. buildDualShellOpenFront: outer radial normals outward, inner lining radial normals inward,
    //    and top/collar rim normals upward (+Y)
    const dual = buildDualShellOpenFront(
      [
        { y: 0.7, rx: 0.2, rz: 0.16 },
        { y: 1.0, rx: 0.2, rz: 0.16 },
        { y: 1.3, rx: 0.2, rz: 0.16 },
      ],
      0.44,
      0.003,
      32,
    );
    const dPos = dual.getAttribute('position');
    const dNorm = dual.getAttribute('normal');
    const dIdx = dual.getIndex()!;
    const group0 = dual.groups.filter((g) => g.materialIndex === 0);
    const group1 = dual.groups.filter((g) => g.materialIndex === 1);
    expect(group0.length).toBeGreaterThan(0);
    expect(group1.length).toBeGreaterThan(0);

    // Check outer shell (first group0) mid-height vertices face radially outward
    let outerSideChecked = 0;
    const outerGrp = group0[0]!;
    for (let k = outerGrp.start; k < outerGrp.start + outerGrp.count; k++) {
      const vi = dIdx.getX(k);
      const y = dPos.getY(vi);
      if (Math.abs(y - 1.0) < 0.01) {
        const dot = dPos.getX(vi) * dNorm.getX(vi) + dPos.getZ(vi) * dNorm.getZ(vi);
        expect(dot).toBeGreaterThan(0);
        outerSideChecked++;
      }
    }
    expect(outerSideChecked).toBeGreaterThan(10);

    // Check inner lining (group1) mid-height vertices face radially inward
    let innerSideChecked = 0;
    const innerGrp = group1[0]!;
    for (let k = innerGrp.start; k < innerGrp.start + innerGrp.count; k++) {
      const vi = dIdx.getX(k);
      const y = dPos.getY(vi);
      if (Math.abs(y - 1.0) < 0.01) {
        const dot = dPos.getX(vi) * dNorm.getX(vi) + dPos.getZ(vi) * dNorm.getZ(vi);
        expect(dot).toBeLessThan(0);
        innerSideChecked++;
      }
    }
    expect(innerSideChecked).toBeGreaterThan(10);

    // Check top/collar rim strip (second group0 = rimGeo) has upward (+Y) normals at y ≈ 1.3
    let topRimUpward = 0;
    const rimGrp = group0[1]!;
    for (let k = rimGrp.start; k < rimGrp.start + rimGrp.count; k++) {
      const vi = dIdx.getX(k);
      if (Math.abs(dPos.getY(vi) - 1.3) < 0.005 && dNorm.getY(vi) > 0.5) {
        topRimUpward++;
      }
    }
    expect(topRimUpward).toBeGreaterThan(10);
    dual.dispose();
  });

  it('shortens tucked standard top hem to tuckWaistY - 0.03 instead of hanging to rawHemY', async () => {
    const profile = DEFAULT_BODY_PROFILES[0]!;
    const garments = new Map<string, GarmentItem>(STARTER_GARMENTS.map((g) => [g.id, g]));

    const untuckedScene = resolveOutfitLayering(profile, garments, {
      top: { itemId: 'starter-tee', sizeLabel: 'M', tucked: false },
      bottom: { itemId: 'starter-trousers', sizeLabel: 'M' },
    });
    const tuckedScene = resolveOutfitLayering(profile, garments, {
      top: { itemId: 'starter-tee', sizeLabel: 'M', tucked: true },
      bottom: { itemId: 'starter-trousers', sizeLabel: 'M' },
    });

    const untuckedTop = untuckedScene.items.find((i) => i.slot === 'top')!;
    const tuckedTop = tuckedScene.items.find((i) => i.slot === 'top')!;
    const tuckWaistY = tuckedTop.layerContext.activeBottomWaistbandY!;

    const untuckedMesh = await defaultMeshRegistry.buildGarment(
      untuckedScene.body,
      untuckedTop.fit,
      untuckedTop.item,
      untuckedTop.layerContext,
    );
    const tuckedMesh = await defaultMeshRegistry.buildGarment(
      tuckedScene.body,
      tuckedTop.fit,
      tuckedTop.item,
      tuckedTop.layerContext,
    );

    const minY = (geo: THREE.BufferGeometry): number => {
      const pos = geo.getAttribute('position');
      let m = Infinity;
      for (let i = 0; i < pos.count; i++) m = Math.min(m, pos.getY(i));
      return m;
    };

    const rawHemY = Math.max(
      untuckedScene.body.kneeY,
      untuckedScene.body.shoulderY + 0.012 - untuckedTop.fit.geometryParams.lengthM,
    );
    const untuckedMinY = minY(untuckedMesh.geometry);
    const tuckedMinY = minY(tuckedMesh.geometry);

    expect(untuckedMinY).toBeCloseTo(rawHemY, 2);
    expect(tuckedMinY).toBeGreaterThanOrEqual(tuckWaistY - 0.035);
    expect(tuckedMinY).toBeLessThan(tuckWaistY);

    untuckedMesh.geometry.dispose();
    tuckedMesh.geometry.dispose();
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

  it('builds valid meshes for all 5 garment categories + enforces non-clipping render envelopes everywhere', async () => {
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

    const longCoatItem: GarmentItem = {
      ...STARTER_GARMENTS[2]!,
      id: 'test-long-coat',
      subType: 'coat',
      fitIntent: 'slim',
      sizes: [{ sizeLabel: 'S', chestGarmentCm: 104, waistGarmentCm: 92, lengthCm: 112, sleeveLengthCm: 62 }],
    };

    const lowRiseJeans: GarmentItem = {
      ...STARTER_GARMENTS[1]!,
      id: 'test-low-rise-jeans',
      subType: 'jeans',
      fitIntent: 'slim',
      sizes: [
        {
          sizeLabel: 'M',
          waistGarmentCm: 76,
          hipGarmentCm: 98,
          riseCm: 20,
          inseamCm: 78,
        },
      ],
    };

    const heelItem: GarmentItem = {
      ...STARTER_GARMENTS[3]!,
      id: 'test-heel',
      subType: 'heel',
    };

    const garments = new Map<string, GarmentItem>(
      [...STARTER_GARMENTS, dressItem, longCoatItem, lowRiseJeans, heelItem].map((g) => [g.id, g]),
    );

    // Outfit 1: untucked oversized/boxy tee (L) + pleated trousers + slim open-front blazer (S) + heels
    const scene = resolveOutfitLayering(profile, garments, {
      top: { itemId: 'starter-tee', sizeLabel: 'L', tucked: false },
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

    // Verify strict non-clipping radial ordering: outerRenderR > topRenderR > bodyR at chestY, waistY, and armpitY
    const topOut = builtBySlot.get('top')!;
    for (const [label, y] of [
      ['chestY', scene.body.chestY],
      ['waistY', scene.body.waistY],
      ['armpitY', scene.body.armpitY],
    ] as const) {
      const bodyR = scene.body.sampleTorsoAtY(y);
      const topR = topOut.renderEnvelopeAtY!(y);
      const outerR = blazerOut.renderEnvelopeAtY!(y);
      expect(topR.rx, `top.rx > body.rx at ${label}`).toBeGreaterThan(bodyR.rx);
      expect(outerR.rx, `outer.rx > top.rx at ${label}`).toBeGreaterThan(topR.rx);
      expect(topR.rz, `top.rz > body.rz at ${label}`).toBeGreaterThan(bodyR.rz);
      expect(outerR.rz, `outer.rz > top.rz at ${label}`).toBeGreaterThan(topR.rz);
    }

    for (const out of builtBySlot.values()) out.geometry.dispose();

    // Outfit 2: midi dress + slim long coat -> outerRenderR > dressRenderR below hipY
    const dressScene = resolveOutfitLayering(profile, garments, {
      dress: { itemId: 'test-dress', sizeLabel: 'M' },
      outerwear: { itemId: 'test-long-coat', sizeLabel: 'S', openFront: false },
      footwear: { itemId: 'starter-loafer', sizeLabel: 'EU 41' },
    });
    const dressBuilt = new Map<string, Awaited<ReturnType<typeof defaultMeshRegistry.buildGarment>>>();
    for (const resolved of dressScene.items) {
      const out = await defaultMeshRegistry.buildGarment(
        dressScene.body,
        resolved.fit,
        resolved.item,
        resolved.layerContext,
      );
      assertValidGeometry(out.geometry, `dressScene:${resolved.slot}`);
      dressBuilt.set(resolved.slot, out);
    }
    const belowHipY = dressScene.body.hipY - 0.14;
    const dressBelowHip = dressBuilt.get('dress')!.renderEnvelopeAtY!(belowHipY);
    const coatBelowHip = dressBuilt.get('outerwear')!.renderEnvelopeAtY!(belowHipY);
    expect(coatBelowHip.rx).toBeGreaterThan(dressBelowHip.rx);
    expect(coatBelowHip.rz).toBeGreaterThan(dressBelowHip.rz);
    for (const out of dressBuilt.values()) out.geometry.dispose();

    // Outfit 3: tucked top into low-rise jeans -> tuckedTopR < bottomWaistR at waistbandY
    const lowRiseScene = resolveOutfitLayering(profile, garments, {
      top: { itemId: 'starter-tee', sizeLabel: 'M', tucked: true },
      bottom: { itemId: 'test-low-rise-jeans', sizeLabel: 'M' },
    });
    const lowRiseTop = lowRiseScene.items.find((i) => i.slot === 'top')!;
    const lowRiseBottom = lowRiseScene.items.find((i) => i.slot === 'bottom')!;
    const lowRiseTopOut = await defaultMeshRegistry.buildGarment(
      lowRiseScene.body,
      lowRiseTop.fit,
      lowRiseTop.item,
      lowRiseTop.layerContext,
    );
    const lowRiseBottomOut = await defaultMeshRegistry.buildGarment(
      lowRiseScene.body,
      lowRiseBottom.fit,
      lowRiseBottom.item,
      lowRiseBottom.layerContext,
    );
    const wbY = lowRiseBottomOut.waistbandY!;
    const tuckedAtWb = lowRiseTopOut.renderEnvelopeAtY!(wbY);
    expect(tuckedAtWb.rx).toBeLessThan(lowRiseBottomOut.waistbandRx!);
    expect(tuckedAtWb.rz).toBeLessThan(lowRiseBottomOut.waistbandRz!);
    lowRiseTopOut.geometry.dispose();
    lowRiseBottomOut.geometry.dispose();
  });

  it('keeps oversized long-sleeve top shoulder cap outside upper-back torso and sleeves aligned with elbow centerline', async () => {
    const profile = DEFAULT_BODY_PROFILES[0]!;
    const baseTee = STARTER_GARMENTS.find((g) => g.id === 'starter-tee')!;
    const oversizedLongSleeve: GarmentItem = {
      ...baseTee,
      id: 'test-oversized-ls',
      fitIntent: 'oversized',
      sleeveStyle: 'long',
      sizes: baseTee.sizes.map((s) => ({
        ...s,
        chestGarmentCm: (s.chestGarmentCm ?? 108) + 14,
        shoulderCm: (s.shoulderCm ?? 46) + 8,
        sleeveLengthCm: 62,
      })),
    };

    const garments = new Map<string, GarmentItem>([[oversizedLongSleeve.id, oversizedLongSleeve]]);
    const scene = resolveOutfitLayering(profile, garments, {
      top: { itemId: oversizedLongSleeve.id, sizeLabel: 'M', tucked: false },
    });
    const resolvedTop = scene.items[0]!;
    const built = await defaultMeshRegistry.buildGarment(
      scene.body,
      resolvedTop.fit,
      resolvedTop.item,
      resolvedTop.layerContext,
    );
    assertValidGeometry(built.geometry, 'oversized-long-sleeve');

    // Upper-back shoulder cap must strictly clear body torso cross-section up to hpsY
    for (const y of [scene.body.shoulderY, scene.body.shoulderY + 0.015, scene.body.neckBaseY - 0.015]) {
      const b = scene.body.sampleTorsoAtY(y);
      const env = built.renderEnvelopeAtY!(y);
      expect(env.rx).toBeGreaterThan(b.rx + 0.008);
      expect(env.rz).toBeGreaterThan(b.rz + 0.012);
    }

    // Verify right-sleeve vertices around elbow stay strictly outside arm elbow radius along arm axis
    const sleevesGeo = buildSleevesGeometry(
      scene.body,
      resolvedTop.fit,
      resolvedTop.item,
      scene.body.leftArm.bicepRadiusM,
      0.0065,
    )!;
    const arm = scene.body.rightArm;
    const elbowDist = arm.lengthM * 0.5;
    const [ox, oy, oz] = arm.shoulderOrigin;
    const [dx, dy, dz] = arm.direction;
    const pos = sleevesGeo.getAttribute('position');
    let elbowVerts = 0;
    let minRadialClearance = Number.POSITIVE_INFINITY;
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i);
      const y = pos.getY(i);
      const z = pos.getZ(i);
      if (x <= 0) continue; // right arm only
      const vx = x - ox;
      const vy = y - oy;
      const vz = z - oz;
      const along = vx * dx + vy * dy + vz * dz;
      if (Math.abs(along - elbowDist) < 0.025) {
        const px = vx - along * dx;
        const py = vy - along * dy;
        const pz = vz - along * dz;
        const radial = Math.hypot(px, py, pz);
        if (radial < minRadialClearance) minRadialClearance = radial;
        elbowVerts++;
      }
    }
    expect(elbowVerts).toBeGreaterThan(10);
    expect(minRadialClearance).toBeGreaterThan(arm.elbowRadiusM + 0.015);
    sleevesGeo.dispose();
    built.geometry.dispose();
  });
});
