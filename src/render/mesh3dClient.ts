import { attachMeshBlobToStudioRender, getBlob, getStudioRender, putBlob } from '@/storage/db';
import {
  DEFAULT_LOCAL_MESH3D_URL,
  getActiveMesh3dApiKey,
  getActiveMesh3dModel,
  getActiveMesh3dProvider,
  requiresMesh3dApiKey,
  type ExtensionSettings,
  type Mesh3dProviderId,
} from '@/storage/settings';

export interface Ai3dMeshResult {
  glbBlob: Blob;
  provider: Mesh3dProviderId | 'manual';
  model: string;
  fromCache: boolean;
  sourceHash?: string;
  label?: string;
}

export interface ConvertTo3dMeshRequest {
  imageBlob: Blob;
  settings: ExtensionSettings;
  sourceHash?: string;
  forceRefresh?: boolean;
  pollIntervalMs?: number;
  signal?: AbortSignal;
  onProgress?: (status: string, pct?: number) => void;
}

const DEFAULT_POLL_INTERVAL_MS = 2_500;
const MAX_POLL_DURATION_MS = 240_000;
const REQUEST_TIMEOUT_MS = 60_000;

function uint8ToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

function base64ToBlob(b64: string, mimeType = 'model/gltf-binary'): Blob {
  const clean = b64.includes(',') ? b64.slice(b64.indexOf(',') + 1) : b64;
  const bin = atob(clean);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i);
  }
  return new Blob([bytes], { type: mimeType });
}

async function readBlobBuffer(blob: Blob): Promise<ArrayBuffer> {
  if (typeof blob.arrayBuffer === 'function') {
    return blob.arrayBuffer();
  }
  return new Response(blob).arrayBuffer();
}

async function ensureNativeBlob(blob: Blob, fallbackMime = 'image/png'): Promise<Blob> {
  if (typeof Blob !== 'undefined' && blob instanceof Blob) {
    return blob;
  }
  const buf = await readBlobBuffer(blob);
  return new Blob([buf], { type: blob.type || fallbackMime });
}

async function blobToDataUri(blob: Blob): Promise<string> {
  const buf = await readBlobBuffer(blob);
  const mime = blob.type || 'image/png';
  return `data:${mime};base64,${uint8ToBase64(new Uint8Array(buf))}`;
}

function combineSignals(
  externalSignal: AbortSignal | undefined,
  timeoutMs: number,
): { signal: AbortSignal; cleanup: () => void } {
  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort(new Error(`3D mesh request timed out after ${Math.round(timeoutMs / 1000)}s.`));
  }, timeoutMs);

  const onExternalAbort = () => {
    controller.abort(externalSignal?.reason ?? new Error('3D mesh generation cancelled.'));
  };

  if (externalSignal) {
    if (externalSignal.aborted) {
      onExternalAbort();
    } else {
      externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }
  }

  return {
    signal: controller.signal,
    cleanup: () => {
      clearTimeout(timer);
      externalSignal?.removeEventListener('abort', onExternalAbort);
    },
  };
}

function sleepWithAbort(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) {
    return Promise.reject(signal.reason ?? new Error('3D mesh generation cancelled.'));
  }
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason ?? new Error('3D mesh generation cancelled.'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  externalSignal?: AbortSignal,
  timeoutMs = REQUEST_TIMEOUT_MS,
): Promise<Response> {
  const { signal, cleanup } = combineSignals(externalSignal, timeoutMs);
  try {
    return await fetch(url, { ...init, signal });
  } finally {
    cleanup();
  }
}

async function downloadGlbFromUrl(
  url: string,
  externalSignal?: AbortSignal,
  headers?: Record<string, string>,
): Promise<Blob> {
  const res = await fetchWithTimeout(
    url,
    {
      method: 'GET',
      headers,
    },
    externalSignal,
    90_000,
  );
  if (!res.ok) {
    throw new Error(`Failed to download generated .glb (${res.status}).`);
  }
  const buf = await res.arrayBuffer();
  if (buf.byteLength === 0) {
    throw new Error('Downloaded .glb mesh was empty.');
  }
  return new Blob([buf], { type: 'model/gltf-binary' });
}

