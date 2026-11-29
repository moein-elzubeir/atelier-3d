import {
  extractModalTables,
  extractPageSnapshot,
  type ModalTableSnapshot,
  type PageSnapshot,
} from '@/capture/domExtractor';
import { dataUrlToPngBase64, fetchCandidateImages } from '@/capture/imageFetcher';
import {
  runGarmentExtraction,
  runSizeGuideExtraction,
  testLlmConnection,
} from '@/llm/client';
import {
  buildGarmentItemFromExtraction,
  mergeSizeMeasurements,
  normalizeExtractedSizes,
  pickStrongerMeasurementSource,
} from '@/llm/normalizer';
import { buildGarmentExtractionPrompt, buildSizeGuidePrompt } from '@/llm/prompt';
import type {
  CaptureTabResponse,
  ExtensionRequest,
  ExtensionResponse,
  SnapSizeGuideResponse,
  TestLlmResponse,
} from '@/messaging/protocol';
import { getGarment, putBlob, saveGarment } from '@/storage/db';
import {
  getCaptureJobState,
  isCaptureInFlight,
  setCaptureJobState,
} from '@/storage/jobState';
import {
  getActiveApiKey,
  getActiveModel,
  loadSettings,
  requiresApiKey,
} from '@/storage/settings';
import { isSafeHttpUrl } from '@/types/domain';

chrome.sidePanel?.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {
  // Ignored in non-sidePanel contexts
});

function validateCapturableUrl(url: string | undefined): string | null {
  if (!url || !isSafeHttpUrl(url)) {
    return 'Open an http:// or https:// shopping page before capturing.';
  }
  try {
    const parsed = new URL(url);
    if (
      parsed.hostname === 'chromewebstore.google.com' ||
      parsed.hostname === 'chrome.google.com'
    ) {
      return 'Chrome Web Store pages cannot be scripted by extensions.';
    }
  } catch {
    return 'Invalid tab URL.';
  }
  return null;
}

function normalizeUrlForMatch(rawUrl: string): string {
  try {
    const u = new URL(rawUrl);
    return `${u.origin}${u.pathname}`.replace(/\/+$/, '');
  } catch {
    return rawUrl;
  }
}

/** Synchronous in-memory lock closing the TOCTOU window before chrome.storage.session updates. */
let swCaptureLock = false;

