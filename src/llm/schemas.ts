import { z } from 'zod';

const nullableNum = z.number().finite().nullable().optional();

export const ExtractedSizeRowSchema = z.object({
  sizeLabel: z.string().min(1).max(24),
  chestGarment: nullableNum,
  waistGarment: nullableNum,
  hipGarment: nullableNum,
  shoulder: nullableNum,
  length: nullableNum,
  sleeveLength: nullableNum,
  bicepGarment: nullableNum,
  cuffGarment: nullableNum,
  rise: nullableNum,
  inseam: nullableNum,
  thighGarment: nullableNum,
  kneeGarment: nullableNum,
  hemWidth: nullableNum,
  bodyChestMin: nullableNum,
  bodyChestMax: nullableNum,
  bodyWaistMin: nullableNum,
  bodyWaistMax: nullableNum,
  bodyHipMin: nullableNum,
  bodyHipMax: nullableNum,
});

const RectSchema = z
  .object({
    x: z.number().min(0).max(1),
    y: z.number().min(0).max(1),
    w: z.number().min(0.05).max(1),
    h: z.number().min(0.05).max(1),
  })
  .nullable()
  .optional();

export const GarmentExtractionSchema = z.object({
  brand: z.string().min(1).max(120),
  title: z.string().min(1).max(240),
  priceAmount: nullableNum,
  priceCurrency: z.string().max(8).nullable().optional(),
  category: z.enum(['top', 'bottom', 'dress', 'outerwear', 'footwear']),
  subType: z.enum([
    'tshirt',
    'shirt',
    'sweater',
    'tank',
    'hoodie',
    'trousers',
    'jeans',
    'shorts',
    'skirt_mini',
    'skirt_midi',
    'skirt_maxi',
    'dress_mini',
    'dress_midi',
    'dress_maxi',
    'blazer',
    'coat',
    'jacket',
    'cardigan',
    'sneaker',
    'boot',
    'heel',
    'loafer',
  ]),
  fitIntent: z.enum(['compression', 'skinny', 'slim', 'regular', 'relaxed', 'oversized', 'boxy']),
  neckline: z
    .enum(['crew', 'vneck', 'collar', 'turtleneck', 'scoop', 'strapless'])
    .nullable()
    .optional(),
  sleeveStyle: z
    .enum(['sleeveless', 'short', 'three_quarter', 'long'])
    .nullable()
    .optional(),
  fabric: z.enum([
    'cotton',
    'denim',
    'stretch_denim',
    'knit',
    'ribbed_knit',
    'silk_satin',
    'leather',
    'wool_suiting',
    'linen',
    'tech_nylon',
    'jersey_stretch',
  ]),
  primaryHex: z.string().regex(/^#[0-9a-fA-F]{6}$/).catch('#444444'),
  secondaryHex: z.string().regex(/^#[0-9a-fA-F]{6}$/).nullable().optional(),
  liningHex: z.string().regex(/^#[0-9a-fA-F]{6}$/).nullable().optional(),
  patternType: z.enum(['solid', 'striped', 'plaid', 'floral', 'graphic', 'textured']),
  bestFlatLayImageIndex: z.number().int().min(0).max(11).nullable().optional(),
  bestBackImageIndex: z.number().int().min(0).max(11).nullable().optional(),
  bestSwatchImageIndex: z.number().int().min(0).max(11).nullable().optional(),
  swatchCropHint: RectSchema,
  graphicDecalCropHint: RectSchema,
  measurementSource: z.enum(['exact_garment', 'body_chart_estimated', 'fit_intent_default']),
  detectedUnit: z.enum(['cm', 'in']),
  widthMeasurementMode: z.enum(['full_circumference', 'flat_lay_half']),
  sleeveMeasureStyle: z.enum(['seam_to_cuff', 'center_back']),
  sizes: z.array(ExtractedSizeRowSchema).max(24),
});

export const SizeGuideExtractionSchema = z.object({
  measurementSource: z.enum(['exact_garment', 'body_chart_estimated', 'fit_intent_default']),
  detectedUnit: z.enum(['cm', 'in']),
  widthMeasurementMode: z.enum(['full_circumference', 'flat_lay_half']),
  sleeveMeasureStyle: z.enum(['seam_to_cuff', 'center_back']),
  sizes: z.array(ExtractedSizeRowSchema).max(24),
});

export type RawGarmentExtraction = z.infer<typeof GarmentExtractionSchema>;
export type RawSizeGuideExtraction = z.infer<typeof SizeGuideExtractionSchema>;

const NUM_OR_NULL = { type: ['number', 'null'] };
const STR_OR_NULL = { type: ['string', 'null'] };
const INT_OR_NULL = { type: ['integer', 'null'] };

const RECT_OBJECT_JSON_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['x', 'y', 'w', 'h'],
  properties: {
    x: { type: 'number' },
    y: { type: 'number' },
    w: { type: 'number' },
    h: { type: 'number' },
  },
};

const RECT_OR_NULL_JSON_SCHEMA = {
  anyOf: [RECT_OBJECT_JSON_SCHEMA, { type: 'null' }],
};

const SIZE_ROW_JSON_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: [
    'sizeLabel',
    'chestGarment',
    'waistGarment',
    'hipGarment',
    'shoulder',
    'length',
    'sleeveLength',
    'bicepGarment',
    'cuffGarment',
    'rise',
    'inseam',
    'thighGarment',
    'kneeGarment',
    'hemWidth',
    'bodyChestMin',
    'bodyChestMax',
    'bodyWaistMin',
    'bodyWaistMax',
    'bodyHipMin',
    'bodyHipMax',
  ],
  properties: {
    sizeLabel: { type: 'string' },
    chestGarment: NUM_OR_NULL,
    waistGarment: NUM_OR_NULL,
    hipGarment: NUM_OR_NULL,
    shoulder: NUM_OR_NULL,
    length: NUM_OR_NULL,
    sleeveLength: NUM_OR_NULL,
    bicepGarment: NUM_OR_NULL,
    cuffGarment: NUM_OR_NULL,
    rise: NUM_OR_NULL,
    inseam: NUM_OR_NULL,
    thighGarment: NUM_OR_NULL,
    kneeGarment: NUM_OR_NULL,
    hemWidth: NUM_OR_NULL,
    bodyChestMin: NUM_OR_NULL,
    bodyChestMax: NUM_OR_NULL,
    bodyWaistMin: NUM_OR_NULL,
    bodyWaistMax: NUM_OR_NULL,
    bodyHipMin: NUM_OR_NULL,
    bodyHipMax: NUM_OR_NULL,
  },
};

export const GARMENT_EXTRACTION_JSON_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: [
    'brand',
    'title',
    'priceAmount',
    'priceCurrency',
    'category',
    'subType',
    'fitIntent',
    'neckline',
    'sleeveStyle',
    'fabric',
    'primaryHex',
    'secondaryHex',
    'liningHex',
    'patternType',
    'bestFlatLayImageIndex',
    'bestBackImageIndex',
    'bestSwatchImageIndex',
    'swatchCropHint',
    'graphicDecalCropHint',
    'measurementSource',
    'detectedUnit',
    'widthMeasurementMode',
    'sleeveMeasureStyle',
    'sizes',
  ],
  properties: {
    brand: { type: 'string' },
    title: { type: 'string' },
    priceAmount: NUM_OR_NULL,
    priceCurrency: STR_OR_NULL,
    category: { type: 'string', enum: ['top', 'bottom', 'dress', 'outerwear', 'footwear'] },
    subType: {
      type: 'string',
      enum: [
        'tshirt', 'shirt', 'sweater', 'tank', 'hoodie',
        'trousers', 'jeans', 'shorts', 'skirt_mini', 'skirt_midi', 'skirt_maxi',
        'dress_mini', 'dress_midi', 'dress_maxi',
        'blazer', 'coat', 'jacket', 'cardigan',
        'sneaker', 'boot', 'heel', 'loafer',
      ],
    },
    fitIntent: {
      type: 'string',
      enum: ['compression', 'skinny', 'slim', 'regular', 'relaxed', 'oversized', 'boxy'],
    },
    neckline: {
      anyOf: [
        { type: 'string', enum: ['crew', 'vneck', 'collar', 'turtleneck', 'scoop', 'strapless'] },
        { type: 'null' },
      ],
    },
    sleeveStyle: {
      anyOf: [
        { type: 'string', enum: ['sleeveless', 'short', 'three_quarter', 'long'] },
        { type: 'null' },
      ],
    },
    fabric: {
      type: 'string',
      enum: [
        'cotton', 'denim', 'stretch_denim', 'knit', 'ribbed_knit',
        'silk_satin', 'leather', 'wool_suiting', 'linen', 'tech_nylon', 'jersey_stretch',
      ],
    },
    primaryHex: { type: 'string' },
    secondaryHex: STR_OR_NULL,
    liningHex: STR_OR_NULL,
    patternType: { type: 'string', enum: ['solid', 'striped', 'plaid', 'floral', 'graphic', 'textured'] },
    bestFlatLayImageIndex: INT_OR_NULL,
    bestBackImageIndex: INT_OR_NULL,
    bestSwatchImageIndex: INT_OR_NULL,
    swatchCropHint: RECT_OR_NULL_JSON_SCHEMA,
    graphicDecalCropHint: RECT_OR_NULL_JSON_SCHEMA,
    measurementSource: {
      type: 'string',
      enum: ['exact_garment', 'body_chart_estimated', 'fit_intent_default'],
    },
    detectedUnit: { type: 'string', enum: ['cm', 'in'] },
    widthMeasurementMode: { type: 'string', enum: ['full_circumference', 'flat_lay_half'] },
    sleeveMeasureStyle: { type: 'string', enum: ['seam_to_cuff', 'center_back'] },
    sizes: { type: 'array', items: SIZE_ROW_JSON_SCHEMA },
  },
};