/**
 * Tripo3D v3 Image-to-Model API (`https://openapi.tripo3d.ai/v3`):
 * 1. POST /v3/files (multipart upload) -> file_token
 * 2. POST /v3/generation/image-to-model -> task_id
 * 3. Poll GET /v3/tasks/{task_id} -> output.pbr_model / output.model -> download GLB
 */
async function convertViaTripoV3(params: {
  imageBlob: Blob;
  apiKey: string;
  model: string;
  pollIntervalMs: number;
  signal?: AbortSignal;
  onProgress?: (status: string, pct?: number) => void;
}): Promise<Blob> {
  const baseUrl = 'https://openapi.tripo3d.ai/v3';
  const authHeaders = { Authorization: `Bearer ${params.apiKey}` };

  params.onProgress?.('Uploading render to Tripo3D v3…', 10);
  const uploadForm = new FormData();
  uploadForm.append('file', await ensureNativeBlob(params.imageBlob, 'image/png'), 'look.png');

  const uploadRes = await fetchWithTimeout(
    `${baseUrl}/files`,
    {
      method: 'POST',
      headers: authHeaders,
      body: uploadForm,
    },
    params.signal,
  );
  if (!uploadRes.ok) {
    const errText = await uploadRes.text();
    throw new Error(`Tripo3D v3 upload failed (${uploadRes.status}): ${errText.slice(0, 260)}`);
  }

  const uploadJson = (await uploadRes.json()) as {
    data?: { file_token?: string; image_token?: string };
    file_token?: string;
    image_token?: string;
  };
  const fileToken =
    uploadJson.data?.file_token ??
    uploadJson.data?.image_token ??
    uploadJson.file_token ??
    uploadJson.image_token;
  if (!fileToken) {
    throw new Error('Tripo3D v3 upload succeeded but returned no file_token.');
  }

  params.onProgress?.('Queued 3D mesh reconstruction…', 20);
  const createRes = await fetchWithTimeout(
    `${baseUrl}/generation/image-to-model`,
    {
      method: 'POST',
      headers: {
        ...authHeaders,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        input: fileToken,
        model: params.model || 'v3.1-20260211',
        texture: true,
        pbr: true,
        texture_quality: 'standard',
        texture_alignment: 'original_image',
      }),
    },
    params.signal,
  );
  if (!createRes.ok) {
    const errText = await createRes.text();
    throw new Error(`Tripo3D v3 task creation failed (${createRes.status}): ${errText.slice(0, 260)}`);
  }

  const createJson = (await createRes.json()) as {
    data?: { task_id?: string };
    task_id?: string;
  };
  const taskId = createJson.data?.task_id ?? createJson.task_id;
  if (!taskId) {
    throw new Error('Tripo3D v3 returned no task_id.');
  }

  const deadline = Date.now() + MAX_POLL_DURATION_MS;
  while (Date.now() < deadline) {
    if (params.signal?.aborted) {
      throw params.signal.reason ?? new Error('3D mesh generation cancelled.');
    }

    const pollRes = await fetchWithTimeout(
      `${baseUrl}/tasks/${encodeURIComponent(taskId)}`,
      {
        method: 'GET',
        headers: authHeaders,
      },
      params.signal,
    );
    if (!pollRes.ok) {
      const errText = await pollRes.text();
      throw new Error(`Tripo3D v3 status check failed (${pollRes.status}): ${errText.slice(0, 240)}`);
    }

    const pollJson = (await pollRes.json()) as {
      data?: {
        status?: string;
        progress?: number;
        output?: {
          pbr_model?: string;
          model?: string;
          model_url?: string;
          base_model?: string;
        };
      };
      status?: string;
      progress?: number;
      output?: {
        pbr_model?: string;
        model?: string;
        model_url?: string;
        base_model?: string;
      };
    };

    const task = pollJson.data ?? pollJson;
    const status = (task.status ?? '').toLowerCase();
    const pct = typeof task.progress === 'number' ? task.progress : undefined;

    if (status === 'success' || status === 'completed') {
      const glbUrl =
        task.output?.pbr_model ??
        task.output?.model ??
        task.output?.model_url ??
        task.output?.base_model;
      if (!glbUrl) {
        throw new Error('Tripo3D v3 task finished without a downloadable .glb model URL.');
      }
      params.onProgress?.('Downloading PBR 3D mesh…', 95);
      return downloadGlbFromUrl(glbUrl, params.signal);
    }

    if (status === 'failed' || status === 'cancelled' || status === 'banned' || status === 'expired') {
      throw new Error(`Tripo3D v3 task ended with status "${status}".`);
    }

    params.onProgress?.(
      pct !== undefined ? `Sculpting 3D mesh (${pct}%)…` : 'Sculpting 3D mesh…',
      pct !== undefined ? Math.max(20, Math.min(92, pct)) : undefined,
    );
    await sleepWithAbort(params.pollIntervalMs, params.signal);
  }

  throw new Error('Tripo3D v3 mesh generation timed out waiting for completion.');
}

