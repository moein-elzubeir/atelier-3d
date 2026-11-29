import { create } from 'zustand';
import { recommendSizeLabel } from '@/fit/fitEngine';
import type {
  CaptureTabResponse,
  ExtensionRequest,
  SnapSizeGuideResponse,
} from '@/messaging/protocol';
import {
  CUSTOM_MANNEQUIN_BLOB_KEY,
  parseGlbMannequinBuffer,
} from '@/engine/glbMannequin';
import {
  clearAllUserData,
  deleteGarmentTransactional,
  deleteOutfit,
  ensureSeeded,
  getGarment,
  listGarments,
  listOutfits,
  listProfiles,
  putBlob,
  saveGarment,
  saveOutfit,
  saveProfile,
  sweepOrphanBlobs,
} from '@/storage/db';
import {
  getCaptureJobState,
  INITIAL_CAPTURE_JOB,
  subscribeCaptureJobState,
  type CaptureJobState,
} from '@/storage/jobState';
import {
  DEFAULT_SETTINGS,
  loadSettings,
  saveSettings,
  type ExtensionSettings,
} from '@/storage/settings';
import { DEFAULT_BODY_PROFILES } from '@/types/defaults';
import {
  clampBodyProfile,
  isSafeHttpUrl,
  type BodyProfile,
  type GarmentItem,
  type NumericMeasurementKey,
  type OutfitLook,
  type OutfitSlotName,
  type OutfitSlotState,
} from '@/types/domain';

export type StudioTab = 'wardrobe' | 'fit' | 'body' | 'lookbook';

export interface UrlMismatchPrompt {
  garmentId: string;
  expectedUrl: string;
  actualUrl: string;
}

interface StudioState {
  initialized: boolean;
  activeTab: StudioTab;
  settingsOpen: boolean;
  settings: ExtensionSettings;
  profiles: BodyProfile[];
  activeProfile: BodyProfile;
  garments: GarmentItem[];
  outfits: OutfitLook[];
  equippedSlots: Partial<Record<OutfitSlotName, OutfitSlotState>>;
  selectedSlot: OutfitSlotName | null;
  captureJob: CaptureJobState;
  lastCapturedGarmentId: string | null;
  urlMismatchPrompt: UrlMismatchPrompt | null;
  toastMessage: string | null;

  init: () => Promise<void>;
  setActiveTab: (tab: StudioTab) => void;
  setSettingsOpen: (open: boolean) => void;
  updateSettings: (patch: Partial<ExtensionSettings>) => Promise<void>;
  selectProfile: (profileId: string) => Promise<void>;
  updateActiveProfile: (patch: Partial<BodyProfile>) => Promise<void>;
  uploadCustomMannequinGlb: (file: File) => Promise<void>;
  clearCustomMannequinGlb: () => Promise<void>;
  equipGarment: (itemId: string) => void;
  unequipSlot: (slot: OutfitSlotName) => void;
  setSelectedSlot: (slot: OutfitSlotName | null) => void;
  updateSlotState: (slot: OutfitSlotName, patch: Partial<OutfitSlotState>) => void;
  updateGarmentOverride: (garmentId: string, key: NumericMeasurementKey, deltaCm: number) => Promise<void>;
  resetGarmentOverrides: (garmentId: string) => Promise<void>;
  updateGarmentTexture: (garmentId: string, patch: Partial<GarmentItem['texture']>) => Promise<void>;
  removeGarment: (garmentId: string) => Promise<void>;
  saveCurrentLook: (name: string) => Promise<OutfitLook>;
  loadOutfitLook: (outfitId: string) => void;
  removeOutfitLook: (outfitId: string) => Promise<void>;
  captureActivePage: () => Promise<void>;
  snapSizeGuideForGarment: (garmentId: string, forceDifferentUrl?: boolean) => Promise<void>;
  dismissUrlMismatch: () => void;
  clearWardrobeData: () => Promise<void>;
  setToast: (msg: string | null) => void;
}

async function resolveActiveShoppingTab(): Promise<{ windowId: number; tabId: number } | null> {
  if (typeof chrome === 'undefined' || !chrome.tabs?.query) return null;
  const win = await chrome.windows.getCurrent();
  const windowId = win.id;
  if (windowId === undefined) return null;

  const activeTabs = await chrome.tabs.query({ active: true, windowId });
  const primary = activeTabs.find((t) => t.id !== undefined && t.url && isSafeHttpUrl(t.url));
  if (primary && primary.id !== undefined) {
    return { windowId, tabId: primary.id };
  }

  // Fallback when sidepanel is opened directly as a tab (e.g. Playwright E2E)
  const windowTabs = await chrome.tabs.query({ windowId });
  const httpTab = windowTabs.find((t) => t.id !== undefined && t.url && isSafeHttpUrl(t.url));
  if (httpTab && httpTab.id !== undefined) {
    return { windowId, tabId: httpTab.id };
  }
  return null;
}

