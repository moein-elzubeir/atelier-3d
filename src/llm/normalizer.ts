import {
  inToCm,
  isSafeHttpUrl,
  type GarmentCategory,
  type GarmentItem,
  type SizeMeasurementsCm,
} from '@/types/domain';
import type { RawGarmentExtraction, RawSizeGuideExtraction } from './schemas';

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

  const { sizes, notes } = normalizeExtractedSizes(params.raw, params.raw.category);
  const effectiveSizes: SizeMeasurementsCm[] =
    sizes.length > 0 ? sizes : [{ sizeLabel: 'M' }];

  const pickBlob = (idx: number | null | undefined): string | undefined => {
    if (idx === null || idx === undefined) return undefined;
    return params.blobKeys[idx];
  };

  const frontKey = pickBlob(params.raw.bestFlatLayImageIndex);
  const backKey = pickBlob(params.raw.bestBackImageIndex);
  const swatchKey = pickBlob(params.raw.bestSwatchImageIndex) ?? params.blobKeys[0];

  // Default to reliable high-pass tiled_swatch; opt into flat_lay_projected only when clean flat-lay exists & pattern is graphic/textured
  const textureMode: GarmentItem['texture']['mode'] =
    !swatchKey && !frontKey
      ? 'solid_pbr'
      : frontKey && (params.raw.patternType === 'graphic' || params.raw.patternType === 'striped')
        ? 'flat_lay_projected'
        : swatchKey
          ? 'tiled_swatch'
          : 'solid_pbr';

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
    category: params.raw.category,
    subType: params.raw.subType,
    fitIntent: params.raw.fitIntent,
    measurementSource: params.raw.measurementSource,
    neckline: params.raw.neckline ?? undefined,
    sleeveStyle: params.raw.sleeveStyle ?? undefined,
    sizes: effectiveSizes,
    defaultSizeLabel: defaultSize,
    defaultStylingOptions: {
      tucked: false,
      openFront: params.raw.category === 'outerwear',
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
      cropRect: params.raw.swatchCropHint ?? undefined,
    },
    notes,
  };
}
