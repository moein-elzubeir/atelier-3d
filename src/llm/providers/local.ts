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

function isNullableSchemaNode(node: unknown): boolean {
  if (!node || typeof node !== 'object') return false;
  const obj = node as Record<string, unknown>;
  if (Array.isArray(obj.type) && obj.type.includes('null')) return true;
  if (
    Array.isArray(obj.anyOf) &&
    obj.anyOf.some((v) => v && typeof v === 'object' && (v as Record<string, unknown>).type === 'null')
  ) {
    return true;
  }
  return false;
}

/**
 * Compacts our strict OpenAI JSON Schema for local Ollama / LM Studio GBNF grammars:
 * removes nullable fields from `required` so local models omit unknown measurements
 * instead of emitting 200+ `"field": null` tokens that trigger mid-JSON truncation.
 */
export function toCompactLocalSchema(node: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...node };

  if (node.properties && typeof node.properties === 'object') {
    const rawProps = node.properties as Record<string, Record<string, unknown>>;
    const nextProps: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(rawProps)) {
      nextProps[k] = toCompactLocalSchema(v);
    }
    out.properties = nextProps;

    if (Array.isArray(node.required)) {
      const essential = (node.required as string[]).filter((key) => !isNullableSchemaNode(rawProps[key]));
      out.required = essential;
    }
  }

  if (node.items && typeof node.items === 'object') {
    out.items = toCompactLocalSchema(node.items as Record<string, unknown>);
  }

  return out;
}

/**
 * Repairs common local-model JSON glitches:
 *   - trailing commas before `}` or `]`
 *   - truncated output cut off mid-object or mid-array (closes unclosed strings/brackets/braces)
 */
export function repairTruncatedOrLooseJson(candidate: string): string {
  // Remove trailing commas before closing brackets/braces
  let s = candidate.trim().replace(/,(\s*[}\]])/g, '$1');

  // Track string/escape state and open brace/bracket stack
  const stack: string[] = [];
  let inString = false;
  let escaped = false;
  let lastCleanIdx = -1;

  for (let i = 0; i < s.length; i++) {
    const ch = s[i]!;
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }

    if (ch === '"') {
      inString = true;
    } else if (ch === '{') {
      stack.push('}');
    } else if (ch === '[') {
      stack.push(']');
    } else if (ch === '}' || ch === ']') {
      if (stack.length > 0 && stack[stack.length - 1] === ch) {
        stack.pop();
        if (stack.length === 0) {
          lastCleanIdx = i;
          break;
        }
      }
    }
  }

  // Already balanced up to lastCleanIdx
  if (lastCleanIdx !== -1) {
    return s.slice(0, lastCleanIdx + 1).replace(/,(\s*[}\]])/g, '$1');
  }

  // Truncated mid-string: close the dangling quote
  if (inString) {
    if (escaped) s = s.slice(0, -1);
    s += '"';
  }

  // Strip dangling incomplete key-value fragment (e.g., `, "waist` or `: `) before closing
  s = s.replace(/,\s*"[^"]*"\s*:\s*$/, '');
  s = s.replace(/,\s*"[^"]*"\s*$/, '');
  s = s.replace(/[,:]\s*$/, '');

  // Close all remaining open brackets/braces in reverse order
  while (stack.length > 0) {
    s += stack.pop();
  }
  return s.replace(/,(\s*[}\]])/g, '$1');
}

/**
 * Extracts a JSON object from local LLM text output, tolerating `<think>` reasoning blocks,
 * markdown ```json fences, trailing commas, or truncated closing brackets.
 */
