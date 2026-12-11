import type { ResolvedOutfitScene } from '@/engine/layeringEngine';
import { getBlob, getStudioRender, putBlob, saveStudioRender } from '@/storage/db';
import {
  getActiveRenderApiKey,
  getActiveRenderModel,
  getActiveRenderProvider,
  requiresRenderApiKey,
  type ExtensionSettings,
  type RenderProviderId,
} from '@/storage/settings';
import type { BodyProfile, OutfitSlotName } from '@/types/domain';
import {
  buildOutfitSummary,
  buildPhotorealPrompt,
  classifyViewAngle,
  computeRenderCacheHash,
  isRearCameraView,
  type CameraViewAngle,
  type GarmentPromptRef,
} from './photorealPrompt';

export interface PhotorealRenderResult {
  hash: string;
  renderBlob: Blob;
  blueprintBlob: Blob;
  viewAngle: CameraViewAngle;
  provider: RenderProviderId;
  model: string;
  fromCache: boolean;
  outfitSummary: string;
}

export interface PhotorealRenderRequest {
  profile: BodyProfile;
  resolvedScene: ResolvedOutfitScene;
  settings: ExtensionSettings;
  blueprintBlob: Blob;
  azimuthRad: number;
  polarRad: number;
  forceRefresh?: boolean;
  signal?: AbortSignal;
}

const RENDER_TIMEOUT_MS = 90_000;
const SLOT_ORDER: OutfitSlotName[] = ['outerwear', 'dress', 'top', 'bottom', 'footwear'];

function uint8ToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

function base64ToBlob(b64: string, mimeType = 'image/png'): Blob {
  const clean = b64.includes(',') ? b64.slice(b64.indexOf(',') + 1) : b64;
  const bin = atob(clean);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i);
  }
  return new Blob([bytes], { type: mimeType });
}

async function ensureNativeBlob(blob: Blob): Promise<Blob> {
  if (typeof Blob !== 'undefined' && blob instanceof Blob) {
    return blob;
  }
  const buf =
    typeof blob.arrayBuffer === 'function'
      ? await blob.arrayBuffer()
      : await new Response(blob).arrayBuffer();
  return new Blob([buf], { type: blob.type || 'image/png' });
}

async function blobToBase64(blob: Blob): Promise<{ mimeType: string; data: string }> {
  const buf =
    typeof blob.arrayBuffer === 'function'
      ? await blob.arrayBuffer()
      : await new Response(blob).arrayBuffer();
  return {
    mimeType: blob.type || 'image/png',
    data: uint8ToBase64(new Uint8Array(buf)),
  };
}

/**
 * Downscales large product photos client-side to <= maxEdge px PNG/JPEG so API payloads
 * remain fast and well within provider body limits.
 */
export async function resizeImageBlobForRender(blob: Blob, maxEdge = 768): Promise<Blob> {
  if (typeof createImageBitmap !== 'function') {
    return blob;
  }
  try {
    const bmp = await createImageBitmap(blob);
    const scale = Math.min(1, maxEdge / Math.max(bmp.width, bmp.height));
    const w = Math.max(1, Math.round(bmp.width * scale));
    const h = Math.max(1, Math.round(bmp.height * scale));
    if (scale >= 0.99 && (blob.type === 'image/png' || blob.type === 'image/jpeg')) {
      bmp.close();
      return blob;
    }

    if (typeof OffscreenCanvas !== 'undefined') {
      const canvas = new OffscreenCanvas(w, h);
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        bmp.close();
        return blob;
      }
      ctx.drawImage(bmp, 0, 0, w, h);
      bmp.close();
      return await canvas.convertToBlob({ type: 'image/png' });
    }

    if (typeof document !== 'undefined') {
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        bmp.close();
        return blob;
      }
      ctx.drawImage(bmp, 0, 0, w, h);
      bmp.close();
      return await new Promise<Blob>((resolve) => {
        canvas.toBlob((out) => resolve(out ?? blob), 'image/png');
      });
    }

    bmp.close();
    return blob;
  } catch {
    return blob;
  }
}

