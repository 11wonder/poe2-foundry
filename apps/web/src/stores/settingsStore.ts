import { create } from 'zustand';
import type { ProviderProfile, RuntimeSettings } from '@p2f/types';

export const DEFAULT_RUNTIME_SETTINGS: RuntimeSettings = {
  lang: 'zh',
  agent_mode: 'single',
  concise: false,
  provider_id: 'deepseek',
  model: 'deepseek-chat',
  fast_model: '',
  context_window: 128000,
  max_output_tokens: 0,
  request_timeout_sec: 120,
  temperature: 0,
  require_tool_first: true,
  single_max_steps: 10,
  expert_max_steps: 8,
  search_limits: {
    uniques: 20,
    mods: 30,
    bases: 20,
    skills: 20,
    rank_skills: 15,
    passives: 25,
    anoints: 20,
    keywords: 20,
    mechanism_uniques: 15,
    mechanism_mods: 20,
    mechanism_skills: 15,
  },
  vision: {
    model: '',
    base_url: '',
    protocol: '',
    review_before_send: true,
  },
  trade_server: 'cn',
  trade_league: '',
};

export interface SettingsState {
  modalOpen: boolean;
  activeSection: 'api' | 'limits' | 'stats';
  settings: RuntimeSettings;
  providers: ProviderProfile[];
  setModalOpen: (open: boolean) => void;
  setActiveSection: (section: 'api' | 'limits' | 'stats') => void;
  updateSettings: (patch: Partial<RuntimeSettings>) => void;
  setProviders: (providers: ProviderProfile[]) => void;
  resetDefaults: () => void;
}

export const useSettingsStore = create<SettingsState>((set) => ({
  modalOpen: false,
  activeSection: 'api',
  settings: DEFAULT_RUNTIME_SETTINGS,
  providers: [],
  setModalOpen: (modalOpen) => set({ modalOpen }),
  setActiveSection: (activeSection) => set({ activeSection }),
  updateSettings: (patch) =>
    set((s) => ({ settings: { ...s.settings, ...patch } })),
  setProviders: (providers) => set({ providers }),
  resetDefaults: () => set({ settings: DEFAULT_RUNTIME_SETTINGS }),
}));
