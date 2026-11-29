import { DEFAULT_LOCAL_BASE_URL } from '@/storage/settings';
import { type ProviderCallArgs } from './gemini';

export const LOCAL_LLM_TIMEOUT_MS = 120_000;

/**
 * Validates and normalizes an OpenAI-compatible local server base URL
 * (e.g. Ollama `http://localhost:11434/v1` or LM Studio `http://localhost:1234/v1`).
 */
export function normalizeLocalBaseUrl(raw?: string): string {
  const trimmed = (raw ?? '').trim() || DEFAULT_LOCAL_BASE_URL;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(`Invalid Local LLM URL "${trimmed}". Use e.g. http://localhost:11434/v1`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Local LLM URL must start with http:// or https://');
  }
  let cleanPath = parsed.pathname.replace(/\/+$/, '');
  if (cleanPath.endsWith('/chat/completions')) {
    cleanPath = cleanPath.slice(0, -'/chat/completions'.length);
  }
  if (!cleanPath || cleanPath === '') {
    cleanPath = '/v1';
  }
  return `${parsed.origin}${cleanPath}`;
}

/**
 * Extracts a JSON object from local LLM text output, tolerating accidental
 * markdown ```json fences or brief surrounding prose from smaller vision models.
 */
export function extractJsonFromLlmText(rawText: string): unknown {
  const trimmed = rawText.trim();
  if (!trimmed) {
    throw new Error('Local LLM returned an empty response');
  }

  // 1. Direct JSON parse (fast path)
  try {
    return JSON.parse(trimmed);
  } catch {
    // Fall through to fence/brace extraction
  }

  // 2. Strip ```json ... ``` fenced block if present
  const fenceMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenceMatch?.[1]) {
    try {
      return JSON.parse(fenceMatch[1].trim());
    } catch {
      // Fall through to outer brace extraction
    }
  }

  // 3. Extract outermost {...} JSON object
  const firstBrace = trimmed.indexOf('{');
  const lastBrace = trimmed.lastIndexOf('}');
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    return JSON.parse(trimmed.slice(firstBrace, lastBrace + 1));
  }

  throw new Error(`Local LLM did not return valid JSON: ${trimmed.slice(0, 160)}`);
}

/**
 * OpenAI-compatible Local Vision LLM adapter (Ollama, LM Studio, vLLM, llama.cpp server):
 *   - No API key required (sends Authorization header only if user supplies one)
 *   - Enforces `json_schema` strict mode first, with automatic fallback to `json_object`
 *     if an older local server rejects `json_schema`
 *   - Tolerates markdown-fenced JSON from smaller 3B-7B vision models
 *   - Surfaces actionable Ollama CORS / model-not-found diagnostics
 */
export async function callLocalOpenAiStructured(args: ProviderCallArgs): Promise<unknown> {
  const baseUrl = normalizeLocalBaseUrl(args.baseUrl);
  const endpoint = `${baseUrl}/chat/completions`;
  const timeoutMs = args.timeoutMs ?? LOCAL_LLM_TIMEOUT_MS;

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (args.apiKey.trim()) {
    headers.Authorization = `Bearer ${args.apiKey.trim()}`;
  }

  const sendRequest = async (
    mode: 'json_schema' | 'json_object',
    promptOverride?: string,
    imagesOverride?: typeof args.images,
  ): Promise<Response> => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const activePrompt = promptOverride ?? args.userPrompt;
    const activeImages = imagesOverride ?? args.images;
    const activeContent: Array<Record<string, unknown>> = [
      { type: 'text', text: activePrompt },
      ...activeImages.map((img) => ({
        type: 'image_url',
        image_url: {
          url: `data:${img.mimeType};base64,${img.base64}`,
        },
      })),
    ];
    const systemText =
      mode === 'json_schema'
        ? args.systemPrompt
        : `${args.systemPrompt}\nReturn ONLY valid JSON matching this schema:\n${JSON.stringify(args.jsonSchema)}`;

    const responseFormat =
      mode === 'json_schema'
        ? {
            type: 'json_schema',
            json_schema: {
              name: args.schemaName,
              strict: true,
              schema: args.jsonSchema,
            },
          }
        : { type: 'json_object' };

    try {
      return await fetch(endpoint, {
        method: 'POST',
        signal: controller.signal,
        headers,
        body: JSON.stringify({
          model: args.model,
          temperature: 0.1,
          response_format: responseFormat,
          messages: [
            { role: 'system', content: systemText },
            { role: 'user', content: activeImages.length === 0 ? activePrompt : activeContent },
          ],
        }),
      });
    } catch {
      if (controller.signal.aborted) {
        throw new Error(
          `Local LLM timed out after ${Math.round(timeoutMs / 1000)}s (first run may still be loading "${args.model}" into memory — retry once it finishes loading).`,
        );
      }
      throw new Error(
        `Could not connect to Local LLM at ${baseUrl}. Make sure Ollama or LM Studio is running (for Ollama on macOS, allow Chrome extensions with: launchctl setenv OLLAMA_ORIGINS "*" and restart Ollama).`,
      );
    } finally {
      clearTimeout(timer);
    }
  };

  let res = await sendRequest('json_schema');

  // Handle two common local-server HTTP 400/422 cases automatically:
  // 1) Context window overflow (e.g. Ollama default 4096 tokens) -> retry with 1 image + compact prompt
  // 2) Unsupported `json_schema` response_format -> retry with `json_object`
  if (res.status === 400 || res.status === 422) {
    const firstErr = await res.text().catch(() => '');
    if (/context size|context length|exceeds.*context|too many tokens/i.test(firstErr)) {
      const compactPrompt = args.userPrompt.slice(0, 2400);
      const compactImages = args.images.slice(0, 1);
      res = await sendRequest('json_schema', compactPrompt, compactImages);
      if (!res.ok) {
        const retryErr = await res.text().catch(() => firstErr);
        throw new Error(
          `Local LLM context window is too small (${retryErr.slice(0, 160)}). Increase Ollama's context with: launchctl setenv OLLAMA_CONTEXT_LENGTH 16384 (or raise Context Length in LM Studio) and restart.`,
        );
      }
    } else if (/response_format|json_schema|schema/i.test(firstErr)) {
      res = await sendRequest('json_object');
    } else {
      throw new Error(`Local LLM ${res.status}: ${firstErr.slice(0, 260)}`);
    }
  }

  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    if (res.status === 403) {
      throw new Error(
        `Local LLM rejected the Chrome extension origin (HTTP 403). For Ollama on macOS, run: launchctl setenv OLLAMA_ORIGINS "*" and restart Ollama.`,
      );
    }
    if (res.status === 404) {
      throw new Error(
        `Model "${args.model}" not found at ${baseUrl} (HTTP 404). Pull it first with: ollama pull ${args.model}`,
      );
    }
    throw new Error(`Local LLM ${res.status}: ${errText.slice(0, 260)}`);
  }

  const data = (await res.json()) as {
    choices?: Array<{ message?: { content?: string } }>;
  };
  const text = data.choices?.[0]?.message?.content;
  if (!text) {
    throw new Error('Local LLM returned an empty structured response');
  }
  return extractJsonFromLlmText(text);
}
