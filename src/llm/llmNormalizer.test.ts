import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildGarmentItemFromExtraction, normalizeExtractedSizes } from './normalizer';
import { callAnthropicStructured } from './providers/anthropic';
import { callGeminiStructured } from './providers/gemini';
import { callOpenAiStructured } from './providers/openai';
import { GARMENT_EXTRACTION_JSON_SCHEMA, type RawGarmentExtraction } from './schemas';

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
});

describe('LLM normalizer and provider adapters', () => {
  it('doubles ONLY width columns for flat_lay_half charts and converts inches before range checks', () => {
    const res = normalizeExtractedSizes(
      {
        detectedUnit: 'in',
        widthMeasurementMode: 'flat_lay_half',
        sleeveMeasureStyle: 'seam_to_cuff',
        sizes: [
          {
            sizeLabel: 'M',
            chestGarment: 22, // 22" flat-lay = 55.9cm -> doubled 111.8cm
            shoulder: 19, // linear: 48.3cm (NOT doubled!)
            length: 28, // linear: 71.1cm (NOT doubled!)
            sleeveLength: 25, // linear: 63.5cm (NOT doubled!)
          },
        ],
      },
      'top',
    );

    const m = res.sizes[0]!;
    expect(m.chestGarmentCm).toBeCloseTo(111.8, 1);
    expect(m.shoulderCm).toBeCloseTo(48.3, 1);
    expect(m.lengthCm).toBeCloseTo(71.1, 1);
    expect(m.sleeveLengthCm).toBeCloseTo(63.5, 1);
  });

  it('never corrupts XXS 60 cm full waist while still normalizing CB sleeves >73 cm', () => {
    const res = normalizeExtractedSizes(
      {
        detectedUnit: 'cm',
        widthMeasurementMode: 'full_circumference',
        sleeveMeasureStyle: 'center_back',
        sizes: [
          {
            sizeLabel: 'XXS',
            waistGarment: 60,
            shoulder: 40,
            sleeveLength: 82, // CB sleeve -> 82 - 20 = 62 cm
          },
        ],
      },
      'bottom',
    );

    expect(res.sizes[0]!.waistGarmentCm).toBe(60);
    expect(res.sizes[0]!.sleeveLengthCm).toBe(62);
  });

  it('rejects javascript: or non-HTTP URLs injected from untrusted store data', () => {
    const raw: RawGarmentExtraction = {
      brand: 'Evil',
      title: 'XSS Shirt',
      category: 'top',
      subType: 'shirt',
      fitIntent: 'regular',
      fabric: 'cotton',
      primaryHex: '#ffffff',
      patternType: 'solid',
      measurementSource: 'fit_intent_default',
      detectedUnit: 'cm',
      widthMeasurementMode: 'full_circumference',
      sleeveMeasureStyle: 'seam_to_cuff',
      sizes: [{ sizeLabel: 'M' }],
    };

    expect(() =>
      buildGarmentItemFromExtraction({
        id: 'g-1',
        sourceUrl: 'javascript:alert(1)',
        raw,
        blobKeys: [],
      }),
    ).toThrow(/unsafe/i);
  });

  it('sends Gemini key strictly via x-goog-api-key header (never query string) with responseSchema', async () => {
    const mockFetch = vi.fn(async () =>
      new Response(
        JSON.stringify({
          candidates: [{ content: { parts: [{ text: '{"ok":true}' }] } }],
        }),
        { status: 200 },
      ),
    );
    globalThis.fetch = mockFetch as unknown as typeof fetch;

    await callGeminiStructured({
      apiKey: 'secret-gemini-key',
      model: 'gemini-2.5-flash',
      systemPrompt: 'sys',
      userPrompt: 'usr',
      images: [],
      jsonSchema: { type: 'object', properties: { ok: { type: 'boolean' } }, required: ['ok'] },
      schemaName: 'ping',
    });

    const [url, init] = mockFetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).not.toContain('secret-gemini-key');
    expect((init.headers as Record<string, string>)['x-goog-api-key']).toBe('secret-gemini-key');
    const body = JSON.parse(String(init.body));
    expect(body.generationConfig.thinkingConfig.thinkingBudget).toBe(0);
    expect(body.generationConfig.responseSchema.type).toBe('OBJECT');
  });

  it('enforces OpenAI strict json_schema and Anthropic forced tool_choice', async () => {
    const openAiFetch = vi.fn(async () =>
      new Response(JSON.stringify({ choices: [{ message: { content: '{"ok":true}' } }] }), {
        status: 200,
      }),
    );
    globalThis.fetch = openAiFetch as unknown as typeof fetch;

    await callOpenAiStructured({
      apiKey: 'sk-openai',
      model: 'gpt-4o-mini',
      systemPrompt: 'sys',
      userPrompt: 'usr',
      images: [],
      jsonSchema: GARMENT_EXTRACTION_JSON_SCHEMA,
      schemaName: 'extract_garment',
    });
    const openAiBody = JSON.parse(String((openAiFetch.mock.calls[0] as unknown as [string, RequestInit])[1].body));
    expect(openAiBody.response_format.type).toBe('json_schema');
    expect(openAiBody.response_format.json_schema.strict).toBe(true);

    const antFetch = vi.fn(async () =>
      new Response(
        JSON.stringify({ content: [{ type: 'tool_use', name: 'extract_garment', input: { ok: true } }] }),
        { status: 200 },
      ),
    );
    globalThis.fetch = antFetch as unknown as typeof fetch;

    const antRes = await callAnthropicStructured({
      apiKey: 'sk-ant',
      model: 'claude-sonnet-4-5-20250929',
      systemPrompt: 'sys',
      userPrompt: 'usr',
      images: [],
      jsonSchema: GARMENT_EXTRACTION_JSON_SCHEMA,
      schemaName: 'extract_garment',
    });
    expect(antRes).toEqual({ ok: true });
    const [, antInit] = antFetch.mock.calls[0] as unknown as [string, RequestInit];
    expect((antInit.headers as Record<string, string>)['anthropic-dangerous-direct-browser-access']).toBe('true');
    const antBody = JSON.parse(String(antInit.body));
    expect(antBody.tool_choice).toEqual({ type: 'tool', name: 'extract_garment' });
  });
});
