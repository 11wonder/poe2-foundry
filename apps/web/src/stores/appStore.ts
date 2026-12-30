import { create } from 'zustand';
import type {
  AtlasTabId,
  Lang,
  QuotaWarning,
  StorageQuotaBreakdown,
} from '@p2f/types';

export type MobilePane = 'rail' | 'chat' | 'atlas';

export type HoverEntityKind = 'unique' | 'skill' | 'keyword' | 'passive' | 'base' | 'custom';

export interface HoverEntityState {
  kind: HoverEntityKind;
  id: string;
  label?: string;
  payload?: Record<string, unknown>;
  anchorRect?: { top: number; left: number; width: number; height: number; right: number; bottom: number };
  pinned?: boolean;
}

export interface AppState {
  lang: Lang;
  activeTab: AtlasTabId;
  railOpen: boolean;
  atlasFullscreen: boolean;
  mobilePane: MobilePane;
  quotaBreakdown: StorageQuotaBreakdown | null;
  quotaWarning: QuotaWarning | null;
  quotaModalOpen: boolean;
  hoverEntity: HoverEntityState | null;
  setLang: (lang: Lang) => void;
  setActiveTab: (tab: AtlasTabId) => void;
  toggleRail: () => void;
  setRailOpen: (open: boolean) => void;
  toggleAtlasFullscreen: () => void;
  setAtlasFullscreen: (fullscreen: boolean) => void;
  setMobilePane: (pane: MobilePane) => void;
  setQuotaBreakdown: (breakdown: StorageQuotaBreakdown | null) => void;
  setQuotaWarning: (warning: QuotaWarning | null) => void;
  setQuotaModalOpen: (open: boolean) => void;
  openHover: (entity: HoverEntityState) => void;
  closeHover: () => void;
}

export const useAppStore = create<AppState>((set) => ({
  lang: 'zh',
  activeTab: 'uniques',
  railOpen: true,
  atlasFullscreen: false,
  mobilePane: 'chat',
  quotaBreakdown: null,
  quotaWarning: null,
  quotaModalOpen: false,
  hoverEntity: null,
  setLang: (lang) => set({ lang }),
  setActiveTab: (activeTab) => set({ activeTab }),
  toggleRail: () => set((s) => ({ railOpen: !s.railOpen })),
  setRailOpen: (railOpen) => set({ railOpen }),
  toggleAtlasFullscreen: () => set((s) => ({ atlasFullscreen: !s.atlasFullscreen })),
  setAtlasFullscreen: (atlasFullscreen) => set({ atlasFullscreen }),
  setMobilePane: (mobilePane) => set({ mobilePane }),
  setQuotaBreakdown: (quotaBreakdown) => set({ quotaBreakdown }),
  setQuotaWarning: (quotaWarning) => set({ quotaWarning }),
  setQuotaModalOpen: (quotaModalOpen) => set({ quotaModalOpen }),
  openHover: (hoverEntity) => set({ hoverEntity }),
  closeHover: () => set({ hoverEntity: null }),
}));
