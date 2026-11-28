import { CheckCircle2, Loader2, ShieldAlert, Trash2, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { TestLlmResponse } from '@/messaging/protocol';
import { getStorageUsage } from '@/storage/db';
import { DEFAULT_MODELS, type LlmProviderId } from '@/storage/settings';
import { useStudioStore } from '../store/studioStore';

export function SettingsModal() {
  const settingsOpen = useStudioStore((s) => s.settingsOpen);
  const setSettingsOpen = useStudioStore((s) => s.setSettingsOpen);
  const settings = useStudioStore((s) => s.settings);
  const updateSettings = useStudioStore((s) => s.updateSettings);
  const clearWardrobeData = useStudioStore((s) => s.clearWardrobeData);

  const [provider, setProvider] = useState<LlmProviderId>(settings.provider);
  const [model, setModel] = useState(settings.models[settings.provider]);
  const [apiKey, setApiKey] = useState(settings.apiKeys[settings.provider] ?? '');
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<string | null>(null);
  const [usageText, setUsageText] = useState<string>('');

  useEffect(() => {
    if (!settingsOpen) return;
    setProvider(settings.provider);
    setModel(settings.models[settings.provider] ?? DEFAULT_MODELS[settings.provider]);
    setApiKey(settings.apiKeys[settings.provider] ?? '');
    setTestResult(null);
    getStorageUsage()
      .then((u) => {
        const mb = (u.blobBytes / (1024 * 1024)).toFixed(2);
        setUsageText(`${u.garmentCount} items · ${u.outfitCount} looks · ${mb} MB cached textures`);
      })
      .catch(() => {});
  }, [settingsOpen, settings]);

  if (!settingsOpen) return null;

  const switchProvider = (next: LlmProviderId) => {
    setProvider(next);
    setModel(settings.models[next] ?? DEFAULT_MODELS[next]);
    setApiKey(settings.apiKeys[next] ?? '');
    setTestResult(null);
  };

  const handleSave = async () => {
    await updateSettings({
      provider,
      models: { ...settings.models, [provider]: model.trim() || DEFAULT_MODELS[provider] },
      apiKeys: { ...settings.apiKeys, [provider]: apiKey.trim() },
    });
    setSettingsOpen(false);
  };

  const handleTest = async () => {
    setTesting(true);
    setTestResult(null);
    try {
      if (typeof chrome === 'undefined' || !chrome.runtime?.sendMessage) {
        setTestResult('Extension runtime unavailable in standalone preview.');
        return;
      }
      const res = await new Promise<TestLlmResponse>((resolve, reject) => {
        chrome.runtime.sendMessage(
          { type: 'TEST_LLM_CONNECTION', provider, model, apiKey },
          (r) => {
            if (chrome.runtime.lastError) reject(new Error(chrome.runtime.lastError.message));
            else if (!r) reject(new Error('Extension service worker returned an empty response.'));
            else resolve(r as TestLlmResponse);
          },
        );
      });
      if (!res) {
        setTestResult('Failed: Empty response from service worker.');
      } else {
        setTestResult(
          res.ok ? `Connected (${res.latencyMs} ms · ${res.model})` : `Failed: ${res.error}`,
        );
      }
    } catch (err) {
      setTestResult(`Error: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setTesting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-40 flex items-center justify-center bg-black/75 p-3 backdrop-blur-sm">
      <div className="w-full max-w-sm rounded-xl border border-zinc-700 bg-zinc-950 p-4 text-xs shadow-2xl">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-semibold text-zinc-100">Vision LLM & Local Storage</h2>
          <button
            type="button"
            onClick={() => setSettingsOpen(false)}
            className="rounded p-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="mt-3 space-y-3">
          <div>
            <label className="mb-1 block text-[11px] text-zinc-400">Provider (BYOK)</label>
            <div className="grid grid-cols-3 gap-1.5">
              {(['gemini', 'openai', 'anthropic'] as const).map((p) => (
                <button
                  key={p}
                  type="button"
                  onClick={() => switchProvider(p)}
                  className={`rounded-md border py-1.5 text-xs font-medium capitalize ${
                    provider === p
                      ? 'border-sky-400 bg-sky-500/20 text-sky-200'
                      : 'border-zinc-700 bg-zinc-900 text-zinc-300 hover:bg-zinc-800'
                  }`}
                >
                  {p}
                </button>
              ))}
            </div>
          </div>

          <div>
            <label className="mb-1 block text-[11px] text-zinc-400">Model ID</label>
            <input
              type="text"
              value={model}
              onChange={(e) => setModel(e.target.value)}
              className="w-full rounded-md border border-zinc-700 bg-zinc-900 px-2.5 py-1.5 font-mono text-xs text-zinc-100"
            />
          </div>

          <div>
            <label className="mb-1 block text-[11px] text-zinc-400">API Key</label>
            <input
              type="password"
              data-testid="settings-api-key-input"
              value={apiKey}
              onChange={(e) => setApiKey(e.target.value)}
              placeholder={`Enter ${provider} API key`}
              className="w-full rounded-md border border-zinc-700 bg-zinc-900 px-2.5 py-1.5 font-mono text-xs text-zinc-100"
            />
            <p className="mt-1 flex items-center gap-1 text-[10px] text-zinc-500">
              <ShieldAlert className="h-3 w-3 shrink-0" />
              Stored locally in chrome.storage.local and sent only to {provider} via headers.
            </p>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={testing || !apiKey.trim()}
              onClick={handleTest}
              className="inline-flex items-center gap-1 rounded-md border border-zinc-700 bg-zinc-900 px-2.5 py-1.5 text-xs text-zinc-200 hover:bg-zinc-800 disabled:opacity-50"
            >
              {testing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" />}
              Test Connection
            </button>
            <button
              type="button"
              data-testid="settings-save-btn"
              onClick={handleSave}
              className="ml-auto rounded-md bg-zinc-100 px-3 py-1.5 text-xs font-medium text-zinc-950 hover:bg-white"
            >
              Save
            </button>
          </div>

          {testResult && (
            <p className="rounded bg-zinc-900 px-2.5 py-1.5 text-[11px] text-zinc-200">
              {testResult}
            </p>
          )}

          <div className="border-t border-zinc-800 pt-2.5">
            <div className="flex items-center justify-between text-[11px] text-zinc-400">
              <span>{usageText || 'Local IndexedDB storage'}</span>
              <button
                type="button"
                onClick={() => clearWardrobeData()}
                className="inline-flex items-center gap-1 text-red-400 hover:text-red-300"
              >
                <Trash2 className="h-3 w-3" />
                Clear All
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
