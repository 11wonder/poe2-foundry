import { create } from 'zustand';
import type { CardSummary, StoredCard } from '@p2f/types';

export interface CardsState {
  cards: CardSummary[];
  selectedCardId: string | null;
  selectedCard: StoredCard | null;
  attachedBuildIds: string[];
  loading: boolean;
  setCards: (cards: CardSummary[]) => void;
  setSelectedCard: (card: StoredCard | null) => void;
  toggleAttachedBuild: (id: string) => void;
  setLoading: (loading: boolean) => void;
}

export const useCardsStore = create<CardsState>((set) => ({
  cards: [],
  selectedCardId: null,
  selectedCard: null,
  attachedBuildIds: [],
  loading: false,
  setCards: (cards) => set({ cards }),
  setSelectedCard: (selectedCard) =>
    set({ selectedCard, selectedCardId: selectedCard?.id ?? null }),
  toggleAttachedBuild: (id) =>
    set((s) => ({
      attachedBuildIds: s.attachedBuildIds.includes(id)
        ? s.attachedBuildIds.filter((item) => item !== id)
        : [...s.attachedBuildIds, id],
    })),
  setLoading: (loading) => set({ loading }),
}));
