import * as THREE from 'three';
import type { ParametricFitSolution } from '@/fit/fitEngine';
import type { GarmentItem, NecklineStyle } from '@/types/domain';
import { circumferenceToEllipseRadii } from '../bodyLandmarks';
import {
  buildLimbTube,
  loftRingsToGeometry,
  mergeGeometriesWithGroups,
  type LoftRing,
} from '../meshUtils';
import type { BodyLandmarks, GarmentMeshOutput, LayerContext } from '../types';

export function makeNecklineDropFn(style?: NecklineStyle): (theta: number) => number {
  return (theta: number) => {
    // theta = 0 is dead center front (+Z)
    const frontFactor = Math.max(0, Math.cos(theta));
    switch (style) {
      case 'vneck':
        return -0.11 * Math.pow(frontFactor, 2.2);
      case 'scoop':
        return -0.075 * Math.pow(frontFactor, 1.4);
      case 'strapless':
        return -0.14;
      case 'turtleneck':
        return 0.045;
      case 'collar':
        return -0.04 * Math.pow(frontFactor, 2);
      case 'crew':
      default:
        return -0.032 * Math.pow(frontFactor, 1.8);
    }
  };
}

export function buildSleevesGeometry(
  body: BodyLandmarks,
  fit: ParametricFitSolution,
  item: GarmentItem,
  minArmRadiusM: number,
  layerClearanceM: number,
): THREE.BufferGeometry | null {
  const gp = fit.geometryParams;
  if (gp.sleeveLengthM <= 0.02 || item.sleeveStyle === 'sleeveless' || item.subType === 'tank') {
    return null;
  }

  const bicepR = Math.max(minArmRadiusM + layerClearanceM, gp.bicepCircM / (2 * Math.PI));
  const cuffR = Math.max(
    body.leftArm.wristRadiusM + layerClearanceM + 0.004,
    Math.min(bicepR * 0.96, gp.cuffCircM / (2 * Math.PI)),
  );
  const len = Math.min(body.leftArm.lengthM * 1.15, gp.sleeveLengthM);
  const dropOffset = gp.shoulderDropM;

  const sleeves: Array<{ geometry: THREE.BufferGeometry; materialIndex: number }> = [];
  for (const arm of [body.leftArm, body.rightArm]) {
    // Start sleeve slightly inside shoulder cap and extend downward along A-pose arm axis
    const dir = new THREE.Vector3(...arm.direction).normalize();
    const startOrigin: [number, number, number] = [
      arm.shoulderOrigin[0] + arm.side * Math.min(0.03, dropOffset * 0.4),
      arm.shoulderOrigin[1] - Math.min(0.025, dropOffset * 0.35),
      arm.shoulderOrigin[2],
    ];
    const stations = [
      { distM: -0.012, radiusM: bicepR * 0.98 },
      { distM: 0.02, radiusM: bicepR * 1.04 },
      { distM: len * 0.45, radiusM: bicepR * 0.92 + cuffR * 0.08 },
      { distM: len, radiusM: cuffR },
    ];
    const tube = buildLimbTube({
      origin: startOrigin,
      direction: [dir.x, dir.y, dir.z],
      stations,
      radialSegments: 18,
      capStart: true,
      capEnd: false,
    });
    sleeves.push({ geometry: tube, materialIndex: 0 });
  }
  return mergeGeometriesWithGroups(sleeves);
}

/**
 * Builds parametric tops (tshirt, shirt, sweater, tank, hoodie) with:
 *   - Armscye-integrated drop-shoulder torso + sleeves
 *   - HPS-anchored neckline trim (crew/vneck/scoop/collar/turtleneck/strapless)
 *   - Smooth 4cm bloused tuck taper when `layerContext.tucked` is active
 */
