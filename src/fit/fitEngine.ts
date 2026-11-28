import {
  clampBodyProfile,
  type BodyProfile,
  type FabricMaterial,
  type GarmentItem,
  type MeasurementSource,
  type NumericMeasurementKey,
  type SizeMeasurementsCm,
} from '@/types/domain';
import {
  FABRIC_STRETCH_MAX_PCT,
  getDefaultLengthRatioOfHeight,
  getDefaultRiseCm,
  getDefaultSleeveFraction,
  getEasePreset,
} from './easeTables';

export type ZoneFitStatus = 'too_tight' | 'snug' | 'tailored' | 'relaxed' | 'oversized';

export interface ZoneFitResult {
  zone: 'chest' | 'waist' | 'hip' | 'shoulder' | 'length' | 'inseam';
  bodyCm: number;
  garmentCm: number;
  easeCm: number;
  isImputed: boolean;
  status: ZoneFitStatus;
  summary: string;
}

export interface GarmentGeometryParams {
  chestCircM: number;
  waistCircM: number;
  hipCircM: number;
  shoulderWidthM: number;
  lengthM: number;
  sleeveLengthM: number;
  bicepCircM: number;
  cuffCircM: number;
  riseM: number;
  inseamM: number;
  thighCircM: number;
  kneeCircM: number;
  hemCircM: number;
  shoulderDropM: number;
  drapeEaseFactor: number;
}

export interface ParametricFitSolution {
  sizeLabel: string;
  confidence: MeasurementSource;
  zones: ZoneFitResult[];
  layeringConflicts: string[];
  hemLandmark: string;
  geometryParams: GarmentGeometryParams;
}

export interface FitEvaluationContext {
  footwearHeelElevationCm?: number;
  innerLayerChestCm?: number;
  innerLayerWaistCm?: number;
  innerLayerBicepCm?: number;
  innerLayerLabel?: string;
}

export interface AnatomicalHeightsCm {
  floor: number;
  ankle: number;
  knee: number;
  crotch: number;
  hip: number;
  highHip: number;
  waist: number;
  chest: number;
  shoulder: number;
}

export function computeAnatomicalHeightsCm(rawProfile: BodyProfile): AnatomicalHeightsCm {
  const p = clampBodyProfile(rawProfile);
  const crotch = p.inseamCm;
  const shoulder = p.heightCm * 0.818;
  const torsoSpan = Math.max(36, shoulder - crotch);
  return {
    floor: 0,
    ankle: Math.max(6, crotch * 0.1),
    knee: crotch * 0.54,
    crotch,
    hip: crotch + torsoSpan * 0.17,
    highHip: crotch + torsoSpan * 0.3,
    waist: crotch + torsoSpan * 0.43,
    chest: crotch + torsoSpan * 0.72,
    shoulder,
  };
}

/**
 * Linearly interpolates the mannequin's torso circumference at any height yCm
 * so low-rise, mid-rise, and high-rise waistbands compare against the true body girth.
 */
export function interpolateBodyCircumferenceAtY(rawProfile: BodyProfile, yCm: number): number {
  const p = clampBodyProfile(rawProfile);
  const h = computeAnatomicalHeightsCm(p);
  const highHipCirc = p.waistCm + (p.hipCm - p.waistCm) * 0.58;

  const points: Array<[number, number]> = [
    [h.crotch, p.hipCm * 0.94],
    [h.hip, p.hipCm],
    [h.highHip, highHipCirc],
    [h.waist, p.waistCm],
    [h.chest, p.chestCm],
    [h.shoulder, p.chestCm * 0.9],
  ];

  const first = points[0]!;
  const last = points[points.length - 1]!;
  if (yCm <= first[0]) return first[1];
  if (yCm >= last[0]) return last[1];

  for (let i = 0; i < points.length - 1; i++) {
    const [y0, c0] = points[i]!;
    const [y1, c1] = points[i + 1]!;
    if (yCm >= y0 && yCm <= y1) {
      const t = y1 === y0 ? 0 : (yCm - y0) / (y1 - y0);
      return c0 + (c1 - c0) * t;
    }
  }
  return p.waistCm;
}

