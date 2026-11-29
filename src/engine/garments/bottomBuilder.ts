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

    const ringCount = 10;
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
      rings.push({
        y,
        rx: Math.max(rx, y >= body.crotchY ? b.rx + clearanceM : stanceX + legRAtY + clearanceM),
        rz: Math.max(rz, y >= body.crotchY ? b.rz + clearanceM : legRAtY + clearanceM),
        v: frac,
      });
    }

    const geometry = loftRingsToGeometry(rings, { radialSegments: 36 });
    return {
      geometry,
      uvLayout: 'cylindrical_tile',
      hasDualShellLining: false,
      waistbandY,
      waistbandRx: waistRx,
      waistbandRz: waistRz,
    };
  }

  // Trousers / jeans / shorts using explicit Y-saddle bifurcation
  const hemY = Math.max(body.floorY + 0.015, body.crotchY - gp.inseamM);
  const thighR = Math.max(body.thighRadiusM + clearanceM, gp.thighCircM / (2 * Math.PI));
  const kneeR = Math.max(body.kneeRadiusM + clearanceM, gp.kneeCircM / (2 * Math.PI));
  const hemR = Math.max(body.ankleRadiusM + clearanceM + 0.004, gp.hemCircM / (2 * Math.PI));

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
    radialSegments: 24,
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
