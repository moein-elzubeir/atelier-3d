import { Camera, Loader2, Ruler, Settings, Sparkles } from 'lucide-react';
import { isCaptureInFlight } from '@/storage/jobState';
import { useStudioStore } from '../store/studioStore';

export function CaptureBar() {
  const captureJob = useStudioStore((s) => s.captureJob);
  const captureActivePage = useStudioStore((s) => s.captureActivePage);
  const snapSizeGuideForGarment = useStudioStore((s) => s.snapSizeGuideForGarment);
  const lastCapturedGarmentId = useStudioStore((s) => s.lastCapturedGarmentId);
  const selectedSlot = useStudioStore((s) => s.selectedSlot);
  const equippedSlots = useStudioStore((s) => s.equippedSlots);
  const setSettingsOpen = useStudioStore((s) => s.setSettingsOpen);
  const urlMismatchPrompt = useStudioStore((s) => s.urlMismatchPrompt);
  const dismissUrlMismatch = useStudioStore((s) => s.dismissUrlMismatch);

  const busy = isCaptureInFlight(captureJob);
  const snapTargetId =
    (selectedSlot ? equippedSlots[selectedSlot]?.itemId : undefined) ??
    lastCapturedGarmentId;

  return (
    <header className="border-b border-zinc-800 bg-zinc-950 px-3 py-2">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <Sparkles className="h-4 w-4 text-amber-400" />
          <span className="text-xs font-semibold tracking-wide text-zinc-100">
            ATELIER 3D
          </span>
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            data-testid="capture-item-btn"
            disabled={busy}
            onClick={() => captureActivePage()}
            className="inline-flex items-center gap-1.5 rounded-md bg-zinc-100 px-2.5 py-1 text-xs font-medium text-zinc-950 transition hover:bg-white disabled:opacity-50"
          >
            {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Camera className="h-3.5 w-3.5" />}
            Capture Item
          </button>

          {snapTargetId && (
            <button
              type="button"
              data-testid="snap-size-guide-btn"
              disabled={busy}
              onClick={() => snapSizeGuideForGarment(snapTargetId)}
              title="Open the store's Size Guide modal first, then click to snap & parse it"
              className="inline-flex items-center gap-1 rounded-md border border-zinc-700 bg-zinc-900 px-2 py-1 text-xs font-medium text-zinc-200 transition hover:bg-zinc-800 disabled:opacity-50"
            >
              <Ruler className="h-3.5 w-3.5 text-sky-400" />
              Snap Guide
            </button>
          )}

          <button
            type="button"
            data-testid="open-settings-btn"
            onClick={() => setSettingsOpen(true)}
            title="Vision LLM & Storage Settings"
            className="rounded-md border border-zinc-800 bg-zinc-900 p-1.5 text-zinc-300 hover:bg-zinc-800 hover:text-zinc-100"
          >
            <Settings className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {busy && captureJob.message && (
        <div className="mt-1.5 flex items-center gap-1.5 rounded bg-zinc-900 px-2 py-1 text-[11px] text-sky-300">
          <Loader2 className="h-3 w-3 animate-spin" />
          <span className="truncate">{captureJob.message}</span>
        </div>
      )}

      {urlMismatchPrompt && (
        <div className="mt-2 rounded-md border border-amber-500/40 bg-amber-950/60 p-2 text-[11px] text-amber-100">
          <p className="font-medium">Different store page detected</p>
          <p className="mt-0.5 text-amber-200/80">
            Active tab URL differs from this garment. Merge this size guide anyway?
          </p>
          <div className="mt-1.5 flex gap-1.5">
            <button
              type="button"
              onClick={() => snapSizeGuideForGarment(urlMismatchPrompt.garmentId, true)}
              className="rounded bg-amber-400 px-2 py-0.5 font-medium text-zinc-950 hover:bg-amber-300"
            >
              Merge Anyway
            </button>
            <button
              type="button"
              onClick={dismissUrlMismatch}
              className="rounded bg-zinc-800 px-2 py-0.5 text-zinc-200 hover:bg-zinc-700"
            >
              Cancel
            </button>
          </div>
        </div>
      )}
    </header>
  );
}
