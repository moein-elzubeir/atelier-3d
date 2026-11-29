import type { CandidateImage } from './domExtractor';

export interface PreparedImage {
  sourceUrl: string;
  llmBase64Jpeg: string;
  storageBlob: Blob;
  storageMimeType: string;
  width: number;
  height: number;
}

const DNR_RULE_BASE_ID = 44100;
let dnrRuleSeq = 0;

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

async function fetchImageBlobDirect(url: string, timeoutMs = 6000): Promise<Blob | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      credentials: 'omit',
      signal: controller.signal,
      headers: {
        Accept: 'image/webp,image/jpeg,image/png,image/*,*/*;q=0.8',
      },
    });
    if (!res.ok) return null;
    const ct = (res.headers.get('content-type') ?? '').toLowerCase();
    // Reject HTML bot-challenge pages or SVGs before decoding
    if (!ct.startsWith('image/') || ct.includes('svg')) return null;
    const blob = await res.blob();
    return blob.size > 512 ? blob : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function fetchImageWithRefererRule(url: string, tabOrigin: string): Promise<Blob | null> {
  if (typeof chrome === 'undefined' || !chrome.declarativeNetRequest?.updateSessionRules) {
    return null;
  }
  const ruleId = DNR_RULE_BASE_ID + ((++dnrRuleSeq) % 500);
  try {
    const targetUrl = new URL(url);
    await chrome.declarativeNetRequest.updateSessionRules({
      addRules: [
        {
          id: ruleId,
          priority: 1,
          action: {
            type: chrome.declarativeNetRequest.RuleActionType.MODIFY_HEADERS,
            requestHeaders: [
              {
                header: 'Referer',
                operation: chrome.declarativeNetRequest.HeaderOperation.SET,
                value: `${tabOrigin}/`,
              },
            ],
          },
          condition: {
            urlFilter: `${targetUrl.origin}${targetUrl.pathname}`,
            requestDomains: [targetUrl.hostname],
            resourceTypes: [
              chrome.declarativeNetRequest.ResourceType.XMLHTTPREQUEST,
              chrome.declarativeNetRequest.ResourceType.OTHER,
            ],
          },
        },
      ],
    });
    return await fetchImageBlobDirect(url, 6000);
  } catch {
    return null;
  } finally {
    chrome.declarativeNetRequest
      .updateSessionRules({ removeRuleIds: [ruleId] })
      .catch(() => {});
  }
}

/**
 * Decodes any browser-supported image (including AVIF/WebP) and re-encodes via OffscreenCanvas:
 *   - JPEG (<= 1024px, q=0.85) for guaranteed Vision LLM compatibility (Gemini/OpenAI/Anthropic)
 *   - WebP (<= 1024px, q=0.88) for compact IndexedDB blob storage
 */
export async function transcodeImageBlob(
  blob: Blob,
  sourceUrl: string,
  maxEdge = 1024,
  cropRect?: { x: number; y: number; w: number; h: number; viewportW: number; viewportH: number },
  llmMaxEdge = maxEdge,
): Promise<PreparedImage | null> {
  if (typeof createImageBitmap !== 'function' || typeof OffscreenCanvas === 'undefined') {
    return null;
  }
  let bitmap: ImageBitmap | null = null;
  try {
    bitmap = await createImageBitmap(blob);

    let sx = 0;
    let sy = 0;
    let sw = bitmap.width;
    let sh = bitmap.height;

    if (cropRect && cropRect.viewportW > 0 && cropRect.viewportH > 0) {
      const scaleX = bitmap.width / cropRect.viewportW;
      const scaleY = bitmap.height / cropRect.viewportH;
      sx = Math.max(0, Math.round(cropRect.x * scaleX));
      sy = Math.max(0, Math.round(cropRect.y * scaleY));
      sw = Math.max(32, Math.min(bitmap.width - sx, Math.round(cropRect.w * scaleX)));
      sh = Math.max(32, Math.min(bitmap.height - sy, Math.round(cropRect.h * scaleY)));
    }

    const scale = Math.min(1, maxEdge / Math.max(sw, sh));
    const outW = Math.max(32, Math.round(sw * scale));
    const outH = Math.max(32, Math.round(sh * scale));

    const canvas = new OffscreenCanvas(outW, outH);
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;

    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, outW, outH);
    ctx.drawImage(bitmap, sx, sy, sw, sh, 0, 0, outW, outH);

    const jpegBlob = await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.85 });
    let storageBlob: Blob;
    let storageMimeType = 'image/webp';
    try {
      storageBlob = await canvas.convertToBlob({ type: 'image/webp', quality: 0.88 });
      if (!storageBlob.type.includes('webp')) {
        storageBlob = jpegBlob;
        storageMimeType = 'image/jpeg';
      }
    } catch {
      storageBlob = jpegBlob;
      storageMimeType = 'image/jpeg';
    }

    // Optionally downscale only the LLM vision copy (e.g. <=512px for local 4K-context models)
    // while keeping the full 1024px WebP in IndexedDB for sharp 3D fabric textures.
    let llmJpegBlob = jpegBlob;
    if (llmMaxEdge < Math.max(outW, outH)) {
      const llmScale = llmMaxEdge / Math.max(outW, outH);
      const llmW = Math.max(32, Math.round(outW * llmScale));
      const llmH = Math.max(32, Math.round(outH * llmScale));
      const llmCanvas = new OffscreenCanvas(llmW, llmH);
      const llmCtx = llmCanvas.getContext('2d');
      if (llmCtx) {
        llmCtx.fillStyle = '#ffffff';
        llmCtx.fillRect(0, 0, llmW, llmH);
        llmCtx.drawImage(canvas, 0, 0, llmW, llmH);
        llmJpegBlob = await llmCanvas.convertToBlob({ type: 'image/jpeg', quality: 0.82 });
      }
    }

    const jpegBuf = await llmJpegBlob.arrayBuffer();
    return {
      sourceUrl,
      llmBase64Jpeg: arrayBufferToBase64(jpegBuf),
      storageBlob,
      storageMimeType,
      width: outW,
      height: outH,
    };
  } catch {
    return null;
  } finally {
    bitmap?.close();
  }
}