export function classifyCircumferenceFit(
  easeCm: number,
  bodyCm: number,
  fabric: FabricMaterial,
  zone: 'chest' | 'waist' | 'hip',
): ZoneFitStatus {
  const stretchAllowanceCm = bodyCm * FABRIC_STRETCH_MAX_PCT[fabric];
  const minWearableEase = zone === 'waist' ? -stretchAllowanceCm * 0.7 : -stretchAllowanceCm;

  if (easeCm < minWearableEase - 1.5) return 'too_tight';
  if (easeCm < (zone === 'waist' ? 2.5 : 4.5)) return 'snug';
  if (easeCm < (zone === 'waist' ? 7 : 12)) return 'tailored';
  if (easeCm < (zone === 'waist' ? 14 : 21)) return 'relaxed';
  return 'oversized';
}

function classifyShoulderFit(easeCm: number): ZoneFitStatus {
  if (easeCm < -2.5) return 'too_tight';
  if (easeCm < 0.5) return 'snug';
  if (easeCm < 3.5) return 'tailored';
  if (easeCm < 7) return 'relaxed';
  return 'oversized';
}

function describeTopHemLandmark(hemY: number, h: AnatomicalHeightsCm): string {
  if (hemY > h.waist + 4) return 'Cropped above waist';
  if (hemY > h.waist - 3) return 'Hits natural waist';
  if (hemY > h.hip + 2) return 'Hits high hip';
  if (hemY > h.crotch + 2) return 'Hits mid-hip';
  if (hemY > h.knee + 14) return 'Hits upper/mid-thigh';
  if (hemY > h.knee - 4) return 'Hits knee';
  if (hemY > h.ankle + 8) return 'Hits midi calf';
  return 'Hits ankle / maxi';
}

function describeTrouserBreak(
  garmentInseamCm: number,
  anatomicalInseamCm: number,
  heelElevationCm: number,
): { status: ZoneFitStatus; summary: string; landmark: string } {
  const effectiveFloorDrop = anatomicalInseamCm + heelElevationCm;
  const delta = garmentInseamCm - effectiveFloorDrop;
  if (delta < -12) {
    return { status: 'snug', summary: `${delta.toFixed(1)} cm cropped above ankle`, landmark: 'Cropped above ankle' };
  }
  if (delta < -4) {
    return { status: 'tailored', summary: `${delta.toFixed(1)} cm ankle-skimming`, landmark: 'Ankle-skimming / no break' };
  }
  if (delta <= 1.5) {
    return { status: 'tailored', summary: `${delta >= 0 ? '+' : ''}${delta.toFixed(1)} cm slight break`, landmark: 'Clean slight break over shoe' };
  }
  if (delta <= 5.5) {
    return { status: 'relaxed', summary: `+${delta.toFixed(1)} cm full break`, landmark: 'Full break over shoe' };
  }
  return { status: 'oversized', summary: `+${delta.toFixed(1)} cm pooling/dragging`, landmark: 'Pooling at floor — needs hem/heels' };
}

function getDelta(
  item: GarmentItem,
  key: NumericMeasurementKey,
): number {
  return item.overrideDeltasCm?.[key] ?? 0;
}

function midpoint(range?: [number, number]): number | undefined {
  if (!range) return undefined;
  return (range[0] + range[1]) / 2;
}

