import type {
  FabricMaterial,
  FitIntent,
  GarmentCategory,
  GarmentSubType,
  SleeveStyle,
} from '@/types/domain';

export interface EasePresetCm {
  chest: number;
  waist: number;
  hip: number;
  shoulder: number;
  bicep: number;
  thigh: number;
  knee: number;
  hemExtra: number;
  drapeFactor: number;
}

/**
 * Maximum comfortable elastic stretch fraction per fabric material.
 * Allows negative ease (garment smaller than body) on knit/jersey/stretch denim
 * without falsely classifying well-fitting items as too tight.
 */
export const FABRIC_STRETCH_MAX_PCT: Record<FabricMaterial, number> = {
  cotton: 0.02,
  denim: 0.01,
  stretch_denim: 0.08,
  knit: 0.14,
  ribbed_knit: 0.22,
  silk_satin: 0.01,
  leather: 0.005,
  wool_suiting: 0.02,
  linen: 0.01,
  tech_nylon: 0.06,
  jersey_stretch: 0.18,
};

const BASE_EASE_BY_INTENT: Record<FitIntent, EasePresetCm> = {
  compression: {
    chest: -6,
    waist: -5,
    hip: -6,
    shoulder: -1.5,
    bicep: -2.5,
    thigh: -3.5,
    knee: -2.5,
    hemExtra: -2,
    drapeFactor: 0.05,
  },
  skinny: {
    chest: 0,
    waist: 0,
    hip: 1,
    shoulder: -0.5,
    bicep: 1.5,
    thigh: 1,
    knee: 1.5,
    hemExtra: 1,
    drapeFactor: 0.1,
  },
  slim: {
    chest: 4.5,
    waist: 3.5,
    hip: 4,
    shoulder: 0.5,
    bicep: 4,
    thigh: 4,
    knee: 4,
    hemExtra: 4,
    drapeFactor: 0.2,
  },
  regular: {
    chest: 10,
    waist: 8,
    hip: 8,
    shoulder: 2,
    bicep: 7,
    thigh: 8,
    knee: 7,
    hemExtra: 9,
    drapeFactor: 0.42,
  },
  relaxed: {
    chest: 16,
    waist: 14,
    hip: 14,
    shoulder: 4.5,
    bicep: 11,
    thigh: 13,
    knee: 12,
    hemExtra: 15,
    drapeFactor: 0.68,
  },
  oversized: {
    chest: 24,
    waist: 22,
    hip: 20,
    shoulder: 8.5,
    bicep: 15,
    thigh: 17,
    knee: 16,
    hemExtra: 20,
    drapeFactor: 0.9,
  },
  boxy: {
    chest: 20,
    waist: 20,
    hip: 16,
    shoulder: 7,
    bicep: 13,
    thigh: 14,
    knee: 14,
    hemExtra: 18,
    drapeFactor: 0.82,
  },
};

export function getEasePreset(category: GarmentCategory, intent: FitIntent): EasePresetCm {
  const base = BASE_EASE_BY_INTENT[intent];
  if (category === 'outerwear') {
    return {
      ...base,
      chest: base.chest + 6,
      waist: base.waist + 6,
      hip: base.hip + 6,
      shoulder: base.shoulder + 2,
      bicep: base.bicep + 4.5,
      drapeFactor: Math.min(1, base.drapeFactor + 0.15),
    };
  }
  if (category === 'bottom') {
    return {
      ...base,
      waist: intent === 'compression' ? -4 : intent === 'skinny' ? 0 : Math.min(base.waist, 6),
    };
  }
  return base;
}

export function getDefaultLengthRatioOfHeight(subType: GarmentSubType): number {
  switch (subType) {
    case 'tank':
      return 0.34;
    case 'tshirt':
      return 0.39;
    case 'shirt':
      return 0.42;
    case 'sweater':
    case 'hoodie':
      return 0.4;
    case 'jacket':
    case 'cardigan':
      return 0.39;
    case 'blazer':
      return 0.43;
    case 'coat':
      return 0.63;
    case 'shorts':
      return 0.26;
    case 'skirt_mini':
      return 0.25;
    case 'skirt_midi':
      return 0.44;
    case 'skirt_maxi':
      return 0.56;
    case 'dress_mini':
      return 0.5;
    case 'dress_midi':
      return 0.67;
    case 'dress_maxi':
      return 0.8;
    case 'trousers':
    case 'jeans':
      return 0.6;
    default:
      return 0.4;
  }
}

export function getDefaultSleeveFraction(
  subType: GarmentSubType,
  sleeveStyle?: SleeveStyle,
): number {
  if (sleeveStyle === 'sleeveless' || subType === 'tank') return 0;
  if (sleeveStyle === 'short') return 0.35;
  if (sleeveStyle === 'three_quarter') return 0.72;
  if (sleeveStyle === 'long') return 1.02;
  switch (subType) {
    case 'tshirt':
      return 0.35;
    case 'dress_mini':
    case 'dress_midi':
    case 'dress_maxi':
      return 0.32;
    case 'shirt':
    case 'sweater':
    case 'hoodie':
    case 'blazer':
    case 'coat':
    case 'jacket':
    case 'cardigan':
      return 1.02;
    default:
      return 0;
  }
}

export function getDefaultRiseCm(subType: GarmentSubType, heightCm: number): number {
  const scale = heightCm / 172;
  switch (subType) {
    case 'shorts':
      return 27 * scale;
    case 'jeans':
      return 28 * scale;
    case 'trousers':
      return 30.5 * scale;
    default:
      return 29 * scale;
  }
}

export function getFootwearHeelElevationCm(subType: GarmentSubType): number {
  switch (subType) {
    case 'heel':
      return 7.5;
    case 'boot':
      return 3.5;
    case 'loafer':
      return 2.5;
    case 'sneaker':
      return 2.8;
    default:
      return 0;
  }
}