export const SIZE_GUIDE_JSON_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['measurementSource', 'detectedUnit', 'widthMeasurementMode', 'sleeveMeasureStyle', 'sizes'],
  properties: {
    measurementSource: {
      type: 'string',
      enum: ['exact_garment', 'body_chart_estimated', 'fit_intent_default'],
    },
    detectedUnit: { type: 'string', enum: ['cm', 'in'] },
    widthMeasurementMode: { type: 'string', enum: ['full_circumference', 'flat_lay_half'] },
    sleeveMeasureStyle: { type: 'string', enum: ['seam_to_cuff', 'center_back'] },
    sizes: { type: 'array', items: SIZE_ROW_JSON_SCHEMA },
  },
};

/**
 * Gemini's OpenAPI-subset responseSchema uses `nullable: true` instead of `type: ['number', 'null']`
 * or `anyOf: [..., { type: 'null' }]`, and does not accept `additionalProperties`.
 */
export function toGeminiSchema(node: Record<string, unknown>): Record<string, unknown> {
  if (Array.isArray(node['anyOf'])) {
    const variants = node['anyOf'] as Array<Record<string, unknown>>;
    const hasNull = variants.some((v) => v['type'] === 'null');
    const nonNullVariant = variants.find((v) => v['type'] !== 'null');
    if (nonNullVariant) {
      const converted = toGeminiSchema(nonNullVariant);
      if (hasNull) converted['nullable'] = true;
      return converted;
    }
  }

  const out: Record<string, unknown> = {};
  const rawType = node['type'];
  if (Array.isArray(rawType)) {
    const nonNull = rawType.find((t) => t !== 'null') ?? 'string';
    out['type'] = String(nonNull).toUpperCase();
    if (rawType.includes('null')) out['nullable'] = true;
  } else if (typeof rawType === 'string') {
    out['type'] = rawType.toUpperCase();
  }

  if (Array.isArray(node['enum'])) {
    const cleanEnum = (node['enum'] as unknown[]).filter((v) => v !== null);
    if (cleanEnum.length > 0) out['enum'] = cleanEnum;
  }
  if (Array.isArray(node['required'])) {
    out['required'] = node['required'];
  }
  if (node['properties'] && typeof node['properties'] === 'object') {
    const props: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(node['properties'] as Record<string, unknown>)) {
      props[k] = toGeminiSchema(v as Record<string, unknown>);
    }
    out['properties'] = props;
  }
  if (node['items'] && typeof node['items'] === 'object') {
    out['items'] = toGeminiSchema(node['items'] as Record<string, unknown>);
  }
  return out;
}
