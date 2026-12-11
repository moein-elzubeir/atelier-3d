import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  clearAllUserData,
  getBlob,
  getStudioRender,
  putBlob,
  resetAtelierDbConnection,
  saveStudioRender,
  sweepOrphanBlobs,
} from '@/storage/db';
import { DEFAULT_SETTINGS, type ExtensionSettings } from '@/storage/settings';
import { convertImageTo3dGlb, lookupCached3dMesh } from './mesh3dClient';

const FAKE_GLB_BYTES = new Uint8Array([0x67, 0x6c, 0x54, 0x46, 0x02, 0x00, 0x00, 0x00, 0x20, 0x00, 0x00, 0x00]);
const FAKE_PNG_BLOB = new Blob([new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])], {
  type: 'image/png',
});

function makeSettings(patch: Partial<ExtensionSettings['mesh3d']>): ExtensionSettings {
  return {
    ...DEFAULT_SETTINGS,
    mesh3d: {
      ...DEFAULT_SETTINGS.mesh3d,
      ...patch,
      models: {
        ...DEFAULT_SETTINGS.mesh3d.models,
        ...(patch.models ?? {}),
      },
      apiKeys: {
        ...DEFAULT_SETTINGS.mesh3d.apiKeys,
        ...(patch.apiKeys ?? {}),
      },
    },
  };
}