function createCombinedSignal(
  timeoutMs: number,
  external?: AbortSignal,
): { signal: AbortSignal; cleanup: () => void } {
  const controller = new AbortController();
  const timer = setTimeout(
    () => controller.abort(new Error(`Photoreal render timed out after ${Math.round(timeoutMs / 1000)}s.`)),
    timeoutMs,
  );
  const onExternalAbort = () =>
    controller.abort(external?.reason ?? new Error('Render cancelled by user.'));

  if (external) {
    if (external.aborted) {
      onExternalAbort();
    } else {
      external.addEventListener('abort', onExternalAbort, { once: true });
    }
  }

  return {
    signal: controller.signal,
    cleanup: () => {
      clearTimeout(timer);
      external?.removeEventListener('abort', onExternalAbort);
    },
  };
}

export async function callGeminiImageEdit(params: {
  apiKey: string;
  model: string;
  prompt: string;
  images: Blob[];
  signal: AbortSignal;
}): Promise<Blob> {
  const encodedImages = await Promise.all(params.images.map(blobToBase64));
  const parts: Array<Record<string, unknown>> = [
    { text: params.prompt },
    ...encodedImages.map((img) => ({
      inlineData: {
        mimeType: img.mimeType,
        data: img.data,
      },
    })),
  ];

  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(params.model)}:generateContent`;
  const resp = await fetch(endpoint, {
    method: 'POST',
    signal: params.signal,
    headers: {
      'Content-Type': 'application/json',
      'x-goog-api-key': params.apiKey,
    },
    body: JSON.stringify({
      contents: [{ role: 'user', parts }],
      generationConfig: {
        responseModalities: ['IMAGE', 'TEXT'],
        temperature: 0.35,
      },
    }),
  });

  if (!resp.ok) {
    const errText = await resp.text().catch(() => '');
    throw new Error(`Gemini Image API ${resp.status}: ${errText.slice(0, 260)}`);
  }

  const json = (await resp.json()) as {
    candidates?: Array<{
      finishReason?: string;
      content?: {
        parts?: Array<{
          text?: string;
          inlineData?: { mimeType?: string; data?: string };
          inline_data?: { mime_type?: string; data?: string };
        }>;
      };
    }>;
  };

  const cand = json.candidates?.[0];
  const respParts = cand?.content?.parts ?? [];
  for (const p of respParts) {
    const inline = p.inlineData ?? p.inline_data;
    if (inline?.data) {
      const mime =
        ('mimeType' in inline ? inline.mimeType : undefined) ??
        ('mime_type' in inline ? inline.mime_type : undefined) ??
        'image/png';
      return base64ToBlob(inline.data, mime);
    }
  }

  const textMsg = respParts.map((p) => p.text).filter(Boolean).join(' ').slice(0, 200);
  throw new Error(
    `Gemini returned no image (${cand?.finishReason ?? 'empty'})${textMsg ? `: ${textMsg}` : ''}. Try switching model to gemini-2.5-flash-image in Settings.`,
  );
}

export async function callOpenAiCompatibleImageEdit(params: {
  endpointUrl: string;
  apiKey?: string;
  model: string;
  prompt: string;
  images: Blob[];
  isOfficialOpenAi: boolean;
  signal: AbortSignal;
}): Promise<Blob> {
  const form = new FormData();
  form.append('model', params.model);
  form.append('prompt', params.prompt);
  form.append('size', '1024x1536');
  if (params.isOfficialOpenAi) {
    form.append('quality', 'medium');
    form.append('input_fidelity', 'high');
  }

  for (let idx = 0; idx < params.images.length; idx++) {
    const safeBlob = await ensureNativeBlob(params.images[idx]!);
    const ext = safeBlob.type === 'image/jpeg' ? 'jpg' : 'png';
    const fieldName = params.images.length > 1 ? 'image[]' : 'image';
    form.append(fieldName, safeBlob, `ref_${idx + 1}.${ext}`);
  }

  const headers: Record<string, string> = {};
  if (params.apiKey?.trim()) {
    headers.Authorization = `Bearer ${params.apiKey.trim()}`;
  }

  let resp: Response;
  try {
    resp = await fetch(params.endpointUrl, {
      method: 'POST',
      signal: params.signal,
      headers,
      body: form,
    });
  } catch (err) {
    if (!params.isOfficialOpenAi) {
      throw new Error(
        `Could not reach local image server at ${params.endpointUrl}. Start an OpenAI-compatible /v1/images/edits server (e.g. FLUX.1-Kontext, Qwen-Image-Edit, or LocalAI) or switch Render Provider to Gemini/OpenAI in Settings.`,
      );
    }
    throw err;
  }

  if (!resp.ok) {
    const errText = await resp.text().catch(() => '');
    const label = params.isOfficialOpenAi ? 'OpenAI Image API' : 'Local Image Server';
    throw new Error(`${label} ${resp.status}: ${errText.slice(0, 260)}`);
  }

  const json = (await resp.json()) as {
    data?: Array<{ b64_json?: string; url?: string }>;
  };
  const first = json.data?.[0];
  if (first?.b64_json) {
    return base64ToBlob(first.b64_json, 'image/png');
  }
  if (first?.url) {
    const imgResp = await fetch(first.url, { signal: params.signal });
    if (!imgResp.ok) {
      throw new Error(`Failed to fetch rendered image URL (${imgResp.status}).`);
    }
    return await imgResp.blob();
  }
  throw new Error('Image edit API returned no image payload (expected b64_json or url).');
}

export async function callCloudflareFlux2Edit(params: {
  accountId: string;
  apiToken: string;
  model: string;
  prompt: string;
  images: Blob[];
  signal: AbortSignal;
}): Promise<Blob> {
  const cleanAccountId = params.accountId.trim();
  const cleanModel = params.model.trim().replace(/^\/+/, '');
  const endpoint = `https://api.cloudflare.com/client/v4/accounts/${encodeURIComponent(cleanAccountId)}/ai/run/${cleanModel}`;

  const form = new FormData();
  form.append('prompt', params.prompt);
  form.append('width', '768');
  form.append('height', '1024');
  // Distilled flux-2-klein models run fixed 4 steps and reject a custom steps field; only flux-2-dev accepts steps
  if (!/klein/i.test(cleanModel)) {
    form.append('steps', '25');
  }

  // Cloudflare FLUX.2 supports up to 4 binary reference inputs named input_image_0..3, each <= 512x512
  const cappedImages = params.images.slice(0, 4);
  for (let i = 0; i < cappedImages.length; i++) {
    const resized = await ensureNativeBlob(await resizeImageBlobForRender(cappedImages[i]!, 512));
    const ext = resized.type === 'image/jpeg' ? 'jpg' : 'png';
    form.append(`input_image_${i}`, resized, `input_${i}.${ext}`);
  }

  const resp = await fetch(endpoint, {
    method: 'POST',
    signal: params.signal,
    headers: {
      Authorization: `Bearer ${params.apiToken.trim()}`,
    },
    body: form,
  });

  if (!resp.ok) {
    const errText = await resp.text().catch(() => '');
    let detail = errText.slice(0, 260);
    try {
      const parsed = JSON.parse(errText) as { errors?: Array<{ message?: string }> };
      if (parsed.errors?.[0]?.message) detail = parsed.errors[0].message;
    } catch {
      // Keep raw snippet
    }
    throw new Error(`Cloudflare Workers AI ${resp.status}: ${detail}`);
  }

  const contentType = resp.headers.get('content-type') ?? '';
  if (contentType.startsWith('image/')) {
    return await resp.blob();
  }

  const json = (await resp.json()) as {
    success?: boolean;
    result?: { image?: string };
    image?: string;
    errors?: Array<{ message?: string }>;
  };

  const b64 = json.result?.image ?? json.image;
  if (b64) {
    const mime = b64.startsWith('/9j/') ? 'image/jpeg' : 'image/png';
    return base64ToBlob(b64, mime);
  }

  const errMsg = json.errors?.[0]?.message;
  throw new Error(
    `Cloudflare Workers AI returned no image payload${errMsg ? `: ${errMsg}` : ''}.`,
  );
}

