import type { ParametricFitSolution } from '@/fit/fitEngine';
import type { GarmentItem } from '@/types/domain';
import { circumferenceToEllipseRadii } from '../bodyLandmarks';
import { computeBottomWaistbandEnvelope } from '../envelopes';
import { buildYSaddleLowerBody, loftRingsToGeometry, type LoftRing } from '../meshUtils';
import type { BodyLandmarks, GarmentMeshOutput, LayerContext } from '../types';

/**
 * Builds parametric bottoms:
 *   - trousers / jeans / shorts -> Y-saddle 2-to-1 leg bifurcation (zero inner-thigh clipping)
 *   - skirt_mini / skirt_midi / skirt_maxi -> continuous flared waist-to-hem loft
 */
export function buildBottomMesh(
  body: BodyLandmarks,
  fit: ParametricFitSolution,
  item: GarmentItem,
  _layerContext: LayerContext,
): GarmentMeshOutput {
  const gp = fit.geometryParams;
  const clearanceM = 0.0085;
  const { waistbandY, waistRx, waistRz } = computeBottomWaistbandEnvelope(body, fit);

  const bodyAtHip = body.sampleTorsoAtY(body.hipY);
  const hipSpec = circumferenceToEllipseRadii(gp.hipCircM, 0.73);
  const hipRx = Math.max(bodyAtHip.rx + clearanceM + 0.002, hipSpec.rx);
  const hipRz = Math.max(bodyAtHip.rz + clearanceM + 0.002, hipSpec.rz);

  if (item.subType.startsWith('skirt_')) {
    const hemY = Math.max(body.floorY + 0.02, waistbandY - gp.lengthM);
    const hemSpec = circumferenceToEllipseRadii(gp.hemCircM, 0.82);
    const hemRx = Math.max(hipRx * 0.94, hemSpec.rx);
    const hemRz = Math.max(hipRz * 0.94, hemSpec.rz);

    const ringCount = 14;
    const rings: LoftRing[] = [];
    for (let i = 0; i <= ringCount; i++) {
      const frac = i / ringCount;
      const y = hemY + (waistbandY - hemY) * frac;
      let rx: number;
      let rz: number;
      if (y >= body.hipY) {
        const k = (y - body.hipY) / Math.max(0.04, waistbandY - body.hipY);
        rx = hipRx + (waistRx - hipRx) * k;
        rz = hipRz + (waistRz - hipRz) * k;
      } else {
        const k = (body.hipY - y) / Math.max(0.05, body.hipY - hemY);
        rx = hipRx + (hemRx - hipRx) * k;
        rz = hipRz + (hemRz - hipRz) * k;
      }
      const b = body.sampleTorsoAtY(Math.max(body.crotchY, y));
      const tDown = Math.min(1, Math.max(0, (body.crotchY - y) / Math.max(0.2, body.crotchY - body.ankleY)));
      const stanceX =
        body.legCenterOffsetXM +
        ((body.footCenterOffsetXM ?? body.legCenterOffsetXM) - body.legCenterOffsetXM) * tDown;
      const legRAtY = body.thighRadiusM + (body.ankleRadiusM - body.thighRadiusM) * tDown;
      const drapeStrength = Math.pow(1 - frac, 1.35) * 0.032;
      const isWaistSeam = frac > 0.88 && frac < 0.94;
      rings.push({
        y,
        rx: Math.max(rx, y >= body.crotchY ? b.rx + clearanceM : stanceX + legRAtY + clearanceM),
        rz: Math.max(rz, y >= body.crotchY ? b.rz + clearanceM : legRAtY + clearanceM),
        zOffset: b.zOffset ?? 0,
        v: frac,
        rMod:
          drapeStrength > 0.002
            ? (theta) => 1 + drapeStrength * (Math.cos(theta * 6) * 0.6 + Math.sin(theta * 10) * 0.4)
            : undefined,
        shadeMod: (theta) => {
          const foldWave =
            drapeStrength > 0.002
              ? (Math.cos(theta * 6) * 0.6 + Math.sin(theta * 10) * 0.4) * 0.07 * (1 - frac)
              : 0;
          return 1 + foldWave - (isWaistSeam ? 0.09 : 0) - (i === 0 ? 0.05 : 0);
        },
      });
    }

    const geometry = loftRingsToGeometry(rings, { radialSegments: 42 });
    return {
      geometry,
      uvLayout: 'cylindrical_tile',
      hasDualShellLining: false,
      waistbandY,
      waistbandRx: waistRx,
      waistbandRz: waistRz,
    };
  }

  // Trousers / jeans / shorts using unified single-mesh continuous tailored bifurcation
  const hemY = Math.max(body.floorY + 0.015, body.crotchY - gp.inseamM);
  const thighR = Math.max(body.thighRadiusM + clearanceM, gp.thighCircM / (2 * Math.PI));
  const kneeR = Math.max(body.kneeRadiusM + clearanceM, gp.kneeCircM / (2 * Math.PI));
  const hemR = Math.max(body.ankleRadiusM + clearanceM + 0.005, gp.hemCircM / (2 * Math.PI));
  const pelvisZ = body.sampleTorsoAtY(body.hipY).zOffset ?? 0;
  const waistZ = body.sampleTorsoAtY(waistbandY).zOffset ?? pelvisZ;

  const geometry = buildYSaddleLowerBody({
    hemY,
    kneeY: body.kneeY,
    crotchY: body.crotchY - 0.008,
    hipY: body.hipY,
    waistY: waistbandY,
    hemRadiusM: hemR,
    kneeRadiusM: kneeR,
    thighRadiusM: thighR,
    hipRx,
    hipRz,
    waistRx,
    waistRz,
    minLegCenterOffsetX: body.legCenterOffsetXM,
    footCenterOffsetX: body.footCenterOffsetXM,
    waistCenterZ: waistZ,
    pelvisCenterZ: pelvisZ,
    thighCenterZ: body.thighCenterZM ?? pelvisZ,
    kneeCenterZ: body.kneeCenterZM ?? body.thighCenterZM ?? pelvisZ,
    calfCenterZ: body.calfCenterZM ?? body.kneeCenterZM ?? pelvisZ,
    ankleCenterZ: body.ankleCenterZM ?? body.calfCenterZM ?? pelvisZ,
    pleated:
      item.subType === 'trousers' ||
      item.fitIntent === 'relaxed' ||
      item.fitIntent === 'oversized',
    radialSegments: 32,
  });

  return {
    geometry,
    uvLayout: 'cylindrical_tile',
    hasDualShellLining: false,
    waistbandY,
    waistbandRx: waistRx,
    waistbandRz: waistRz,
  };
}
