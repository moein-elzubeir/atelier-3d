import type { ParametricFitSolution } from '@/fit/fitEngine';
import type { GarmentItem } from '@/types/domain';
import { circumferenceToEllipseRadii } from './bodyLandmarks';
import type { BodyLandmarks, LayerContext } from './types';

export interface BottomWaistbandEnvelope {
  waistbandY: number;
  waistRx: number;
  waistRz: number;
}

export interface TopVerticalBounds {
  hpsY: number;
  topY: number;
  rawHemY: number;
  effectiveHemY: number;
  tuckWaistY: number;
}

/**
 * Shared exact waistband envelope used identically by bottomBuilder and layeringEngine
 * so tucked tops clear low/mid/high-rise waistbands without clipping.
 */
export function computeBottomWaistbandEnvelope(
  body: BodyLandmarks,
  fit: ParametricFitSolution,
): BottomWaistbandEnvelope {
  const gp = fit.geometryParams;
  const clearanceM = 0.0055;
  const waistbandY = Math.min(body.chestY - 0.05, body.crotchY + gp.riseM);
  const bodyAtWaist = body.sampleTorsoAtY(waistbandY);
  const waistSpec = circumferenceToEllipseRadii(gp.waistCircM, 0.75);
  return {
    waistbandY,
    waistRx: Math.max(bodyAtWaist.rx + clearanceM, waistSpec.rx),
    waistRz: Math.max(bodyAtWaist.rz + clearanceM, waistSpec.rz),
  };
}

/**
 * Computes exact vertical hem and shoulder bounds for a parametric top,
 * accounting for tucked hem shortening (`Math.max(rawHemY, tuckWaistY - 0.03)`).
 */
export function computeTopVerticalBounds(
  body: BodyLandmarks,
  fit: ParametricFitSolution,
  item: GarmentItem,
  layerContext: Pick<LayerContext, 'tucked' | 'activeBottomWaistbandY'>,
): TopVerticalBounds {
  const gp = fit.geometryParams;
  const hpsY = Math.min(
    body.neckBaseY - 0.014,
    body.shoulderY + Math.max(0.022, (body.neckBaseY - body.shoulderY) * 0.5),
  );
  const topY = item.neckline === 'strapless' ? body.chestY + 0.04 : hpsY;
  const rawHemY = Math.max(body.kneeY, body.shoulderY + 0.012 - gp.lengthM);
  const tuckWaistY = layerContext.activeBottomWaistbandY ?? body.waistY;
  const effectiveHemY = layerContext.tucked
    ? Math.max(rawHemY, tuckWaistY - 0.03)
    : rawHemY;
  return { hpsY, topY, rawHemY, effectiveHemY, tuckWaistY };
}

/**
 * Shared exact rendered cross-section envelope for a top at height `y`,
 * including boxy/oversized waist retention, tucked waistband taper,
 * drop-shoulder `shoulderBoost`, and shoulder-cap neck taper.
 */
