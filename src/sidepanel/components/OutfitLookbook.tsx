import { BookmarkPlus, ExternalLink, Trash2 } from 'lucide-react';
import { useMemo, useState } from 'react';
import { isSafeHttpUrl, type GarmentItem, type OutfitLook } from '@/types/domain';
import { useStudioStore } from '../store/studioStore';

function summarizeLookTotals(
  look: OutfitLook,
  garmentsById: Map<string, GarmentItem>,
): { items: GarmentItem[]; totalSummary: string } {
  const items: GarmentItem[] = [];
  const totalsByCurrency = new Map<string, number>();

  for (const slotState of Object.values(look.slots)) {
    if (!slotState) continue;
    const item = garmentsById.get(slotState.itemId);
    if (!item) continue;
    items.push(item);
    if (item.priceAmount !== undefined) {
      const cur = item.priceCurrency ?? 'USD';
      totalsByCurrency.set(cur, (totalsByCurrency.get(cur) ?? 0) + item.priceAmount);
    }
  }

  const totalSummary =
    totalsByCurrency.size === 0
      ? 'Price N/A'
      : Array.from(totalsByCurrency.entries())
          .map(([cur, amt]) => `${cur} ${amt.toFixed(0)}`)
          .join(' + ');

  return { items, totalSummary };
}

export function OutfitLookbook() {
  const garments = useStudioStore((s) => s.garments);
  const outfits = useStudioStore((s) => s.outfits);
  const saveCurrentLook = useStudioStore((s) => s.saveCurrentLook);
  const loadOutfitLook = useStudioStore((s) => s.loadOutfitLook);
  const removeOutfitLook = useStudioStore((s) => s.removeOutfitLook);

  const [lookName, setLookName] = useState('');

  const garmentsById = useMemo(
    () => new Map(garments.map((g) => [g.id, g])),
    [garments],
  );

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    await saveCurrentLook(lookName);
    setLookName('');
  };

  return (
    <div className="space-y-3 p-3 text-xs">
      <form onSubmit={handleSave} className="flex gap-1.5">
        <input
          type="text"
          data-testid="lookbook-name-input"
          value={lookName}
          onChange={(e) => setLookName(e.target.value)}
          placeholder="Name current look (e.g. Autumn Tailoring)"
          className="flex-1 rounded-md border border-zinc-700 bg-zinc-900 px-2.5 py-1.5 text-xs text-zinc-100 placeholder:text-zinc-500 focus:border-sky-400 focus:outline-none"
        />
        <button
          type="submit"
          data-testid="save-look-btn"
          className="inline-flex items-center gap-1 rounded-md bg-zinc-100 px-2.5 py-1.5 text-xs font-medium text-zinc-950 hover:bg-white"
        >
          <BookmarkPlus className="h-3.5 w-3.5" />
          Save
        </button>
      </form>

      {outfits.length === 0 ? (
        <p className="py-6 text-center text-xs text-zinc-500">
          No saved outfits yet. Mix items across designers and save your look here to compare total cost and jump back to each store.
        </p>
      ) : (
        <div className="space-y-2">
          {outfits.map((look) => {
            const { items, totalSummary } = summarizeLookTotals(look, garmentsById);
            return (
              <div
                key={look.id}
                data-testid={`saved-look-${look.id}`}
                className="rounded-lg border border-zinc-800 bg-zinc-900/60 p-2.5"
              >
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <p className="font-semibold text-zinc-100">{look.name}</p>
                    <p className="text-[11px] text-emerald-300">
                      {items.length} pieces · Total: {totalSummary}
                    </p>
                  </div>
                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => loadOutfitLook(look.id)}
                      className="rounded bg-zinc-800 px-2 py-1 text-[11px] font-medium text-zinc-100 hover:bg-zinc-700"
                    >
                      Load
                    </button>
                    <button
                      type="button"
                      onClick={() => removeOutfitLook(look.id)}
                      className="rounded p-1 text-zinc-500 hover:bg-red-950/60 hover:text-red-300"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>

                {items.length > 0 && (
                  <ul className="mt-2 space-y-1 border-t border-zinc-800/80 pt-2">
                    {items.map((item) => (
                      <li
                        key={item.id}
                        className="flex items-center justify-between gap-2 text-[11px] text-zinc-300"
                      >
                        <span className="truncate">
                          <span className="text-zinc-500">{item.brand}</span> — {item.title}
                        </span>
                        {isSafeHttpUrl(item.url) && (
                          <a
                            href={item.url}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex shrink-0 items-center gap-0.5 text-sky-400 hover:text-sky-300"
                          >
                            Shop <ExternalLink className="h-3 w-3" />
                          </a>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
