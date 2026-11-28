import * as THREE from 'three';
import type { ParametricFitSolution } from '@/fit/fitEngine';
import type { GarmentItem, NecklineStyle } from '@/types/domain';
import { computeTopRenderEnvelopeAtY, computeTopVerticalBounds } from '../envelopes';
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
  const { hpsY, topY, effectiveHemY } = computeTopVerticalBounds(body, fit, item, layerContext);

  const sampleRenderRadius = (y: number): { rx: number; rz: number } =>
    computeTopRenderEnvelopeAtY(body, fit, item, layerContext, y);

  const ringCount = 12;
  const rings: LoftRing[] = [];
  const neckMod = makeNecklineDropFn(item.neckline);

  for (let i = 0; i <= ringCount; i++) {
    const frac = i / ringCount;
    const y = effectiveHemY + (topY - effectiveHemY) * frac;
    const b = body.sampleTorsoAtY(y);
    const { rx, rz } = sampleRenderRadius(y);

    rings.push({
      y,
      rx,
      rz,
      zOffset: b.zOffset ?? 0,
      v: frac,
      yMod: i === ringCount ? neckMod : undefined,
    });
  }

  const parts: Array<{ geometry: THREE.BufferGeometry; materialIndex: number }> = [];
  const torsoGeo = loftRingsToGeometry(rings, {
    radialSegments: 36,
    uvMode: 'front_back_atlas',
  });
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
      { radialSegments: 28, uvMode: 'front_back_atlas' },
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
