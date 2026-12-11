import { Box, CheckCircle2, Loader2, ShieldAlert, Sparkles, Trash2, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { TestLlmResponse } from '@/messaging/protocol';
import { getStorageUsage } from '@/storage/db';
import {
  DEFAULT_LOCAL_BASE_URL,
  DEFAULT_LOCAL_MESH3D_URL,
  DEFAULT_LOCAL_RENDER_BASE_URL,
  DEFAULT_MESH3D_MODELS,
  DEFAULT_MODELS,
  DEFAULT_RENDER_MODELS,
  requiresApiKey,
  type LlmProviderId,
  type Mesh3dProviderId,
  type RenderProviderId,
} from '@/storage/settings';
import { useStudioStore } from '../store/studioStore';

const LOCAL_SERVER_PRESETS = [
  { label: 'Ollama (:11434)', url: 'http://localhost:11434/v1' },
  { label: 'LM Studio (:1234)', url: 'http://localhost:1234/v1' },
] as const;

const LOCAL_VISION_MODELS = [
  'qwen2.5vl:7b',
  'qwen2.5vl:3b',
  'gemma3:4b',
  'llama3.2-vision',
] as const;

const RENDER_MODEL_PRESETS: Record<RenderProviderId, readonly string[]> = {
  cloudflare: [
    '@cf/black-forest-labs/flux-2-klein-9b',
    '@cf/black-forest-labs/flux-2-dev',
    '@cf/black-forest-labs/flux-2-klein-4b',
  ],
  gemini: ['gemini-2.5-flash-image', 'gemini-3-pro-image-preview'],
  openai: ['gpt-image-1'],
  local: ['flux-kontext', 'qwen-image-edit'],
};

const MESH3D_MODEL_PRESETS: Record<Mesh3dProviderId, readonly string[]> = {
  tripo: ['v3.1-20260211', 'v3.0-20250812', 'v2.5-20250123'],
  fal: ['fal-ai/trellis', 'fal-ai/hunyuan3d/v2'],
  local: ['hunyuan3d', 'trellis', 'triposr'],
};

export function SettingsModal() {
  const settingsOpen = useStudioStore((s) => s.settingsOpen);
  const setSettingsOpen = useStudioStore((s) => s.setSettingsOpen);
  const settings = useStudioStore((s) => s.settings);
  const updateSettings = useStudioStore((s) => s.updateSettings);
  const clearWardrobeData = useStudioStore((s) => s.clearWardrobeData);

  const [provider, setProvider] = useState<LlmProviderId>(settings.provider);
  const [model, setModel] = useState(settings.models[settings.provider]);
  const [apiKey, setApiKey] = useState(settings.apiKeys[settings.provider] ?? '');
  const [localBaseUrl, setLocalBaseUrl] = useState(
    settings.localBaseUrl || DEFAULT_LOCAL_BASE_URL,
  );

  // Decoupled Photoreal Render provider state
  const [renderProvider, setRenderProvider] = useState<RenderProviderId>(
    settings.photorealRender.provider,
  );
  const [renderModel, setRenderModel] = useState(
    settings.photorealRender.models[settings.photorealRender.provider] ??
      DEFAULT_RENDER_MODELS[settings.photorealRender.provider],
  );
  const [cfAccountId, setCfAccountId] = useState(
    settings.photorealRender.cloudflareAccountId ?? '',
  );
  const [renderLocalUrl, setRenderLocalUrl] = useState(
    settings.photorealRender.localBaseUrl || DEFAULT_LOCAL_RENDER_BASE_URL,
  );
  const [renderApiKey, setRenderApiKey] = useState(
    settings.photorealRender.apiKeys[settings.photorealRender.provider] ?? '',
  );

  // AI Image-to-3D Mesh (.glb) provider state
  const [mesh3dProvider, setMesh3dProvider] = useState<Mesh3dProviderId>(
    settings.mesh3d.provider,
  );
  const [mesh3dModel, setMesh3dModel] = useState(
    settings.mesh3d.models[settings.mesh3d.provider] ??
      DEFAULT_MESH3D_MODELS[settings.mesh3d.provider],
  );
  const [mesh3dLocalUrl, setMesh3dLocalUrl] = useState(
    settings.mesh3d.localUrl || DEFAULT_LOCAL_MESH3D_URL,
  );
  const [mesh3dApiKey, setMesh3dApiKey] = useState(
    settings.mesh3d.apiKeys[settings.mesh3d.provider] ?? '',
  );

  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<string | null>(null);
  const [usageText, setUsageText] = useState<string>('');

  useEffect(() => {
    if (!settingsOpen) return;
    setProvider(settings.provider);
    setModel(settings.models[settings.provider] ?? DEFAULT_MODELS[settings.provider]);
    setApiKey(settings.apiKeys[settings.provider] ?? '');
    setLocalBaseUrl(settings.localBaseUrl || DEFAULT_LOCAL_BASE_URL);

    const rp = settings.photorealRender.provider;
    setRenderProvider(rp);
    setRenderModel(settings.photorealRender.models[rp] ?? DEFAULT_RENDER_MODELS[rp]);
    setCfAccountId(settings.photorealRender.cloudflareAccountId ?? '');
    setRenderLocalUrl(settings.photorealRender.localBaseUrl || DEFAULT_LOCAL_RENDER_BASE_URL);
    setRenderApiKey(settings.photorealRender.apiKeys[rp] ?? '');

    const mp = settings.mesh3d.provider;
    setMesh3dProvider(mp);
    setMesh3dModel(settings.mesh3d.models[mp] ?? DEFAULT_MESH3D_MODELS[mp]);
    setMesh3dLocalUrl(settings.mesh3d.localUrl || DEFAULT_LOCAL_MESH3D_URL);
    setMesh3dApiKey(settings.mesh3d.apiKeys[mp] ?? '');

    setTestResult(null);
    getStorageUsage()
      .then((u) => {
        const mb = (u.blobBytes / (1024 * 1024)).toFixed(2);
        setUsageText(`${u.garmentCount} items · ${u.outfitCount} looks · ${mb} MB cached textures`);
      })
      .catch(() => {});
  }, [settingsOpen, settings]);

  if (!settingsOpen) return null;

  const isLocal = provider === 'local';
  const canTest = !testing && (!requiresApiKey(provider) || Boolean(apiKey.trim()));

  const switchProvider = (next: LlmProviderId) => {
    setProvider(next);
    setModel(settings.models[next] ?? DEFAULT_MODELS[next]);
    setApiKey(settings.apiKeys[next] ?? '');
    setTestResult(null);
  };

  const switchRenderProvider = (next: RenderProviderId) => {
    setRenderProvider(next);
    setRenderModel(settings.photorealRender.models[next] ?? DEFAULT_RENDER_MODELS[next]);
    setRenderApiKey(settings.photorealRender.apiKeys[next] ?? '');
  };

  const switchMesh3dProvider = (next: Mesh3dProviderId) => {
    setMesh3dProvider(next);
    setMesh3dModel(settings.mesh3d.models[next] ?? DEFAULT_MESH3D_MODELS[next]);
    setMesh3dApiKey(settings.mesh3d.apiKeys[next] ?? '');
  };

  const handleSave = async () => {
    await updateSettings({
      provider,
      localBaseUrl: localBaseUrl.trim() || DEFAULT_LOCAL_BASE_URL,
      models: { ...settings.models, [provider]: model.trim() || DEFAULT_MODELS[provider] },
      apiKeys: { ...settings.apiKeys, [provider]: apiKey.trim() },
      photorealRender: {
        provider: renderProvider,
        cloudflareAccountId: cfAccountId.trim(),
        localBaseUrl: renderLocalUrl.trim() || DEFAULT_LOCAL_RENDER_BASE_URL,
        models: {
          ...settings.photorealRender.models,
          [renderProvider]: renderModel.trim() || DEFAULT_RENDER_MODELS[renderProvider],
        },
        apiKeys: {
          ...settings.photorealRender.apiKeys,
          [renderProvider]: renderApiKey.trim(),
        },
      },
      mesh3d: {
        provider: mesh3dProvider,
        localUrl: mesh3dLocalUrl.trim() || DEFAULT_LOCAL_MESH3D_URL,
        models: {
          ...settings.mesh3d.models,
          [mesh3dProvider]: mesh3dModel.trim() || DEFAULT_MESH3D_MODELS[mesh3dProvider],
        },
        apiKeys: {
          ...settings.mesh3d.apiKeys,
          [mesh3dProvider]: mesh3dApiKey.trim(),
        },
      },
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
          {
            type: 'TEST_LLM_CONNECTION',
            provider,
            model: model.trim() || DEFAULT_MODELS[provider],
            apiKey,
            baseUrl: isLocal ? localBaseUrl.trim() || DEFAULT_LOCAL_BASE_URL : undefined,
          },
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
      <div className="max-h-[92vh] w-full max-w-sm overflow-y-auto rounded-xl border border-zinc-700 bg-zinc-950 p-4 text-xs shadow-2xl">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-semibold text-zinc-100">Vision LLM, Render & Storage</h2>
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
            <label className="mb-1 block text-[11px] font-medium text-zinc-300">
              1. Item Capture Vision LLM (BYOK or Local)
            </label>
            <div className="grid grid-cols-4 gap-1.5">
              {(['gemini', 'openai', 'anthropic', 'local'] as const).map((p) => (
                <button
                  key={p}
                  type="button"
                  data-testid={`settings-provider-${p}`}
                  onClick={() => switchProvider(p)}
                  className={`rounded-md border py-1.5 text-[11px] font-medium capitalize ${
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

          {isLocal && (
            <div>
              <div className="mb-1 flex items-center justify-between">
                <label className="text-[11px] text-zinc-400">Local Server URL</label>
                <div className="flex gap-1">
                  {LOCAL_SERVER_PRESETS.map((preset) => (
                    <button
                      key={preset.url}
                      type="button"
                      onClick={() => setLocalBaseUrl(preset.url)}
                      className={`rounded px-1.5 py-0.5 text-[10px] ${
                        localBaseUrl.trim() === preset.url
                          ? 'bg-sky-500/25 text-sky-200'
                          : 'bg-zinc-800 text-zinc-400 hover:text-zinc-200'
                      }`}
                    >
                      {preset.label}
                    </button>
                  ))}
                </div>
              </div>
              <input
                type="text"
                data-testid="settings-local-url-input"
                value={localBaseUrl}
                onChange={(e) => setLocalBaseUrl(e.target.value)}
                placeholder="http://localhost:11434/v1"
                className="w-full rounded-md border border-zinc-700 bg-zinc-900 px-2.5 py-1.5 font-mono text-xs text-zinc-100"
              />
            </div>
          )}

          <div>
            <label className="mb-1 block text-[11px] text-zinc-400">Model ID</label>
            <input
              type="text"
              value={model}
              onChange={(e) => setModel(e.target.value)}
              className="w-full rounded-md border border-zinc-700 bg-zinc-900 px-2.5 py-1.5 font-mono text-xs text-zinc-100"
            />
            {isLocal && (
              <div className="mt-1.5 flex flex-wrap gap-1">
                {LOCAL_VISION_MODELS.map((m) => (
                  <button
                    key={m}
                    type="button"
                    onClick={() => setModel(m)}
                    className={`rounded px-1.5 py-0.5 font-mono text-[10px] ${
                      model.trim() === m
                        ? 'bg-sky-500/25 text-sky-200'
                        : 'bg-zinc-900 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200'
                    }`}
                  >
                    {m}
                  </button>
                ))}
              </div>
            )}
          </div>

          <div>
            <label className="mb-1 block text-[11px] text-zinc-400">
              {isLocal ? 'API Key (Optional)' : 'API Key'}
            </label>
            <input
              type="password"
              data-testid="settings-api-key-input"
              value={apiKey}
              onChange={(e) => setApiKey(e.target.value)}
              placeholder={
                isLocal ? 'Not required for Ollama / LM Studio' : `Enter ${provider} API key`
              }
              className="w-full rounded-md border border-zinc-700 bg-zinc-900 px-2.5 py-1.5 font-mono text-xs text-zinc-100"
            />
            <p className="mt-1 flex items-start gap-1 text-[10px] text-zinc-500">
              <ShieldAlert className="mt-0.5 h-3 w-3 shrink-0" />
              {isLocal
                ? '100% local — sent only to your machine. For Ollama on macOS, allow Chrome extensions with: launchctl setenv OLLAMA_ORIGINS "*" and restart Ollama.'
                : `Stored locally in chrome.storage.local and sent only to ${provider} via headers.`}
            </p>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={!canTest}
              onClick={handleTest}
              className="inline-flex items-center gap-1 rounded-md border border-zinc-700 bg-zinc-900 px-2.5 py-1.5 text-xs text-zinc-200 hover:bg-zinc-800 disabled:opacity-50"
            >
              {testing ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" />}
              Test Capture LLM
            </button>
          </div>

          {testResult && (
            <p className="rounded bg-zinc-900 px-2.5 py-1.5 text-[11px] text-zinc-200">
              {testResult}
            </p>
          )}

          {/* Decoupled Photoreal Look Render Provider */}
          <div className="space-y-2.5 border-t border-zinc-800 pt-3">
            <div className="flex items-center gap-1.5">
              <Sparkles className="h-3.5 w-3.5 text-sky-400" />
              <span className="text-[11px] font-medium text-zinc-200">
                2. Photoreal &ldquo;Render Look&rdquo; Backend
              </span>
            </div>

            <div className="grid grid-cols-4 gap-1">
              {(['cloudflare', 'gemini', 'openai', 'local'] as const).map((rp) => (
                <button
                  key={rp}
                  type="button"
                  data-testid={`settings-render-provider-${rp}`}
                  onClick={() => switchRenderProvider(rp)}
                  className={`rounded-md border py-1.5 text-[10px] font-medium capitalize ${
                    renderProvider === rp
                      ? 'border-sky-400 bg-sky-500/20 text-sky-200'
                      : 'border-zinc-700 bg-zinc-900 text-zinc-300 hover:bg-zinc-800'
                  }`}
                >
                  {rp === 'local' ? 'Local' : rp === 'cloudflare' ? 'Cloudflare' : rp}
                </button>
              ))}
            </div>

            {renderProvider === 'cloudflare' && (
              <div>
                <label className="mb-1 block text-[11px] text-zinc-400">
                  Cloudflare Account ID
                </label>
                <input
                  type="text"
                  data-testid="settings-render-cf-account-input"
                  value={cfAccountId}
                  onChange={(e) => setCfAccountId(e.target.value)}
                  placeholder="32-char Account ID from dash.cloudflare.com"
                  className="w-full rounded-md border border-zinc-700 bg-zinc-900 px-2.5 py-1.5 font-mono text-xs text-zinc-100"
                />
              </div>
            )}

            {renderProvider === 'local' && (
              <div>
                <label className="mb-1 block text-[11px] text-zinc-400">
                  Local Image-Edit URL (OpenAI /v1/images/edits)
                </label>
                <input
                  type="text"
                  data-testid="settings-render-local-url-input"
                  value={renderLocalUrl}
                  onChange={(e) => setRenderLocalUrl(e.target.value)}
                  placeholder="http://localhost:8000/v1"
                  className="w-full rounded-md border border-zinc-700 bg-zinc-900 px-2.5 py-1.5 font-mono text-xs text-zinc-100"
                />
              </div>
            )}

            <div>
              <label className="mb-1 block text-[11px] text-zinc-400">Render Model</label>
              <input
                type="text"
                data-testid="settings-render-model-input"
                value={renderModel}
                onChange={(e) => setRenderModel(e.target.value)}
                className="w-full rounded-md border border-zinc-700 bg-zinc-900 px-2.5 py-1.5 font-mono text-xs text-zinc-100"
              />
              <div className="mt-1 flex flex-wrap gap-1">
                {RENDER_MODEL_PRESETS[renderProvider].map((m) => (
                  <button
                    key={m}
                    type="button"
                    onClick={() => setRenderModel(m)}
                    className={`rounded px-1.5 py-0.5 font-mono text-[10px] ${
                      renderModel.trim() === m
                        ? 'bg-sky-500/25 text-sky-200'
                        : 'bg-zinc-900 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200'
                    }`}
                  >
                    {m.replace('@cf/black-forest-labs/', '')}
                  </button>
                ))}
              </div>
            </div>

            <div>
              <label className="mb-1 block text-[11px] text-zinc-400">
                {renderProvider === 'cloudflare'
                  ? 'Workers AI API Token'
                  : 'Render API Key (Optional)'}
              </label>
              <input
                type="password"
                data-testid="settings-render-api-key-input"
                value={renderApiKey}
                onChange={(e) => setRenderApiKey(e.target.value)}
                placeholder={
                  renderProvider === 'cloudflare'
                    ? 'Create Workers AI token in Cloudflare Dashboard'
                    : renderProvider === 'local'
                      ? 'Not required for local GPU server'
                      : `Leave blank to reuse your ${renderProvider} key above`
                }
                className="w-full rounded-md border border-zinc-700 bg-zinc-900 px-2.5 py-1.5 font-mono text-xs text-zinc-100"
              />
              {renderProvider === 'cloudflare' && (
                <p className="mt-1 text-[10px] text-zinc-500">
                  Free tier: 10,000 Neurons/day (no credit card). In dash.cloudflare.com → Profile → API Tokens → Create Token → Workers AI Read.
                </p>
              )}
            </div>
          </div>

          {/* 3. AI Image-to-3D Mesh (.glb) Reconstruction Backend */}
          <div className="space-y-2.5 border-t border-zinc-800 pt-3">
            <div className="flex items-center gap-1.5">
              <Box className="h-3.5 w-3.5 text-indigo-400" />
              <span className="text-[11px] font-medium text-zinc-200">
                3. AI Image-to-3D Mesh (.glb) Backend
              </span>
            </div>

            <div className="grid grid-cols-3 gap-1">
              {(['tripo', 'fal', 'local'] as const).map((mp) => (
                <button
                  key={mp}
                  type="button"
                  data-testid={`settings-mesh3d-provider-${mp}`}
                  onClick={() => switchMesh3dProvider(mp)}
                  className={`rounded-md border py-1.5 text-[10px] font-medium ${
                    mesh3dProvider === mp
                      ? 'border-indigo-400 bg-indigo-500/20 text-indigo-200'
                      : 'border-zinc-700 bg-zinc-900 text-zinc-300 hover:bg-zinc-800'
                  }`}
                >
                  {mp === 'tripo' ? 'Tripo3D v3' : mp === 'fal' ? 'fal.ai' : 'Local 3D'}
                </button>
              ))}
            </div>

            {mesh3dProvider === 'local' && (
              <div>
                <label className="mb-1 block text-[11px] text-zinc-400">
                  Local 3D Server Endpoint (POST multipart &ldquo;image&rdquo;)
                </label>
                <input
                  type="text"
                  data-testid="settings-mesh3d-local-url-input"
                  value={mesh3dLocalUrl}
                  onChange={(e) => setMesh3dLocalUrl(e.target.value)}
                  placeholder="http://localhost:8080/generate"
                  className="w-full rounded-md border border-zinc-700 bg-zinc-900 px-2.5 py-1.5 font-mono text-xs text-zinc-100"
                />
              </div>
            )}

            <div>
              <label className="mb-1 block text-[11px] text-zinc-400">3D Mesh Model</label>
              <input
                type="text"
                data-testid="settings-mesh3d-model-input"
                value={mesh3dModel}
                onChange={(e) => setMesh3dModel(e.target.value)}
                className="w-full rounded-md border border-zinc-700 bg-zinc-900 px-2.5 py-1.5 font-mono text-xs text-zinc-100"
              />
              <div className="mt-1 flex flex-wrap gap-1">
                {MESH3D_MODEL_PRESETS[mesh3dProvider].map((m) => (
                  <button
                    key={m}
                    type="button"
                    onClick={() => setMesh3dModel(m)}
                    className={`rounded px-1.5 py-0.5 font-mono text-[10px] ${
                      mesh3dModel.trim() === m
                        ? 'bg-indigo-500/25 text-indigo-200'
                        : 'bg-zinc-900 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200'
                    }`}
                  >
                    {m}
                  </button>
                ))}
              </div>
            </div>

            <div>
              <label className="mb-1 block text-[11px] text-zinc-400">
                {mesh3dProvider === 'tripo'
                  ? 'Tripo3D v3 API Key'
                  : mesh3dProvider === 'fal'
                    ? 'fal.ai API Key'
                    : 'Local Server Token (Optional)'}
              </label>
              <input
                type="password"
                data-testid="settings-mesh3d-api-key-input"
                value={mesh3dApiKey}
                onChange={(e) => setMesh3dApiKey(e.target.value)}
                placeholder={
                  mesh3dProvider === 'tripo'
                    ? 'tsk_... from platform.tripo3d.ai'
                    : mesh3dProvider === 'fal'
                      ? 'fal.ai key (~$0.02/mesh with TRELLIS)'
                      : 'Optional Bearer token for local 3D bridge'
                }
                className="w-full rounded-md border border-zinc-700 bg-zinc-900 px-2.5 py-1.5 font-mono text-xs text-zinc-100"
              />
              <p className="mt-1 text-[10px] text-zinc-500">
                No API key? Download any Photoreal PNG, drop it into free trellis2.app or Hunyuan3D Space, and click &ldquo;Load .glb&rdquo; to orbit it here.
              </p>
            </div>
          </div>

          <div className="flex items-center justify-end pt-1">
            <button
              type="button"
              data-testid="settings-save-btn"
              onClick={handleSave}
              className="rounded-md bg-zinc-100 px-4 py-1.5 text-xs font-medium text-zinc-950 hover:bg-white"
            >
              Save Settings
            </button>
          </div>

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
