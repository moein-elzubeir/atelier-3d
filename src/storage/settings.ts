export type LlmProviderId = 'gemini' | 'openai' | 'anthropic' | 'local';

export interface ExtensionSettings {
  provider: LlmProviderId;
  models: Record<LlmProviderId, string>;
  apiKeys: Partial<Record<LlmProviderId, string>>;
  /** Base URL for an OpenAI-compatible local Vision LLM (e.g. Ollama or LM Studio). */
  localBaseUrl: string;
  activeProfileId: string;
  showFitHeatmap: boolean;
}

export const DEFAULT_LOCAL_BASE_URL = 'http://localhost:11434/v1';

export const DEFAULT_MODELS: Record<LlmProviderId, string> = {
  gemini: 'gemini-2.5-flash',
  openai: 'gpt-4o-mini',
  anthropic: 'claude-sonnet-4-5-20250929',
  local: 'qwen2.5vl:7b',
};

export const DEFAULT_SETTINGS: ExtensionSettings = {
  provider: 'gemini',
  models: { ...DEFAULT_MODELS },
  apiKeys: {},
  localBaseUrl: DEFAULT_LOCAL_BASE_URL,
  activeProfileId: 'profile-neutral',
  showFitHeatmap: false,
};

const SETTINGS_KEY = 'atelier_settings_v1';

function hasChromeLocalStorage(): boolean {
  return typeof chrome !== 'undefined' && Boolean(chrome.storage?.local);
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
