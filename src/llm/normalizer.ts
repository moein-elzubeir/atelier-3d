import {
  inToCm,
  isSafeHttpUrl,
  type GarmentCategory,
  type GarmentItem,
  type MeasurementSource,
  type SizeMeasurementsCm,
} from '@/types/domain';
import type { RawGarmentExtraction, RawSizeGuideExtraction } from './schemas';

const MEASUREMENT_SOURCE_RANK: Record<MeasurementSource, number> = {
  fit_intent_default: 0,
  body_chart_estimated: 1,
  exact_garment: 2,
  manual: 3,
};

/**
 * Returns the higher-confidence measurement source between existing and incoming data
 * so a partial or fallback size-guide snap never downgrades exact or manual measurements.
 */
export function pickStrongerMeasurementSource(
  existing: MeasurementSource,
  incoming: MeasurementSource,
): MeasurementSource {
  return MEASUREMENT_SOURCE_RANK[incoming] >= MEASUREMENT_SOURCE_RANK[existing]
    ? incoming
    : existing;
}

/**
 * Merges incoming size-guide rows into existing rows case-insensitively by `sizeLabel`:
 *   - Preserves existing rows omitted from a scrolled/partial size-guide snap
 *   - Overlays only defined numeric/range fields from incoming onto matching rows
 *   - Appends brand-new size rows from incoming in order
 */
export function mergeSizeMeasurements(
  existing: SizeMeasurementsCm[],
  incoming: SizeMeasurementsCm[],
): SizeMeasurementsCm[] {
  const result: SizeMeasurementsCm[] = existing.map((row) => ({ ...row }));
  const indexByKey = new Map<string, number>();
  result.forEach((row, idx) => {
    indexByKey.set(row.sizeLabel.trim().toLowerCase(), idx);
  });

  for (const inc of incoming) {
    const key = inc.sizeLabel.trim().toLowerCase();
    const existingIdx = indexByKey.get(key);
    if (existingIdx === undefined) {
      indexByKey.set(key, result.length);
      result.push({ ...inc, sizeLabel: inc.sizeLabel.trim() });
    } else {
      const merged: SizeMeasurementsCm = { ...result[existingIdx]! };
      const keys = Object.keys(inc) as Array<keyof SizeMeasurementsCm>;
      for (const k of keys) {
        if (k === 'sizeLabel') continue;
        const val = inc[k];
        if (val !== undefined) {
          (merged as unknown as Record<string, unknown>)[k] = val;
        }
      }
      result[existingIdx] = merged;
    }
  }

  return result;
}

function toCm(val: number | null | undefined, unit: 'cm' | 'in'): number | undefined {
  if (val === null || val === undefined || !Number.isFinite(val) || val <= 0) return undefined;
  const cm = unit === 'in' ? inToCm(val) : val;
  return Math.round(cm * 10) / 10;
}