/**
 * Fetches up to `limit` candidate product images with 3-tier CDN resilience:
 *   1. Direct CORS-free SW fetch with MIME validation
 *   2. Short-lived DNR Referer session rule retry for hotlink-protected luxury CDNs
 *   3. Visible-tab screenshot bounding-box crop fallback if all CDN fetches are blocked
 */
export async function fetchCandidateImages(
  candidates: CandidateImage[],
  tabUrl: string,
  windowId: number,
  limit = 4,
  llmMaxEdge = 1024,
): Promise<PreparedImage[]> {
  const tabOrigin = new URL(tabUrl).origin;
  const prepared: PreparedImage[] = [];
  let cachedScreenshotBlob: Blob | null = null;

  const getScreenshotBlob = async (): Promise<Blob | null> => {
    if (cachedScreenshotBlob) return cachedScreenshotBlob;
    if (typeof chrome === 'undefined' || !chrome.tabs?.captureVisibleTab) return null;
    try {
      const dataUrl = await chrome.tabs.captureVisibleTab(windowId, { format: 'png' });
      const res = await fetch(dataUrl);
      cachedScreenshotBlob = await res.blob();
      return cachedScreenshotBlob;
    } catch {
      return null;
    }
  };

  for (const cand of candidates) {
    if (prepared.length >= limit) break;

    let blob = await fetchImageBlobDirect(cand.url);
    if (!blob) {
      blob = await fetchImageWithRefererRule(cand.url, tabOrigin);
    }

    if (blob) {
      const img = await transcodeImageBlob(blob, cand.url, 1024, undefined, llmMaxEdge);
      if (img) {
        prepared.push(img);
        continue;
      }
    }

    // Tier 3 fallback: crop already-rendered product image from visible tab screenshot
    if (cand.rect) {
      const shot = await getScreenshotBlob();
      if (shot) {
        const cropped = await transcodeImageBlob(shot, cand.url, 1024, cand.rect, llmMaxEdge);
        if (cropped) {
          prepared.push(cropped);
        }
      }
    }
  }

  return prepared;
}

/**
 * Converts a `captureVisibleTab` PNG data URL into raw base64, downscaling HiDPI/4K
 * screenshots via `OffscreenCanvas` to at most `maxEdge` px before Vision LLM upload.
 */
export async function dataUrlToPngBase64(dataUrl: string, maxEdge = 1600): Promise<string> {
  const stripPrefix = (url: string): string => {
    const commaIdx = url.indexOf(',');
    return commaIdx === -1 ? url : url.slice(commaIdx + 1);
  };

  if (typeof createImageBitmap !== 'function' || typeof OffscreenCanvas === 'undefined') {
    return stripPrefix(dataUrl);
  }

  let bitmap: ImageBitmap | null = null;
  try {
    const res = await fetch(dataUrl);
    const blob = await res.blob();
    bitmap = await createImageBitmap(blob);

    const longestEdge = Math.max(bitmap.width, bitmap.height);
    if (longestEdge <= maxEdge) {
      return stripPrefix(dataUrl);
    }

    const scale = maxEdge / longestEdge;
    const outW = Math.max(1, Math.round(bitmap.width * scale));
    const outH = Math.max(1, Math.round(bitmap.height * scale));
    const canvas = new OffscreenCanvas(outW, outH);
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      return stripPrefix(dataUrl);
    }
    ctx.drawImage(bitmap, 0, 0, outW, outH);
    const pngBlob = await canvas.convertToBlob({ type: 'image/png' });
    const buf = await pngBlob.arrayBuffer();
    return arrayBufferToBase64(buf);
  } catch {
    return stripPrefix(dataUrl);
  } finally {
    bitmap?.close();
  }
}
