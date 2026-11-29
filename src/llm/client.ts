import { requiresApiKey, type LlmProviderId } from '@/storage/settings';
import { callAnthropicStructured } from './providers/anthropic';
import { callGeminiStructured, type LlmImageInput } from './providers/gemini';
import { callLocalOpenAiStructured } from './providers/local';
import { callOpenAiStructured } from './providers/openai';
import {
  GARMENT_EXTRACTION_JSON_SCHEMA,
  GarmentExtractionSchema,
  SIZE_GUIDE_JSON_SCHEMA,
  SizeGuideExtractionSchema,
  type RawGarmentExtraction,
  type RawSizeGuideExtraction,
} from './schemas';
import { SYSTEM_EXTRACTION_PROMPT } from './prompt';

export interface LlmClientConfig {
  provider: LlmProviderId;
  model: string;
  apiKey: string;
  baseUrl?: string;
}

async function dispatchStructured(
  config: LlmClientConfig,
  userPrompt: string,
  images: LlmImageInput[],
  jsonSchema: Record<string, unknown>,
  schemaName: string,
): Promise<unknown> {
  if (requiresApiKey(config.provider) && !config.apiKey.trim()) {
    throw new Error(`Missing API key for ${config.provider}. Add your key in Settings.`);
  }
  const args = {
    apiKey: config.apiKey.trim(),
    model: config.model.trim(),
    baseUrl: config.baseUrl?.trim(),
    systemPrompt: SYSTEM_EXTRACTION_PROMPT,
    userPrompt,
    images,
    jsonSchema,
    schemaName,
  };

  switch (config.provider) {
    case 'gemini':
      return callGeminiStructured(args);
    case 'openai':
      return callOpenAiStructured(args);
    case 'anthropic':
      return callAnthropicStructured(args);
    case 'local':
      return callLocalOpenAiStructured(args);
  }
}

const SUBTYPE_SYNONYMS: Record<string, string> = {
  't-shirt': 'tshirt',
  tee: 'tshirt',
  top: 'shirt',
  blouse: 'shirt',
  polo: 'shirt',
  pullover: 'sweater',
  knit: 'sweater',
  sweatshirt: 'hoodie',
  pants: 'trousers',
  pant: 'trousers',
  chinos: 'trousers',
  slacks: 'trousers',
  leggings: 'trousers',
  denim: 'jeans',
  short: 'shorts',
  skirt: 'skirt_midi',
  mini_skirt: 'skirt_mini',
  midi_skirt: 'skirt_midi',
  maxi_skirt: 'skirt_maxi',
  dress: 'dress_midi',
  mini_dress: 'dress_mini',
  midi_dress: 'dress_midi',
  maxi_dress: 'dress_maxi',
  overcoat: 'coat',
  trench: 'coat',
  parka: 'coat',
  sneakers: 'sneaker',
  trainer: 'sneaker',
  trainers: 'sneaker',
  shoe: 'sneaker',
  shoes: 'sneaker',
  boots: 'boot',
  heels: 'heel',
  pump: 'heel',
  pumps: 'heel',
  loafers: 'loafer',
  flats: 'loafer',
};

