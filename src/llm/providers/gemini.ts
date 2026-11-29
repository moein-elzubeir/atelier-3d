import { toGeminiSchema } from '../schemas';

export interface LlmImageInput {
  mimeType: 'image/jpeg' | 'image/png';
  base64: string;
}

export interface ProviderCallArgs {
  apiKey: string;
  model: string;
  baseUrl?: string;
  systemPrompt: string;
  userPrompt: string;
  images: LlmImageInput[];
  jsonSchema: Record<string, unknown>;
  schemaName: string;
  timeoutMs?: number;
}

export const DEFAULT_LLM_TIMEOUT_MS = 45_000;

/**
 * Gemini REST adapter:
 *   - Passes key strictly via `x-goog-api-key` header (never `?key=` URL query string)
 *   - Enforces structured JSON via `responseMimeType` + `responseSchema`
 *   - Disables thinking budget strictly on Gemini 2.5 Flash models to avoid 20-40s latency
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
  if (/gemini-2\.5.*flash/i.test(args.model)) {
    generationConfig['thinkingConfig'] = { thinkingBudget: 0 };
  }

  const controller = new AbortController();
  const timeoutMs = args.timeoutMs ?? DEFAULT_LLM_TIMEOUT_MS;
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  let res: Response;
  try {
    res = await fetch(endpoint, {
      method: 'POST',
      signal: controller.signal,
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
  } catch (err) {
    if (controller.signal.aborted) {
      throw new Error(`Gemini API request timed out after ${timeoutMs}ms`);
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }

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