export function normalizeExtractedSizes(
  raw: Pick<
    RawSizeGuideExtraction,
    'detectedUnit' | 'widthMeasurementMode' | 'sleeveMeasureStyle' | 'sizes'
  >,
  category: GarmentCategory,
): { sizes: SizeMeasurementsCm[]; notes: string[] } {
  const notes: string[] = [];
  const unit = raw.detectedUnit;
  const isHalfWidth = raw.widthMeasurementMode === 'flat_lay_half';
  let doubledChestWarning = false;
  let normalizedCbSleeve = false;

  const sizes: SizeMeasurementsCm[] = raw.sizes.map((row) => {
    const scaleWidth = (val: number | null | undefined): number | undefined => {
      const cm = toCm(val, unit);
      if (cm === undefined) return undefined;
      return isHalfWidth ? Math.round(cm * 2 * 10) / 10 : cm;
    };

    let chestGarmentCm = scaleWidth(row.chestGarment);
    const waistGarmentCm = scaleWidth(row.waistGarment);
    const hipGarmentCm = scaleWidth(row.hipGarment);
    const bicepGarmentCm = scaleWidth(row.bicepGarment);
    const cuffGarmentCm = scaleWidth(row.cuffGarment);
    const thighGarmentCm = scaleWidth(row.thighGarment);
    const kneeGarmentCm = scaleWidth(row.kneeGarment);
    const hemWidthCm = scaleWidth(row.hemWidth);

    // Safety net: ONLY auto-double adult chest < 68 cm when unit === 'cm' (never corrupts XXS 60cm waists!)
    if (
      !isHalfWidth &&
      unit === 'cm' &&
      (category === 'top' || category === 'outerwear' || category === 'dress') &&
      chestGarmentCm !== undefined &&
      chestGarmentCm < 68
    ) {
      chestGarmentCm = Math.round(chestGarmentCm * 2 * 10) / 10;
      doubledChestWarning = true;
    }

    // Linear lengths are NEVER doubled
    const shoulderCm = toCm(row.shoulder, unit);
    const lengthCm = toCm(row.length, unit);
    const riseCm = toCm(row.rise, unit);
    const inseamCm = toCm(row.inseam, unit);
    let sleeveLengthCm = toCm(row.sleeveLength, unit);

    // Normalize Center-Back (CB) sleeve specs to shoulder-seam-to-cuff
    if (
      sleeveLengthCm !== undefined &&
      (raw.sleeveMeasureStyle === 'center_back' || sleeveLengthCm > 73)
    ) {
      const halfShoulder = (shoulderCm ?? 44) / 2;
      sleeveLengthCm = Math.max(15, Math.round((sleeveLengthCm - halfShoulder) * 10) / 10);
      normalizedCbSleeve = true;
    }

    const bodyChestMin = toCm(row.bodyChestMin, unit);
    const bodyChestMax = toCm(row.bodyChestMax, unit);
    const bodyWaistMin = toCm(row.bodyWaistMin, unit);
    const bodyWaistMax = toCm(row.bodyWaistMax, unit);
    const bodyHipMin = toCm(row.bodyHipMin, unit);
    const bodyHipMax = toCm(row.bodyHipMax, unit);

    return {
      sizeLabel: row.sizeLabel.trim(),
      chestGarmentCm,
      waistGarmentCm,
      hipGarmentCm,
      shoulderCm,
      lengthCm,
      sleeveLengthCm,
      bicepGarmentCm,
      cuffGarmentCm,
      riseCm,
      inseamCm,
      thighGarmentCm,
      kneeGarmentCm,
      hemWidthCm,
      bodyChestRangeCm:
        bodyChestMin !== undefined && bodyChestMax !== undefined
          ? [Math.min(bodyChestMin, bodyChestMax), Math.max(bodyChestMin, bodyChestMax)]
          : undefined,
      bodyWaistRangeCm:
        bodyWaistMin !== undefined && bodyWaistMax !== undefined
          ? [Math.min(bodyWaistMin, bodyWaistMax), Math.max(bodyWaistMin, bodyWaistMax)]
          : undefined,
      bodyHipRangeCm:
        bodyHipMin !== undefined && bodyHipMax !== undefined
          ? [Math.min(bodyHipMin, bodyHipMax), Math.max(bodyHipMin, bodyHipMax)]
          : undefined,
    };
  });

  if (isHalfWidth) {
    notes.push('Width columns doubled from flat-lay half measurements');
  } else if (doubledChestWarning) {
    notes.push('Chest width <68 cm auto-doubled from flat-lay measurement — verify in Fit Inspector');
  }
  if (normalizedCbSleeve) {
    notes.push('Center-back sleeve length normalized to shoulder-seam-to-cuff');
  }

  return { sizes, notes };
}

