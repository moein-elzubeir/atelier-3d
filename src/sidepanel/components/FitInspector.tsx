import { AlertTriangle, Crop, Flame, Info, RotateCcw, Sliders, X } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { resolveOutfitLayering } from '@/engine/layeringEngine';
import type { ZoneFitStatus } from '@/fit/fitEngine';
import { getBlob } from '@/storage/db';
import type {
  GarmentItem,
  NormalizedRect,
  NumericMeasurementKey,
  OutfitSlotName,
} from '@/types/domain';
import { useStudioStore } from '../store/studioStore';

const STATUS_BADGE: Record<ZoneFitStatus, string> = {
  too_tight: 'bg-red-500/20 text-red-300 border-red-500/40',
  snug: 'bg-amber-500/20 text-amber-300 border-amber-500/40',
  tailored: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40',
  relaxed: 'bg-sky-500/20 text-sky-300 border-sky-500/40',
  oversized: 'bg-indigo-500/20 text-indigo-300 border-indigo-500/40',
};

const CONFIDENCE_LABEL: Record<string, { text: string; cls: string }> = {
  exact_garment: { text: 'Exact Garment Spec', cls: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30' },
  body_chart_estimated: { text: 'Estimated from Body Chart', cls: 'bg-amber-500/15 text-amber-300 border-amber-500/30' },
  fit_intent_default: { text: 'Fit-Intent Default', cls: 'bg-zinc-700/40 text-zinc-300 border-zinc-600' },
  manual: { text: 'Manual Override', cls: 'bg-sky-500/15 text-sky-300 border-sky-500/30' },
};

const OVERRIDE_SLIDERS: Array<{ key: NumericMeasurementKey; label: string }> = [
  { key: 'chestGarmentCm', label: 'Chest' },
  { key: 'waistGarmentCm', label: 'Waist' },
  { key: 'hipGarmentCm', label: 'Hip' },
  { key: 'lengthCm', label: 'Length' },
  { key: 'inseamCm', label: 'Inseam' },
];

const DEFAULT_SWATCH_RECT: NormalizedRect = { x: 0.34, y: 0.34, w: 0.32, h: 0.32 };
const DEFAULT_DECAL_RECT: NormalizedRect = { x: 0.3, y: 0.22, w: 0.4, h: 0.3 };

function clampNormalizedRect(rect: NormalizedRect): NormalizedRect {
  const w = Math.min(1, Math.max(0.08, Math.round(rect.w * 100) / 100));
  const h = Math.min(1, Math.max(0.08, Math.round(rect.h * 100) / 100));
  const x = Math.min(1 - w, Math.max(0, Math.round(rect.x * 100) / 100));
  const y = Math.min(1 - h, Math.max(0, Math.round(rect.y * 100) / 100));
  return { x, y, w, h };
}

function SwatchCropEditor({
  item,
  onUpdateTexture,
}: {
  item: GarmentItem;
  onUpdateTexture: (garmentId: string, patch: Partial<GarmentItem['texture']>) => Promise<void>;
}) {
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [cropTarget, setCropTarget] = useState<'swatch' | 'decal'>('swatch');

  const sourceBlobKey =
    cropTarget === 'decal'
      ? (item.texture.decalBlobKey ?? item.texture.frontImageBlobKey ?? item.texture.swatchBlobKey ?? item.thumbnailBlobKey)
      : (item.texture.swatchBlobKey ?? item.texture.frontImageBlobKey ?? item.thumbnailBlobKey);

  useEffect(() => {
    if (!sourceBlobKey) {
      setPreviewUrl(null);
      return;
    }
    let cancelled = false;
    let createdUrl: string | null = null;
    getBlob(sourceBlobKey)
      .then((rec) => {
        if (cancelled || !rec) return;
        createdUrl = URL.createObjectURL(rec.blob);
        setPreviewUrl(createdUrl);
      })
      .catch(() => {});

    return () => {
      cancelled = true;
      if (createdUrl) {
        URL.revokeObjectURL(createdUrl);
      }
    };
  }, [sourceBlobKey]);

  useEffect(() => {
    if (item.texture.patternType !== 'graphic' && cropTarget === 'decal') {
      setCropTarget('swatch');
    }
  }, [item.texture.patternType, cropTarget]);

  if (!sourceBlobKey) return null;

  const activeRect =
    cropTarget === 'decal'
      ? (item.texture.decalCropRect ?? DEFAULT_DECAL_RECT)
      : (item.texture.cropRect ?? DEFAULT_SWATCH_RECT);

  const commitRect = (next: NormalizedRect) => {
    const clamped = clampNormalizedRect(next);
    if (cropTarget === 'decal') {
      void onUpdateTexture(item.id, {
        decalCropRect: clamped,
        decalBlobKey: sourceBlobKey,
      });
    } else {
      void onUpdateTexture(item.id, { cropRect: clamped });
    }
  };

  const resetRect = () => {
    if (cropTarget === 'decal') {
      void onUpdateTexture(item.id, { decalCropRect: undefined });
    } else {
      void onUpdateTexture(item.id, { cropRect: undefined });
    }
  };

  return (
    <div
      data-testid="manual-swatch-crop-editor"
      className="space-y-2 border-t border-zinc-800 pt-2.5"
    >
      <div className="flex items-center justify-between gap-2">
        <span className="inline-flex items-center gap-1 text-[11px] font-medium text-zinc-300">
          <Crop className="h-3 w-3 text-sky-400" />
          Manual {cropTarget === 'decal' ? 'Chest Decal' : 'Swatch'} Crop
        </span>
        <div className="flex items-center gap-1">
          {item.texture.patternType === 'graphic' && (
            <button
              type="button"
              onClick={() => setCropTarget((t) => (t === 'swatch' ? 'decal' : 'swatch'))}
              className="rounded border border-zinc-700 bg-zinc-950 px-1.5 py-0.5 text-[10px] text-zinc-300 hover:bg-zinc-800"
            >
              Edit {cropTarget === 'swatch' ? 'Decal' : 'Swatch'}
            </button>
          )}
          <button
            type="button"
            data-testid="reset-crop-btn"
            onClick={resetRect}
            className="rounded border border-zinc-700 bg-zinc-950 px-1.5 py-0.5 text-[10px] text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200"
          >
            Reset
          </button>
        </div>
      </div>

      {previewUrl && (
        <div className="relative mx-auto w-full max-w-[180px] overflow-hidden rounded-md border border-zinc-700 bg-zinc-950">
          <img
            src={previewUrl}
            alt="Source garment preview"
            className="block w-full select-none object-contain"
          />
          <div
            data-testid="crop-overlay-rect"
            className={`pointer-events-none absolute border-2 ${
              cropTarget === 'decal'
                ? 'border-amber-400 bg-amber-400/15'
                : 'border-sky-400 bg-sky-400/15'
            }`}
            style={{
              left: `${activeRect.x * 100}%`,
              top: `${activeRect.y * 100}%`,
              width: `${activeRect.w * 100}%`,
              height: `${activeRect.h * 100}%`,
            }}
          />
        </div>
      )}

      <div className="grid grid-cols-2 gap-2">
        {(
          [
            { field: 'x', label: 'X', max: Math.max(0, 1 - activeRect.w) },
            { field: 'y', label: 'Y', max: Math.max(0, 1 - activeRect.h) },
            { field: 'w', label: 'Width', max: 1 },
            { field: 'h', label: 'Height', max: 1 },
          ] as const
        ).map(({ field, label, max }) => (
          <label key={field} className="block">
            <div className="flex justify-between text-[10px] text-zinc-400">
              <span>{label}</span>
              <span className="font-mono text-zinc-300">{Math.round(activeRect[field] * 100)}%</span>
            </div>
            <input
              type="range"
              data-testid={`crop-slider-${field}`}
              min={field === 'w' || field === 'h' ? 0.08 : 0}
              max={max}
              step={0.02}
              value={activeRect[field]}
              onChange={(e) =>
                commitRect({
                  ...activeRect,
                  [field]: Number(e.target.value),
                })
              }
              className="w-full accent-sky-400"
            />
          </label>
        ))}
      </div>
    </div>
  );
}

export function FitInspector() {
  const activeProfile = useStudioStore((s) => s.activeProfile);
  const garments = useStudioStore((s) => s.garments);
  const equippedSlots = useStudioStore((s) => s.equippedSlots);
  const selectedSlot = useStudioStore((s) => s.selectedSlot);
  const showFitHeatmap = useStudioStore((s) => s.settings.showFitHeatmap);
  const setSelectedSlot = useStudioStore((s) => s.setSelectedSlot);
  const updateSlotState = useStudioStore((s) => s.updateSlotState);
  const unequipSlot = useStudioStore((s) => s.unequipSlot);
  const updateSettings = useStudioStore((s) => s.updateSettings);
  const updateGarmentOverride = useStudioStore((s) => s.updateGarmentOverride);
  const resetGarmentOverrides = useStudioStore((s) => s.resetGarmentOverrides);
  const updateGarmentTexture = useStudioStore((s) => s.updateGarmentTexture);

  const [showOverrides, setShowOverrides] = useState(false);

  const garmentsById = useMemo(
    () => new Map(garments.map((g) => [g.id, g])),
    [garments],
  );

  const scene = useMemo(
    () => resolveOutfitLayering(activeProfile, garmentsById, equippedSlots),
    [activeProfile, garmentsById, equippedSlots],
  );

  const activeResolved =
    scene.items.find((i) => i.slot === selectedSlot) ?? scene.items[0] ?? null;

  if (!activeResolved) {
    return (
      <div className="p-4 text-center text-xs text-zinc-400">
        Equip a garment from your Wardrobe or capture one from a store page to inspect sizing and fit.
      </div>
    );
  }

  const { item, slot, slotState, fit } = activeResolved;
  const conf = CONFIDENCE_LABEL[fit.confidence] ?? CONFIDENCE_LABEL.fit_intent_default!;
  const hasNonZeroOverride = Object.values(item.overrideDeltasCm ?? {}).some(
    (delta) => typeof delta === 'number' && Math.abs(delta) > 0,
  );

  return (
    <div className="space-y-3 p-3 text-xs">
      {/* Equipped slot selector */}
      <div className="flex flex-wrap items-center gap-1.5">
        {scene.items.map((entry) => {
          const isActive = entry.slot === slot;
          return (
            <button
              key={entry.slot}
              type="button"
              data-testid={`slot-pill-${entry.slot}`}
              onClick={() => setSelectedSlot(entry.slot as OutfitSlotName)}
              className={`rounded-full border px-2.5 py-0.5 text-[11px] capitalize transition ${
                isActive
                  ? 'border-zinc-100 bg-zinc-100 font-medium text-zinc-950'
                  : 'border-zinc-700 bg-zinc-900 text-zinc-300 hover:bg-zinc-800'
              }`}
            >
              {entry.slot}
            </button>
          );
        })}

        <button
          type="button"
          data-testid="toggle-heatmap-btn"
          onClick={() => updateSettings({ showFitHeatmap: !showFitHeatmap })}
          className={`ml-auto inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] ${
            showFitHeatmap
              ? 'border-amber-400 bg-amber-500/20 text-amber-200'
              : 'border-zinc-700 bg-zinc-900 text-zinc-300 hover:bg-zinc-800'
          }`}
        >
          <Flame className="h-3 w-3" />
          Fit Map
        </button>
      </div>

      {/* Item header */}
      <div className="flex items-start justify-between gap-2 rounded-lg border border-zinc-800 bg-zinc-900/70 p-2.5">
        <div className="min-w-0">
          <p className="truncate text-[11px] font-medium text-zinc-400">{item.brand}</p>
          <p className="truncate text-xs font-semibold text-zinc-100">{item.title}</p>
          <div className="mt-1 flex flex-wrap items-center gap-1.5">
            <span className={`rounded border px-1.5 py-0.5 text-[10px] ${conf.cls}`}>
              {conf.text}
            </span>
            <span className="text-[10px] text-zinc-400">{fit.hemLandmark}</span>
          </div>
        </div>
        <button
          type="button"
          onClick={() => unequipSlot(slot)}
          title="Unequip item"
          className="rounded p-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>

      {/* Layering conflict alerts */}
      {fit.layeringConflicts.length > 0 && (
        <div className="rounded-md border border-amber-500/40 bg-amber-950/50 p-2 text-[11px] text-amber-200">
          {fit.layeringConflicts.map((msg, i) => (
            <div key={i} className="flex items-start gap-1.5">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-400" />
              <span>{msg}</span>
            </div>
          ))}
        </div>
      )}

      {/* Extraction & normalization notes */}
      {item.notes && item.notes.length > 0 && (
        <div
          data-testid="garment-notes-list"
          className="space-y-1 rounded-md border border-zinc-800 bg-zinc-900/50 p-2 text-[11px] text-zinc-300"
        >
          {item.notes.map((note, idx) => (
            <div key={idx} className="flex items-start gap-1.5">
              <Info className="mt-0.5 h-3 w-3 shrink-0 text-sky-400" />
              <span>{note}</span>
            </div>
          ))}
        </div>
      )}

      {/* Live Size Switcher */}
      <div>
        <div className="mb-1 flex items-center justify-between text-[11px] text-zinc-400">
          <span>Size</span>
          <span className="capitalize">{item.fitIntent} · {item.texture.fabric.replace('_', ' ')}</span>
        </div>
        <div className="flex flex-wrap gap-1.5">
          {item.sizes.map((s) => {
            const selected = s.sizeLabel === slotState.sizeLabel;
            return (
              <button
                key={s.sizeLabel}
                type="button"
                data-testid={`size-pill-${s.sizeLabel}`}
                onClick={() => updateSlotState(slot, { sizeLabel: s.sizeLabel })}
                className={`min-w-[36px] rounded-md border px-2 py-1 text-xs font-medium transition ${
                  selected
                    ? 'border-sky-400 bg-sky-500/20 text-sky-200'
                    : 'border-zinc-700 bg-zinc-900 text-zinc-300 hover:bg-zinc-800'
                }`}
              >
                {s.sizeLabel}
              </button>
            );
          })}
        </div>
      </div>

      {/* Styling & Texture quick toggles (Tuck / Open Front / Solid vs Photo Swatch) */}
      <div className="flex flex-wrap gap-2">
        {slot === 'top' && (
          <button
            type="button"
            data-testid="toggle-tuck-btn"
            onClick={() => updateSlotState('top', { tucked: !slotState.tucked })}
            className={`flex-1 rounded-md border px-2.5 py-1.5 text-xs font-medium ${
              slotState.tucked
                ? 'border-emerald-500/60 bg-emerald-500/15 text-emerald-200'
                : 'border-zinc-700 bg-zinc-900 text-zinc-300 hover:bg-zinc-800'
            }`}
          >
            {slotState.tucked ? 'Tucked In' : 'Untucked'}
          </button>
        )}
        {slot === 'outerwear' && (
          <button
            type="button"
            data-testid="toggle-open-front-btn"
            onClick={() => updateSlotState('outerwear', { openFront: !slotState.openFront })}
            className={`flex-1 rounded-md border px-2.5 py-1.5 text-xs font-medium ${
              slotState.openFront
                ? 'border-sky-500/60 bg-sky-500/15 text-sky-200'
                : 'border-zinc-700 bg-zinc-900 text-zinc-300 hover:bg-zinc-800'
            }`}
          >
            {slotState.openFront ? 'Open Front (Lined)' : 'Closed Front'}
          </button>
        )}
        <button
          type="button"
          data-testid="toggle-solid-texture-btn"
          onClick={() =>
            updateGarmentTexture(item.id, {
              mode: item.texture.mode === 'solid_pbr' ? 'tiled_swatch' : 'solid_pbr',
            })
          }
          title="Switch between solid fabric color (cleanest 3D look) and captured photo swatch"
          className={`flex-1 rounded-md border px-2.5 py-1.5 text-xs font-medium ${
            item.texture.mode === 'solid_pbr'
              ? 'border-sky-500/60 bg-sky-500/15 text-sky-200'
              : 'border-zinc-700 bg-zinc-900 text-zinc-300 hover:bg-zinc-800'
          }`}
        >
          {item.texture.mode === 'solid_pbr' ? 'Texture: Solid PBR' : 'Texture: Photo Swatch'}
        </button>
      </div>

      {/* Zone-by-zone ease breakdown */}
      <div className="space-y-1.5">
        {fit.zones.map((z) => (
          <div
            key={z.zone}
            className="flex items-center justify-between rounded-md border border-zinc-800/90 bg-zinc-900/50 px-2.5 py-1.5"
          >
            <div>
              <span className="font-medium capitalize text-zinc-200">{z.zone}</span>
              {z.isImputed && (
                <span className="ml-1.5 text-[10px] text-zinc-500">(est.)</span>
              )}
              <p className="text-[11px] text-zinc-400">{z.summary}</p>
            </div>
            <span className={`rounded border px-1.5 py-0.5 text-[10px] capitalize ${STATUS_BADGE[z.status]}`}>
              {z.status.replace('_', ' ')}
            </span>
          </div>
        ))}
      </div>

      {/* Expandable manual cm overrides, texture mode switcher & manual swatch crop editor */}
      <div className="border-t border-zinc-800 pt-2">
        <div className="flex items-center justify-between gap-2">
          <button
            type="button"
            data-testid="toggle-overrides-btn"
            onClick={() => setShowOverrides((v) => !v)}
            className="inline-flex items-center gap-1.5 text-[11px] font-medium text-zinc-300 hover:text-zinc-100"
          >
            <Sliders className="h-3.5 w-3.5" />
            {showOverrides ? 'Hide' : 'Manual Fit & Texture Overrides'}
          </button>

          {hasNonZeroOverride && (
            <button
              type="button"
              data-testid="reset-overrides-btn"
              onClick={() => resetGarmentOverrides(item.id)}
              className="inline-flex items-center gap-1 rounded border border-zinc-700 bg-zinc-900 px-2 py-0.5 text-[10px] text-zinc-300 hover:bg-zinc-800 hover:text-zinc-100"
            >
              <RotateCcw className="h-2.5 w-2.5" />
              Reset overrides
            </button>
          )}
        </div>

        {showOverrides && (
          <div className="mt-2 space-y-2.5 rounded-md border border-zinc-800 bg-zinc-900/60 p-2.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] text-zinc-400">Texture Mode</span>
              <select
                value={item.texture.mode}
                onChange={(e) =>
                  updateGarmentTexture(item.id, {
                    mode: e.target.value as 'tiled_swatch' | 'flat_lay_projected' | 'solid_pbr',
                  })
                }
                className="rounded border border-zinc-700 bg-zinc-950 px-2 py-1 text-[11px] text-zinc-200"
              >
                <option value="tiled_swatch">Tiled Swatch + PBR</option>
                <option value="flat_lay_projected">Flat-Lay Torso Core</option>
                <option value="solid_pbr">Solid Color + PBR</option>
              </select>
            </div>

            {OVERRIDE_SLIDERS.map(({ key, label }) => {
              const delta = item.overrideDeltasCm?.[key] ?? 0;
              return (
                <label key={key} className="block">
                  <div className="flex justify-between text-[11px]">
                    <span className="text-zinc-400">{label} tweak</span>
                    <span className="font-mono text-zinc-200">
                      {delta >= 0 ? '+' : ''}{delta} cm
                    </span>
                  </div>
                  <input
                    type="range"
                    min={-12}
                    max={12}
                    step={1}
                    value={delta}
                    onChange={(e) => updateGarmentOverride(item.id, key, Number(e.target.value))}
                    className="w-full accent-sky-400"
                  />
                </label>
              );
            })}

            <SwatchCropEditor item={item} onUpdateTexture={updateGarmentTexture} />
          </div>
        )}
      </div>
    </div>
  );
}
