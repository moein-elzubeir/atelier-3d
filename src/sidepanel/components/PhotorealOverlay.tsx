import { Download, Eye, EyeOff, RefreshCw, Sparkles, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { PhotorealRenderResult } from '@/render/photorealClient';

interface PhotorealOverlayProps {
  result: PhotorealRenderResult;
  rendering: boolean;
  onClose: () => void;
  onRerender: () => void;
}

export function PhotorealOverlay({
  result,
  rendering,
  onClose,
  onRerender,
}: PhotorealOverlayProps) {
  const [renderUrl, setRenderUrl] = useState<string>('');
  const [blueprintUrl, setBlueprintUrl] = useState<string>('');
  const [wipePct, setWipePct] = useState<number>(100);
  const [showFitContour, setShowFitContour] = useState<boolean>(false);

  useEffect(() => {
    const rUrl = URL.createObjectURL(result.renderBlob);
    const bUrl = URL.createObjectURL(result.blueprintBlob);
    setRenderUrl(rUrl);
    setBlueprintUrl(bUrl);
    return () => {
      URL.revokeObjectURL(rUrl);
      URL.revokeObjectURL(bUrl);
    };
  }, [result.renderBlob, result.blueprintBlob]);

  const handleDownload = () => {
    if (!renderUrl) return;
    const a = document.createElement('a');
    a.href = renderUrl;
    a.download = `atelier-3d-look-${result.viewAngle}-${result.hash.slice(0, 8)}.png`;
    a.click();
  };

  return (
    <div
      data-testid="photoreal-overlay"
      className="absolute inset-0 z-20 flex flex-col bg-[#dcdee2] select-none"
    >
      {/* Layered image comparison stage: 3D Fit Blueprint underneath, Photoreal Render clipped by wipePct */}
      <div className="relative flex-1 overflow-hidden">
        {blueprintUrl && (
          <img
            src={blueprintUrl}
            alt="3D Fit Blueprint"
            className="absolute inset-0 h-full w-full object-contain"
            draggable={false}
          />
        )}

        {renderUrl && (
          <div
            className="absolute inset-0 overflow-hidden"
            style={{ clipPath: `inset(0 ${100 - wipePct}% 0 0)` }}
          >
            <img
              data-testid="photoreal-render-image"
              src={renderUrl}
              alt="Photoreal Render"
              className="h-full w-full object-contain"
              draggable={false}
            />
          </div>
        )}

        {/* Optional 3D Fit Contour ghost overlay to verify zero silhouette/hem cheating */}
        {showFitContour && blueprintUrl && (
          <img
            data-testid="fit-contour-ghost"
            src={blueprintUrl}
            alt="3D Fit Verification Ghost"
            className="pointer-events-none absolute inset-0 h-full w-full object-contain opacity-25 mix-blend-multiply"
            draggable={false}
          />
        )}

        {/* Split-wipe divider line when comparing */}
        {wipePct > 2 && wipePct < 98 && (
          <div
            className="pointer-events-none absolute top-0 bottom-0 w-0.5 bg-white/90 shadow-[0_0_8px_rgba(0,0,0,0.45)]"
            style={{ left: `${wipePct}%` }}
          >
            <div className="absolute top-1/2 -left-2.5 flex h-5 w-5 -translate-y-1/2 items-center justify-center rounded-full border border-zinc-300 bg-zinc-900/90 text-[9px] font-bold text-white shadow">
              ↔
            </div>
          </div>
        )}

        {/* Top HUD bar */}
        <div className="absolute top-2.5 right-2.5 left-2.5 flex items-center justify-between gap-2">
          <div className="inline-flex items-center gap-1.5 rounded-md border border-zinc-700/80 bg-zinc-900/85 px-2 py-1 text-[11px] font-medium text-zinc-100 backdrop-blur">
            <Sparkles className="h-3 w-3 text-sky-400" />
            <span>Photoreal</span>
            <span className="text-zinc-400">·</span>
            <span className="capitalize text-zinc-300">{result.provider}</span>
            {result.fromCache && (
              <span
                data-testid="photoreal-cache-badge"
                className="rounded bg-emerald-500/20 px-1 py-0.2 text-[10px] text-emerald-300"
              >
                Cached
              </span>
            )}
          </div>

          <div className="flex items-center gap-1">
            <button
              type="button"
              data-testid="photoreal-rerender-btn"
              disabled={rendering}
              onClick={onRerender}
              title="Re-render fresh image (bypass cache)"
              className="inline-flex items-center gap-1 rounded-md border border-zinc-700/80 bg-zinc-900/85 px-2 py-1 text-[11px] text-zinc-200 backdrop-blur hover:bg-zinc-800 disabled:opacity-50"
            >
              <RefreshCw className={`h-3 w-3 ${rendering ? 'animate-spin' : ''}`} />
              Redo
            </button>
            <button
              type="button"
              data-testid="photoreal-download-btn"
              onClick={handleDownload}
              title="Download PNG"
              className="inline-flex items-center rounded-md border border-zinc-700/80 bg-zinc-900/85 p-1.5 text-zinc-200 backdrop-blur hover:bg-zinc-800"
            >
              <Download className="h-3 w-3" />
            </button>
            <button
              type="button"
              data-testid="photoreal-close-btn"
              onClick={onClose}
              title="Return to live 3D viewport"
              className="inline-flex items-center gap-1 rounded-md border border-zinc-700/80 bg-zinc-900/85 px-2 py-1 text-[11px] font-medium text-zinc-100 backdrop-blur hover:bg-zinc-800"
            >
              <X className="h-3 w-3" />
              3D
            </button>
          </div>
        </div>

        {/* Bottom verification bar: Before/After wipe slider + Fit Contour ghost toggle */}
        <div className="absolute right-2.5 bottom-2.5 left-2.5 flex items-center gap-2 rounded-lg border border-zinc-700/80 bg-zinc-950/85 px-2.5 py-1.5 text-[11px] text-zinc-200 backdrop-blur">
          <span className="shrink-0 text-[10px] text-zinc-400">3D</span>
          <input
            type="range"
            data-testid="photoreal-wipe-slider"
            min={0}
            max={100}
            value={wipePct}
            onChange={(e) => setWipePct(Number(e.target.value))}
            aria-label="Compare 3D blueprint and photoreal render"
            className="h-1 flex-1 accent-sky-400"
          />
          <span className="shrink-0 text-[10px] text-zinc-400">AI</span>
          <div className="mx-1 h-3.5 w-px bg-zinc-700" />
          <button
            type="button"
            data-testid="photoreal-contour-btn"
            onClick={() => setShowFitContour((v) => !v)}
            className={`inline-flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-medium ${
              showFitContour
                ? 'bg-sky-500/25 text-sky-200 ring-1 ring-sky-400/50'
                : 'bg-zinc-800 text-zinc-300 hover:bg-zinc-700'
            }`}
          >
            {showFitContour ? <Eye className="h-3 w-3" /> : <EyeOff className="h-3 w-3" />}
            Fit Contour
          </button>
        </div>
      </div>
    </div>
  );
}