function normalizeLocalImagesEditUrl(baseUrl: string): string {
  const trimmed = baseUrl.trim().replace(/\/+$/, '');
  if (/\/images\/edits$/i.test(trimmed)) return trimmed;
  return `${trimmed}/images/edits`;
}

/**
 * Checks if a cached photoreal render already exists in IndexedDB for the current outfit + camera angle.
 */
export async function lookupCachedPhotorealRender(params: {
  profile: BodyProfile;
  resolvedScene: ResolvedOutfitScene;
  settings: ExtensionSettings;
  azimuthRad: number;
  polarRad: number;
}): Promise<PhotorealRenderResult | null> {
  const provider = getActiveRenderProvider(params.settings);
  const model = getActiveRenderModel(params.settings);
  const hash = computeRenderCacheHash({
    profile: params.profile,
    resolvedScene: params.resolvedScene,
    azimuthRad: params.azimuthRad,
    polarRad: params.polarRad,
    provider,
    model,
  });

  const cached = await getStudioRender(hash);
  if (!cached) return null;

  const [renderRec, bpRec] = await Promise.all([
    getBlob(cached.blobKey),
    cached.blueprintBlobKey ? getBlob(cached.blueprintBlobKey) : Promise.resolve(undefined),
  ]);
  if (!renderRec) return null;

  return {
    hash,
    renderBlob: renderRec.blob,
    blueprintBlob: bpRec?.blob ?? renderRec.blob,
    viewAngle: cached.viewAngle,
    provider: cached.provider as RenderProviderId,
    model: cached.model,
    fromCache: true,
    outfitSummary: cached.outfitSummary,
  };
}