describe('mesh3dClient (AI Image-to-3D GLB reconstruction)', () => {
  beforeEach(async () => {
    await clearAllUserData();
    vi.restoreAllMocks();
  });

  afterEach(async () => {
    vi.unstubAllGlobals();
    await resetAtelierDbConnection();
  });

  it('reconstructs GLB via Tripo3D v3 (upload -> task -> poll -> download), caches in IDB, and protects blob from sweepOrphanBlobs', async () => {
    const sourceHash = 'render-hash-tripo-123';
    await putBlob('render-img-1', FAKE_PNG_BLOB, 'image/png');
    await putBlob('render-bp-1', FAKE_PNG_BLOB, 'image/png');
    await saveStudioRender({
      hash: sourceHash,
      blobKey: 'render-img-1',
      blueprintBlobKey: 'render-bp-1',
      createdAt: Date.now() - 120_000,
      viewAngle: 'front',
      provider: 'cloudflare',
      model: '@cf/black-forest-labs/flux-2-klein-9b',
      outfitSummary: 'Oversized Black Tee',
    });

    const calls: string[] = [];
    let pollCount = 0;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      calls.push(`${init?.method ?? 'GET'} ${url}`);

      if (url === 'https://openapi.tripo3d.ai/v3/files') {
        expect((init?.headers as Record<string, string>)?.Authorization).toBe('Bearer tsk_test_123');
        expect(init?.body).toBeInstanceOf(FormData);
        return new Response(JSON.stringify({ data: { file_token: 'tok_abc' } }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }

      if (url === 'https://openapi.tripo3d.ai/v3/generation/image-to-model') {
        const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
        expect(body.input).toBe('tok_abc');
        expect(body.model).toBe('v3.1-20260211');
        expect(body.pbr).toBe(true);
        return new Response(JSON.stringify({ data: { task_id: 'task_999' } }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }

      if (url === 'https://openapi.tripo3d.ai/v3/tasks/task_999') {
        pollCount += 1;
        if (pollCount === 1) {
          return new Response(JSON.stringify({ data: { status: 'running', progress: 45 } }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          });
        }
        return new Response(
          JSON.stringify({
            data: {
              status: 'success',
              progress: 100,
              output: { pbr_model: 'https://cdn.tripo3d.ai/out/mesh.glb' },
            },
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }

      if (url === 'https://cdn.tripo3d.ai/out/mesh.glb') {
        return new Response(FAKE_GLB_BYTES, {
          status: 200,
          headers: { 'content-type': 'model/gltf-binary' },
        });
      }

      throw new Error(`Unexpected fetch URL: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    const progressUpdates: string[] = [];
    const settings = makeSettings({
      provider: 'tripo',
      apiKeys: { tripo: 'tsk_test_123' },
    });

    const first = await convertImageTo3dGlb({
      imageBlob: FAKE_PNG_BLOB,
      settings,
      sourceHash,
      pollIntervalMs: 5,
      onProgress: (s) => progressUpdates.push(s),
    });

    expect(first.provider).toBe('tripo');
    expect(first.fromCache).toBe(false);
    expect(first.glbBlob.size).toBe(FAKE_GLB_BYTES.byteLength);
    expect(calls).toEqual([
      'POST https://openapi.tripo3d.ai/v3/files',
      'POST https://openapi.tripo3d.ai/v3/generation/image-to-model',
      'GET https://openapi.tripo3d.ai/v3/tasks/task_999',
      'GET https://openapi.tripo3d.ai/v3/tasks/task_999',
      'GET https://cdn.tripo3d.ai/out/mesh.glb',
    ]);
    expect(progressUpdates.some((s) => s.includes('45%'))).toBe(true);

    // Ensure sweepOrphanBlobs(0) does NOT delete the newly cached meshBlobKey
    const removed = await sweepOrphanBlobs(0);
    expect(removed).toBe(0);

    const renderRec = await getStudioRender(sourceHash);
    expect(renderRec?.meshBlobKey).toBeTruthy();
    const storedBlob = await getBlob(renderRec!.meshBlobKey!);
    expect(storedBlob?.byteSize).toBe(FAKE_GLB_BYTES.byteLength);

    // Second call with same sourceHash hits IndexedDB cache with zero network requests
    const second = await convertImageTo3dGlb({
      imageBlob: FAKE_PNG_BLOB,
      settings,
      sourceHash,
      pollIntervalMs: 5,
    });
    expect(second.fromCache).toBe(true);
    expect(second.glbBlob).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledTimes(5);

    const directLookup = await lookupCached3dMesh(sourceHash);
    expect(directLookup?.fromCache).toBe(true);
  });

  it('reconstructs GLB via fal.ai TRELLIS queue polling', async () => {
    let statusPolls = 0;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === 'https://queue.fal.run/fal-ai/trellis') {
        expect((init?.headers as Record<string, string>)?.Authorization).toBe('Key fal_key_xyz');
        const payload = JSON.parse(String(init?.body ?? '{}')) as { image_url?: string };
        expect(payload.image_url?.startsWith('data:image/png;base64,')).toBe(true);
        return new Response(
          JSON.stringify({
            request_id: 'req_1',
            status_url: 'https://queue.fal.run/fal-ai/trellis/requests/req_1/status',
            response_url: 'https://queue.fal.run/fal-ai/trellis/requests/req_1',
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }

      if (url === 'https://queue.fal.run/fal-ai/trellis/requests/req_1/status') {
        statusPolls += 1;
        return new Response(
          JSON.stringify(
            statusPolls === 1
              ? { status: 'IN_QUEUE', queue_position: 2 }
              : { status: 'COMPLETED' },
          ),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }

      if (url === 'https://queue.fal.run/fal-ai/trellis/requests/req_1') {
        return new Response(
          JSON.stringify({ model_mesh: { url: 'https://fal.media/files/trellis.glb' } }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }

      if (url === 'https://fal.media/files/trellis.glb') {
        return new Response(FAKE_GLB_BYTES, {
          status: 200,
          headers: { 'content-type': 'model/gltf-binary' },
        });
      }

      throw new Error(`Unexpected fal URL: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    const res = await convertImageTo3dGlb({
      imageBlob: FAKE_PNG_BLOB,
      settings: makeSettings({
        provider: 'fal',
        apiKeys: { fal: 'fal_key_xyz' },
      }),
      pollIntervalMs: 5,
    });

    expect(res.provider).toBe('fal');
    expect(res.glbBlob.size).toBe(FAKE_GLB_BYTES.byteLength);
  });

  it('supports Local 3D Server with both direct binary GLB and JSON base64 responses', async () => {
    const b64Glb = Buffer.from(FAKE_GLB_BYTES).toString('base64');
    let call = 0;
    const fetchMock = vi.fn(async () => {
      call += 1;
      if (call === 1) {
        return new Response(FAKE_GLB_BYTES, {
          status: 200,
          headers: { 'content-type': 'model/gltf-binary' },
        });
      }
      return new Response(JSON.stringify({ glb_base64: b64Glb }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    });
    vi.stubGlobal('fetch', fetchMock);

    const settings = makeSettings({
      provider: 'local',
      localUrl: 'http://localhost:8080/generate',
    });

    const binRes = await convertImageTo3dGlb({ imageBlob: FAKE_PNG_BLOB, settings });
    expect(binRes.provider).toBe('local');
    expect(binRes.glbBlob.size).toBe(FAKE_GLB_BYTES.byteLength);

    const jsonRes = await convertImageTo3dGlb({ imageBlob: FAKE_PNG_BLOB, settings });
    expect(jsonRes.glbBlob.size).toBe(FAKE_GLB_BYTES.byteLength);
  });

  it('throws a clear actionable error when Tripo3D or fal.ai API key is missing', async () => {
    await expect(
      convertImageTo3dGlb({
        imageBlob: FAKE_PNG_BLOB,
        settings: makeSettings({ provider: 'tripo', apiKeys: {} }),
      }),
    ).rejects.toThrow(/Tripo3D v3 API key/i);

    await expect(
      convertImageTo3dGlb({
        imageBlob: FAKE_PNG_BLOB,
        settings: makeSettings({ provider: 'fal', apiKeys: {} }),
      }),
    ).rejects.toThrow(/fal\.ai API key/i);
  });
});
