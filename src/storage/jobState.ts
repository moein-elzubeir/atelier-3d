export type CaptureJobPhase =
  | 'idle'
  | 'extracting_dom'
  | 'fetching_images'
  | 'analyzing_llm'
  | 'snapping_size_guide'
  | 'ready'
  | 'error';

export interface CaptureJobState {
  jobId: string | null;
  phase: CaptureJobPhase;
  tabId: number | null;
  garmentId: string | null;
  startedAt: number | null;
  message?: string;
  error?: string;
}

export const INITIAL_CAPTURE_JOB: CaptureJobState = {
  jobId: null,
  phase: 'idle',
  tabId: null,
  garmentId: null,
  startedAt: null,
};

export const JOB_STATE_KEY = 'atelier_capture_job_v1';
const STALE_LOCK_MS = 90_000;

let fallbackSessionJob: CaptureJobState = { ...INITIAL_CAPTURE_JOB };

function hasChromeSessionStorage(): boolean {
  return typeof chrome !== 'undefined' && Boolean(chrome.storage?.session);
}

export async function getCaptureJobState(): Promise<CaptureJobState> {
  if (hasChromeSessionStorage()) {
    const res = await chrome.storage.session.get(JOB_STATE_KEY);
    return (res[JOB_STATE_KEY] as CaptureJobState | undefined) ?? { ...INITIAL_CAPTURE_JOB };
  }
  return { ...fallbackSessionJob };
}

export async function setCaptureJobState(next: CaptureJobState): Promise<void> {
  if (hasChromeSessionStorage()) {
    await chrome.storage.session.set({ [JOB_STATE_KEY]: next });
  } else {
    fallbackSessionJob = { ...next };
  }
}

export function isCaptureInFlight(state: CaptureJobState, now = Date.now()): boolean {
  const activePhases: CaptureJobPhase[] = [
    'extracting_dom',
    'fetching_images',
    'analyzing_llm',
    'snapping_size_guide',
  ];
  if (!activePhases.includes(state.phase)) return false;
  if (state.startedAt && now - state.startedAt > STALE_LOCK_MS) {
    return false;
  }
  return true;
}

export function subscribeCaptureJobState(
  listener: (state: CaptureJobState) => void,
): () => void {
  if (typeof chrome === 'undefined' || !chrome.storage?.onChanged) {
    return () => {};
  }
  const handler = (
    changes: Record<string, chrome.storage.StorageChange>,
    areaName: string,
  ) => {
    if (areaName === 'session' && changes[JOB_STATE_KEY]?.newValue) {
      listener(changes[JOB_STATE_KEY].newValue as CaptureJobState);
    }
  };
  chrome.storage.onChanged.addListener(handler);
  return () => chrome.storage.onChanged.removeListener(handler);
}