/**
 * End-to-end Fit-Locked Photoreal Render pipeline executed directly in the Side Panel
 * (zero 30s MV3 Service Worker timeout, zero binary IPC serialization).
 */
export async function runPhotorealLookRender(
  req: PhotorealRenderRequest,
): Promise<PhotorealRenderResult> {
  const provider = getActiveRenderProvider(req.settings);
  const model = getActiveRenderModel(req.settings);
  const apiKey = getActiveRenderApiKey(req.settings);
  const cfAccountId = (req.settings.photorealRender?.cloudflareAccountId ?? '').trim();

  if (provider === 'cloudflare' && (!cfAccountId || !apiKey)) {
    throw new Error(
      'Missing Cloudflare Account ID or Workers AI API Token. Open Settings to paste your free Cloudflare credentials (10,000 Neurons/day, no card required).',
    );
  }
  if (requiresRenderApiKey(provider) && !apiKey) {
    throw new Error(
      `Missing ${provider === 'gemini' ? 'Gemini' : 'OpenAI'} API key for Photoreal Render. Open Settings to add a key or switch Render Provider to Cloudflare (free) or Local.`,
    );
  }

  const viewAngle = classifyViewAngle(req.azimuthRad);
  const rearView = isRearCameraView(req.azimuthRad);
  const hash = computeRenderCacheHash({
    profile: req.profile,
    resolvedScene: req.resolvedScene,
    azimuthRad: req.azimuthRad,
    polarRad: req.polarRad,
    provider,
    model,
  });

  if (!req.forceRefresh) {
    const cached = await getStudioRender(hash);
    if (cached) {
      const [renderRec, bpRec] = await Promise.all([
        getBlob(cached.blobKey),
        cached.blueprintBlobKey ? getBlob(cached.blueprintBlobKey) : Promise.resolve(undefined),
      ]);
      if (renderRec) {
        return {
          hash,
          renderBlob: renderRec.blob,
          blueprintBlob: bpRec?.blob ?? req.blueprintBlob,
          viewAngle: cached.viewAngle,
          provider,
          model,
          fromCache: true,
          outfitSummary: cached.outfitSummary,
        };
      }
    }
  }

  // Collect real garment reference photos in deterministic slot order
  // (Cloudflare FLUX.2 supports max 4 total images: input_image_0..3; others support 5)
  const maxImages = provider === 'cloudflare' ? 4 : 5;
  const maxRefEdge = provider === 'cloudflare' ? 512 : 768;
  const orderedItems = SLOT_ORDER.map((slot) =>
    req.resolvedScene.items.find((entry) => entry.slot === slot),
  ).filter((entry): entry is NonNullable<typeof entry> => Boolean(entry));

  const blueprintScaled = await resizeImageBlobForRender(req.blueprintBlob, 1024);
  const images: Blob[] = [blueprintScaled];
  const garmentRefs: GarmentPromptRef[] = [];

  for (const resolved of orderedItems) {
    const tex = resolved.item.texture;
    const preferredKey =
      rearView && tex.backImageBlobKey
        ? tex.backImageBlobKey
        : tex.frontImageBlobKey ?? tex.swatchBlobKey ?? resolved.item.thumbnailBlobKey;

    let imageIndex: number | undefined;
    let usedBackPhoto = false;
    if (preferredKey && images.length < maxImages) {
      const rec = await getBlob(preferredKey);
      if (rec) {
        const resized = await resizeImageBlobForRender(rec.blob, maxRefEdge);
        images.push(resized);
        imageIndex = images.length; // 1-based internally; prompt maps to 0-based for Cloudflare FLUX.2
        usedBackPhoto = Boolean(rearView && preferredKey === tex.backImageBlobKey);
      }
    }

    garmentRefs.push({
      slot: resolved.slot,
      resolved,
      imageIndex,
      usedBackPhoto,
    });
  }

  const hasUpperBodyGarment = orderedItems.some(
    (entry) => entry.slot === 'top' || entry.slot === 'dress' || entry.slot === 'outerwear',
  );

  const prompt = buildPhotorealPrompt({
    profile: req.profile,
    resolvedScene: req.resolvedScene,
    viewAngle,
    garmentRefs,
    hasUpperBodyGarment,
    imageIndexBase: provider === 'cloudflare' ? 0 : 1,
  });

  const { signal, cleanup } = createCombinedSignal(RENDER_TIMEOUT_MS, req.signal);
  let renderBlob: Blob;
  try {
    if (provider === 'cloudflare') {
      renderBlob = await callCloudflareFlux2Edit({
        accountId: cfAccountId,
        apiToken: apiKey,
        model,
        prompt,
        images,
        signal,
      });
    } else if (provider === 'gemini') {
      renderBlob = await callGeminiImageEdit({
        apiKey,
        model,
        prompt,
        images,
        signal,
      });
    } else if (provider === 'openai') {
      renderBlob = await callOpenAiCompatibleImageEdit({
        endpointUrl: 'https://api.openai.com/v1/images/edits',
        apiKey,
        model,
        prompt,
        images,
        isOfficialOpenAi: true,
        signal,
      });
    } else {
      const endpointUrl = normalizeLocalImagesEditUrl(req.settings.photorealRender.localBaseUrl);
      renderBlob = await callOpenAiCompatibleImageEdit({
        endpointUrl,
        apiKey: apiKey || undefined,
        model,
        prompt,
        images,
        isOfficialOpenAi: false,
        signal,
      });
    }
  } finally {
    cleanup();
  }

  const outfitSummary = buildOutfitSummary(req.resolvedScene);
  const blobKey = `render:${hash}:out`;
  const blueprintBlobKey = `render:${hash}:bp`;
  await Promise.all([
    putBlob(blobKey, renderBlob, renderBlob.type || 'image/png'),
    putBlob(blueprintBlobKey, blueprintScaled, blueprintScaled.type || 'image/png'),
  ]);
  await saveStudioRender({
    hash,
    blobKey,
    blueprintBlobKey,
    createdAt: Date.now(),
    viewAngle,
    provider,
    model,
    outfitSummary,
  });

  return {
    hash,
    renderBlob,
    blueprintBlob: blueprintScaled,
    viewAngle,
    provider,
    model,
    fromCache: false,
    outfitSummary,
  };
}