export function evaluateGarmentFit(
  rawProfile: BodyProfile,
  item: GarmentItem,
  selectedSizeLabel?: string,
  ctx: FitEvaluationContext = {},
): ParametricFitSolution {
  const profile = clampBodyProfile(rawProfile);
  const heights = computeAnatomicalHeightsCm(profile);
  const ease = getEasePreset(item.category, item.fitIntent);

  const spec: SizeMeasurementsCm =
    item.sizes.find((s) => s.sizeLabel === selectedSizeLabel) ??
    item.sizes.find((s) => s.sizeLabel === item.defaultSizeLabel) ??
    item.sizes[0] ?? { sizeLabel: selectedSizeLabel ?? 'M' };

  const heelElevationCm = ctx.footwearHeelElevationCm ?? 0;

  // Estimate body limb baselines from profile proportions
  const bodyBicepCm = Math.max(23, profile.chestCm * 0.315);
  const bodyWristCm = Math.max(14, profile.chestCm * 0.175);
  const bodyThighCm = Math.max(44, profile.hipCm * 0.575);
  const bodyKneeCm = Math.max(31, profile.hipCm * 0.39);

  // Derive observed size scale ratio when partial measurements exist
  const observedRatios: number[] = [];
  if (spec.chestGarmentCm) {
    observedRatios.push(spec.chestGarmentCm / Math.max(60, profile.chestCm + ease.chest));
  } else if (spec.bodyChestRangeCm) {
    const mid = midpoint(spec.bodyChestRangeCm)!;
    observedRatios.push(mid / profile.chestCm);
  }
  if (spec.waistGarmentCm) {
    observedRatios.push(spec.waistGarmentCm / Math.max(50, profile.waistCm + ease.waist));
  } else if (spec.bodyWaistRangeCm) {
    const mid = midpoint(spec.bodyWaistRangeCm)!;
    observedRatios.push(mid / profile.waistCm);
  }
  if (spec.hipGarmentCm) {
    observedRatios.push(spec.hipGarmentCm / Math.max(65, profile.hipCm + ease.hip));
  }
  const scaleRatio =
    observedRatios.length > 0
      ? Math.min(1.35, Math.max(0.75, observedRatios.reduce((a, b) => a + b, 0) / observedRatios.length))
      : 1;

  // Resolve exact / body-chart / imputed dimensions
  let hasExactSpec = false;
  let hasBodyChartSpec = false;

  const resolveCircumference = (
    exactVal: number | undefined,
    bodyRange: [number, number] | undefined,
    bodyVal: number,
    easeVal: number,
    overrideKey: NumericMeasurementKey,
  ): { cm: number; imputed: boolean } => {
    const delta = getDelta(item, overrideKey);
    if (exactVal !== undefined) {
      hasExactSpec = true;
      return { cm: Math.max(20, exactVal + delta), imputed: false };
    }
    const rangeMid = midpoint(bodyRange);
    if (rangeMid !== undefined) {
      hasBodyChartSpec = true;
      return { cm: Math.max(20, rangeMid + easeVal + delta), imputed: true };
    }
    return { cm: Math.max(20, (bodyVal + easeVal) * scaleRatio + delta), imputed: true };
  };

  const chestRes = resolveCircumference(
    spec.chestGarmentCm,
    spec.bodyChestRangeCm,
    profile.chestCm,
    ease.chest,
    'chestGarmentCm',
  );

  // Rise & waistband height (used for rise-aware waist fit on bottoms)
  const defaultRiseCm = getDefaultRiseCm(item.subType, profile.heightCm);
  const riseCm = Math.max(
    14,
    (spec.riseCm ?? defaultRiseCm) + getDelta(item, 'riseCm'),
  );

  const bottomWaistbandY = heights.crotch + riseCm;
  const targetWaistBodyCm =
    item.category === 'bottom'
      ? interpolateBodyCircumferenceAtY(profile, bottomWaistbandY)
      : profile.waistCm;

  const waistRes = resolveCircumference(
    spec.waistGarmentCm,
    spec.bodyWaistRangeCm,
    targetWaistBodyCm,
    ease.waist,
    'waistGarmentCm',
  );

  const hipRes = resolveCircumference(
    spec.hipGarmentCm,
    spec.bodyHipRangeCm,
    profile.hipCm,
    ease.hip,
    'hipGarmentCm',
  );

  const shoulderImputed = spec.shoulderCm === undefined;
  const shoulderCm = Math.max(
    28,
    (spec.shoulderCm ?? (profile.shoulderWidthCm + ease.shoulder) * Math.sqrt(scaleRatio)) +
      getDelta(item, 'shoulderCm'),
  );

  const defaultLengthCm = profile.heightCm * getDefaultLengthRatioOfHeight(item.subType);
  const lengthImputed = spec.lengthCm === undefined;
  const lengthCm = Math.max(
    24,
    (spec.lengthCm ?? defaultLengthCm) + getDelta(item, 'lengthCm'),
  );

  const sleeveFraction = getDefaultSleeveFraction(item.subType, item.sleeveStyle);
  const sleeveLengthCm =
    sleeveFraction === 0
      ? 0
      : Math.max(
          8,
          (spec.sleeveLengthCm ?? profile.armLengthCm * sleeveFraction) +
            getDelta(item, 'sleeveLengthCm'),
        );

  const bicepCm = Math.max(
    18,
    (spec.bicepGarmentCm ?? (bodyBicepCm + ease.bicep) * Math.sqrt(scaleRatio)) +
      getDelta(item, 'bicepGarmentCm'),
  );
  const cuffCm = Math.max(
    14,
    (spec.cuffGarmentCm ?? Math.min(bicepCm * 0.92, bodyWristCm + ease.bicep * 0.65)) +
      getDelta(item, 'cuffGarmentCm'),
  );

  const defaultInseamCm =
    item.subType === 'shorts' ? profile.inseamCm * 0.24 : profile.inseamCm - 1;
  const inseamImputed = spec.inseamCm === undefined;
  if (!inseamImputed) hasExactSpec = true;
  const inseamCm = Math.max(
    8,
    (spec.inseamCm ?? defaultInseamCm) + getDelta(item, 'inseamCm'),
  );

  const thighCm = Math.max(
    36,
    (spec.thighGarmentCm ?? (bodyThighCm + ease.thigh) * Math.sqrt(scaleRatio)) +
      getDelta(item, 'thighGarmentCm'),
  );
  const kneeCm = Math.max(
    28,
    (spec.kneeGarmentCm ?? Math.min(thighCm * 0.95, (bodyKneeCm + ease.knee) * Math.sqrt(scaleRatio))) +
      getDelta(item, 'kneeGarmentCm'),
  );

  const isSkirtOrDress =
    item.subType.startsWith('skirt_') || item.subType.startsWith('dress_');
  const defaultHemCm = isSkirtOrDress
    ? hipRes.cm + ease.hemExtra * 1.6
    : item.category === 'bottom'
      ? Math.max(24, kneeCm * 0.88 + ease.hemExtra * 0.5)
      : chestRes.cm * (item.fitIntent === 'boxy' || item.fitIntent === 'oversized' ? 1.0 : 0.96);

  const hemCircCm = Math.max(
    22,
    (spec.hemWidthCm ?? defaultHemCm) + getDelta(item, 'hemWidthCm'),
  );

  const hasManualOverride = Object.values(item.overrideDeltasCm ?? {}).some(
    (delta) => typeof delta === 'number' && Number.isFinite(delta) && Math.abs(delta) > 0,
  );

  const confidence: MeasurementSource =
    item.measurementSource === 'manual' || hasManualOverride
      ? 'manual'
      : hasExactSpec
        ? 'exact_garment'
        : hasBodyChartSpec
          ? 'body_chart_estimated'
          : 'fit_intent_default';

  const zones: ZoneFitResult[] = [];
  let hemLandmark = 'Standard studio fit';

  if (item.category === 'top' || item.category === 'outerwear' || item.category === 'dress') {
    const chestEase = chestRes.cm - profile.chestCm;
    const chestStatus = classifyCircumferenceFit(chestEase, profile.chestCm, item.texture.fabric, 'chest');
    zones.push({
      zone: 'chest',
      bodyCm: profile.chestCm,
      garmentCm: chestRes.cm,
      easeCm: chestEase,
      isImputed: chestRes.imputed,
      status: chestStatus,
      summary: `${chestEase >= 0 ? '+' : ''}${chestEase.toFixed(1)} cm (${chestStatus.replace('_', ' ')})`,
    });

    const shoulderEase = shoulderCm - profile.shoulderWidthCm;
    const shoulderStatus = classifyShoulderFit(shoulderEase);
    zones.push({
      zone: 'shoulder',
      bodyCm: profile.shoulderWidthCm,
      garmentCm: shoulderCm,
      easeCm: shoulderEase,
      isImputed: shoulderImputed,
      status: shoulderStatus,
      summary:
        shoulderEase > 2.5
          ? `+${(shoulderEase / 2).toFixed(1)} cm drop/side`
          : `${shoulderEase >= 0 ? '+' : ''}${shoulderEase.toFixed(1)} cm`,
    });

    if (item.category === 'dress') {
      const waistEase = waistRes.cm - profile.waistCm;
      const waistStatus = classifyCircumferenceFit(waistEase, profile.waistCm, item.texture.fabric, 'waist');
      zones.push({
        zone: 'waist',
        bodyCm: profile.waistCm,
        garmentCm: waistRes.cm,
        easeCm: waistEase,
        isImputed: waistRes.imputed,
        status: waistStatus,
        summary: `${waistEase >= 0 ? '+' : ''}${waistEase.toFixed(1)} cm (${waistStatus.replace('_', ' ')})`,
      });
      const hipEase = hipRes.cm - profile.hipCm;
      const hipStatus = classifyCircumferenceFit(hipEase, profile.hipCm, item.texture.fabric, 'hip');
      zones.push({
        zone: 'hip',
        bodyCm: profile.hipCm,
        garmentCm: hipRes.cm,
        easeCm: hipEase,
        isImputed: hipRes.imputed,
        status: hipStatus,
        summary: `${hipEase >= 0 ? '+' : ''}${hipEase.toFixed(1)} cm (${hipStatus.replace('_', ' ')})`,
      });
    }

    const hemY = heights.shoulder - lengthCm;
    hemLandmark = describeTopHemLandmark(hemY, heights);
    zones.push({
      zone: 'length',
      bodyCm: heights.shoulder - heights.hip,
      garmentCm: lengthCm,
      easeCm: lengthCm - (heights.shoulder - heights.hip),
      isImputed: lengthImputed,
      status: 'tailored',
      summary: hemLandmark,
    });
  }

  if (item.category === 'bottom') {
    const waistEase = waistRes.cm - targetWaistBodyCm;
    const waistStatus = classifyCircumferenceFit(waistEase, targetWaistBodyCm, item.texture.fabric, 'waist');
    const riseLabel =
      riseCm < 24 ? 'low-rise' : riseCm > 30 ? 'high-rise' : 'mid-rise';
    zones.push({
      zone: 'waist',
      bodyCm: targetWaistBodyCm,
      garmentCm: waistRes.cm,
      easeCm: waistEase,
      isImputed: waistRes.imputed,
      status: waistStatus,
      summary: `${waistEase >= 0 ? '+' : ''}${waistEase.toFixed(1)} cm at ${riseLabel} (${waistStatus.replace('_', ' ')})`,
    });

    const hipEase = hipRes.cm - profile.hipCm;
    const hipStatus = classifyCircumferenceFit(hipEase, profile.hipCm, item.texture.fabric, 'hip');
    zones.push({
      zone: 'hip',
      bodyCm: profile.hipCm,
      garmentCm: hipRes.cm,
      easeCm: hipEase,
      isImputed: hipRes.imputed,
      status: hipStatus,
      summary: `${hipEase >= 0 ? '+' : ''}${hipEase.toFixed(1)} cm (${hipStatus.replace('_', ' ')})`,
    });

    if (item.subType === 'trousers' || item.subType === 'jeans') {
      const brk = describeTrouserBreak(inseamCm, profile.inseamCm, heelElevationCm);
      hemLandmark = brk.landmark;
      zones.push({
        zone: 'inseam',
        bodyCm: profile.inseamCm + heelElevationCm,
        garmentCm: inseamCm,
        easeCm: inseamCm - (profile.inseamCm + heelElevationCm),
        isImputed: inseamImputed,
        status: brk.status,
        summary: brk.summary,
      });
    } else {
      const hemY = bottomWaistbandY - lengthCm;
      hemLandmark = describeTopHemLandmark(hemY, heights);
      zones.push({
        zone: 'length',
        bodyCm: heights.waist - heights.knee,
        garmentCm: lengthCm,
        easeCm: lengthCm - (heights.waist - heights.knee),
        isImputed: lengthImputed,
        status: 'tailored',
        summary: hemLandmark,
      });
    }
  }

  // Layering conflict detection (outerwear vs active inner top/dress)
  const layeringConflicts: string[] = [];
  if (item.category === 'outerwear') {
    const innerName = ctx.innerLayerLabel ?? 'inner layer';
    if (ctx.innerLayerChestCm !== undefined && chestRes.cm < ctx.innerLayerChestCm + 3) {
      const deficit = Math.round((ctx.innerLayerChestCm + 3 - chestRes.cm) * 10) / 10;
      layeringConflicts.push(
        `Outerwear chest (${chestRes.cm.toFixed(0)} cm) is tighter than ${innerName} (${ctx.innerLayerChestCm.toFixed(0)} cm) by ${deficit} cm`,
      );
    }
    if (ctx.innerLayerBicepCm !== undefined && bicepCm < ctx.innerLayerBicepCm + 2) {
      layeringConflicts.push(
        `Outerwear sleeves (${bicepCm.toFixed(0)} cm) may bunch over ${innerName} sleeves (${ctx.innerLayerBicepCm.toFixed(0)} cm)`,
      );
    }
  }

  const shoulderDropCm = Math.max(0, (shoulderCm - profile.shoulderWidthCm) / 2);

  return {
    sizeLabel: spec.sizeLabel,
    confidence,
    zones,
    layeringConflicts,
    hemLandmark,
    geometryParams: {
      chestCircM: chestRes.cm / 100,
      waistCircM: waistRes.cm / 100,
      hipCircM: hipRes.cm / 100,
      shoulderWidthM: shoulderCm / 100,
      lengthM: lengthCm / 100,
      sleeveLengthM: sleeveLengthCm / 100,
      bicepCircM: bicepCm / 100,
      cuffCircM: cuffCm / 100,
      riseM: riseCm / 100,
      inseamM: inseamCm / 100,
      thighCircM: thighCm / 100,
      kneeCircM: kneeCm / 100,
      hemCircM: hemCircCm / 100,
      shoulderDropM: shoulderDropCm / 100,
      drapeEaseFactor: ease.drapeFactor,
    },
  };
}