export function buildTopMesh(
  body: BodyLandmarks,
  fit: ParametricFitSolution,
  item: GarmentItem,
  layerContext: LayerContext,
): GarmentMeshOutput {
  const gp = fit.geometryParams;
  const clearanceM = 0.006;
  const hpsY = body.shoulderY + 0.012;
  const rawHemY = Math.max(body.kneeY, hpsY - gp.lengthM);

  const tucked = layerContext.tucked;
  const tuckWaistY = layerContext.activeBottomWaistbandY ?? body.waistY;
  const effectiveHemY = tucked ? Math.min(rawHemY, tuckWaistY - 0.03) : rawHemY;

  const chestSpec = circumferenceToEllipseRadii(gp.chestCircM, 0.76);
  const waistSpec = circumferenceToEllipseRadii(gp.waistCircM, 0.77);
  const hemSpec = circumferenceToEllipseRadii(gp.hemCircM, 0.78);

  const sampleRenderRadius = (y: number): { rx: number; rz: number } => {
    const b = body.sampleTorsoAtY(y);
    const tFromShoulder = Math.min(1, Math.max(0, (hpsY - y) / Math.max(0.2, hpsY - rawHemY)));
    let targetRx = chestSpec.rx;
    let targetRz = chestSpec.rz;

    if (tFromShoulder < 0.42) {
      targetRx = chestSpec.rx;
      targetRz = chestSpec.rz;
    } else if (tFromShoulder < 0.72) {
      const k = (tFromShoulder - 0.42) / 0.3;
      const midRx = item.fitIntent === 'boxy' || item.fitIntent === 'oversized'
        ? chestSpec.rx * 0.99
        : waistSpec.rx;
      const midRz = item.fitIntent === 'boxy' || item.fitIntent === 'oversized'
        ? chestSpec.rz * 0.99
        : waistSpec.rz;
      targetRx = chestSpec.rx + (midRx - chestSpec.rx) * k;
      targetRz = chestSpec.rz + (midRz - chestSpec.rz) * k;
    } else {
      const k = (tFromShoulder - 0.72) / 0.28;
      targetRx = waistSpec.rx + (hemSpec.rx - waistSpec.rx) * k;
      targetRz = waistSpec.rz + (hemSpec.rz - waistSpec.rz) * k;
    }

    // Smooth 4cm blousing taper into waistband when tucked
    if (tucked && y <= tuckWaistY + 0.04) {
      const bottomRx = layerContext.activeBottomWaistRx ?? b.rx + 0.008;
      const bottomRz = layerContext.activeBottomWaistRz ?? b.rz + 0.008;
      const tuckedTargetRx = Math.max(b.rx + 0.002, bottomRx - 0.002);
      const tuckedTargetRz = Math.max(b.rz + 0.002, bottomRz - 0.002);
      if (y <= tuckWaistY) {
        return { rx: tuckedTargetRx, rz: tuckedTargetRz };
      }
      const blend = (tuckWaistY + 0.04 - y) / 0.04;
      const smooth = blend * blend * (3 - 2 * blend);
      const outerRx = Math.max(b.rx + clearanceM, targetRx);
      const outerRz = Math.max(b.rz + clearanceM, targetRz);
      return {
        rx: outerRx + (tuckedTargetRx - outerRx) * smooth,
        rz: outerRz + (tuckedTargetRz - outerRz) * smooth,
      };
    }

    return {
      rx: Math.max(b.rx + clearanceM, targetRx),
      rz: Math.max(b.rz + clearanceM, targetRz),
    };
  };

  const ringCount = 12;
  const rings: LoftRing[] = [];
  const neckMod = makeNecklineDropFn(item.neckline);
  const topY = item.neckline === 'strapless' ? body.chestY + 0.04 : hpsY;

  for (let i = 0; i <= ringCount; i++) {
    const frac = i / ringCount;
    const y = effectiveHemY + (topY - effectiveHemY) * frac;
    const b = body.sampleTorsoAtY(y);
    const { rx, rz } = sampleRenderRadius(y);

    // Taper smoothly toward neck ring at the very top station
    const isShoulderCap = frac > 0.88 && item.neckline !== 'strapless';
    const neckRing = body.torsoRings[body.torsoRings.length - 1]!;
    const capT = isShoulderCap ? (frac - 0.88) / 0.12 : 0;

    // Slight drop-shoulder flare right around armpit/shoulder line
    const shoulderBoost =
      frac > 0.72 && frac < 0.92 ? Math.min(0.032, gp.shoulderDropM * 0.65) : 0;

    const finalRx = isShoulderCap
      ? rx * (1 - capT) + Math.max(neckRing.rx + 0.012, rx * 0.46) * capT
      : rx + shoulderBoost;
    const finalRz = isShoulderCap
      ? rz * (1 - capT) + Math.max(neckRing.rz + 0.012, rz * 0.56) * capT
      : rz;

    rings.push({
      y,
      rx: finalRx,
      rz: finalRz,
      zOffset: b.zOffset ?? 0,
      v: frac,
      yMod: i === ringCount ? neckMod : undefined,
    });
  }

  const parts: Array<{ geometry: THREE.BufferGeometry; materialIndex: number }> = [];
  const torsoGeo = loftRingsToGeometry(rings, { radialSegments: 36 });
  parts.push({ geometry: torsoGeo, materialIndex: 0 });

  // Collar / turtleneck rim band
  if (item.neckline === 'turtleneck' || item.neckline === 'collar') {
    const neckBase = body.torsoRings[body.torsoRings.length - 1]!;
    const collarHeight = item.neckline === 'turtleneck' ? 0.068 : 0.038;
    const collarGeo = loftRingsToGeometry(
      [
        { y: hpsY - 0.005, rx: neckBase.rx + 0.016, rz: neckBase.rz + 0.016, v: 0.92 },
        { y: hpsY + collarHeight, rx: neckBase.rx + 0.013, rz: neckBase.rz + 0.014, v: 1.0 },
      ],
      { radialSegments: 28 },
    );
    parts.push({ geometry: collarGeo, materialIndex: 0 });
  }

  const sleevesGeo = buildSleevesGeometry(body, fit, item, body.leftArm.bicepRadiusM, clearanceM);
  if (sleevesGeo) {
    parts.push({ geometry: sleevesGeo, materialIndex: 0 });
  }

  const geometry = mergeGeometriesWithGroups(parts);
  const armR = Math.max(body.leftArm.bicepRadiusM + clearanceM, gp.bicepCircM / (2 * Math.PI));

  return {
    geometry,
    uvLayout: 'front_back_atlas',
    hasDualShellLining: false,
    renderEnvelopeAtY: sampleRenderRadius,
    renderArmRadiusM: armR,
  };
}
