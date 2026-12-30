import { create } from 'zustand';
import type {
  AtlasTabId,
  Lang,
  QuotaWarning,
  StorageQuotaBreakdown,
} from '@p2f/types';

export type MobilePane = 'rail' | 'chat' | 'atlas';

export interface AppState {
  lang: Lang;
  activeTab: AtlasTabId;
  railOpen: boolean;
  mobilePane: MobilePane;
  quotaBreakdown: StorageQuotaBreakdown | null;
  quotaWarning: QuotaWarning | null;
  setLang: (lang: Lang) => void;
  setActiveTab: (tab: AtlasTabId) => void;
  toggleRail: () => void;
  setRailOpen: (open: boolean) => void;
  setMobilePane: (pane: MobilePane) => void;
  setQuotaBreakdown: (breakdown: StorageQuotaBreakdown | null) => void;
  setQuotaWarning: (warning: QuotaWarning | null) => void;
}

export const useAppStore = create<AppState>((set) => ({
  lang: 'zh',
  activeTab: 'uniques',
  railOpen: true,
  mobilePane: 'chat',
  quotaBreakdown: null,
  quotaWarning: null,
  setLang: (lang) => set({ lang }),
  setActiveTab: (activeTab) => set({ activeTab }),
  toggleRail: () => set((s) => ({ railOpen: !s.railOpen })),
  setRailOpen: (railOpen) => set({ railOpen }),
  setMobilePane: (mobilePane) => set({ mobilePane }),
  setQuotaBreakdown: (quotaBreakdown) => set({ quotaBreakdown }),
  setQuotaWarning: (quotaWarning) => set({ quotaWarning }),
}));