function rowHasAnyMeasurement(s: SizeMeasurementsCm): boolean {
  return (
    s.chestGarmentCm !== undefined ||
    s.waistGarmentCm !== undefined ||
    s.hipGarmentCm !== undefined ||
    s.shoulderCm !== undefined ||
    s.lengthCm !== undefined ||
    s.sleeveLengthCm !== undefined ||
    s.riseCm !== undefined ||
    s.inseamCm !== undefined ||
    s.bodyChestRangeCm !== undefined ||
    s.bodyWaistRangeCm !== undefined ||
    s.bodyHipRangeCm !== undefined
  );
}

/**
 * Recommends the closest-fitting size label from `item.sizes` for the active BodyProfile.
 * Falls back to `item.defaultSizeLabel` if all size rows lack measurements or tie.
 */
export function recommendSizeLabel(
  rawProfile: BodyProfile,
  item: GarmentItem,
): string {
  if (item.sizes.length === 0) return item.defaultSizeLabel;
  if (!item.sizes.some(rowHasAnyMeasurement)) return item.defaultSizeLabel;

  const profile = clampBodyProfile(rawProfile);
  const ease = getEasePreset(item.category, item.fitIntent);

  const scores = item.sizes.map((s) => {
    const sol = evaluateGarmentFit(profile, item, s.sizeLabel);
    let penalty = 0;
    for (const z of sol.zones) {
      if (z.zone === 'chest') {
        penalty += Math.abs(z.easeCm - ease.chest) * 1.4;
      } else if (z.zone === 'waist') {
        penalty += Math.abs(z.easeCm - ease.waist) * 1.6;
      } else if (z.zone === 'hip') {
        penalty += Math.abs(z.easeCm - ease.hip) * 1.0;
      }
      if (z.status === 'too_tight') penalty += 35;
    }
    return { sizeLabel: s.sizeLabel, penalty };
  });

  const bestScore = Math.min(...scores.map((s) => s.penalty));
  const winners = scores.filter((s) => Math.abs(s.penalty - bestScore) < 1e-6);
  if (winners.length === scores.length) {
    return item.defaultSizeLabel;
  }
  if (winners.length > 1 && winners.some((w) => w.sizeLabel === item.defaultSizeLabel)) {
    return item.defaultSizeLabel;
  }
  return winners[0]?.sizeLabel ?? item.defaultSizeLabel;
}
