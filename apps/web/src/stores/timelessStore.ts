import { create } from 'zustand';

export interface TimelessState {
  jewelType: string;
  conqueror: string;
  socketId: number | null;
  seed: number;
  isSweeping: boolean;
  sweepProgress: number;
  matchCount: number;
  setJewelType: (jewelType: string) => void;
  setConqueror: (conqueror: string) => void;
  setSocketId: (socketId: number | null) => void;
  setSeed: (seed: number) => void;
  setSweepState: (isSweeping: boolean, sweepProgress?: number, matchCount?: number) => void;
}

export const useTimelessStore = create<TimelessState>((set) => ({
  jewelType: 'undying_hate',
  conqueror: '',
  socketId: null,
  seed: 1000,
  isSweeping: false,
  sweepProgress: 0,
  matchCount: 0,
  setJewelType: (jewelType) => set({ jewelType }),
  setConqueror: (conqueror) => set({ conqueror }),
  setSocketId: (socketId) => set({ socketId }),
  setSeed: (seed) => set({ seed }),
  setSweepState: (isSweeping, sweepProgress = 0, matchCount = 0) =>
    set({ isSweeping, sweepProgress, matchCount }),
}));
