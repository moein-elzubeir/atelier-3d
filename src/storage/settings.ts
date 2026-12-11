export type LlmProviderId = 'gemini' | 'openai' | 'anthropic' | 'local';
export type RenderProviderId = 'cloudflare' | 'gemini' | 'openai' | 'local';

export interface PhotorealRenderSettings {
  provider: RenderProviderId;
  models: Record<RenderProviderId, string>;
  /** Cloudflare Account ID used for Workers AI FLUX.2 multi-reference editing. */
  cloudflareAccountId: string;
  /** Base URL for a local OpenAI-compatible image-edit server (e.g. FLUX.1-Kontext / Qwen-Image-Edit / LocalAI). */
  localBaseUrl: string;
  /** API token/key per render provider; when blank, Gemini/OpenAI automatically reuse `apiKeys[provider]`. */
  apiKeys: Partial<Record<RenderProviderId, string>>;
}

export interface ExtensionSettings {
  provider: LlmProviderId;
  models: Record<LlmProviderId, string>;
  apiKeys: Partial<Record<LlmProviderId, string>>;
  /** Base URL for an OpenAI-compatible local Vision LLM (e.g. Ollama or LM Studio). */
  localBaseUrl: string;
  /** Decoupled Photoreal Look Render settings (Cloudflare Workers AI FLUX.2, Gemini, OpenAI, or Local GPU). */
  photorealRender: PhotorealRenderSettings;
  activeProfileId: string;
  showFitHeatmap: boolean;
}

export const DEFAULT_LOCAL_BASE_URL = 'http://localhost:11434/v1';
export const DEFAULT_LOCAL_RENDER_BASE_URL = 'http://localhost:8000/v1';

export const DEFAULT_MODELS: Record<LlmProviderId, string> = {
  gemini: 'gemini-2.5-flash',
  openai: 'gpt-4o-mini',
  anthropic: 'claude-sonnet-4-5-20250929',
  local: 'qwen2.5vl:7b',
};

export const DEFAULT_RENDER_MODELS: Record<RenderProviderId, string> = {
  cloudflare: '@cf/black-forest-labs/flux-2-klein-9b',
  gemini: 'gemini-2.5-flash-image',
  openai: 'gpt-image-1',
  local: 'flux-kontext',
};

export const DEFAULT_PHOTOREAL_RENDER_SETTINGS: PhotorealRenderSettings = {
  provider: 'cloudflare',
  models: { ...DEFAULT_RENDER_MODELS },
  cloudflareAccountId: '',
  localBaseUrl: DEFAULT_LOCAL_RENDER_BASE_URL,
  apiKeys: {},
};

export const DEFAULT_SETTINGS: ExtensionSettings = {
  provider: 'gemini',
  models: { ...DEFAULT_MODELS },
  apiKeys: {},
  localBaseUrl: DEFAULT_LOCAL_BASE_URL,
  photorealRender: {
    ...DEFAULT_PHOTOREAL_RENDER_SETTINGS,
    models: { ...DEFAULT_RENDER_MODELS },
    apiKeys: {},
  },
  activeProfileId: 'profile-neutral',
  showFitHeatmap: false,
};

const SETTINGS_KEY = 'atelier_settings_v1';

function hasChromeLocalStorage(): boolean {
  return typeof chrome !== 'undefined' && Boolean(chrome.storage?.local);
}

function mergePhotorealSettings(
  base: PhotorealRenderSettings,
  patch?: Partial<PhotorealRenderSettings>,
): PhotorealRenderSettings {
  return {
    provider: patch?.provider ?? base.provider ?? DEFAULT_PHOTOREAL_RENDER_SETTINGS.provider,
    cloudflareAccountId: (patch?.cloudflareAccountId ?? base.cloudflareAccountId ?? '').trim(),
    localBaseUrl:
      (patch?.localBaseUrl ?? base.localBaseUrl ?? DEFAULT_LOCAL_RENDER_BASE_URL).trim() ||
      DEFAULT_LOCAL_RENDER_BASE_URL,
    models: {
      ...DEFAULT_RENDER_MODELS,
      ...(base.models ?? {}),
      ...(patch?.models ?? {}),
    },
    apiKeys: {
      ...(base.apiKeys ?? {}),
      ...(patch?.apiKeys ?? {}),
    },
  };
}

