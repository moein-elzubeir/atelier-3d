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
  const hpsY = Math.min(
    body.neckBaseY - 0.014,
    body.shoulderY + Math.max(0.022, (body.neckBaseY - body.shoulderY) * 0.5),
  );
  const topY = item.neckline === 'strapless' ? body.chestY + 0.04 : hpsY;
  const hemY = Math.max(body.floorY + 0.025, hpsY - gp.lengthM);

  const sampleDressRadius = (y: number): { rx: number; rz: number } =>
    computeDressRenderEnvelopeAtY(body, fit, item, y);

  const ringCount = 20;
  const rings: LoftRing[] = [];
  const neckMod = makeNecklineDropFn(item.neckline);

  for (let i = 0; i <= ringCount; i++) {
    const frac = i / ringCount;
    const y = hemY + (topY - hemY) * frac;
    const { rx, rz } = sampleDressRadius(y);
    const belowHip = Math.max(0, (body.hipY - y) / Math.max(0.1, body.hipY - hemY));
    const drapeAmp = Math.pow(belowHip, 1.3) * 0.026;
    const nearWaist = Math.exp(-Math.pow((y - body.waistY) / 0.022, 2));

    rings.push({
      y,
      rx,
      rz,
      zOffset: y >= body.crotchY ? body.sampleTorsoAtY(y).zOffset ?? 0 : 0,
      v: frac,
      yMod: i === ringCount ? neckMod : undefined,
      rMod:
        drapeAmp > 0.001
          ? (theta) => 1 + drapeAmp * (Math.cos(theta * 6) * 0.6 + Math.sin(theta * 10) * 0.4)
          : undefined,
      shadeMod: (theta) => {
        const fold =
          drapeAmp > 0.001
            ? (Math.cos(theta * 6) * 0.6 + Math.sin(theta * 10) * 0.4) * 0.065 * belowHip
            : 0;
        return 1 + fold - nearWaist * 0.055 - (i === 0 ? 0.05 : 0);
      },
    });
  }

  const hemRing = rings[0]!;
  const hemRim = loftRingsToGeometry(
    [
      { y: hemRing.y + 0.004, rx: hemRing.rx * 0.975, rz: hemRing.rz * 0.975, zOffset: hemRing.zOffset, v: 0, shadeMod: () => 0.78 },
      { y: hemRing.y, rx: hemRing.rx, rz: hemRing.rz, zOffset: hemRing.zOffset, v: 0, shadeMod: () => 0.92 },
    ],
    { radialSegments: 42, invertWinding: true, uvMode: 'front_back_atlas' },
  );

  const parts: Array<{ geometry: THREE.BufferGeometry; materialIndex: number }> = [
    {
      geometry: loftRingsToGeometry(rings, {
        radialSegments: 42,
        uvMode: 'front_back_atlas',
      }),
      materialIndex: 0,
    },
    { geometry: hemRim, materialIndex: 0 },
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
