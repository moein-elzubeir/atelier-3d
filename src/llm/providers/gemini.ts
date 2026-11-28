import { toGeminiSchema } from '../schemas';

export interface LlmImageInput {
  mimeType: 'image/jpeg' | 'image/png';
  base64: string;
}

export interface ProviderCallArgs {
  apiKey: string;
  model: string;
  systemPrompt: string;
  userPrompt: string;
  images: LlmImageInput[];
  jsonSchema: Record<string, unknown>;
  schemaName: string;
}

/**
 * Gemini REST adapter:
 *   - Passes key strictly via `x-goog-api-key` header (never `?key=` URL query string)
 *   - Enforces structured JSON via `responseMimeType` + `responseSchema`
 *   - Disables thinking budget on Flash models to avoid 20-40s latency
 */
export async function callGeminiStructured(args: ProviderCallArgs): Promise<unknown> {
  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(args.model)}:generateContent`;

  const parts: Array<Record<string, unknown>> = [
    { text: args.userPrompt },
    ...args.images.map((img) => ({
      inlineData: {
        mimeType: img.mimeType,
        data: img.base64,
      },
    })),
  ];

  const generationConfig: Record<string, unknown> = {
    responseMimeType: 'application/json',
    responseSchema: toGeminiSchema(args.jsonSchema),
    temperature: 0.1,
  };
  if (args.model.toLowerCase().includes('flash')) {
    generationConfig['thinkingConfig'] = { thinkingBudget: 0 };
  }

  const res = await fetch(endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-goog-api-key': args.apiKey,
    },
    body: JSON.stringify({
      systemInstruction: { parts: [{ text: args.systemPrompt }] },
      contents: [{ role: 'user', parts }],
      generationConfig,
    }),
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`Gemini API ${res.status}: ${errText.slice(0, 260)}`);
  }

  const data = (await res.json()) as {
    candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
  };
  const text = data.candidates?.[0]?.content?.parts?.[0]?.text;
  if (!text) {
    throw new Error('Gemini returned empty structured response');
  }
  return JSON.parse(text);
}
