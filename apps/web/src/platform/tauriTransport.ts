import type {
  CatalogKind,
  CatalogStats,
  ChatRequestPayload,
  ChatStreamEvent,
  DesktopCapabilities,
  Lang,
  P2FTransport,
  ProviderProfile,
  SearchResult,
  ServerConfigResponse,
  SlugMap,
  StoredCard,
  TimelessInspectPayload,
  TimelessMeta,
  TimelessTradeUrlPayload,
  TreePlan,
  VisionAnalyzePayload,
  VisionAnalyzeResult,
} from '@p2f/types';

interface TauriInternals {
  invoke<T = unknown>(cmd: string, args?: Record<string, unknown>): Promise<T>;
  convertFileSrc?(filePath: string, protocol?: string): string;
}

declare global {
  interface Window {
    __TAURI_INTERNALS__?: TauriInternals;
  }
}

export function isTauriEnvironment(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.__TAURI_INTERNALS__?.invoke === 'function'
  );
}

function getInternals(): TauriInternals {
  const internals = typeof window !== 'undefined' ? window.__TAURI_INTERNALS__ : undefined;
  if (!internals || typeof internals.invoke !== 'function') {
    throw new Error('Tauri runtime internals are not available in this environment.');
  }
  return internals;
}

export function createTauriTransport(): P2FTransport {
  const invoke = <T>(cmd: string, args?: Record<string, unknown>) =>
    getInternals().invoke<T>(cmd, args);

  return {
    kind: 'tauri',

    assetUrl(assetKey: string): string {
      const clean = assetKey.replace(/^\/+/, '');
      const convert = window.__TAURI_INTERNALS__?.convertFileSrc;
      return convert ? convert(clean, 'p2f-pack') : `p2f-pack://localhost/${clean}`;
    },

    getConfig: (lang: Lang) =>
      invoke<ServerConfigResponse>('p2f_get_config', { lang }),
    getStats: (lang: Lang) => invoke<CatalogStats>('p2f_get_stats', { lang }),
    getSlugMap: () => invoke<SlugMap>('p2f_get_slug_map'),
    getHoverKeywords: (lang: Lang) =>
      invoke<Record<string, unknown>>('p2f_get_hover_keywords', { lang }),
    getCatalog: <T = Record<string, unknown>>(kind: CatalogKind, lang: Lang) =>
      invoke<T[]>('p2f_get_catalog', { kind, lang }),
    searchCatalog: <T = Record<string, unknown>>(
      kind: 'mods' | 'uniques' | 'skills' | 'bases' | 'vaal' | 'monster_mods',
      lang: Lang,
      query: Record<string, unknown>
    ) => invoke<SearchResult<T>>('p2f_search_catalog', { kind, lang, query }),
    getUniqueDetail: (slug: string, lang: Lang) =>
      invoke<Record<string, unknown>>('p2f_get_unique_detail', { slug, lang }),
    getSkillDetail: (slug: string, lang: Lang) =>
      invoke<Record<string, unknown>>('p2f_get_skill_detail', { slug, lang }),

    calcModProbability: (payload) =>
      invoke<Record<string, unknown>>('p2f_calc_mod_probability', { payload }),
    searchMechanism: (payload) =>
      invoke<Record<string, unknown>>('p2f_search_mechanism', { payload }),
    rankSkills: (payload) => invoke<SearchResult>('p2f_rank_skills', { payload }),
    shortestPassivePath: (payload) =>
      invoke<Record<string, unknown>>('p2f_shortest_passive_path', { payload }),

    getPassiveGraph: (lang: Lang) =>
      invoke<Record<string, unknown>>('p2f_get_passive_graph', { lang }),
    getPassiveAtlas: () => invoke<Record<string, unknown>>('p2f_get_passive_atlas'),
    previewPlannerEdit: (payload: {
      lang: Lang;
      currentTree: TreePlan;
      ops: Array<Record<string, unknown>>;
    }) =>
      invoke<{ updatedTree: TreePlan; diff: Record<string, unknown> }>(
        'p2f_preview_planner_edit',
        { payload }
      ),

    getTimelessMeta: (lang: Lang) =>
      invoke<TimelessMeta>('p2f_get_timeless_meta', { lang }),
    inspectTimeless: (payload: TimelessInspectPayload) =>
      invoke<Record<string, unknown>>('p2f_inspect_timeless', { payload }),
    sweepTimeless: (payload: Record<string, unknown>) =>
      invoke<Record<string, unknown>>('p2f_sweep_timeless', { payload }),
    buildTimelessTradeUrl: (payload: TimelessTradeUrlPayload) =>
      invoke<{ url: string; urls?: string[]; batches?: Array<Record<string, unknown>> }>(
        'p2f_build_timeless_trade_url',
        { payload }
      ),

    importBuild: (payload) =>
      invoke<{ card: StoredCard; warnings: string[] }>('p2f_import_build', {
        payload,
      }),
    parseDecorateBuild: (payload) =>
      invoke<Record<string, unknown>>('p2f_parse_decorate_build', { payload }),
    diagnoseBuild: (payload) =>
      invoke<Record<string, unknown>>('p2f_diagnose_build', { payload }),
    pobEditorAction: (action, payload) =>
      invoke<Record<string, unknown>>('p2f_pob_editor_action', { action, payload }),

    async streamChat(
      payload: ChatRequestPayload,
      onEvent: (event: ChatStreamEvent) => void,
      signal?: AbortSignal
    ): Promise<void> {
      const events = await invoke<ChatStreamEvent[]>('p2f_chat_stream_invoke', {
        payload,
      });
      for (const evt of events) {
        if (signal?.aborted) break;
        onEvent(evt);
      }
    },

    cancelChat: (requestId: string) =>
      invoke<void>('p2f_cancel_chat', { requestId }),
    analyzeVision: (payload: VisionAnalyzePayload) =>
      invoke<VisionAnalyzeResult>('p2f_analyze_vision', { payload }),
    fetchModels: (payload: {
      baseUrl: string;
      protocol: ProviderProfile['protocol'];
      apiKey?: string;
    }) => invoke<string[]>('p2f_fetch_models', { payload }),
  };
}

export function createDesktopCapabilities(): DesktopCapabilities {
  if (!isTauriEnvironment()) {
    return { isDesktop: false };
  }
  const invoke = <T>(cmd: string, args?: Record<string, unknown>) =>
    getInternals().invoke<T>(cmd, args);

  return {
    isDesktop: true,
    getDataDir: () => invoke<string>('p2f_get_data_dir'),
    packs: {
      getActiveVersion: () => invoke<string | null>('p2f_packs_active_version'),
      checkUpdate: () => invoke('p2f_packs_check_update'),
      installUpdate: (version: string) =>
        invoke<void>('p2f_packs_install_update', { version }),
    },
    updater: {
      checkUpdate: () => invoke('p2f_updater_check'),
      installAndRestart: () => invoke<void>('p2f_updater_install_and_restart'),
    },
    native: {
      openSaveDialog: (opts) => invoke<string | null>('p2f_dialog_save', { opts }),
      openFileDialog: (opts) => invoke<string[]>('p2f_dialog_open', { opts }),
      readClipboardText: () => invoke<string>('p2f_clipboard_read_text'),
      toggleTrayVisibility: () => invoke<void>('p2f_tray_toggle'),
      setGlobalHotkey: (accelerator: string) =>
        invoke<void>('p2f_hotkey_set', { accelerator }),
    },
  };
}
