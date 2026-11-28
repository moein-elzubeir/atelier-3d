import * as THREE from 'three';
import {
  buildLimbTube,
  buildYSaddleLowerBody,
  loftRingsToGeometry,
  mergeGeometriesWithGroups,
} from './meshUtils';
import type { BodyLandmarks } from './types';

/**
 * Generates a cohesive studio tailor-mannequin mesh strictly aligned to `BodyLandmarks`.
 * Uses the shared Y-saddle pelvis/thigh merge so inner thighs never intersect,
 * smooth lofted torso, A-pose arms, stylized head, and heel-aware feet.
 */
export function buildMannequinGeometry(body: BodyLandmarks): THREE.BufferGeometry {
  const parts: Array<{ geometry: THREE.BufferGeometry; materialIndex: number }> = [];

  // 1. Torso loft from hip up to neck base (using crotch-to-neck landmark rings)
  const torsoGeo = loftRingsToGeometry(
    body.torsoRings.map((r) => ({
      y: r.y,
      rx: r.rx,
      rz: r.rz,
      zOffset: r.zOffset ?? 0,
    })),
    { radialSegments: 36, capTop: true, capBottom: false },
  );
  parts.push({ geometry: torsoGeo, materialIndex: 0 });

  // 2. Lower body (pelvis + Y-saddle + legs down to ankle)
  const waistRing = body.sampleTorsoAtY(body.waistY);
  const hipRing = body.sampleTorsoAtY(body.hipY);
  const lowerGeo = buildYSaddleLowerBody({
    hemY: body.ankleY,
    kneeY: body.kneeY,
    crotchY: body.crotchY,
    hipY: body.hipY,
    waistY: body.waistY,
    hemRadiusM: body.ankleRadiusM,
    kneeRadiusM: body.kneeRadiusM,
    thighRadiusM: body.thighRadiusM,
    hipRx: hipRing.rx * 0.995,
    hipRz: hipRing.rz * 0.995,
    waistRx: waistRing.rx * 0.99,
    waistRz: waistRing.rz * 0.99,
    minLegCenterOffsetX: body.legCenterOffsetXM,
    radialSegments: 24,
    capLegs: true,
  });
  parts.push({ geometry: lowerGeo, materialIndex: 0 });

  // 3. Neck & stylized sculpted head
  const neckRing = body.torsoRings[body.torsoRings.length - 1]!;
  const neckGeo = loftRingsToGeometry(
    [
      { y: body.neckBaseY - 0.008, rx: neckRing.rx * 1.04, rz: neckRing.rz * 1.04 },
      { y: body.neckBaseY + 0.04, rx: neckRing.rx * 0.88, rz: neckRing.rz * 0.9 },
      { y: body.neckBaseY + 0.088, rx: neckRing.rx * 0.92, rz: neckRing.rz * 0.96 },
    ],
    { radialSegments: 24, capTop: true },
  );
  parts.push({ geometry: neckGeo, materialIndex: 0 });

  const headGeo = new THREE.SphereGeometry(body.headRadiusM, 24, 18);
  headGeo.scale(0.84, 1.14, 0.92);
  headGeo.translate(0, body.headCenterY, 0.006);
  parts.push({ geometry: headGeo, materialIndex: 0 });

  // 4. Left & right A-pose arms + stylized mitten hands
  for (const arm of [body.leftArm, body.rightArm]) {
    const armGeo = buildLimbTube({
      origin: arm.shoulderOrigin,
      direction: arm.direction,
      stations: [
        { distM: -0.02, radiusM: arm.bicepRadiusM * 1.06 },
        { distM: 0.02, radiusM: arm.bicepRadiusM * 1.04 },
        { distM: arm.lengthM * 0.25, radiusM: arm.bicepRadiusM },
        { distM: arm.lengthM * 0.52, radiusM: arm.elbowRadiusM },
        { distM: arm.lengthM * 0.78, radiusM: arm.elbowRadiusM * 0.88 },
        { distM: arm.lengthM, radiusM: arm.wristRadiusM },
        { distM: arm.lengthM + 0.06, radiusM: arm.wristRadiusM * 0.95, zFlatten: 0.55 },
        { distM: arm.lengthM + 0.125, radiusM: arm.wristRadiusM * 0.45, zFlatten: 0.48 },
      ],
      radialSegments: 18,
      capStart: true,
      capEnd: true,
    });
    parts.push({ geometry: armGeo, materialIndex: 0 });
  }

  // 5. Left & right feet (flat or subtly plantarflexed when heelElevationM > 0)
  for (const side of [-1, 1] as const) {
    const footX = side * body.legCenterOffsetXM;
    const footGeo = new THREE.BoxGeometry(body.ankleRadiusM * 2.15, 0.042, 0.22);
    const pitch = Math.min(0.42, body.heelElevationM * 3.8);
    footGeo.rotateX(pitch);
    footGeo.translate(footX, Math.max(0.022, body.ankleY * 0.45), 0.055);
    parts.push({ geometry: footGeo, materialIndex: 0 });
  }

  return mergeGeometriesWithGroups(parts);
}
