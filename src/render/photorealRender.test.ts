import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resolveOutfitLayering } from '@/engine/layeringEngine';
import {
  clearAllUserData,
  getBlob,
  getStudioRender,
  putBlob,
  resetAtelierDbConnection,
  saveGarment,
  saveStudioRender,
  sweepOrphanBlobs,
} from '@/storage/db';
import { DEFAULT_SETTINGS, type ExtensionSettings } from '@/storage/settings';
import { DEFAULT_BODY_PROFILES, STARTER_GARMENTS } from '@/types/defaults';
import { runPhotorealLookRender } from './photorealClient';
import {
  buildPhotorealPrompt,
  classifyViewAngle,
  computeRenderCacheHash,
  isRearCameraView,
} from './photorealPrompt';

// Tiny valid 1x1 PNG base64
const TINY_PNG_B64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

function tinyPngBlob(): Blob {
  const bin = atob(TINY_PNG_B64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new Blob([bytes], { type: 'image/png' });
}

describe('Fit-Locked Photoreal Render pipeline', () => {
  const originalFetch = globalThis.fetch;

  beforeEach(async () => {
    await resetAtelierDbConnection();
    await clearAllUserData();
  });

  afterEach(async () => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
    await resetAtelierDbConnection();
  });

  it('classifies camera azimuths into front, 3/4, side, and rear views cleanly', () => {
    expect(classifyViewAngle(0)).toBe('front');
    expect(classifyViewAngle(0.25)).toBe('front');
    expect(classifyViewAngle((40 * Math.PI) / 180)).toBe('three_quarter');
    expect(classifyViewAngle((-90 * Math.PI) / 180)).toBe('side');
    expect(classifyViewAngle(Math.PI)).toBe('back');
    expect(isRearCameraView(0)).toBe(false);
    expect(isRearCameraView((130 * Math.PI) / 180)).toBe(true);
    expect(isRearCameraView((-145 * Math.PI) / 180)).toBe(true);
  });

  it('produces deterministic cache hashes sensitive to size, tucking, body cm, and camera angle', () => {
    const profile = DEFAULT_BODY_PROFILES[0]!;
    const garmentsById = new Map(STARTER_GARMENTS.map((g) => [g.id, g]));
    const sceneM = resolveOutfitLayering(profile, garmentsById, {
      top: { itemId: 'starter-tee', sizeLabel: 'M', tucked: false },
      bottom: { itemId: 'starter-trousers', sizeLabel: 'M' },
    });
    const sceneTucked = resolveOutfitLayering(profile, garmentsById, {
      top: { itemId: 'starter-tee', sizeLabel: 'M', tucked: true },
      bottom: { itemId: 'starter-trousers', sizeLabel: 'M' },
    });

    const h1 = computeRenderCacheHash({
      profile,
      resolvedScene: sceneM,
      azimuthRad: 0.02,
      polarRad: Math.PI / 2,
      provider: 'gemini',
      model: 'gemini-2.5-flash-image',
    });
    const h1SameBucket = computeRenderCacheHash({
      profile,
      resolvedScene: sceneM,
      azimuthRad: 0.05,
      polarRad: Math.PI / 2,
      provider: 'gemini',
      model: 'gemini-2.5-flash-image',
    });
    const hTucked = computeRenderCacheHash({
      profile,
      resolvedScene: sceneTucked,
      azimuthRad: 0.02,
      polarRad: Math.PI / 2,
      provider: 'gemini',
      model: 'gemini-2.5-flash-image',
    });
    const hBack = computeRenderCacheHash({
      profile,
      resolvedScene: sceneM,
      azimuthRad: Math.PI,
      polarRad: Math.PI / 2,
      provider: 'gemini',
      model: 'gemini-2.5-flash-image',
    });

    expect(h1).toBe(h1SameBucket);
    expect(h1).not.toBe(hTucked);
    expect(h1).not.toBe(hBack);
  });

  it('injects quantitative fit tension/drape cues and modesty studio tank note when topless', () => {
    const curvierProfile = { ...DEFAULT_BODY_PROFILES[0]!, waistCm: 92, hipCm: 112 };
    const garmentsById = new Map(STARTER_GARMENTS.map((g) => [g.id, g]));
    const trousersOnly = resolveOutfitLayering(curvierProfile, garmentsById, {
      bottom: { itemId: 'starter-trousers', sizeLabel: 'S' },
    });

    const prompt = buildPhotorealPrompt({
      profile: curvierProfile,
      resolvedScene: trousersOnly,
      viewAngle: 'front',
      garmentRefs: [
        { slot: 'bottom', resolved: trousersOnly.items[0]!, imageIndex: 2 },
      ],
      hasUpperBodyGarment: false,
    });

    expect(prompt).toContain('CLO 3D');
    expect(prompt).toContain('NEVER turn the mannequin into a real human');
    expect(prompt).toContain('Reference Image 2 applies ONLY to [BOTTOM]');
    expect(prompt).toContain('TOO TIGHT');
    expect(prompt).toContain('matte-white fitted mannequin base tank');
  });

  it('calls Gemini Image Edit with rear backImageBlobKey and serves cached render on repeat calls', async () => {
    const profile = DEFAULT_BODY_PROFILES[0]!;
    const tee = {
      ...STARTER_GARMENTS[0]!,
      texture: {
        ...STARTER_GARMENTS[0]!.texture,
        frontImageBlobKey: 'blob:tee-front',
        backImageBlobKey: 'blob:tee-back',
      },
    };
    await putBlob('blob:tee-front', tinyPngBlob(), 'image/png');
    await putBlob('blob:tee-back', tinyPngBlob(), 'image/png');
    await saveGarment(tee);

    const garmentsById = new Map([[tee.id, tee]]);
    const scene = resolveOutfitLayering(profile, garmentsById, {
      top: { itemId: tee.id, sizeLabel: 'M', tucked: false },
    });

    let capturedBody = '';
    const fetchMock = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
      capturedBody = String(init?.body ?? '');
      return new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [{ inlineData: { mimeType: 'image/png', data: TINY_PNG_B64 } }],
              },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const settings: ExtensionSettings = {
      ...DEFAULT_SETTINGS,
      apiKeys: { gemini: 'test-gem-key' },
      photorealRender: {
        ...DEFAULT_SETTINGS.photorealRender,
        provider: 'gemini',
      },
    };

    // Rear angle (>110 deg) should pull backImageBlobKey and mention "(back view)"
    const first = await runPhotorealLookRender({
      profile,
      resolvedScene: scene,
      settings,
      blueprintBlob: tinyPngBlob(),
      azimuthRad: Math.PI,
      polarRad: Math.PI / 2,
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(first.fromCache).toBe(false);
    expect(first.viewAngle).toBe('back');
    expect(capturedBody).toContain('(back view)');
    expect(capturedBody).toContain('IMAGE');

    // Second identical render should hit IndexedDB cache with zero network requests
    const second = await runPhotorealLookRender({
      profile,
      resolvedScene: scene,
      settings,
      blueprintBlob: tinyPngBlob(),
      azimuthRad: Math.PI,
      polarRad: Math.PI / 2,
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(second.fromCache).toBe(true);
    expect(second.hash).toBe(first.hash);

    // Orphan blob GC must NOT evict cached studioRender blobs
    const removed = await sweepOrphanBlobs(0);
    expect(removed).toBe(0);
    const persisted = await getStudioRender(first.hash);
    expect(persisted).toBeDefined();
    expect(await getBlob(persisted!.blobKey)).toBeDefined();
  });

  it('calls Cloudflare Workers AI FLUX.2 with multipart input_image_0..3, 0-based prompt, and model-aware steps', async () => {
    const profile = DEFAULT_BODY_PROFILES[0]!;
    const tee = {
      ...STARTER_GARMENTS[0]!,
      texture: {
        ...STARTER_GARMENTS[0]!.texture,
        frontImageBlobKey: 'blob:cf-tee-front',
      },
    };
    await putBlob('blob:cf-tee-front', tinyPngBlob(), 'image/png');
    await saveGarment(tee);

    const garmentsById = new Map([[tee.id, tee]]);
    const scene = resolveOutfitLayering(profile, garmentsById, {
      top: { itemId: tee.id, sizeLabel: 'M', tucked: false },
    });

    const requests: Array<{ url: string; auth: string | null; form: FormData }> = [];
    globalThis.fetch = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      requests.push({
        url: String(url),
        auth: headers.get('Authorization'),
        form: init?.body as FormData,
      });
      return new Response(JSON.stringify({ success: true, result: { image: TINY_PNG_B64 } }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as unknown as typeof fetch;

    // Missing accountId should fail with clear guidance
    await expect(
      runPhotorealLookRender({
        profile,
        resolvedScene: scene,
        settings: DEFAULT_SETTINGS,
        blueprintBlob: tinyPngBlob(),
        azimuthRad: 0,
        polarRad: Math.PI / 2,
      }),
    ).rejects.toThrow(/Cloudflare Account ID/i);

    // Default flux-2-klein-9b: omits `steps`, sends input_image_0 & input_image_1, 0-based prompt
    const cfKleinSettings: ExtensionSettings = {
      ...DEFAULT_SETTINGS,
      photorealRender: {
        ...DEFAULT_SETTINGS.photorealRender,
        provider: 'cloudflare',
        cloudflareAccountId: 'acct123',
        apiKeys: { cloudflare: 'cf-tok-123' },
      },
    };
    const kleinRes = await runPhotorealLookRender({
      profile,
      resolvedScene: scene,
      settings: cfKleinSettings,
      blueprintBlob: tinyPngBlob(),
      azimuthRad: 0,
      polarRad: Math.PI / 2,
    });
    expect(kleinRes.provider).toBe('cloudflare');
    expect(requests[0]!.url).toBe(
      'https://api.cloudflare.com/client/v4/accounts/acct123/ai/run/@cf/black-forest-labs/flux-2-klein-9b',
    );
    expect(requests[0]!.auth).toBe('Bearer cf-tok-123');
    expect(requests[0]!.form.get('input_image_0')).toBeTruthy();
    expect(requests[0]!.form.get('input_image_1')).toBeTruthy();
    expect(requests[0]!.form.get('steps')).toBeNull();
    expect(String(requests[0]!.form.get('prompt'))).toContain('image 0');
    expect(String(requests[0]!.form.get('prompt'))).toContain('Reference image 1 applies ONLY to [TOP]');

    // flux-2-dev includes `steps: '25'`
    const cfDevSettings: ExtensionSettings = {
      ...cfKleinSettings,
      photorealRender: {
        ...cfKleinSettings.photorealRender,
        models: {
          ...cfKleinSettings.photorealRender.models,
          cloudflare: '@cf/black-forest-labs/flux-2-dev',
        },
      },
    };
    await runPhotorealLookRender({
      profile,
      resolvedScene: scene,
      settings: cfDevSettings,
      blueprintBlob: tinyPngBlob(),
      azimuthRad: 0,
      polarRad: Math.PI / 2,
    });
    expect(requests[1]!.url).toBe(
      'https://api.cloudflare.com/client/v4/accounts/acct123/ai/run/@cf/black-forest-labs/flux-2-dev',
    );
    expect(requests[1]!.form.get('steps')).toBe('25');
  });

  it('supports OpenAI gpt-image-1 and Local /v1/images/edits without API key, plus LRU cache eviction', async () => {
    const profile = DEFAULT_BODY_PROFILES[0]!;
    const garmentsById = new Map(STARTER_GARMENTS.map((g) => [g.id, g]));
    const scene = resolveOutfitLayering(profile, garmentsById, {
      top: { itemId: 'starter-tee', sizeLabel: 'M', tucked: false },
    });

    const calledUrls: string[] = [];
    globalThis.fetch = vi.fn(async (url: RequestInfo | URL) => {
      calledUrls.push(String(url));
      return new Response(JSON.stringify({ data: [{ b64_json: TINY_PNG_B64 }] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    }) as unknown as typeof fetch;

    const openaiSettings: ExtensionSettings = {
      ...DEFAULT_SETTINGS,
      apiKeys: { openai: 'sk-test-key' },
      photorealRender: {
        ...DEFAULT_SETTINGS.photorealRender,
        provider: 'openai',
      },
    };
    const oaRes = await runPhotorealLookRender({
      profile,
      resolvedScene: scene,
      settings: openaiSettings,
      blueprintBlob: tinyPngBlob(),
      azimuthRad: 0,
      polarRad: Math.PI / 2,
    });
    expect(oaRes.provider).toBe('openai');
    expect(calledUrls[0]).toBe('https://api.openai.com/v1/images/edits');

    const localSettings: ExtensionSettings = {
      ...DEFAULT_SETTINGS,
      photorealRender: {
        ...DEFAULT_SETTINGS.photorealRender,
        provider: 'local',
        localBaseUrl: 'http://localhost:8000/v1',
      },
    };
    const localRes = await runPhotorealLookRender({
      profile,
      resolvedScene: scene,
      settings: localSettings,
      blueprintBlob: tinyPngBlob(),
      azimuthRad: 0,
      polarRad: Math.PI / 2,
    });
    expect(localRes.provider).toBe('local');
    expect(calledUrls[1]).toBe('http://localhost:8000/v1/images/edits');

    // Verify LRU eviction trims oldest cached renders and their blobs when a newer render exceeds maxEntries
    await putBlob('render:old:out', tinyPngBlob(), 'image/png');
    await saveStudioRender({
      hash: 'old',
      blobKey: 'render:old:out',
      blueprintBlobKey: '',
      createdAt: 1000,
      viewAngle: 'front',
      provider: 'local',
      model: 'flux-kontext',
      outfitSummary: 'Old look',
    });
    await putBlob('render:newest:out', tinyPngBlob(), 'image/png');
    await saveStudioRender(
      {
        hash: 'newest',
        blobKey: 'render:newest:out',
        blueprintBlobKey: '',
        createdAt: Date.now() + 5000,
        viewAngle: 'front',
        provider: 'local',
        model: 'flux-kontext',
        outfitSummary: 'Newest look',
      },
      2,
    );
    expect(await getStudioRender('old')).toBeUndefined();
    expect(await getBlob('render:old:out')).toBeUndefined();
    expect(await getStudioRender('newest')).toBeDefined();
  });
});
