import type { LlmProviderId } from '@/storage/settings';

export type ExtensionRequest =
  | {
      type: 'CAPTURE_ACTIVE_TAB';
      windowId: number;
      tabId: number;
    }
  | {
      type: 'SNAP_SIZE_GUIDE';
      windowId: number;
      tabId: number;
      garmentId: string;
      forceDifferentUrl?: boolean;
    }
  | {
      type: 'TEST_LLM_CONNECTION';
      provider: LlmProviderId;
      model: string;
      apiKey: string;
      baseUrl?: string;
    };

export type CaptureTabResponse =
  | { ok: true; garmentId: string }
  | { ok: false; error: string };

export type SnapSizeGuideResponse =
  | { ok: true; garmentId: string; updatedSizeCount: number }
  | { ok: false; error: string; urlMismatch?: boolean; expectedUrl?: string; actualUrl?: string };

export type TestLlmResponse =
  | { ok: true; latencyMs: number; model: string }
  | { ok: false; error: string };

export type ExtensionResponse = CaptureTabResponse | SnapSizeGuideResponse | TestLlmResponse;
