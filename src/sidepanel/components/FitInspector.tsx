import { AlertTriangle, Flame, Sliders, X } from 'lucide-react';
import { useMemo, useState } from 'react';
import { resolveOutfitLayering } from '@/engine/layeringEngine';
import type { ZoneFitStatus } from '@/fit/fitEngine';
import type { NumericMeasurementKey, OutfitSlotName } from '@/types/domain';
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

      {/* Styling toggles (Tuck / Open Front) */}
      {(slot === 'top' || slot === 'outerwear') && (
        <div className="flex gap-2">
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
        </div>
      )}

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

      {/* Expandable manual cm overrides & texture mode switcher */}
      <div className="border-t border-zinc-800 pt-2">
        <button
          type="button"
          onClick={() => setShowOverrides((v) => !v)}
          className="inline-flex items-center gap-1.5 text-[11px] font-medium text-zinc-300 hover:text-zinc-100"
        >
          <Sliders className="h-3.5 w-3.5" />
          {showOverrides ? 'Hide' : 'Manual Fit & Texture Overrides'}
        </button>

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
          </div>
        )}
      </div>
    </div>
  );
}