export function computeTopRenderEnvelopeAtY(
  body: BodyLandmarks,
  fit: ParametricFitSolution,
  item: GarmentItem,
  layerContext: Pick<
    LayerContext,
    'tucked' | 'activeBottomWaistbandY' | 'activeBottomWaistRx' | 'activeBottomWaistRz'
  >,
  y: number,
): { rx: number; rz: number } {
  const gp = fit.geometryParams;
  const clearanceM = 0.0065;
  const { hpsY, topY, rawHemY, effectiveHemY, tuckWaistY } = computeTopVerticalBounds(
    body,
    fit,
    item,
    layerContext,
  );

  const chestSpec = circumferenceToEllipseRadii(gp.chestCircM, 0.76);
  const waistSpec = circumferenceToEllipseRadii(gp.waistCircM, 0.77);
  const hemSpec = circumferenceToEllipseRadii(gp.hemCircM, 0.78);

  const b = body.sampleTorsoAtY(y);
  const tFromShoulder = Math.min(1, Math.max(0, (hpsY - y) / Math.max(0.2, hpsY - rawHemY)));
  let targetRx = chestSpec.rx;
  let targetRz = chestSpec.rz;

  if (tFromShoulder < 0.42) {
    targetRx = chestSpec.rx;
    targetRz = chestSpec.rz;
  } else if (tFromShoulder < 0.72) {
    const k = (tFromShoulder - 0.42) / 0.3;
    const midRx =
      item.fitIntent === 'boxy' || item.fitIntent === 'oversized'
        ? chestSpec.rx * 0.99
        : waistSpec.rx;
    const midRz =
      item.fitIntent === 'boxy' || item.fitIntent === 'oversized'
        ? chestSpec.rz * 0.99
        : waistSpec.rz;
    targetRx = chestSpec.rx + (midRx - chestSpec.rx) * k;
    targetRz = chestSpec.rz + (midRz - chestSpec.rz) * k;
  } else {
    const k = (tFromShoulder - 0.72) / 0.28;
    const waistAnchorRx =
      item.fitIntent === 'boxy' || item.fitIntent === 'oversized'
        ? Math.max(waistSpec.rx, chestSpec.rx * 0.99)
        : waistSpec.rx;
    const waistAnchorRz =
      item.fitIntent === 'boxy' || item.fitIntent === 'oversized'
        ? Math.max(waistSpec.rz, chestSpec.rz * 0.99)
        : waistSpec.rz;
    targetRx = waistAnchorRx + (hemSpec.rx - waistAnchorRx) * k;
    targetRz = waistAnchorRz + (hemSpec.rz - waistAnchorRz) * k;
  }

  let rx: number;
  let rz: number;

  // Smooth 4cm blousing taper into waistband when tucked
  if (layerContext.tucked && y <= tuckWaistY + 0.04) {
    const bottomRx = layerContext.activeBottomWaistRx ?? b.rx + 0.008;
    const bottomRz = layerContext.activeBottomWaistRz ?? b.rz + 0.008;
    const tuckedTargetRx = Math.max(b.rx + 0.002, bottomRx - 0.002);
    const tuckedTargetRz = Math.max(b.rz + 0.002, bottomRz - 0.002);
    if (y <= tuckWaistY) {
      rx = tuckedTargetRx;
      rz = tuckedTargetRz;
    } else {
      const blend = (tuckWaistY + 0.04 - y) / 0.04;
      const smooth = blend * blend * (3 - 2 * blend);
      const outerRx = Math.max(b.rx + clearanceM, targetRx);
      const outerRz = Math.max(b.rz + clearanceM, targetRz);
      rx = outerRx + (tuckedTargetRx - outerRx) * smooth;
      rz = outerRz + (tuckedTargetRz - outerRz) * smooth;
    }
  } else {
    rx = Math.max(b.rx + clearanceM, targetRx);
    rz = Math.max(b.rz + clearanceM, targetRz);
    // Untucked tops drape smoothly outside active trouser waistbands, pleats & hip flare
    if (
      layerContext.activeBottomWaistbandY !== undefined &&
      y <= layerContext.activeBottomWaistbandY + 0.025
    ) {
      const overBlend = Math.min(1, Math.max(0, (layerContext.activeBottomWaistbandY + 0.025 - y) / 0.035));
      const smooth = overBlend * overBlend * (3 - 2 * overBlend);
      const clearRx = Math.max(b.rx + 0.034, (layerContext.activeBottomWaistRx ?? b.rx) + 0.014);
      const clearRz = Math.max(b.rz + 0.03, (layerContext.activeBottomWaistRz ?? b.rz) + 0.014);
      rx = Math.max(rx, rx + (clearRx - rx) * smooth);
      rz = Math.max(rz, rz + (clearRz - rz) * smooth);
    }
  }

  const frac = Math.min(1, Math.max(0, (y - effectiveHemY) / Math.max(0.05, topY - effectiveHemY)));
  const isShoulderCap = frac > 0.91 && item.neckline !== 'strapless';
  const neckRing = body.torsoRings[body.torsoRings.length - 1]!;
  const capT = isShoulderCap ? (frac - 0.91) / 0.09 : 0;
  const capEase = capT * capT; // stay full across outer deltoid & scapulae, then sweep into neck
  const shoulderBoost =
    frac > 0.72 && frac < 0.94 ? Math.min(0.032, gp.shoulderDropM * 0.65) : 0;

  const neckTargetRx = Math.min(neckRing.rx, body.shoulderHalfWidthM * 0.44) + 0.016;
  const neckTargetRz = Math.min(neckRing.rz, body.shoulderHalfWidthM * 0.44) + 0.016;
  const shapedRx = isShoulderCap
    ? (rx + shoulderBoost) * (1 - capEase) + Math.max(neckTargetRx, rx * 0.48) * capEase
    : rx + shoulderBoost;
  const shapedRz = isShoulderCap
    ? rz * (1 - capEase) + Math.max(neckTargetRz, rz * 0.58) * capEase
    : rz;

  // Guarantee upper-back scapulae & shoulder cap never poke through the tapered top shell
  const minClearRx = frac > 0.65 ? b.rx + 0.009 : b.rx + 0.002;
  const minClearRz = frac > 0.65 ? b.rz + 0.013 : b.rz + 0.002;
  return {
    rx: Math.max(shapedRx, minClearRx),
    rz: Math.max(shapedRz, minClearRz),
  };
}