export function extractJsonFromLlmText(rawText: string): unknown {
  const withoutThink = rawText.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
  if (!withoutThink) {
    throw new Error('Local LLM returned an empty response');
  }

  const tryParse = (str: string): { ok: true; value: unknown } | { ok: false } => {
    try {
      return { ok: true, value: JSON.parse(str) };
    } catch {
      return { ok: false };
    }
  };

  // 1. Direct JSON parse (fast path)
  const direct = tryParse(withoutThink);
  if (direct.ok) return direct.value;

  // 2. Strip ```json ... ``` fenced block if present
  const fenceMatch = withoutThink.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenceMatch?.[1]) {
    const fenced = fenceMatch[1].trim();
    const parsedFence = tryParse(fenced);
    if (parsedFence.ok) return parsedFence.value;
    const repairedFence = tryParse(repairTruncatedOrLooseJson(fenced));
    if (repairedFence.ok) return repairedFence.value;
  }

  // 3. Extract from first `{` (handles prose prefix, trailing prose, and truncated suffix cleanly)
  const firstBrace = withoutThink.indexOf('{');
  if (firstBrace !== -1) {
    const tail = withoutThink.slice(firstBrace);
    const repairedTail = tryParse(repairTruncatedOrLooseJson(tail));
    if (repairedTail.ok) return repairedTail.value;

    const lastBrace = withoutThink.lastIndexOf('}');
    if (lastBrace > firstBrace) {
      const sliced = withoutThink.slice(firstBrace, lastBrace + 1);
      const parsedSlice = tryParse(sliced);
      if (parsedSlice.ok) return parsedSlice.value;
      const repairedSlice = tryParse(repairTruncatedOrLooseJson(sliced));
      if (repairedSlice.ok) return repairedSlice.value;
    }
  }

  throw new Error(`Local LLM returned malformed JSON: ${withoutThink.slice(0, 180)}`);
}

function buildCompactLocalTemplate(schemaName: string, compactSchema: Record<string, unknown>): string {
  if (schemaName === 'extract_garment') {
    return [
      'Return ONLY a single compact JSON object (omit unknown/null fields) with this structure:',
      '{',
      '  "brand": "string", "title": "string", "priceAmount": 120, "priceCurrency": "USD",',
      '  "category": "top|bottom|dress|outerwear|footwear",',
      '  "subType": "tshirt|shirt|sweater|tank|hoodie|trousers|jeans|shorts|skirt_mini|skirt_midi|skirt_maxi|dress_mini|dress_midi|dress_maxi|blazer|coat|jacket|cardigan|sneaker|boot|heel|loafer",',
      '  "fitIntent": "compression|skinny|slim|regular|relaxed|oversized|boxy",',
      '  "neckline": "crew|vneck|collar|turtleneck|scoop|strapless",',
      '  "sleeveStyle": "sleeveless|short|three_quarter|long",',
      '  "fabric": "cotton|denim|stretch_denim|knit|ribbed_knit|silk_satin|leather|wool_suiting|linen|tech_nylon|jersey_stretch",',
      '  "primaryHex": "#rrggbb", "patternType": "solid|striped|plaid|floral|graphic|textured",',
      '  "bestSwatchImageIndex": 0, "measurementSource": "exact_garment|body_chart_estimated|fit_intent_default",',
      '  "detectedUnit": "cm|in", "widthMeasurementMode": "full_circumference|flat_lay_half", "sleeveMeasureStyle": "seam_to_cuff|center_back",',
      '  "sizes": [{"sizeLabel": "S"}, {"sizeLabel": "M", "chestGarment": 108, "length": 70}]',
      '}',
    ].join('\n');
  }
  if (schemaName === 'extract_size_guide') {
    return [
      'Return ONLY a single compact JSON object (omit unknown/null fields):',
      '{',
      '  "measurementSource": "exact_garment|body_chart_estimated|fit_intent_default",',
      '  "detectedUnit": "cm|in", "widthMeasurementMode": "full_circumference|flat_lay_half", "sleeveMeasureStyle": "seam_to_cuff|center_back",',
      '  "sizes": [{"sizeLabel": "S", "chestGarment": 100, "waistGarment": 82, "hipGarment": 98, "length": 68, "inseam": 78}]',
      '}',
    ].join('\n');
  }
  if (schemaName === 'ping_check') {
    return 'Return ONLY valid JSON: {"ok": true}';
  }
  return `Return ONLY valid JSON matching: ${JSON.stringify(compactSchema)}`;
}

