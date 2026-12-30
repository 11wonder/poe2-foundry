import type {
  CatalogKind,
  CatalogStats,
  ChatRequestPayload,
  ChatStreamEvent,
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

export interface HttpTransportOptions {
  baseUrl?: string;
}

export function createHttpTransport(opts: HttpTransportOptions = {}): P2FTransport {
  const baseUrl = (opts.baseUrl ?? '').replace(/\/+$/, '');
  const api = (path: string) => `${baseUrl}/api/v1${path}`;

  async function requestJson<T>(
    path: string,
    init?: RequestInit
  ): Promise<T> {
    const res = await fetch(api(path), {
      ...init,
      headers: {
        'Content-Type': 'application/json',
        ...(init?.headers ?? {}),
      },
    });
    if (!res.ok) {
      const detail = await res.text().catch(() => res.statusText);
      throw new Error(`HTTP ${res.status} ${path}: ${detail}`);
    }
    return (await res.json()) as T;
  }

  return {
    kind: 'http',

    assetUrl(assetKey: string): string {
      const normalized = normalizeAssetKey(assetKey);
      if (!normalized) return '';
      if (isDirectAssetUrl(normalized)) return normalized;
      return `${baseUrl}/pack-assets/${normalized}`;
    },

    getConfig(lang: Lang): Promise<ServerConfigResponse> {
      return requestJson<ServerConfigResponse>(`/config?lang=${encodeURIComponent(lang)}`);
    },

    async getStats(lang: Lang): Promise<CatalogStats> {
      const cfg = await requestJson<ServerConfigResponse>(
        `/config?lang=${encodeURIComponent(lang)}`
      );
      const meta = (cfg.metadata ?? {}) as Record<string, unknown>;
      return {
        total_records: Number(meta.total_records ?? meta.total_mods ?? 0),
        category_count: Number(meta.category_count ?? 0),
        base_count: Number(meta.base_count ?? 0),
        base_categories: Array.isArray(meta.base_categories)
          ? (meta.base_categories as string[])
          : [],
        vaal_enchant_count: Number(meta.vaal_enchant_count ?? 0),
        crafting_count: Number(meta.crafting_count ?? 0),
        unique_count: Number(meta.unique_count ?? 0),
        skill_count: Number(meta.skill_count ?? 0),
        passive_count: Number(meta.passive_count ?? 0),
        data_version: cfg.data_version ?? (meta.data_version as string | undefined),
      };
    },

    getSlugMap(): Promise<SlugMap> {
      return requestJson<SlugMap>('/slug-map');
    },

    getHoverKeywords(lang: Lang): Promise<Record<string, unknown>> {
      return requestJson<Record<string, unknown>>(
        `/hover/keywords?lang=${encodeURIComponent(lang)}`
      );
    },

    async getCatalog<T = Record<string, unknown>>(
      kind: CatalogKind,
      lang: Lang
    ): Promise<T[]> {
      const data = await requestJson<T[] | { items?: T[] }>(
        `/catalog/${encodeURIComponent(kind)}?lang=${encodeURIComponent(lang)}`
      );
      if (Array.isArray(data)) return data;
      return Array.isArray(data?.items) ? data.items : [];
    },

    searchCatalog<T = Record<string, unknown>>(
      kind: 'mods' | 'uniques' | 'skills' | 'bases' | 'vaal' | 'monster_mods' | string,
      lang: Lang,
      query: Record<string, unknown>,
      signal?: AbortSignal
    ): Promise<SearchResult<T>> {
      return requestJson<SearchResult<T>>(
        `/search/${encodeURIComponent(kind)}?lang=${encodeURIComponent(lang)}`,
        {
          method: 'POST',
          body: JSON.stringify(normalizeCatalogQuery(kind, query)),
          signal,
        }
      );
    },

    getUniqueDetail(slug: string, lang: Lang): Promise<Record<string, unknown>> {
      return requestJson<Record<string, unknown>>(
        `/unique/${encodeURIComponent(slug)}?lang=${encodeURIComponent(lang)}`
      );
    },

    getSkillDetail(slug: string, lang: Lang): Promise<Record<string, unknown>> {
      return requestJson<Record<string, unknown>>(
        `/skill/${encodeURIComponent(slug)}?lang=${encodeURIComponent(lang)}`
      );
    },

    calcModProbability(payload: Record<string, unknown>): Promise<Record<string, unknown>> {
      return requestJson<Record<string, unknown>>('/calc/mod-probability', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
    },

    searchMechanism(payload: Record<string, unknown>): Promise<Record<string, unknown>> {
      return requestJson<Record<string, unknown>>('/search/mechanism', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
    },

    rankSkills(payload: Record<string, unknown>): Promise<SearchResult> {
      return requestJson<SearchResult>('/skills/rank', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
    },

    shortestPassivePath(payload: Record<string, unknown>): Promise<Record<string, unknown>> {
      return requestJson<Record<string, unknown>>('/passive/path', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
    },

    getPassiveGraph(lang: Lang): Promise<Record<string, unknown>> {
      return requestJson<Record<string, unknown>>(
        `/passive/graph?lang=${encodeURIComponent(lang)}`
      );
    },

    getPassiveAtlas(): Promise<Record<string, unknown>> {
      return requestJson<Record<string, unknown>>('/passive/atlas');
    },

    previewPlannerEdit(payload: {
      lang: Lang;
      currentTree: TreePlan;
      ops: Array<Record<string, unknown>>;
    }): Promise<{ updatedTree: TreePlan; diff: Record<string, unknown> }> {
      return requestJson<{ updatedTree: TreePlan; diff: Record<string, unknown> }>(
        '/planner/edit-preview',
        {
          method: 'POST',
          body: JSON.stringify(payload),
        }
      );
    },

    getTimelessMeta(lang: Lang): Promise<TimelessMeta> {
      return requestJson<TimelessMeta>(
        `/timeless/meta?lang=${encodeURIComponent(lang)}`
      );
    },

    inspectTimeless(payload: TimelessInspectPayload): Promise<Record<string, unknown>> {
      return requestJson<Record<string, unknown>>('/timeless/inspect', {
        method: 'POST',
        body: JSON.stringify(normalizeTimelessInspectPayload(payload)),
      });
    },

    sweepTimeless(
      payload: Record<string, unknown>,
      signal?: AbortSignal
    ): Promise<Record<string, unknown>> {
      return requestJson<Record<string, unknown>>('/timeless/sweep', {
        method: 'POST',
        body: JSON.stringify(normalizeTimelessSweepPayload(payload)),
        signal,
      });
    },

    buildTimelessTradeUrl(
      payload: TimelessTradeUrlPayload
    ): Promise<{ url: string; urls?: string[]; batches?: Array<Record<string, unknown>> }> {
      return requestJson<{ url: string; urls?: string[]; batches?: Array<Record<string, unknown>> }>(
        '/timeless/trade-url',
        {
          method: 'POST',
          body: JSON.stringify(normalizeTimelessTradeUrlPayload(payload)),
        }
      );
    },

    importBuild(payload: {
      lang: Lang;
      input: string;
      sourceHint?: 'auto' | 'pob' | 'pobbin' | 'wegame' | 'ninja' | 'xml';
    }): Promise<{ card: StoredCard; warnings: string[] }> {
      return requestJson<{ card: StoredCard; warnings: string[] }>('/build/import', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
    },

    parseDecorateBuild(payload: {
      lang: Lang;
      pobXml?: string;
      pobCode?: string;
    }): Promise<Record<string, unknown>> {
      return requestJson<Record<string, unknown>>('/build/parse-decorate', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
    },

    diagnoseBuild(payload: Record<string, unknown>): Promise<Record<string, unknown>> {
      return requestJson<Record<string, unknown>>('/build/diagnose', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
    },

    pobEditorAction(
      action:
        | 'inspect'
        | 'preview'
        | 'edit'
        | 'export'
        | 'apply-tree'
        | 'gear'
        | 'gear-search'
        | 'gear-mods'
        | 'gem-search',
      payload: Record<string, unknown>
    ): Promise<Record<string, unknown>> {
      return requestJson<Record<string, unknown>>(`/pob/editor/${action}`, {
        method: 'POST',
        body: JSON.stringify(payload),
      });
    },

    async streamChat(
      payload: ChatRequestPayload,
      onEvent: (event: ChatStreamEvent) => void,
      signal?: AbortSignal
    ): Promise<void> {
      const res = await fetch(api('/chat/stream'), {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'text/event-stream',
        },
        body: JSON.stringify(payload),
        signal,
      });

      if (!res.ok || !res.body) {
        const detail = await res.text().catch(() => res.statusText);
        throw new Error(`HTTP ${res.status} /chat/stream: ${detail}`);
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';

      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });

        const frames = buffer.split(/\r?\n\r?\n/);
        buffer = frames.pop() ?? '';

        for (const frame of frames) {
          const dataLines = frame
            .split(/\r?\n/)
            .filter((line) => line.startsWith('data:'))
            .map((line) => line.slice(5).trimStart());
          if (!dataLines.length) continue;
          const raw = dataLines.join('\n');
          if (raw === '[DONE]') {
            onEvent({ type: 'done', requestId: payload.requestId });
            return;
          }
          try {
            const evt = JSON.parse(raw) as ChatStreamEvent;
            onEvent(evt);
          } catch {
            // Skip malformed SSE frame without crashing stream
          }
        }
      }
    },

    async cancelChat(requestId: string): Promise<void> {
      await fetch(api(`/chat/cancel`), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ requestId }),
      });
    },

    analyzeVision(
      payload: VisionAnalyzePayload,
      signal?: AbortSignal
    ): Promise<VisionAnalyzeResult> {
      return requestJson<VisionAnalyzeResult>('/vision/parse', {
        method: 'POST',
        body: JSON.stringify(payload),
        signal,
      });
    },

    async fetchModels(payload: {
      baseUrl: string;
      protocol: ProviderProfile['protocol'];
      apiKey?: string;
    }): Promise<string[]> {
      const res = await requestJson<string[] | { models?: string[] }>(
        '/providers/models',
        {
          method: 'POST',
          body: JSON.stringify(payload),
        }
      );
      if (Array.isArray(res)) return res;
      return Array.isArray(res?.models) ? res.models : [];
    },
  };
}