const TITLE_GARMENT_RULES: Array<{
  pattern: RegExp;
  category: GarmentCategory;
  subType: GarmentItem['subType'];
}> = [
  { pattern: /\b(sneaker|sneakers|trainer|trainers|running shoe)\b/i, category: 'footwear', subType: 'sneaker' },
  { pattern: /\b(chelsea boot|ankle boot|combat boot|boot|boots)\b/i, category: 'footwear', subType: 'boot' },
  { pattern: /\b(stiletto|pump|pumps|slingback|high heel|heels|heel)\b/i, category: 'footwear', subType: 'heel' },
  { pattern: /\b(loafer|loafers|moccasin|derby|oxford|mule|mules)\b/i, category: 'footwear', subType: 'loafer' },
  { pattern: /\b(blazer|suit jacket)\b/i, category: 'outerwear', subType: 'blazer' },
  { pattern: /\b(trench|overcoat|peacoat|parka|mac coat|wool coat|coat)\b/i, category: 'outerwear', subType: 'coat' },
  { pattern: /\b(cardigan)\b/i, category: 'outerwear', subType: 'cardigan' },
  { pattern: /\b(jacket|bomber|blouson|anorak|overshirt|shacket)\b/i, category: 'outerwear', subType: 'jacket' },
  { pattern: /\b(mini\s*dress)\b/i, category: 'dress', subType: 'dress_mini' },
  { pattern: /\b(maxi\s*dress|gown)\b/i, category: 'dress', subType: 'dress_maxi' },
  { pattern: /\b(midi\s*dress|slip dress|shirt dress|dress)\b/i, category: 'dress', subType: 'dress_midi' },
  { pattern: /\b(mini\s*skirt)\b/i, category: 'bottom', subType: 'skirt_mini' },
  { pattern: /\b(maxi\s*skirt)\b/i, category: 'bottom', subType: 'skirt_maxi' },
  { pattern: /\b(midi\s*skirt|pleated skirt|skirt)\b/i, category: 'bottom', subType: 'skirt_midi' },
  { pattern: /\b(trouser|trousers|chino|chinos|slack|slacks|culotte|culottes|pant|pants|cargo)\b/i, category: 'bottom', subType: 'trousers' },
  { pattern: /\b(jean|jeans|denim pant)\b/i, category: 'bottom', subType: 'jeans' },
  { pattern: /\b(shorts|bermuda)\b/i, category: 'bottom', subType: 'shorts' },
  { pattern: /\b(hoodie|hooded sweatshirt|sweatshirt)\b/i, category: 'top', subType: 'hoodie' },
  { pattern: /\b(sweater|jumper|pullover|turtleneck|mock\s*neck|crew\s*neck|crewneck|knitted\s+\w*\s*crew|knit\s*top|knitwear)\b/i, category: 'top', subType: 'sweater' },
  { pattern: /\b(t-?shirt|tee)\b/i, category: 'top', subType: 'tshirt' },
  { pattern: /\b(tank\s*top|tank|camisole|singlet|vest top)\b/i, category: 'top', subType: 'tank' },
  { pattern: /\b(shirt|blouse|polo|henley)\b/i, category: 'top', subType: 'shirt' },
];

/**
 * Cross-checks unambiguous product title keywords against the Vision LLM output so
 * small local models looking at full-outfit editorial photos never misclassify e.g.
 * a "Knitted Cotton Crew" sweater as "shorts".
 */
export function inferGarmentFromTitle(
  title: string,
): { category: GarmentCategory; subType: GarmentItem['subType'] } | null {
  for (const rule of TITLE_GARMENT_RULES) {
    if (rule.pattern.test(title)) {
      return { category: rule.category, subType: rule.subType };
    }
  }
  return null;
}

