export type BaseFrame = 'feminine' | 'masculine' | 'neutral';

export interface BodyProfile {
  id: string;
  name: string;
  frame: BaseFrame;
  unitPreference: 'cm' | 'in';
  /** Height in cm, clamped [140..210]. */
  heightCm: number;
  /** Biacromial shoulder breadth in cm, clamped [32..56]. */
  shoulderWidthCm: number;
  /** Chest / bust circumference in cm, clamped [70..145]. */
  chestCm: number;
  /** Natural waist circumference in cm, clamped [54..145] (may exceed chestCm). */
  waistCm: number;
  /** Fullest hip circumference in cm, clamped [76..155]. */
  hipCm: number;
  /** Crotch-to-floor inseam in cm, clamped [58..heightCm * 0.54]. */
  inseamCm: number;
  /** Shoulder point to wrist in cm, clamped [44..78]. */
  armLengthCm: number;
  skinToneHex: string;
  /** Glossy studio lacquer (default) or soft matte porcelain finish. */
  mannequinSurface?: 'glossy' | 'matte';
  /** Optional IndexedDB blob key for a user-uploaded custom .glb mannequin. */
  customMannequinBlobKey?: string;
}

export type GarmentCategory = 'top' | 'bottom' | 'dress' | 'outerwear' | 'footwear';

export type GarmentSubType =
  | 'tshirt'
  | 'shirt'
  | 'sweater'
  | 'tank'
  | 'hoodie'
  | 'trousers'
  | 'jeans'
  | 'shorts'
  | 'skirt_mini'
  | 'skirt_midi'
  | 'skirt_maxi'
  | 'dress_mini'
  | 'dress_midi'
  | 'dress_maxi'
  | 'blazer'
  | 'coat'
  | 'jacket'
  | 'cardigan'
  | 'sneaker'
  | 'boot'
  | 'heel'
  | 'loafer';

export type FabricMaterial =
  | 'cotton'
  | 'denim'
  | 'stretch_denim'
  | 'knit'
  | 'ribbed_knit'
  | 'silk_satin'
  | 'leather'
  | 'wool_suiting'
  | 'linen'
  | 'tech_nylon'
  | 'jersey_stretch';

export type FitIntent =
  | 'compression'
  | 'skinny'
  | 'slim'
  | 'regular'
  | 'relaxed'
  | 'oversized'
  | 'boxy';

export type MeasurementSource =
  | 'exact_garment'
  | 'body_chart_estimated'
  | 'fit_intent_default'
  | 'manual';

export type NecklineStyle = 'crew' | 'vneck' | 'collar' | 'turtleneck' | 'scoop' | 'strapless';
export type SleeveStyle = 'sleeveless' | 'short' | 'three_quarter' | 'long';
export type PatternType = 'solid' | 'striped' | 'plaid' | 'floral' | 'graphic' | 'textured';

export interface SizeMeasurementsCm {
  sizeLabel: string;
  chestGarmentCm?: number;
  waistGarmentCm?: number;
  hipGarmentCm?: number;
  shoulderCm?: number;
  lengthCm?: number;
  sleeveLengthCm?: number;
  bicepGarmentCm?: number;
  cuffGarmentCm?: number;
  riseCm?: number;
  inseamCm?: number;
  thighGarmentCm?: number;
  kneeGarmentCm?: number;
  hemWidthCm?: number;
  bodyChestRangeCm?: [number, number];
  bodyWaistRangeCm?: [number, number];
  bodyHipRangeCm?: [number, number];
}

export type NumericMeasurementKey = Exclude<
  keyof SizeMeasurementsCm,
  'sizeLabel' | 'bodyChestRangeCm' | 'bodyWaistRangeCm' | 'bodyHipRangeCm'
>;

export interface NormalizedRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface TextureRecipe {
  mode: 'tiled_swatch' | 'flat_lay_projected' | 'solid_pbr';
  primaryHex: string;
  secondaryHex?: string;
  liningHex?: string;
  fabric: FabricMaterial;
  patternType: PatternType;
  frontImageBlobKey?: string;
  backImageBlobKey?: string;
  swatchBlobKey?: string;
  decalBlobKey?: string;
  cropRect?: NormalizedRect;
  decalCropRect?: NormalizedRect;
}

export interface GarmentStylingOptions {
  tucked?: boolean;
  openFront?: boolean;
}

export interface GarmentItem {
  id: string;
  createdAt: number;
  url: string;
  sourceTabId?: number;
  brand: string;
  title: string;
  priceAmount?: number;
  priceCurrency?: string;
  thumbnailBlobKey?: string;
  category: GarmentCategory;
  subType: GarmentSubType;
  fitIntent: FitIntent;
  measurementSource: MeasurementSource;
  neckline?: NecklineStyle;
  sleeveStyle?: SleeveStyle;
  sizes: SizeMeasurementsCm[];
  defaultSizeLabel: string;
  defaultStylingOptions: GarmentStylingOptions;
  texture: TextureRecipe;
  overrideDeltasCm?: Partial<Record<NumericMeasurementKey, number>>;
  notes?: string[];
}

export interface OutfitSlotState {
  itemId: string;
  sizeLabel: string;
  tucked?: boolean;
  openFront?: boolean;
}

export type OutfitSlotName = 'top' | 'bottom' | 'dress' | 'outerwear' | 'footwear';

export interface OutfitLook {
  id: string;
  name: string;
  createdAt: number;
  updatedAt: number;
  slots: Partial<Record<OutfitSlotName, OutfitSlotState>>;
}

export function clampNumber(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, value));
}

export function clampBodyProfile(profile: BodyProfile): BodyProfile {
  const heightCm = clampNumber(profile.heightCm, 140, 210);
  const maxInseam = Math.floor(heightCm * 0.54 * 10) / 10;
  return {
    ...profile,
    heightCm,
    shoulderWidthCm: clampNumber(profile.shoulderWidthCm, 32, 56),
    chestCm: clampNumber(profile.chestCm, 70, 145),
    waistCm: clampNumber(profile.waistCm, 54, 145),
    hipCm: clampNumber(profile.hipCm, 76, 155),
    inseamCm: clampNumber(profile.inseamCm, 58, maxInseam),
    armLengthCm: clampNumber(profile.armLengthCm, 44, 78),
  };
}

export function isSafeHttpUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

export function cmToIn(cm: number): number {
  return cm / 2.54;
}

export function inToCm(inches: number): number {
  return inches * 2.54;
}
