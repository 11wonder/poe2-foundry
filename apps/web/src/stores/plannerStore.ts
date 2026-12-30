import { create } from 'zustand';
import type { TreePlan } from '@p2f/types';

export interface PlannerState {
  plans: TreePlan[];
  activePlanId: string | null;
  allocatedIds: number[];
  weaponSet: 0 | 1 | 2 | 3;
  searchQuery: string;
  previewPathIds: number[];
  sidePanelOpen: boolean;
  setPlans: (plans: TreePlan[]) => void;
  setActivePlanId: (id: string | null) => void;
  setAllocatedIds: (ids: number[]) => void;
  setWeaponSet: (ws: 0 | 1 | 2 | 3) => void;
  setSearchQuery: (query: string) => void;
  setPreviewPathIds: (ids: number[]) => void;
  setSidePanelOpen: (open: boolean) => void;
}

export const usePlannerStore = create<PlannerState>((set) => ({
  plans: [],
  activePlanId: null,
  allocatedIds: [],
  weaponSet: 0,
  searchQuery: '',
  previewPathIds: [],
  sidePanelOpen: false,
  setPlans: (plans) => set({ plans }),
  setActivePlanId: (activePlanId) => set({ activePlanId }),
  setAllocatedIds: (allocatedIds) => set({ allocatedIds }),
  setWeaponSet: (weaponSet) => set({ weaponSet }),
  setSearchQuery: (searchQuery) => set({ searchQuery }),
  setPreviewPathIds: (previewPathIds) => set({ previewPathIds }),
  setSidePanelOpen: (sidePanelOpen) => set({ sidePanelOpen }),
}));