/**
 * fal.ai Queue REST API (`fal-ai/trellis`, `fal-ai/hunyuan3d/v2`, etc.):
 * 1. POST https://queue.fal.run/{model} with base64 data URI `image_url`
 * 2. Poll GET {status_url} until COMPLETED
 * 3. GET {response_url} -> model_mesh.url -> download GLB
 */
async function convertViaFal(params: {
  imageBlob: Blob;
  apiKey: string;
  model: string;
  pollIntervalMs: number;
  signal?: AbortSignal;
  onProgress?: (status: string, pct?: number) => void;
}): Promise<Blob> {
  const modelId = (params.model || 'fal-ai/trellis').replace(/^\/+|\/+$/g, '');
  const authHeaders = { Authorization: `Key ${params.apiKey}` };
  const dataUri = await blobToDataUri(params.imageBlob);

  params.onProgress?.(`Submitting render to ${modelId}…`, 15);
  const bodyPayload = modelId.includes('trellis')
    ? {
        image_url: dataUri,
        texture_size: '1024',
        mesh_simplify: 0.95,
      }
    : {
        image_url: dataUri,
        input_image_url: dataUri,
      };

  const submitRes = await fetchWithTimeout(
    `https://queue.fal.run/${modelId}`,
    {
      method: 'POST',
      headers: {
        ...authHeaders,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(bodyPayload),
    },
    params.signal,
  );
  if (!submitRes.ok) {
    const errText = await submitRes.text();
    throw new Error(`fal.ai submit failed (${submitRes.status}): ${errText.slice(0, 260)}`);
  }

  const submitJson = (await submitRes.json()) as {
    request_id?: string;
    status_url?: string;
    response_url?: string;
  };
  const requestId = submitJson.request_id;
  const statusUrl =
    submitJson.status_url ??
    (requestId ? `https://queue.fal.run/${modelId}/requests/${encodeURIComponent(requestId)}/status` : '');
  const responseUrl =
    submitJson.response_url ??
    (requestId ? `https://queue.fal.run/${modelId}/requests/${encodeURIComponent(requestId)}` : '');

  if (!statusUrl || !responseUrl) {
    throw new Error('fal.ai queue response was missing status_url / response_url.');
  }

  const deadline = Date.now() + MAX_POLL_DURATION_MS;
  let pollCount = 0;
  while (Date.now() < deadline) {
    if (params.signal?.aborted) {
      throw params.signal.reason ?? new Error('3D mesh generation cancelled.');
    }

    const pollRes = await fetchWithTimeout(
      statusUrl,
      {
        method: 'GET',
        headers: authHeaders,
      },
      params.signal,
    );
    if (!pollRes.ok) {
      const errText = await pollRes.text();
      throw new Error(`fal.ai status poll failed (${pollRes.status}): ${errText.slice(0, 240)}`);
    }

    const pollJson = (await pollRes.json()) as {
      status?: string;
      queue_position?: number;
      error?: string;
    };
    const status = (pollJson.status ?? '').toUpperCase();

    if (status === 'COMPLETED') {
      params.onProgress?.('Fetching generated .glb result…', 90);
      const resultRes = await fetchWithTimeout(
        responseUrl,
        {
          method: 'GET',
          headers: authHeaders,
        },
        params.signal,
      );
      if (!resultRes.ok) {
        const errText = await resultRes.text();
        throw new Error(`fal.ai result fetch failed (${resultRes.status}): ${errText.slice(0, 240)}`);
      }
      const resultJson = (await resultRes.json()) as {
        model_mesh?: { url?: string };
        mesh?: { url?: string };
        glb?: { url?: string };
        output?: { url?: string };
      };
      const glbUrl =
        resultJson.model_mesh?.url ??
        resultJson.mesh?.url ??
        resultJson.glb?.url ??
        resultJson.output?.url;
      if (!glbUrl) {
        throw new Error('fal.ai completed without a downloadable model_mesh.url.');
      }
      params.onProgress?.('Downloading textured 3D mesh…', 96);
      return downloadGlbFromUrl(glbUrl, params.signal);
    }

    if (status === 'FAILED' || status === 'CANCELLED') {
      throw new Error(`fal.ai job ${status.toLowerCase()}: ${pollJson.error ?? 'Unknown error'}`);
    }

    pollCount += 1;
    const estPct = Math.min(86, 20 + pollCount * 8);
    params.onProgress?.(
      status === 'IN_QUEUE' && typeof pollJson.queue_position === 'number'
        ? `In fal.ai queue (#${pollJson.queue_position})…`
        : 'Reconstructing 3D mesh on fal.ai…',
      estPct,
    );
    await sleepWithAbort(params.pollIntervalMs, params.signal);
  }

  throw new Error('fal.ai 3D mesh generation timed out.');
}

/**
 * Local Image-to-3D server bridge (Hunyuan3D / TRELLIS / TripoSR running locally):
 * POST multipart `image` -> accepts raw binary `.glb` OR JSON `{ glb_base64 | glb_url | model_mesh: { url } }`.
 */
async function convertViaLocal3dServer(params: {
  imageBlob: Blob;
  localUrl: string;
  model: string;
  apiKey: string;
  signal?: AbortSignal;
  onProgress?: (status: string, pct?: number) => void;
}): Promise<Blob> {
  const endpoint = (params.localUrl || DEFAULT_LOCAL_MESH3D_URL).trim();
  const form = new FormData();
  form.append('image', await ensureNativeBlob(params.imageBlob, 'image/png'), 'look.png');
  if (params.model) {
    form.append('model', params.model);
  }

  const headers: Record<string, string> = {};
  if (params.apiKey) {
    headers.Authorization = `Bearer ${params.apiKey}`;
  }

  params.onProgress?.('Sending render to local 3D server…', 30);
  const res = await fetchWithTimeout(
    endpoint,
    {
      method: 'POST',
      headers,
      body: form,
    },
    params.signal,
    180_000,
  );
  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Local 3D server failed (${res.status}): ${errText.slice(0, 260)}`);
  }

  const contentType = (res.headers.get('content-type') ?? '').toLowerCase();
  if (contentType.includes('application/json')) {
    const json = (await res.json()) as {
      glb_base64?: string;
      glb?: string;
      glb_url?: string;
      url?: string;
      model_mesh?: { url?: string };
    };
    const b64 = json.glb_base64 ?? json.glb;
    if (b64) {
      return base64ToBlob(b64, 'model/gltf-binary');
    }
    const url = json.glb_url ?? json.url ?? json.model_mesh?.url;
    if (url) {
      return downloadGlbFromUrl(url, params.signal);
    }
    throw new Error('Local 3D server JSON response contained no glb_base64 or glb_url.');
  }

  const buf = await res.arrayBuffer();
  if (buf.byteLength === 0) {
    throw new Error('Local 3D server returned an empty .glb file.');
  }
  return new Blob([buf], { type: 'model/gltf-binary' });
}

export async function lookupCached3dMesh(sourceHash: string): Promise<Ai3dMeshResult | null> {
  const record = await getStudioRender(sourceHash);
  if (!record?.meshBlobKey) return null;
  const blobRec = await getBlob(record.meshBlobKey);
  if (!blobRec) return null;
  const nativeBlob = await ensureNativeBlob(blobRec.blob, 'model/gltf-binary');
  return {
    glbBlob: nativeBlob,
    provider: (record.meshProvider as Mesh3dProviderId) || 'tripo',
    model: record.model,
    fromCache: true,
    sourceHash,
    label: record.outfitSummary,
  };
}

/**
 * Converts a photoreal rendered look image into an interactive 360° `.glb` 3D mesh via
 * Tripo3D v3, fal.ai (`fal-ai/trellis`), or a local Image-to-3D server, caching the result
 * inside IndexedDB tied to the source render hash.
 */
export async function convertImageTo3dGlb(
  req: ConvertTo3dMeshRequest,
): Promise<Ai3dMeshResult> {
  const provider = getActiveMesh3dProvider(req.settings);
  const model = getActiveMesh3dModel(req.settings);
  const apiKey = getActiveMesh3dApiKey(req.settings);
  const pollIntervalMs = req.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;

  if (!req.forceRefresh && req.sourceHash) {
    const cached = await lookupCached3dMesh(req.sourceHash);
    if (cached && cached.provider === provider) {
      return cached;
    }
  }

  if (requiresMesh3dApiKey(provider) && !apiKey) {
    const hint =
      provider === 'tripo'
        ? 'Add your Tripo3D v3 API key (tsk_...) in Settings → 3D Mesh, or click "Load .glb" to import a free mesh from trellis2.app.'
        : 'Add your fal.ai API key in Settings → 3D Mesh, or click "Load .glb" to import a free mesh from trellis2.app.';
    throw new Error(hint);
  }

  let glbBlob: Blob;
  if (provider === 'tripo') {
    glbBlob = await convertViaTripoV3({
      imageBlob: req.imageBlob,
      apiKey,
      model,
      pollIntervalMs,
      signal: req.signal,
      onProgress: req.onProgress,
    });
  } else if (provider === 'fal') {
    glbBlob = await convertViaFal({
      imageBlob: req.imageBlob,
      apiKey,
      model,
      pollIntervalMs,
      signal: req.signal,
      onProgress: req.onProgress,
    });
  } else {
    glbBlob = await convertViaLocal3dServer({
      imageBlob: req.imageBlob,
      localUrl: req.settings.mesh3d?.localUrl || DEFAULT_LOCAL_MESH3D_URL,
      model,
      apiKey,
      signal: req.signal,
      onProgress: req.onProgress,
    });
  }

  if (req.sourceHash) {
    const meshBlobKey = `studio-mesh-${req.sourceHash.slice(0, 24)}-${Date.now()}`;
    await putBlob(meshBlobKey, glbBlob, 'model/gltf-binary');
    await attachMeshBlobToStudioRender(req.sourceHash, meshBlobKey, provider);
  }

  return {
    glbBlob,
    provider,
    model,
    fromCache: false,
    sourceHash: req.sourceHash,
  };
}