async function handleCaptureActiveTab(
  windowId: number,
  tabId: number,
): Promise<CaptureTabResponse> {
  if (swCaptureLock) {
    return { ok: false, error: 'A capture is already running. Please wait a moment.' };
  }
  swCaptureLock = true;
  try {
    const currentJob = await getCaptureJobState();
    if (isCaptureInFlight(currentJob)) {
      return { ok: false, error: 'A capture is already running. Please wait a moment.' };
    }

    const tab = await chrome.tabs.get(tabId);
    const urlError = validateCapturableUrl(tab.url);
    if (urlError) return { ok: false, error: urlError };

  const settings = await loadSettings();
  const apiKey = getActiveApiKey(settings);
  if (requiresApiKey(settings.provider) && !apiKey) {
    return {
      ok: false,
      error: `Add your ${settings.provider.toUpperCase()} API key in Settings before capturing.`,
    };
  }

  const jobId = `job-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const startedAt = Date.now();
  const model = getActiveModel(settings);

  try {
    await setCaptureJobState({
      jobId,
      phase: 'extracting_dom',
      tabId,
      garmentId: null,
      startedAt,
      message: 'Reading product page & size tables...',
    });

    const results = await chrome.scripting.executeScript({
      target: { tabId },
      func: extractPageSnapshot,
    });
    const snapshot = results[0]?.result as PageSnapshot | undefined;
    if (!snapshot) {
      throw new Error('Could not read DOM from the active tab.');
    }

    await setCaptureJobState({
      jobId,
      phase: 'fetching_images',
      tabId,
      garmentId: null,
      startedAt,
      message: 'Fetching product photos...',
    });

    const isLocal = settings.provider === 'local';
    const preparedImages = await fetchCandidateImages(
      snapshot.candidateImages,
      snapshot.url,
      windowId,
      4,
      isLocal ? 448 : 1024,
    );

    await setCaptureJobState({
      jobId,
      phase: 'analyzing_llm',
      tabId,
      garmentId: null,
      startedAt,
      message: `Extracting measurements via ${settings.provider}...`,
    });

    const llmImages = isLocal ? preparedImages.slice(0, 1) : preparedImages;
    const prompt = buildGarmentExtractionPrompt(snapshot, llmImages.length, isLocal);
    const extracted = await runGarmentExtraction(
      {
        provider: settings.provider,
        model,
        apiKey,
        baseUrl: settings.localBaseUrl,
      },
      prompt,
      llmImages.map((img) => ({
        mimeType: 'image/jpeg',
        base64: img.llmBase64Jpeg,
      })),
    );

    // SW-first IndexedDB persistence (zero binary IPC!)
    const garmentId = `item-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const blobKeys: string[] = [];
    for (let i = 0; i < preparedImages.length; i++) {
      const img = preparedImages[i]!;
      const key = `${garmentId}:img-${i}`;
      await putBlob(key, img.storageBlob, img.storageMimeType);
      blobKeys.push(key);
    }

    const garment = buildGarmentItemFromExtraction({
      id: garmentId,
      sourceUrl: snapshot.url,
      sourceTabId: tabId,
      raw: extracted,
      blobKeys,
    });
    await saveGarment(garment);

    await setCaptureJobState({
      jobId,
      phase: 'ready',
      tabId,
      garmentId,
      startedAt,
      message: `Captured ${garment.title}`,
    });

    return { ok: true, garmentId };
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    await setCaptureJobState({
      jobId,
      phase: 'error',
      tabId,
      garmentId: null,
      startedAt,
      error,
    });
    return { ok: false, error };
  }
  } finally {
    swCaptureLock = false;
  }
}

