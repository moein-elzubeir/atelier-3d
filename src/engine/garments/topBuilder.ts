import * as THREE from 'three';
import type { ParametricFitSolution } from '@/fit/fitEngine';
import type { GarmentItem, NecklineStyle } from '@/types/domain';
import { sampleArmCenterAndTangent } from '../bodyLandmarks';
import { computeTopRenderEnvelopeAtY, computeTopVerticalBounds } from '../envelopes';
import {
  buildCurvedLimbTube,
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
  const elbowR = Math.max(body.leftArm.elbowRadiusM + layerClearanceM + 0.004, bicepR * 0.9);
  const cuffR = Math.max(
    body.leftArm.wristRadiusM + layerClearanceM + 0.005,
    Math.min(bicepR * 0.96, gp.cuffCircM / (2 * Math.PI)),
  );
  const len = Math.min(body.leftArm.lengthM * 1.15, gp.sleeveLengthM);
  const dropOffset = gp.shoulderDropM;

  const sleeves: Array<{ geometry: THREE.BufferGeometry; materialIndex: number }> = [];
  for (const arm of [body.leftArm, body.rightArm]) {
    const startOrigin: [number, number, number] = [
      arm.shoulderOrigin[0] + arm.side * Math.min(0.028, dropOffset * 0.38),
      arm.shoulderOrigin[1] - Math.min(0.022, dropOffset * 0.3),
      arm.shoulderOrigin[2],
    ];

    const distFractions = [-0.012 / Math.max(0.1, len), 0.06, 0.28, 0.5, 0.74, 1.0];
    const stations = distFractions.map((frac) => {
      const distM = frac * len;
      const { point, tangent } = sampleArmCenterAndTangent(arm, distM, startOrigin);
      const t = Math.max(0, Math.min(1, frac));
      const r =
        t < 0.08
          ? bicepR * 1.02
          : t < 0.5
            ? bicepR + (elbowR - bicepR) * ((t - 0.08) / 0.42)
            : elbowR + (cuffR - elbowR) * ((t - 0.5) / 0.5);
      return { point, tangent, rx: r, rz: r, v: t };
    });

    const tube = buildCurvedLimbTube({
      stations,
      radialSegments: 20,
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
