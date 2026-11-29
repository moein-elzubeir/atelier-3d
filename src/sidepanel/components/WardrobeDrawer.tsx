import { Check, ExternalLink, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { isSafeHttpUrl, type GarmentCategory } from '@/types/domain';
import { useStudioStore } from '../store/studioStore';

const CATEGORIES: Array<{ id: 'all' | GarmentCategory; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'top', label: 'Tops' },
  { id: 'bottom', label: 'Bottoms' },
  { id: 'dress', label: 'Dresses' },
  { id: 'outerwear', label: 'Outerwear' },
  { id: 'footwear', label: 'Shoes' },
];

export function WardrobeDrawer() {
  const garments = useStudioStore((s) => s.garments);
  const equippedSlots = useStudioStore((s) => s.equippedSlots);
  const equipGarment = useStudioStore((s) => s.equipGarment);
  const unequipSlot = useStudioStore((s) => s.unequipSlot);
  const removeGarment = useStudioStore((s) => s.removeGarment);

  const [filter, setFilter] = useState<'all' | GarmentCategory>('all');

  const equippedIds = new Set(
    Object.values(equippedSlots)
      .map((s) => s?.itemId)
      .filter((id): id is string => Boolean(id)),
  );

  const filtered =
    filter === 'all' ? garments : garments.filter((g) => g.category === filter);

  return (
    <div className="space-y-2.5 p-3">
      <div className="flex flex-wrap gap-1">
        {CATEGORIES.map((cat) => (
          <button
            key={cat.id}
            type="button"
            onClick={() => setFilter(cat.id)}
            className={`rounded-full px-2.5 py-0.5 text-[11px] transition ${
              filter === cat.id
                ? 'bg-zinc-100 font-medium text-zinc-950'
                : 'bg-zinc-900 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-200'
            }`}
          >
            {cat.label}
          </button>
        ))}
      </div>

      {filtered.length === 0 ? (
        <p className="py-6 text-center text-xs text-zinc-500">
          No items in this category yet. Click <strong>Capture Item</strong> on any store page.
        </p>
      ) : (
        <div className="grid grid-cols-1 gap-2">
          {filtered.map((item) => {
            const isEquipped = equippedIds.has(item.id);
            return (
              <div
                key={item.id}
                data-testid={`wardrobe-item-${item.id}`}
                className={`flex items-center gap-2.5 rounded-lg border p-2 transition ${
                  isEquipped
                    ? 'border-sky-500/60 bg-sky-950/20'
                    : 'border-zinc-800 bg-zinc-900/60 hover:border-zinc-700'
                }`}
              >
                <div
                  className="h-10 w-10 shrink-0 rounded-md border border-zinc-700"
                  style={{ backgroundColor: item.texture.primaryHex }}
                />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-[10px] font-medium uppercase tracking-wider text-zinc-400">
                    {item.brand} · {item.subType.replace('_', ' ')}
                  </p>
                  <p className="truncate text-xs font-medium text-zinc-100">{item.title}</p>
                  <p className="text-[11px] text-zinc-400">
                    {item.priceAmount !== undefined
                      ? `${item.priceCurrency ?? 'USD'} ${item.priceAmount.toFixed(0)}`
                      : 'Price N/A'}{' '}
                    · {item.sizes.length} {item.sizes.length === 1 ? 'size' : 'sizes'}
                  </p>
                </div>

                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() =>
                      isEquipped ? unequipSlot(item.category) : equipGarment(item.id)
                    }
                    className={`inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium ${
                      isEquipped
                        ? 'bg-sky-500 text-zinc-950 hover:bg-sky-400'
                        : 'bg-zinc-800 text-zinc-100 hover:bg-zinc-700'
                    }`}
                  >
                    {isEquipped && <Check className="h-3 w-3" />}
                    {isEquipped ? 'On' : 'Wear'}
                  </button>

                  {isSafeHttpUrl(item.url) && (
                    <a
                      href={item.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      title="Open product page"
                      className="rounded p-1 text-zinc-400 hover:bg-zinc-800 hover:text-zinc-100"
                    >
                      <ExternalLink className="h-3.5 w-3.5" />
                    </a>
                  )}

                  <button
                    type="button"
                    onClick={() => removeGarment(item.id)}
                    title="Delete item"
                    className="rounded p-1 text-zinc-500 hover:bg-red-950/60 hover:text-red-300"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