async function handleSnapSizeGuide(
  windowId: number,
  tabId: number,
  garmentId: string,
  forceDifferentUrl = false,
): Promise<SnapSizeGuideResponse> {
  if (swCaptureLock) {
    return { ok: false, error: 'A capture is already running. Please wait a moment.' };
  }
  swCaptureLock = true;
  try {
    const currentJob = await getCaptureJobState();
    if (isCaptureInFlight(currentJob)) {
      return { ok: false, error: 'A capture is already running. Please wait a moment.' };
    }

    const garment = await getGarment(garmentId);
    if (!garment) {
      return { ok: false, error: 'Target garment not found in wardrobe.' };
    }

    const tab = await chrome.tabs.get(tabId);
    const urlError = validateCapturableUrl(tab.url);
    if (urlError) return { ok: false, error: urlError };

  if (
    !forceDifferentUrl &&
    tab.url &&
    normalizeUrlForMatch(tab.url) !== normalizeUrlForMatch(garment.url)
  ) {
    return {
      ok: false,
      urlMismatch: true,
      expectedUrl: garment.url,
      actualUrl: tab.url,
      error: 'Active tab URL differs from this item. Confirm if you want to merge this size chart anyway.',
    };
  }

  const settings = await loadSettings();
  const apiKey = getActiveApiKey(settings);
  if (requiresApiKey(settings.provider) && !apiKey) {
    return {
      ok: false,
      error: `Add your ${settings.provider.toUpperCase()} API key in Settings first.`,
    };
  }

  const jobId = `snap-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const startedAt = Date.now();
  const model = getActiveModel(settings);

  try {
    await setCaptureJobState({
      jobId,
      phase: 'snapping_size_guide',
      tabId,
      garmentId,
      startedAt,
      message: 'Snapping size guide screenshot & modal tables...',
    });

    const [screenshotDataUrl, frameResults] = await Promise.all([
      tab.active
        ? chrome.tabs.captureVisibleTab(windowId, { format: 'png' }).catch(() => null)
        : Promise.resolve(null),
      chrome.scripting
        .executeScript({
          target: { tabId, allFrames: true },
          func: extractModalTables,
        })
        .catch(() => []),
    ]);

    const modals = frameResults
      .map((r) => r.result as ModalTableSnapshot | undefined)
      .filter(
        (m): m is ModalTableSnapshot =>
          Boolean(m && (m.tableText.length > 0 || m.modalText.length > 0)),
      );

    if (!screenshotDataUrl && modals.length === 0) {
      throw new Error('Could not capture visible tab screenshot or detect an open Size Guide modal.');
    }

    const isLocal = settings.provider === 'local';
    const images = screenshotDataUrl
      ? [
          {
            mimeType: 'image/png' as const,
            base64: await dataUrlToPngBase64(screenshotDataUrl, isLocal ? 960 : 1600),
          },
        ]
      : [];
    const prompt = buildSizeGuidePrompt(garment.title, modals, isLocal);
    const rawSizes = await runSizeGuideExtraction(
      {
        provider: settings.provider,
        model,
        apiKey,
        baseUrl: settings.localBaseUrl,
      },
      prompt,
      images,
    );

    const { sizes, notes } = normalizeExtractedSizes(rawSizes, garment.category);
    if (sizes.length === 0) {
      throw new Error('No size chart rows found in screenshot or modal.');
    }

    const mergedSizes = mergeSizeMeasurements(garment.sizes, sizes);
    const nextMeasurementSource = pickStrongerMeasurementSource(
      garment.measurementSource,
      rawSizes.measurementSource,
    );

    const updated = {
      ...garment,
      sizes: mergedSizes,
      measurementSource: nextMeasurementSource,
      defaultSizeLabel: mergedSizes.some((s) => s.sizeLabel === garment.defaultSizeLabel)
        ? garment.defaultSizeLabel
        : mergedSizes[Math.floor(mergedSizes.length / 2)]!.sizeLabel,
      notes: Array.from(new Set([...(garment.notes ?? []), ...notes])),
    };
    await saveGarment(updated);

    await setCaptureJobState({
      jobId,
      phase: 'ready',
      tabId,
      garmentId,
      startedAt,
      message: `Updated ${sizes.length} sizes for ${garment.title}`,
    });

    return { ok: true, garmentId, updatedSizeCount: sizes.length };
  } catch (err) {
    const error = err instanceof Error ? err.message : String(err);
    await setCaptureJobState({
      jobId,
      phase: 'error',
      tabId,
      garmentId,
      startedAt,
      error,
    });
    return { ok: false, error };
  }
  } finally {
    swCaptureLock = false;
  }
}

async function handleTestLlm(
  req: Extract<ExtensionRequest, { type: 'TEST_LLM_CONNECTION' }>,
): Promise<TestLlmResponse> {
  try {
    const res = await testLlmConnection({
      provider: req.provider,
      model: req.model,
      apiKey: req.apiKey,
      baseUrl: req.baseUrl,
    });
    return { ok: true, latencyMs: res.latencyMs, model: res.model };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

chrome.runtime?.onMessage.addListener(
  (
    message: ExtensionRequest,
    _sender: chrome.runtime.MessageSender,
    sendResponse: (response: ExtensionResponse) => void,
  ) => {
    if (!message || typeof message !== 'object' || !('type' in message)) {
      return false;
    }

    const run = async (): Promise<ExtensionResponse> => {
      switch (message.type) {
        case 'CAPTURE_ACTIVE_TAB':
          return handleCaptureActiveTab(message.windowId, message.tabId);
        case 'SNAP_SIZE_GUIDE':
          return handleSnapSizeGuide(
            message.windowId,
            message.tabId,
            message.garmentId,
            message.forceDifferentUrl,
          );
        case 'TEST_LLM_CONNECTION':
          return handleTestLlm(message);
      }
    };

    run()
      .then(sendResponse)
      .catch((err) =>
        sendResponse({
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        }),
      );
    return true;
  },
);