function normalizeHex(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const s = raw.trim();
  if (/^#[0-9a-fA-F]{6}$/.test(s)) return s.toLowerCase();
  if (/^#[0-9a-fA-F]{3}$/.test(s)) {
    return `#${s[1]}${s[1]}${s[2]}${s[2]}${s[3]}${s[3]}`.toLowerCase();
  }
  return null;
}

function coerceSizeRows(rawSizes: unknown): unknown[] {
  if (!Array.isArray(rawSizes)) return [];
  return rawSizes
    .filter((row): row is Record<string, unknown> => Boolean(row && typeof row === 'object'))
    .map((row) => {
      const cleaned: Record<string, unknown> = {
        sizeLabel: String(row.sizeLabel ?? row.size ?? 'M').trim().slice(0, 24) || 'M',
      };
      for (const [k, v] of Object.entries(row)) {
        if (k === 'sizeLabel' || k === 'size') continue;
        if (typeof v === 'number' && Number.isFinite(v)) {
          cleaned[k] = v;
        } else if (typeof v === 'string' && v.trim() && Number.isFinite(Number(v))) {
          cleaned[k] = Number(v);
        } else if (v === null) {
          cleaned[k] = null;
        }
      }
      return cleaned;
    });
}

function coerceRect(raw: unknown): { x: number; y: number; w: number; h: number } | null {
  let x: number;
  let y: number;
  let w: number;
  let h: number;
  if (Array.isArray(raw) && raw.length >= 4) {
    [x, y, w, h] = raw.map(Number) as [number, number, number, number];
  } else if (raw && typeof raw === 'object') {
    const r = raw as Record<string, unknown>;
    x = Number(r.x);
    y = Number(r.y);
    w = Number(r.w);
    h = Number(r.h);
  } else {
    return null;
  }
  if (![x, y, w, h].every(Number.isFinite)) return null;
  if (w < 0.05 || h < 0.05 || x < 0 || y < 0 || x > 1 || y > 1) return null;
  return {
    x: Math.min(1, Math.max(0, x)),
    y: Math.min(1, Math.max(0, y)),
    w: Math.min(1, Math.max(0.05, w)),
    h: Math.min(1, Math.max(0.05, h)),
  };
}

function coerceImageIndex(raw: unknown): number | null {
  const n = typeof raw === 'number' ? raw : typeof raw === 'string' && raw.trim() ? Number(raw) : NaN;
  if (!Number.isInteger(n) || n < 0 || n > 11) return null;
  return n;
}

function coerceRawGarment(raw: unknown): unknown {
  if (!raw || typeof raw !== 'object') return raw;
  const obj = { ...(raw as Record<string, unknown>) };
  const rawSub = String(obj.subType ?? '')
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, '_');
  const rawSubHyphen = String(obj.subType ?? '')
    .trim()
    .toLowerCase();
  const mappedSub = SUBTYPE_SYNONYMS[rawSubHyphen] ?? SUBTYPE_SYNONYMS[rawSub] ?? rawSub;

  const validCategories = ['top', 'bottom', 'dress', 'outerwear', 'footwear'];
  const rawCat = String(obj.category ?? '').trim().toLowerCase();
  const category = validCategories.includes(rawCat)
    ? rawCat
    : mappedSub.startsWith('dress_')
      ? 'dress'
      : ['trousers', 'jeans', 'shorts', 'skirt_mini', 'skirt_midi', 'skirt_maxi'].includes(mappedSub)
        ? 'bottom'
        : ['blazer', 'coat', 'jacket', 'cardigan'].includes(mappedSub)
          ? 'outerwear'
          : ['sneaker', 'boot', 'heel', 'loafer'].includes(mappedSub)
            ? 'footwear'
            : 'top';

  const defaultSubByCat: Record<string, string> = {
    top: 'shirt',
    bottom: 'trousers',
    dress: 'dress_midi',
    outerwear: 'jacket',
    footwear: 'sneaker',
  };
  const validSubTypes = new Set([
    'tshirt', 'shirt', 'sweater', 'tank', 'hoodie',
    'trousers', 'jeans', 'shorts', 'skirt_mini', 'skirt_midi', 'skirt_maxi',
    'dress_mini', 'dress_midi', 'dress_maxi',
    'blazer', 'coat', 'jacket', 'cardigan',
    'sneaker', 'boot', 'heel', 'loafer',
  ]);
  const subType = validSubTypes.has(mappedSub) ? mappedSub : defaultSubByCat[category]!;

  const validFits = new Set(['compression', 'skinny', 'slim', 'regular', 'relaxed', 'oversized', 'boxy']);
  const fitRaw = String(obj.fitIntent ?? '').trim().toLowerCase();
  const fitIntent = validFits.has(fitRaw) ? fitRaw : 'regular';

  const validNecklines = new Set(['crew', 'vneck', 'collar', 'turtleneck', 'scoop', 'strapless']);
  const neckRaw = String(obj.neckline ?? '').trim().toLowerCase().replace(/[\s_-]+/g, '');
  const neckMap: Record<string, string> = {
    crewneck: 'crew',
    round: 'crew',
    v: 'vneck',
    collared: 'collar',
    mockneck: 'turtleneck',
    scoopneck: 'scoop',
  };
  const neckMapped = neckMap[neckRaw] ?? neckRaw;
  const neckline = validNecklines.has(neckMapped) ? neckMapped : null;

  const validSleeves = new Set(['sleeveless', 'short', 'three_quarter', 'long']);
  const slvRaw = String(obj.sleeveStyle ?? '').trim().toLowerCase().replace(/[\s-]+/g, '_');
  const slvMap: Record<string, string> = {
    short_sleeve: 'short',
    long_sleeve: 'long',
    '3_4': 'three_quarter',
    three_quarter_sleeve: 'three_quarter',
  };
  const slvMapped = slvMap[slvRaw] ?? slvRaw;
  const sleeveStyle = validSleeves.has(slvMapped) ? slvMapped : null;

  const validFabrics = new Set([
    'cotton', 'denim', 'stretch_denim', 'knit', 'ribbed_knit',
    'silk_satin', 'leather', 'wool_suiting', 'linen', 'tech_nylon', 'jersey_stretch',
  ]);
  const fabRaw = String(obj.fabric ?? '').trim().toLowerCase().replace(/[\s-]+/g, '_');
  const fabric = validFabrics.has(fabRaw) ? fabRaw : 'cotton';

  const validPatterns = new Set(['solid', 'striped', 'plaid', 'floral', 'graphic', 'textured']);
  const patRaw = String(obj.patternType ?? '').trim().toLowerCase();
  const patternType = validPatterns.has(patRaw) ? patRaw : 'solid';

  const validSources = new Set(['exact_garment', 'body_chart_estimated', 'fit_intent_default']);
  const srcRaw = String(obj.measurementSource ?? '').trim().toLowerCase();
  const measurementSource = validSources.has(srcRaw) ? srcRaw : 'fit_intent_default';

  return {
    ...obj,
    brand: String(obj.brand ?? 'Captured Brand').trim().slice(0, 120) || 'Captured Brand',
    title: String(obj.title ?? 'Captured Garment').trim().slice(0, 240) || 'Captured Garment',
    priceAmount:
      typeof obj.priceAmount === 'number' && Number.isFinite(obj.priceAmount)
        ? obj.priceAmount
        : typeof obj.priceAmount === 'string' && Number.isFinite(Number(obj.priceAmount))
          ? Number(obj.priceAmount)
          : null,
    priceCurrency: typeof obj.priceCurrency === 'string' ? obj.priceCurrency.slice(0, 8) : null,
    category,
    subType,
    fitIntent,
    neckline,
    sleeveStyle,
    fabric,
    primaryHex: normalizeHex(obj.primaryHex) ?? '#444444',
    secondaryHex: normalizeHex(obj.secondaryHex),
    liningHex: normalizeHex(obj.liningHex),
    patternType,
    bestFlatLayImageIndex: coerceImageIndex(obj.bestFlatLayImageIndex),
    bestBackImageIndex: coerceImageIndex(obj.bestBackImageIndex),
    bestSwatchImageIndex: coerceImageIndex(obj.bestSwatchImageIndex),
    swatchCropHint: coerceRect(obj.swatchCropHint),
    graphicDecalCropHint: coerceRect(obj.graphicDecalCropHint),
    measurementSource,
    detectedUnit: obj.detectedUnit === 'in' ? 'in' : 'cm',
    widthMeasurementMode:
      obj.widthMeasurementMode === 'flat_lay_half' ? 'flat_lay_half' : 'full_circumference',
    sleeveMeasureStyle:
      obj.sleeveMeasureStyle === 'center_back' ? 'center_back' : 'seam_to_cuff',
    sizes: coerceSizeRows(obj.sizes),
  };
}