/**
 * Shared exact rendered cross-section envelope for a dress at height `y`,
 * including full bodice taper, hip-to-hem skirt sweep, and shoulder-cap neck taper.
 */
export function computeDressRenderEnvelopeAtY(
  body: BodyLandmarks,
  fit: ParametricFitSolution,
  item: GarmentItem,
  y: number,
): { rx: number; rz: number } {
  const gp = fit.geometryParams;
  const clearanceM = 0.0065;
  const hpsY = Math.min(
    body.neckBaseY - 0.014,
    body.shoulderY + Math.max(0.022, (body.neckBaseY - body.shoulderY) * 0.5),
  );
  const topY = item.neckline === 'strapless' ? body.chestY + 0.04 : hpsY;
  const hemY = Math.max(body.floorY + 0.025, hpsY - gp.lengthM);

  const chestSpec = circumferenceToEllipseRadii(gp.chestCircM, 0.76);
  const waistSpec = circumferenceToEllipseRadii(gp.waistCircM, 0.76);
  const hipSpec = circumferenceToEllipseRadii(gp.hipCircM, 0.76);
  const hemSpec = circumferenceToEllipseRadii(gp.hemCircM, 0.82);

  let targetRx: number;
  let targetRz: number;
  if (y >= body.waistY) {
    const t = Math.min(
      1,
      Math.max(0, (y - body.waistY) / Math.max(0.05, body.chestY - body.waistY)),
    );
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

  const tDown = Math.min(1, Math.max(0, (body.crotchY - y) / Math.max(0.2, body.crotchY - body.ankleY)));
  const stanceX =
    body.legCenterOffsetXM +
    ((body.footCenterOffsetXM ?? body.legCenterOffsetXM) - body.legCenterOffsetXM) * tDown;
  const legRAtY = body.thighRadiusM + (body.ankleRadiusM - body.thighRadiusM) * tDown;
  const minRx =
    y >= body.crotchY
      ? body.sampleTorsoAtY(y).rx + clearanceM
      : stanceX + legRAtY + clearanceM;
  const minRz =
    y >= body.crotchY
      ? body.sampleTorsoAtY(y).rz + clearanceM
      : legRAtY + clearanceM;

  const baseRx = Math.max(minRx, targetRx);
  const baseRz = Math.max(minRz, targetRz);

  const frac = Math.min(1, Math.max(0, (y - hemY) / Math.max(0.05, topY - hemY)));
  const isShoulderCap = frac > 0.92 && item.neckline !== 'strapless';
  if (!isShoulderCap) {
    return { rx: baseRx, rz: baseRz };
  }
  const neckRing = body.torsoRings[body.torsoRings.length - 1]!;
  const capT = (frac - 0.92) / 0.08;
  const capEase = capT * capT;
  const neckTargetRx = Math.min(neckRing.rx, body.shoulderHalfWidthM * 0.44) + 0.016;
  const neckTargetRz = Math.min(neckRing.rz, body.shoulderHalfWidthM * 0.44) + 0.016;
  const shapedRx = baseRx * (1 - capEase) + Math.max(neckTargetRx, baseRx * 0.48) * capEase;
  const shapedRz = baseRz * (1 - capEase) + Math.max(neckTargetRz, baseRz * 0.58) * capEase;
  return {
    rx: Math.max(shapedRx, minRx + 0.003),
    rz: Math.max(shapedRz, minRz + 0.007),
  };
}