/**
 * OpenAI-compatible Local Vision LLM adapter (Ollama, LM Studio, vLLM, llama.cpp server):
 *   - No API key required (sends Authorization header only if user supplies one)
 *   - Uses fast `json_object` mode + compact template instead of heavy nested `json_schema`
 *     (avoids Ollama/llama.cpp GBNF grammar hangs & 120s+ stalls on Qwen2.5-VL / Llama-Vision)
 *   - Automatically retries without `response_format` if unsupported, or with compact prompt on 4K overflow
 *   - Repairs trailing commas / truncated closing brackets and strips `<think>` blocks
 */
export async function callLocalOpenAiStructured(args: ProviderCallArgs): Promise<unknown> {
  const baseUrl = normalizeLocalBaseUrl(args.baseUrl);
  const endpoint = `${baseUrl}/chat/completions`;
  const timeoutMs = args.timeoutMs ?? LOCAL_LLM_TIMEOUT_MS;
  const compactSchema = toCompactLocalSchema(args.jsonSchema);
  const templateHint = buildCompactLocalTemplate(args.schemaName, compactSchema);

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (args.apiKey.trim()) {
    headers.Authorization = `Bearer ${args.apiKey.trim()}`;
  }

  const sendRequest = async (
    mode: 'json_object' | 'plain',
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

    const systemText = `${args.systemPrompt}\n${templateHint}`;

    const bodyPayload: Record<string, unknown> = {
      model: args.model,
      temperature: 0.1,
      max_tokens: 900,
      messages: [
        { role: 'system', content: systemText },
        { role: 'user', content: activeImages.length === 0 ? activePrompt : activeContent },
      ],
    };
    if (mode === 'json_object') {
      bodyPayload.response_format = { type: 'json_object' };
    }

    try {
      return await fetch(endpoint, {
        method: 'POST',
        signal: controller.signal,
        headers,
        body: JSON.stringify(bodyPayload),
      });
    } catch {
      if (controller.signal.aborted) {
        throw new Error(
          `Local LLM timed out after ${Math.round(timeoutMs / 1000)}s. If using a 7B+ vision model on 8–16 GB RAM, try a lighter model like "qwen2.5vl:3b" or "gemma3:4b" in Settings.`,
        );
      }
      throw new Error(
        `Could not connect to Local LLM at ${baseUrl}. Make sure Ollama or LM Studio is running (for Ollama on macOS, allow Chrome extensions with: launchctl setenv OLLAMA_ORIGINS "*" and restart Ollama).`,
      );
    } finally {
      clearTimeout(timer);
    }
  };

  let usedMode: 'json_object' | 'plain' = 'json_object';
  let res = await sendRequest('json_object');

  // Handle common local-server HTTP 400/422 cases automatically:
  // 1) Context window overflow -> retry with 1 image + compact prompt
  // 2) Unsupported `response_format` -> retry in plain text mode (parsed via extractJsonFromLlmText)
  if (res.status === 400 || res.status === 422) {
    const firstErr = await res.text().catch(() => '');
    if (/context size|context length|exceeds.*context|too many tokens/i.test(firstErr)) {
      const compactPrompt = args.userPrompt.slice(0, 2000);
      const compactImages = args.images.slice(0, 1);
      res = await sendRequest('json_object', compactPrompt, compactImages);
      if (!res.ok) {
        const retryErr = await res.text().catch(() => firstErr);
        throw new Error(
          `Local LLM context window is too small (${retryErr.slice(0, 160)}). Increase Ollama's context with: launchctl setenv OLLAMA_CONTEXT_LENGTH 16384 (or raise Context Length in LM Studio) and restart.`,
        );
      }
    } else if (/response_format|json_object|json_schema|schema/i.test(firstErr)) {
      usedMode = 'plain';
      res = await sendRequest('plain');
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

  const readContent = async (response: Response): Promise<string> => {
    const data = (await response.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    return data.choices?.[0]?.message?.content ?? '';
  };

  const text = await readContent(res);
  try {
    return extractJsonFromLlmText(text);
  } catch (parseErr) {
    if (usedMode === 'json_object') {
      const fallbackRes = await sendRequest('plain');
      if (fallbackRes.ok) {
        const fallbackText = await readContent(fallbackRes);
        return extractJsonFromLlmText(fallbackText);
      }
    }
    throw parseErr;
  }
}
