import { Bookmark, Layers, Ruler, User } from 'lucide-react';
import { useEffect } from 'react';
import { BodyProfileEditor } from './components/BodyProfileEditor';
import { CaptureBar } from './components/CaptureBar';
import { FitInspector } from './components/FitInspector';
import { OutfitLookbook } from './components/OutfitLookbook';
import { SettingsModal } from './components/SettingsModal';
import { Viewport3D } from './components/Viewport3D';
import { WardrobeDrawer } from './components/WardrobeDrawer';
import { useStudioStore, type StudioTab } from './store/studioStore';

const TABS: Array<{ id: StudioTab; label: string; icon: typeof Layers }> = [
  { id: 'wardrobe', label: 'Wardrobe', icon: Layers },
  { id: 'fit', label: 'Fit', icon: Ruler },
  { id: 'body', label: 'Body', icon: User },
  { id: 'lookbook', label: 'Looks', icon: Bookmark },
];

export function App() {
  const init = useStudioStore((s) => s.init);
  const initialized = useStudioStore((s) => s.initialized);
  const activeTab = useStudioStore((s) => s.activeTab);
  const setActiveTab = useStudioStore((s) => s.setActiveTab);
  const toastMessage = useStudioStore((s) => s.toastMessage);
  const setToast = useStudioStore((s) => s.setToast);

  useEffect(() => {
    init().catch(() => {});
  }, [init]);

  useEffect(() => {
    if (!toastMessage) return;
    const t = setTimeout(() => setToast(null), 4500);
    return () => clearTimeout(t);
  }, [toastMessage, setToast]);

  return (
    <div className="flex h-full w-full flex-col bg-zinc-950 text-zinc-100">
      <CaptureBar />

      {/* Interactive 3D Studio Stage (upper 46%) */}
      <section className="h-[46%] min-h-[240px] w-full shrink-0 border-b border-zinc-800">
        {initialized ? (
          <Viewport3D />
        ) : (
          <div className="flex h-full items-center justify-center text-xs text-zinc-500">
            Loading 3D studio...
          </div>
        )}
      </section>

      {/* Toast notification banner */}
      {toastMessage && (
        <div
          data-testid="studio-toast"
          className="border-b border-sky-500/30 bg-sky-950/70 px-3 py-1.5 text-[11px] text-sky-200"
        >
          {toastMessage}
        </div>
      )}

      {/* Navigation Tabs */}
      <nav className="grid grid-cols-4 border-b border-zinc-800 bg-zinc-950">
        {TABS.map((tab) => {
          const Icon = tab.icon;
          const active = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              data-testid={`tab-${tab.id}`}
              onClick={() => setActiveTab(tab.id)}
              className={`flex items-center justify-center gap-1.5 border-b-2 py-2 text-xs font-medium transition ${
                active
                  ? 'border-zinc-100 text-zinc-100'
                  : 'border-transparent text-zinc-400 hover:text-zinc-200'
              }`}
            >
              <Icon className="h-3.5 w-3.5" />
              {tab.label}
            </button>
          );
        })}
      </nav>

      {/* Scrollable Inspector Panel */}
      <main className="min-h-0 flex-1 overflow-y-auto">
        {activeTab === 'wardrobe' && <WardrobeDrawer />}
        {activeTab === 'fit' && <FitInspector />}
        {activeTab === 'body' && <BodyProfileEditor />}
        {activeTab === 'lookbook' && <OutfitLookbook />}
      </main>

      <SettingsModal />
    </div>
  );
}