export function buildGarmentItemFromExtraction(params: {
  id: string;
  sourceUrl: string;
  sourceTabId?: number;
  raw: RawGarmentExtraction;
  blobKeys: string[];
}): GarmentItem {
  if (!isSafeHttpUrl(params.sourceUrl)) {
    throw new Error('Blocked unsafe non-HTTP product URL');
  }

  const titleHint = inferGarmentFromTitle(params.raw.title);
  const category = titleHint ? titleHint.category : params.raw.category;
  const subType =
    titleHint && (titleHint.category !== params.raw.category || params.raw.subType !== titleHint.subType)
      ? titleHint.subType
      : params.raw.subType;

  const { sizes, notes } = normalizeExtractedSizes(params.raw, category);
  const effectiveSizes: SizeMeasurementsCm[] =
    sizes.length > 0 ? sizes : [{ sizeLabel: 'M' }];

  const pickBlob = (idx: number | null | undefined): string | undefined => {
    if (idx === null || idx === undefined) return undefined;
    return params.blobKeys[idx];
  };

  const frontKey = pickBlob(params.raw.bestFlatLayImageIndex);
  const backKey = pickBlob(params.raw.bestBackImageIndex);
  const swatchKey = pickBlob(params.raw.bestSwatchImageIndex) ?? params.blobKeys[0];
  const decalCropRect = params.raw.graphicDecalCropHint ?? undefined;
  const decalBlobKey =
    params.raw.patternType === 'graphic' && decalCropRect
      ? (frontKey ?? swatchKey)
      : undefined;

  // Use crisp procedural PBR for solid-color items (prevents on-model faces/backdrops from
  // smearing onto 3D clothes while still storing swatchBlobKey for color sampling & manual crop);
  // use clean tiled_swatch for patterned fabrics and flat_lay_projected only for graphic tops/dresses.
  const canFlatLay =
    Boolean(frontKey) &&
    params.raw.patternType === 'graphic' &&
    category !== 'bottom' &&
    category !== 'footwear';

  const textureMode: GarmentItem['texture']['mode'] = canFlatLay
    ? 'flat_lay_projected'
    : swatchKey && params.raw.patternType !== 'solid'
      ? 'tiled_swatch'
      : 'solid_pbr';

  const inferredNeckline =
    params.raw.neckline ??
    (/\bcrew\b/i.test(params.raw.title)
      ? 'crew'
      : /\bv-?neck\b/i.test(params.raw.title)
        ? 'vneck'
        : /\bturtleneck|roll\s*neck\b/i.test(params.raw.title)
          ? 'turtleneck'
          : undefined);

  const defaultSize =
    effectiveSizes.find((s) => /^m$/i.test(s.sizeLabel))?.sizeLabel ??
    effectiveSizes[Math.floor(effectiveSizes.length / 2)]!.sizeLabel;

  return {
    id: params.id,
    createdAt: Date.now(),
    url: params.sourceUrl,
    sourceTabId: params.sourceTabId,
    brand: params.raw.brand.trim(),
    title: params.raw.title.trim(),
    priceAmount: params.raw.priceAmount ?? undefined,
    priceCurrency: params.raw.priceCurrency?.toUpperCase() ?? undefined,
    thumbnailBlobKey: params.blobKeys[0],
    category,
    subType,
    fitIntent: params.raw.fitIntent,
    measurementSource: params.raw.measurementSource,
    neckline: inferredNeckline,
    sleeveStyle: params.raw.sleeveStyle ?? undefined,
    sizes: effectiveSizes,
    defaultSizeLabel: defaultSize,
    defaultStylingOptions: {
      tucked: false,
      openFront: category === 'outerwear',
    },
    texture: {
      mode: textureMode,
      primaryHex: params.raw.primaryHex,
      secondaryHex: params.raw.secondaryHex ?? undefined,
      liningHex: params.raw.liningHex ?? undefined,
      fabric: params.raw.fabric,
      patternType: params.raw.patternType,
      frontImageBlobKey: frontKey,
      backImageBlobKey: backKey,
      swatchBlobKey: swatchKey,
      decalBlobKey,
      cropRect: params.raw.swatchCropHint ?? undefined,
      decalCropRect,
    },
    notes,
  };
}