function coerceRawSizeGuide(raw: unknown): unknown {
  if (!raw || typeof raw !== 'object') return raw;
  const obj = raw as Record<string, unknown>;
  const validSources = new Set(['exact_garment', 'body_chart_estimated', 'fit_intent_default']);
  const srcRaw = String(obj.measurementSource ?? '').trim().toLowerCase();
  return {
    measurementSource: validSources.has(srcRaw) ? srcRaw : 'body_chart_estimated',
    detectedUnit: obj.detectedUnit === 'in' ? 'in' : 'cm',
    widthMeasurementMode:
      obj.widthMeasurementMode === 'flat_lay_half' ? 'flat_lay_half' : 'full_circumference',
    sleeveMeasureStyle:
      obj.sleeveMeasureStyle === 'center_back' ? 'center_back' : 'seam_to_cuff',
    sizes: coerceSizeRows(obj.sizes),
  };
}

export async function runGarmentExtraction(
  config: LlmClientConfig,
  userPrompt: string,
  images: LlmImageInput[],
): Promise<RawGarmentExtraction> {
  const raw = await dispatchStructured(
    config,
    userPrompt,
    images,
    GARMENT_EXTRACTION_JSON_SCHEMA,
    'extract_garment',
  );
  return GarmentExtractionSchema.parse(config.provider === 'local' ? coerceRawGarment(raw) : raw);
}

export async function runSizeGuideExtraction(
  config: LlmClientConfig,
  userPrompt: string,
  images: LlmImageInput[],
): Promise<RawSizeGuideExtraction> {
  const raw = await dispatchStructured(
    config,
    userPrompt,
    images,
    SIZE_GUIDE_JSON_SCHEMA,
    'extract_size_guide',
  );
  return SizeGuideExtractionSchema.parse(
    config.provider === 'local' ? coerceRawSizeGuide(raw) : raw,
  );
}

export async function testLlmConnection(
  config: LlmClientConfig,
): Promise<{ latencyMs: number; model: string }> {
  const started = Date.now();
  const pingSchema = {
    type: 'object',
    additionalProperties: false,
    required: ['ok'],
    properties: { ok: { type: 'boolean' } },
  };
  await dispatchStructured(
    config,
    'Reply with {"ok": true}.',
    [],
    pingSchema,
    'ping_check',
  );
  return { latencyMs: Date.now() - started, model: config.model };
}
