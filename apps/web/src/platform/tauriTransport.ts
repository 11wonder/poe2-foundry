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
import {
  isDirectAssetUrl,
  normalizeAssetKey,
  normalizeCatalogQuery,
  normalizeTimelessInspectPayload,
  normalizeTimelessSweepPayload,
  normalizeTimelessTradeUrlPayload,
} from './payloadNormalize.js';

interface TauriInternals {
  invoke<T = unknown>(cmd: string, args?: Record<string, unknown>): Promise<T>;
  convertFileSrc?(filePath: string, protocol?: string): string;
  transformCallback?<T = unknown>(
    callback: (response: T) => void,
    once?: boolean
  ): number;
  unregisterCallback?(id: number): void;
}

export interface ChatGptOAuthStatus {
  logged_in: boolean;
  account: { email?: string; name?: string; sub?: string } | null;
  client_id: string | null;
  expires_at: number | null;
}

export interface ExtendedDesktopCapabilities extends DesktopCapabilities {
  oauth?: {
    getChatGptStatus(): Promise<ChatGptOAuthStatus>;
    startChatGptLogin(): Promise<ChatGptOAuthStatus>;
    logoutChatGpt(): Promise<void>;
  };
  importLegacyDir?(opts: {
    sourceDir: string;
    browserExportJson?: string;
    outputZip?: string;
  }): Promise<Record<string, unknown>>;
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
      const normalized = normalizeAssetKey(assetKey);
      if (!normalized) return '';
      if (isDirectAssetUrl(normalized)) return normalized;
      const convert = window.__TAURI_INTERNALS__?.convertFileSrc;
      return convert ? convert(normalized, 'p2f-pack') : `p2f-pack://localhost/${normalized}`;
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
    ) =>
      invoke<SearchResult<T>>('p2f_search_catalog', {
        kind,
        lang,
        query: normalizeCatalogQuery(kind, query),
      }),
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
      invoke<Record<string, unknown>>('p2f_inspect_timeless', {
        payload: normalizeTimelessInspectPayload(payload),
      }),
    sweepTimeless: (payload: Record<string, unknown>) =>
      invoke<Record<string, unknown>>('p2f_sweep_timeless', {
        payload: normalizeTimelessSweepPayload(payload),
      }),
    buildTimelessTradeUrl: (payload: TimelessTradeUrlPayload) =>
      invoke<{ url: string; urls?: string[]; batches?: Array<Record<string, unknown>> }>(
        'p2f_build_timeless_trade_url',
        { payload: normalizeTimelessTradeUrlPayload(payload) }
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
      const internals = getInternals();
      const abortListener = () => {
        void invoke<void>('p2f_cancel_chat', {
          requestId: payload.requestId,
        }).catch(() => {});
      };
      signal?.addEventListener('abort', abortListener, { once: true });

      try {
        if (typeof internals.transformCallback === 'function') {
          const callbackId = internals.transformCallback<unknown>((raw) => {
            if (signal?.aborted || raw === null || raw === undefined) return;
            const candidate =
              typeof raw === 'object' && 'message' in raw && !('type' in raw)
                ? (raw as { message: unknown }).message
                : raw;
            if (
              candidate &&
              typeof candidate === 'object' &&
              'type' in candidate
            ) {
              onEvent(candidate as ChatStreamEvent);
            }
          }, false);

          const onEventChannel = {
            id: callbackId,
            toJSON() {
              return `__CHANNEL__:${callbackId}`;
            },
          };

          try {
            await invoke<void>('p2f_chat_stream', {
              payload,
              onEvent: onEventChannel,
            });
            return;
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            const isMissingCmd =
              /command .* not found/i.test(msg) || /unknown command/i.test(msg);
            if (!isMissingCmd) {
              throw err;
            }
          } finally {
            internals.unregisterCallback?.(callbackId);
          }
        }

        // Fallback to buffered invoke when Tauri 2 Channel API is unavailable.
        const events = await invoke<ChatStreamEvent[]>('p2f_chat_stream_invoke', {
          payload,
        });
        for (const evt of events) {
          if (signal?.aborted) break;
          onEvent(evt);
        }
      } finally {
        signal?.removeEventListener('abort', abortListener);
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

export function createDesktopCapabilities(): ExtendedDesktopCapabilities {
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
    oauth: {
      getChatGptStatus: () =>
        invoke<ChatGptOAuthStatus>('p2f_oauth_chatgpt_status'),
      startChatGptLogin: () =>
        invoke<ChatGptOAuthStatus>('p2f_oauth_chatgpt_start'),
      logoutChatGpt: () => invoke<void>('p2f_oauth_chatgpt_logout'),
    },
    importLegacyDir: (opts) =>
      invoke<Record<string, unknown>>('p2f_import_legacy_dir', {
        sourceDir: opts.sourceDir,
        browserExportJson: opts.browserExportJson,
        outputZip: opts.outputZip,
      }),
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
