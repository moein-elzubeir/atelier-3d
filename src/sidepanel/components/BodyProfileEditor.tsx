import { cmToIn, type BodyProfile } from '@/types/domain';
import { useStudioStore } from '../store/studioStore';

const SLIDERS: Array<{
  key: keyof Pick<
    BodyProfile,
    'heightCm' | 'shoulderWidthCm' | 'chestCm' | 'waistCm' | 'hipCm' | 'inseamCm' | 'armLengthCm'
  >;
  label: string;
  min: number;
  max: number;
}> = [
  { key: 'heightCm', label: 'Height', min: 145, max: 205 },
  { key: 'shoulderWidthCm', label: 'Shoulder Width', min: 34, max: 54 },
  { key: 'chestCm', label: 'Chest / Bust', min: 74, max: 138 },
  { key: 'waistCm', label: 'Natural Waist', min: 56, max: 138 },
  { key: 'hipCm', label: 'Fullest Hip', min: 78, max: 148 },
  { key: 'inseamCm', label: 'Inseam', min: 60, max: 102 },
  { key: 'armLengthCm', label: 'Arm Length', min: 48, max: 74 },
];

export function BodyProfileEditor() {
  const profiles = useStudioStore((s) => s.profiles);
  const activeProfile = useStudioStore((s) => s.activeProfile);
  const selectProfile = useStudioStore((s) => s.selectProfile);
  const updateActiveProfile = useStudioStore((s) => s.updateActiveProfile);

  const unit = activeProfile.unitPreference;
  const formatVal = (cm: number) =>
    unit === 'in' ? `${cmToIn(cm).toFixed(1)} in` : `${cm.toFixed(1)} cm`;

  return (
    <div className="space-y-3 p-3 text-xs">
      <div className="flex items-center justify-between gap-2">
        <div className="flex gap-1">
          {profiles.map((p) => (
            <button
              key={p.id}
              type="button"
              onClick={() => selectProfile(p.id)}
              className={`rounded-md border px-2 py-1 text-[11px] capitalize ${
                p.id === activeProfile.id
                  ? 'border-zinc-100 bg-zinc-100 font-medium text-zinc-950'
                  : 'border-zinc-700 bg-zinc-900 text-zinc-300 hover:bg-zinc-800'
              }`}
            >
              {p.frame}
            </button>
          ))}
        </div>

        <button
          type="button"
          onClick={() =>
            updateActiveProfile({ unitPreference: unit === 'cm' ? 'in' : 'cm' })
          }
          className="rounded-md border border-zinc-700 bg-zinc-900 px-2 py-1 font-mono text-[11px] text-zinc-200 hover:bg-zinc-800"
        >
          {unit.toUpperCase()}
        </button>
      </div>

      <div className="space-y-2.5">
        {SLIDERS.map((s) => {
          const val = activeProfile[s.key];
          const maxVal =
            s.key === 'inseamCm'
              ? Math.min(s.max, Math.floor(activeProfile.heightCm * 0.54))
              : s.max;
          return (
            <label key={s.key} className="block">
              <div className="mb-0.5 flex justify-between text-[11px]">
                <span className="text-zinc-300">{s.label}</span>
                <span className="font-mono text-zinc-100">{formatVal(val)}</span>
              </div>
              <input
                type="range"
                data-testid={`body-slider-${s.key}`}
                min={s.min}
                max={maxVal}
                step={0.5}
                value={Math.min(val, maxVal)}
                onChange={(e) => updateActiveProfile({ [s.key]: Number(e.target.value) })}
                className="w-full accent-zinc-100"
              />
            </label>
          );
        })}
      </div>
    </div>
  );
}
