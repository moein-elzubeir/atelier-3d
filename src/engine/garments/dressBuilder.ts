import type * as THREE from 'three';
import type { ParametricFitSolution } from '@/fit/fitEngine';
import type { GarmentItem } from '@/types/domain';
import { circumferenceToEllipseRadii } from '../bodyLandmarks';
import { loftRingsToGeometry, mergeGeometriesWithGroups, type LoftRing } from '../meshUtils';
import type { BodyLandmarks, GarmentMeshOutput, LayerContext } from '../types';
import { buildSleevesGeometry, makeNecklineDropFn } from './topBuilder';

/**
 * Builds continuous bodice-to-skirt parametric dresses (mini / midi / maxi)
 * reusing neckline and armscye sleeve primitives.
 */
export function buildDressMesh(
  body: BodyLandmarks,
  fit: ParametricFitSolution,
  item: GarmentItem,
  _layerContext: LayerContext,
): GarmentMeshOutput {
  const gp = fit.geometryParams;
  const clearanceM = 0.0065;
  const hpsY = body.shoulderY + 0.012;
  const topY = item.neckline === 'strapless' ? body.chestY + 0.04 : hpsY;
  const hemY = Math.max(body.floorY + 0.025, hpsY - gp.lengthM);

  const chestSpec = circumferenceToEllipseRadii(gp.chestCircM, 0.76);
  const waistSpec = circumferenceToEllipseRadii(gp.waistCircM, 0.76);
  const hipSpec = circumferenceToEllipseRadii(gp.hipCircM, 0.76);
  const hemSpec = circumferenceToEllipseRadii(gp.hemCircM, 0.82);

  const sampleDressRadius = (y: number): { rx: number; rz: number } => {
    let targetRx: number;
    let targetRz: number;
    if (y >= body.waistY) {
      const t = Math.min(1, Math.max(0, (y - body.waistY) / Math.max(0.05, body.chestY - body.waistY)));
      targetRx = waistSpec.rx + (chestSpec.rx - waistSpec.rx) * t;
      targetRz = waistSpec.rz + (chestSpec.rz - waistSpec.rz) * t;
    } else if (y >= body.hipY) {
      const t = (body.waistY - y) / Math.max(0.05, body.waistY - body.hipY);
      targetRx = waistSpec.rx + (hipSpec.rx - waistSpec.rx) * t;
      targetRz = waistSpec.rz + (hipSpec.rz - waistSpec.rz) * t;
    } else {
      const t = Math.min(1, Math.max(0, (body.hipY - y) / Math.max(0.08, body.hipY - hemY)));
      targetRx = hipSpec.rx + (Math.max(hipSpec.rx * 0.96, hemSpec.rx) - hipSpec.rx) * t;
      targetRz = hipSpec.rz + (Math.max(hipSpec.rz * 0.96, hemSpec.rz) - hipSpec.rz) * t;
    }

    const minRx =
      y >= body.crotchY
        ? body.sampleTorsoAtY(y).rx + clearanceM
        : body.legCenterOffsetXM + body.thighRadiusM + clearanceM;
    const minRz =
      y >= body.crotchY
        ? body.sampleTorsoAtY(y).rz + clearanceM
        : body.thighRadiusM + clearanceM;

    return {
      rx: Math.max(minRx, targetRx),
      rz: Math.max(minRz, targetRz),
    };
  };

  const ringCount = 16;
  const rings: LoftRing[] = [];
  const neckMod = makeNecklineDropFn(item.neckline);
  const neckRing = body.torsoRings[body.torsoRings.length - 1]!;

  for (let i = 0; i <= ringCount; i++) {
    const frac = i / ringCount;
    const y = hemY + (topY - hemY) * frac;
    const { rx, rz } = sampleDressRadius(y);
    const isShoulderCap = frac > 0.92 && item.neckline !== 'strapless';
    const capT = isShoulderCap ? (frac - 0.92) / 0.08 : 0;

    rings.push({
      y,
      rx: isShoulderCap ? rx * (1 - capT) + Math.max(neckRing.rx + 0.014, rx * 0.48) * capT : rx,
      rz: isShoulderCap ? rz * (1 - capT) + Math.max(neckRing.rz + 0.014, rz * 0.58) * capT : rz,
      zOffset: y >= body.crotchY ? body.sampleTorsoAtY(y).zOffset ?? 0 : 0,
      v: frac,
      yMod: i === ringCount ? neckMod : undefined,
    });
  }

  const parts: Array<{ geometry: THREE.BufferGeometry; materialIndex: number }> = [
    { geometry: loftRingsToGeometry(rings, { radialSegments: 36 }), materialIndex: 0 },
  ];

  const sleeves = buildSleevesGeometry(body, fit, item, body.leftArm.bicepRadiusM, clearanceM);
  if (sleeves) {
    parts.push({ geometry: sleeves, materialIndex: 0 });
  }

  const geometry: THREE.BufferGeometry = mergeGeometriesWithGroups(parts);
  return {
    geometry,
    uvLayout: 'front_back_atlas',
    hasDualShellLining: false,
    renderEnvelopeAtY: sampleDressRadius,
    renderArmRadiusM: Math.max(body.leftArm.bicepRadiusM + clearanceM, gp.bicepCircM / (2 * Math.PI)),
  };
}