async function sendSwMessage<T>(msg: ExtensionRequest): Promise<T> {
  if (typeof chrome === 'undefined' || !chrome.runtime?.sendMessage) {
    throw new Error('Chrome extension runtime is unavailable in this preview context.');
  }
  return new Promise<T>((resolve, reject) => {
    chrome.runtime.sendMessage(msg, (response) => {
      const err = chrome.runtime.lastError;
      if (err) {
        reject(new Error(err.message));
      } else if (!response) {
        reject(new Error('Extension service worker returned an empty response.'));
      } else {
        resolve(response as T);
      }
    });
  });
}

let sessionUnsub: (() => void) | null = null;
let lastHandledReadyJobId: string | null = null;

export const useStudioStore = create<StudioState>((set, get) => ({
  initialized: false,
  activeTab: 'wardrobe',
  settingsOpen: false,
  settings: DEFAULT_SETTINGS,
  profiles: DEFAULT_BODY_PROFILES,
  activeProfile: DEFAULT_BODY_PROFILES[0]!,
  garments: [],
  outfits: [],
  equippedSlots: {},
  selectedSlot: null,
  captureJob: INITIAL_CAPTURE_JOB,
  lastCapturedGarmentId: null,
  urlMismatchPrompt: null,
  toastMessage: null,

  init: async () => {
    await ensureSeeded(true);
    sweepOrphanBlobs(60_000).catch(() => {});

    const [settings, profiles, garments, outfits, job] = await Promise.all([
      loadSettings(),
      listProfiles(),
      listGarments(),
      listOutfits(),
      getCaptureJobState(),
    ]);

    const activeProfile =
      profiles.find((p) => p.id === settings.activeProfileId) ??
      profiles[0] ??
      DEFAULT_BODY_PROFILES[0]!;

    // Equip starter outfit if present on first open
    const equippedSlots: Partial<Record<OutfitSlotName, OutfitSlotState>> = {};
    const byCat = (cat: OutfitSlotName) => garments.find((g) => g.category === cat);
    const top = byCat('top');
    const bottom = byCat('bottom');
    const outerwear = byCat('outerwear');
    const footwear = byCat('footwear');
    if (top) {
      equippedSlots.top = {
        itemId: top.id,
        sizeLabel: recommendSizeLabel(activeProfile, top),
        tucked: top.defaultStylingOptions.tucked ?? false,
      };
    }
    if (bottom) {
      equippedSlots.bottom = {
        itemId: bottom.id,
        sizeLabel: recommendSizeLabel(activeProfile, bottom),
      };
    }
    if (outerwear) {
      equippedSlots.outerwear = {
        itemId: outerwear.id,
        sizeLabel: recommendSizeLabel(activeProfile, outerwear),
        openFront: outerwear.defaultStylingOptions.openFront ?? true,
      };
    }
    if (footwear) {
      equippedSlots.footwear = {
        itemId: footwear.id,
        sizeLabel: footwear.defaultSizeLabel,
      };
    }

    if (job.phase === 'ready' && job.jobId) {
      lastHandledReadyJobId = job.jobId;
    }

    if (!sessionUnsub) {
      sessionUnsub = subscribeCaptureJobState((nextJob) => {
        set({ captureJob: nextJob });
        if (
          nextJob.phase === 'ready' &&
          nextJob.garmentId &&
          nextJob.jobId &&
          nextJob.jobId !== lastHandledReadyJobId
        ) {
          lastHandledReadyJobId = nextJob.jobId;
          const readyGarmentId = nextJob.garmentId;
          listGarments()
            .then((fresh) => {
              set({ garments: fresh, lastCapturedGarmentId: readyGarmentId });
              get().equipGarment(readyGarmentId);
            })
            .catch(() => {});
        }
      });
    }

    set({
      initialized: true,
      settings,
      profiles,
      activeProfile,
      garments,
      outfits,
      equippedSlots,
      selectedSlot: equippedSlots.top ? 'top' : null,
      captureJob: job,
      lastCapturedGarmentId: job.garmentId,
    });
  },

  setActiveTab: (activeTab) => set({ activeTab }),
  setSettingsOpen: (settingsOpen) => set({ settingsOpen }),
  setToast: (toastMessage) => set({ toastMessage }),
  dismissUrlMismatch: () => set({ urlMismatchPrompt: null }),

  updateSettings: async (patch) => {
    const merged = await saveSettings(patch);
    set({ settings: merged });
  },

  selectProfile: async (profileId) => {
    const profile = get().profiles.find((p) => p.id === profileId);
    if (!profile) return;
    await get().updateSettings({ activeProfileId: profileId });
    set({ activeProfile: profile });
  },

  updateActiveProfile: async (patch) => {
    const next = clampBodyProfile({ ...get().activeProfile, ...patch });
    const saved = await saveProfile(next);
    const profiles = get().profiles.map((p) => (p.id === saved.id ? saved : p));
    set({ activeProfile: saved, profiles });
  },

  uploadCustomMannequinGlb: async (file) => {
    try {
      const buf = await file.arrayBuffer();
      const parsed = await parseGlbMannequinBuffer(buf);
      parsed.geometry.dispose();
      const key = `${CUSTOM_MANNEQUIN_BLOB_KEY}:${get().activeProfile.id}:${Date.now()}`;
      await putBlob(key, file, 'model/gltf-binary');
      await get().updateActiveProfile({ customMannequinBlobKey: key });
      set({ toastMessage: `Loaded custom 3D mannequin "${file.name}".` });
    } catch (err) {
      set({
        toastMessage: `Could not load GLB mannequin: ${err instanceof Error ? err.message : String(err)}`,
      });
    }
  },

  clearCustomMannequinGlb: async () => {
    await get().updateActiveProfile({ customMannequinBlobKey: undefined });
    set({ toastMessage: 'Restored bundled sculpted CC0 mannequin.' });
  },

  equipGarment: (itemId) => {
    const item = get().garments.find((g) => g.id === itemId);
    if (!item) return;
    const profile = get().activeProfile;
    const nextSlots = { ...get().equippedSlots };
    const slot = item.category;

    // Mutual exclusion between dress and top+bottom
    if (slot === 'dress') {
      delete nextSlots.top;
      delete nextSlots.bottom;
    } else if (slot === 'top' || slot === 'bottom') {
      delete nextSlots.dress;
    }

    const existingSlot = nextSlots[slot];
    const isSameItem = existingSlot?.itemId === item.id;
    const validExistingSize =
      isSameItem && existingSlot?.sizeLabel && item.sizes.some((s) => s.sizeLabel === existingSlot.sizeLabel)
        ? existingSlot.sizeLabel
        : undefined;

    nextSlots[slot] = {
      itemId: item.id,
      sizeLabel: validExistingSize ?? recommendSizeLabel(profile, item),
      tucked: isSameItem ? existingSlot.tucked : (item.defaultStylingOptions.tucked ?? false),
      openFront: isSameItem
        ? existingSlot.openFront
        : (item.defaultStylingOptions.openFront ?? slot === 'outerwear'),
    };

    set({ equippedSlots: nextSlots, selectedSlot: slot });
  },

  unequipSlot: (slot) => {
    const nextSlots = { ...get().equippedSlots };
    delete nextSlots[slot];
    set({
      equippedSlots: nextSlots,
      selectedSlot: get().selectedSlot === slot ? null : get().selectedSlot,
    });
  },

  setSelectedSlot: (selectedSlot) => set({ selectedSlot }),

  updateSlotState: (slot, patch) => {
    const current = get().equippedSlots[slot];
    if (!current) return;
    set({
      equippedSlots: {
        ...get().equippedSlots,
        [slot]: { ...current, ...patch },
      },
    });
  },

  updateGarmentOverride: async (garmentId, key, deltaCm) => {
    const item = get().garments.find((g) => g.id === garmentId);
    if (!item) return;
    const updated: GarmentItem = {
      ...item,
      overrideDeltasCm: {
        ...(item.overrideDeltasCm ?? {}),
        [key]: deltaCm,
      },
    };
    await saveGarment(updated);
    set({
      garments: get().garments.map((g) => (g.id === garmentId ? updated : g)),
    });
  },

  resetGarmentOverrides: async (garmentId) => {
    const item = get().garments.find((g) => g.id === garmentId);
    if (!item) return;
    const updated: GarmentItem = {
      ...item,
      overrideDeltasCm: undefined,
    };
    await saveGarment(updated);
    set({
      garments: get().garments.map((g) => (g.id === garmentId ? updated : g)),
      toastMessage: 'Reset manual fit overrides.',
    });
  },

  updateGarmentTexture: async (garmentId, patch) => {
    const item = get().garments.find((g) => g.id === garmentId);
    if (!item) return;
    const updated: GarmentItem = {
      ...item,
      texture: { ...item.texture, ...patch },
    };
    await saveGarment(updated);
    set({
      garments: get().garments.map((g) => (g.id === garmentId ? updated : g)),
    });
  },

  removeGarment: async (garmentId) => {
    await deleteGarmentTransactional(garmentId);
    const nextSlots = { ...get().equippedSlots };
    for (const key of Object.keys(nextSlots) as OutfitSlotName[]) {
      if (nextSlots[key]?.itemId === garmentId) delete nextSlots[key];
    }
    const [garments, outfits] = await Promise.all([listGarments(), listOutfits()]);
    set({
      garments,
      outfits,
      equippedSlots: nextSlots,
      toastMessage: 'Removed garment and cleaned lookbook references.',
    });
  },

  saveCurrentLook: async (name) => {
    const now = Date.now();
    const look: OutfitLook = {
      id: `look-${now}-${Math.random().toString(36).slice(2, 6)}`,
      name: name.trim() || `Look ${get().outfits.length + 1}`,
      createdAt: now,
      updatedAt: now,
      slots: { ...get().equippedSlots },
    };
    await saveOutfit(look);
    const outfits = await listOutfits();
    set({ outfits, toastMessage: `Saved "${look.name}" to Lookbook.` });
    return look;
  },

  loadOutfitLook: (outfitId) => {
    const look = get().outfits.find((o) => o.id === outfitId);
    if (!look) return;
    const garmentIds = new Set(get().garments.map((g) => g.id));
    const safeSlots: Partial<Record<OutfitSlotName, OutfitSlotState>> = {};
    for (const [slot, slotState] of Object.entries(look.slots) as Array<
      [OutfitSlotName, OutfitSlotState | undefined]
    >) {
      if (slotState && garmentIds.has(slotState.itemId)) {
        safeSlots[slot] = { ...slotState };
      }
    }
    set({
      equippedSlots: safeSlots,
      selectedSlot: safeSlots.top ? 'top' : safeSlots.dress ? 'dress' : null,
      toastMessage: `Loaded "${look.name}".`,
    });
  },

  removeOutfitLook: async (outfitId) => {
    await deleteOutfit(outfitId);
    const outfits = await listOutfits();
    set({ outfits });
  },

  captureActivePage: async () => {
    const target = await resolveActiveShoppingTab();
    if (!target) {
      set({ toastMessage: 'Navigate to an http:// or https:// store page first.' });
      return;
    }

    try {
      const res = await sendSwMessage<CaptureTabResponse>({
        type: 'CAPTURE_ACTIVE_TAB',
        windowId: target.windowId,
        tabId: target.tabId,
      });
      if (!res || !res.ok) {
        set({ toastMessage: res?.error ?? 'Capture failed without a response.' });
        return;
      }
      const currentJobId = get().captureJob.jobId;
      if (currentJobId) lastHandledReadyJobId = currentJobId;
      const garments = await listGarments();
      set({
        garments,
        lastCapturedGarmentId: res.garmentId,
        activeTab: 'fit',
        toastMessage: 'Captured garment! Switch sizes or snap a Size Guide modal to refine fit.',
      });
      get().equipGarment(res.garmentId);
    } catch (err) {
      set({ toastMessage: err instanceof Error ? err.message : String(err) });
    }
  },

  snapSizeGuideForGarment: async (garmentId, forceDifferentUrl = false) => {
    const target = await resolveActiveShoppingTab();
    if (!target) {
      set({ toastMessage: 'Open the store page with its Size Guide visible first.' });
      return;
    }

    try {
      const res = await sendSwMessage<SnapSizeGuideResponse>({
        type: 'SNAP_SIZE_GUIDE',
        windowId: target.windowId,
        tabId: target.tabId,
        garmentId,
        forceDifferentUrl,
      });

      if (!res || !res.ok) {
        if (res?.urlMismatch && res.expectedUrl && res.actualUrl) {
          set({
            urlMismatchPrompt: {
              garmentId,
              expectedUrl: res.expectedUrl,
              actualUrl: res.actualUrl,
            },
          });
        } else {
          set({ toastMessage: res?.error ?? 'Size guide snap failed without a response.' });
        }
        return;
      }

      const currentJobId = get().captureJob.jobId;
      if (currentJobId) lastHandledReadyJobId = currentJobId;
      const fresh = await getGarment(garmentId);
      const garments = await listGarments();
      set({
        garments,
        urlMismatchPrompt: null,
        toastMessage: `Merged ${res.updatedSizeCount} size rows${fresh ? ` for ${fresh.title}` : ''}!`,
      });
      get().equipGarment(garmentId);
    } catch (err) {
      set({ toastMessage: err instanceof Error ? err.message : String(err) });
    }
  },

  clearWardrobeData: async () => {
    await clearAllUserData();
    await ensureSeeded(false);
    set({
      garments: [],
      outfits: [],
      equippedSlots: {},
      selectedSlot: null,
      lastCapturedGarmentId: null,
      toastMessage: 'Cleared all saved wardrobe items and outfits.',
    });
  },
}));
