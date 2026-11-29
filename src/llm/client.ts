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
  return GarmentExtractionSchema.parse(raw);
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
  return SizeGuideExtractionSchema.parse(raw);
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
