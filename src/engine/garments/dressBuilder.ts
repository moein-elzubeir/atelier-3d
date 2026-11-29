import type * as THREE from 'three';
import type { ParametricFitSolution } from '@/fit/fitEngine';
import type { GarmentItem } from '@/types/domain';
import { computeDressRenderEnvelopeAtY } from '../envelopes';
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

  const sampleDressRadius = (y: number): { rx: number; rz: number } =>
    computeDressRenderEnvelopeAtY(body, fit, item, y);

  const ringCount = 16;
  const rings: LoftRing[] = [];
  const neckMod = makeNecklineDropFn(item.neckline);

  for (let i = 0; i <= ringCount; i++) {
    const frac = i / ringCount;
    const y = hemY + (topY - hemY) * frac;
    const { rx, rz } = sampleDressRadius(y);

    rings.push({
      y,
      rx,
      rz,
      zOffset: y >= body.crotchY ? body.sampleTorsoAtY(y).zOffset ?? 0 : 0,
      v: frac,
      yMod: i === ringCount ? neckMod : undefined,
    });
  }

  const parts: Array<{ geometry: THREE.BufferGeometry; materialIndex: number }> = [
    {
      geometry: loftRingsToGeometry(rings, {
        radialSegments: 36,
        uvMode: 'front_back_atlas',
      }),
      materialIndex: 0,
    },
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