export async function loadSettings(): Promise<ExtensionSettings> {
  let raw: Partial<ExtensionSettings> | undefined;
  if (hasChromeLocalStorage()) {
    const result = await chrome.storage.local.get(SETTINGS_KEY);
    raw = result[SETTINGS_KEY] as Partial<ExtensionSettings> | undefined;
  } else if (typeof localStorage !== 'undefined') {
    const serialized = localStorage.getItem(SETTINGS_KEY);
    if (serialized) {
      try {
        raw = JSON.parse(serialized) as Partial<ExtensionSettings>;
      } catch {
        raw = undefined;
      }
    }
  }

  return {
    ...DEFAULT_SETTINGS,
    ...raw,
    localBaseUrl: (raw?.localBaseUrl ?? DEFAULT_LOCAL_BASE_URL).trim() || DEFAULT_LOCAL_BASE_URL,
    models: {
      ...DEFAULT_MODELS,
      ...(raw?.models ?? {}),
    },
    apiKeys: {
      ...(raw?.apiKeys ?? {}),
    },
    photorealRender: mergePhotorealSettings(
      DEFAULT_PHOTOREAL_RENDER_SETTINGS,
      raw?.photorealRender,
    ),
  };
}

export async function saveSettings(patch: Partial<ExtensionSettings>): Promise<ExtensionSettings> {
  const current = await loadSettings();
  const merged: ExtensionSettings = {
    ...current,
    ...patch,
    localBaseUrl:
      (patch.localBaseUrl ?? current.localBaseUrl ?? DEFAULT_LOCAL_BASE_URL).trim() ||
      DEFAULT_LOCAL_BASE_URL,
    models: {
      ...current.models,
      ...(patch.models ?? {}),
    },
    apiKeys: {
      ...current.apiKeys,
      ...(patch.apiKeys ?? {}),
    },
    photorealRender: mergePhotorealSettings(current.photorealRender, patch.photorealRender),
  };

  if (hasChromeLocalStorage()) {
    await chrome.storage.local.set({ [SETTINGS_KEY]: merged });
  } else if (typeof localStorage !== 'undefined') {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(merged));
  }
  return merged;
}

export function requiresApiKey(provider: LlmProviderId): boolean {
  return provider !== 'local';
}

export function getActiveApiKey(settings: ExtensionSettings): string {
  return (settings.apiKeys[settings.provider] ?? '').trim();
}

export function getActiveModel(settings: ExtensionSettings): string {
  return (settings.models[settings.provider] ?? DEFAULT_MODELS[settings.provider]).trim();
}

export function getActiveRenderProvider(settings: ExtensionSettings): RenderProviderId {
  return settings.photorealRender?.provider ?? DEFAULT_PHOTOREAL_RENDER_SETTINGS.provider;
}

export function getActiveRenderModel(settings: ExtensionSettings): string {
  const provider = getActiveRenderProvider(settings);
  return (
    settings.photorealRender?.models?.[provider] ?? DEFAULT_RENDER_MODELS[provider]
  ).trim();
}

export function getActiveRenderApiKey(settings: ExtensionSettings): string {
  const provider = getActiveRenderProvider(settings);
  const dedicated = (settings.photorealRender?.apiKeys?.[provider] ?? '').trim();
  if (dedicated) return dedicated;
  // Auto-reuse existing BYOK Gemini/OpenAI key when no separate render key is configured
  if (provider === 'gemini' || provider === 'openai') {
    return (settings.apiKeys[provider] ?? '').trim();
  }
  return '';
}

export function requiresRenderApiKey(provider: RenderProviderId): boolean {
  return provider !== 'local';
}
