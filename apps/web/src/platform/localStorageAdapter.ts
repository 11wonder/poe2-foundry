import {
  compressConversation,
  decompressConversation,
  isCompressedConversation,
} from '@p2f/backup-ts';
import type {
  CardSummary,
  ConvMeta,
  Conversation,
  Lang,
  ProviderProfile,
  ProviderSecrets,
  QuotaWarning,
  RuntimeSettings,
  StorageAdapter,
  StorageQuotaBreakdown,
  StoredCard,
  TreePlan,
} from '@p2f/types';

// Version-agnostic sharded localStorage keys
export const STORAGE_KEYS = {
  meta: 'p2f.meta',
  prefs: 'p2f.prefs',
  providers: 'p2f.providers',
  secrets: 'p2f.secrets',
  uniqueTags: 'p2f.unique_tags',
  logicPrefix: 'p2f.logic.',
  convsIndex: 'p2f.convs.index',
  convPrefix: 'p2f.conv.',
  buildsIndex: 'p2f.builds.index',
  buildPrefix: 'p2f.build.',
  treesIndex: 'p2f.trees.index',
  treePrefix: 'p2f.tree.',
} as const;

export const DEFAULT_HOT_CONVERSATIONS = 2;
export const DEFAULT_QUOTA_LIMIT_BYTES = 5 * 1024 * 1024; // 5 MiB conservative browser ceiling
export const DEFAULT_HIGH_WATERMARK_RATIO = 0.8;

export interface LocalStorageAdapterOptions {
  storage?: Storage;
  hotConversationCount?: number;
  quotaLimitBytes?: number;
  highWatermarkRatio?: number;
}

function byteLengthUtf16(str: string): number {
  return str.length * 2;
}

function isQuotaExceededError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as { name?: string; code?: number };
  return (
    e.name === 'QuotaExceededError' ||
    e.name === 'NS_ERROR_DOM_QUOTA_REACHED' ||
    e.code === 22 ||
    e.code === 1014
  );
}

function resolveStorage(custom?: Storage): Storage {
  if (custom) return custom;
  if (typeof window !== 'undefined' && window.localStorage) {
    return window.localStorage;
  }
  throw new Error('localStorage is not available in this environment.');
}

export function createLocalStorageAdapter(
  opts: LocalStorageAdapterOptions = {}
): StorageAdapter {
  const store = resolveStorage(opts.storage);
  const hotCount = opts.hotConversationCount ?? DEFAULT_HOT_CONVERSATIONS;
  const limitBytes = opts.quotaLimitBytes ?? DEFAULT_QUOTA_LIMIT_BYTES;
  const highWatermark = opts.highWatermarkRatio ?? DEFAULT_HIGH_WATERMARK_RATIO;
  const warningListeners = new Set<(warning: QuotaWarning) => void>();

  function readJson<T>(key: string, fallback: T): T {
    const raw = store.getItem(key);
    if (raw === null) return fallback;
    try {
      return JSON.parse(raw) as T;
    } catch {
      return fallback;
    }
  }

  function computeQuotaBreakdown(): StorageQuotaBreakdown {
    let conversationsBytes = 0;
    let buildsBytes = 0;
    let treesBytes = 0;
    let otherBytes = 0;

    for (let i = 0; i < store.length; i++) {
      const key = store.key(i);
      if (!key) continue;
      const val = store.getItem(key) ?? '';
      const bytes = byteLengthUtf16(key) + byteLengthUtf16(val);

      if (key === STORAGE_KEYS.convsIndex || key.startsWith(STORAGE_KEYS.convPrefix)) {
        conversationsBytes += bytes;
      } else if (
        key === STORAGE_KEYS.buildsIndex ||
        key.startsWith(STORAGE_KEYS.buildPrefix)
      ) {
        buildsBytes += bytes;
      } else if (
        key === STORAGE_KEYS.treesIndex ||
        key.startsWith(STORAGE_KEYS.treePrefix)
      ) {
        treesBytes += bytes;
      } else {
        otherBytes += bytes;
      }
    }

    return {
      totalBytes: conversationsBytes + buildsBytes + treesBytes + otherBytes,
      conversationsBytes,
      buildsBytes,
      treesBytes,
      otherBytes,
      limitBytes,
    };
  }

  function emitWarning(reason: QuotaWarning['reason']): void {
    const breakdown = computeQuotaBreakdown();
    const ratio = limitBytes > 0 ? breakdown.totalBytes / limitBytes : 0;
    const pct = Math.round(ratio * 100);
    const message =
      reason === 'quota_exceeded'
        ? `Browser storage limit exceeded (${pct}% used). Please export older conversations.`
        : `Browser storage is at ${pct}% capacity. Consider exporting conversations.`;

    const warning: QuotaWarning = { reason, ratio, breakdown, message };
    for (const listener of warningListeners) {
      listener(warning);
    }
  }

  function checkHighWatermark(): void {
    const breakdown = computeQuotaBreakdown();
    const ratio = limitBytes > 0 ? breakdown.totalBytes / limitBytes : 0;
    if (ratio >= highWatermark) {
      emitWarning('high_watermark');
    }
  }

  function safeSetItem(key: string, value: string): void {
    try {
      store.setItem(key, value);
    } catch (err) {
      if (isQuotaExceededError(err)) {
        emitWarning('quota_exceeded');
      }
      throw err;
    }
    checkHighWatermark();
  }

  function readConvIndex(): ConvMeta[] {
    return readJson<ConvMeta[]>(STORAGE_KEYS.convsIndex, []);
  }

  function writeConvIndex(items: ConvMeta[]): void {
    const sorted = [...items].sort((a, b) => b.updatedAt - a.updatedAt);
    safeSetItem(STORAGE_KEYS.convsIndex, JSON.stringify(sorted));
  }

  function rebalanceConversationCompression(index: ConvMeta[]): ConvMeta[] {
    const sorted = [...index].sort((a, b) => b.updatedAt - a.updatedAt);
    const updated: ConvMeta[] = [];

    for (let i = 0; i < sorted.length; i++) {
      const meta = sorted[i];
      const key = `${STORAGE_KEYS.convPrefix}${meta.id}`;
      const raw = store.getItem(key);
      if (raw === null) {
        updated.push(meta);
        continue;
      }

      const shouldCompress = i >= hotCount;
      if (shouldCompress && !isCompressedConversation(raw)) {
        const compressed = compressConversation(raw);
        safeSetItem(key, compressed);
        updated.push({
          ...meta,
          approxBytes: byteLengthUtf16(compressed),
          compressed: true,
        });
      } else {
        updated.push({
          ...meta,
          approxBytes: byteLengthUtf16(raw),
          compressed: isCompressedConversation(raw),
        });
      }
    }

    return updated;
  }

  function readBuildIndex(): CardSummary[] {
    return readJson<CardSummary[]>(STORAGE_KEYS.buildsIndex, []);
  }

  function readTreeIndex(): string[] {
    return readJson<string[]>(STORAGE_KEYS.treesIndex, []);
  }

  // Ensure metadata marker exists without blocking quota on read-only construction
  if (store.getItem(STORAGE_KEYS.meta) === null) {
    try {
      store.setItem(
        STORAGE_KEYS.meta,
        JSON.stringify({ schema: 'p2f', version: 1 })
      );
    } catch {
      // Ignore if initial storage is already full or restricted
    }
  }

  return {
    kind: 'localStorage',

    // Builds
    async listBuilds(): Promise<CardSummary[]> {
      return readBuildIndex().sort((a, b) => b.updatedAt - a.updatedAt);
    },

    async getBuild(id: string): Promise<StoredCard | null> {
      return readJson<StoredCard | null>(`${STORAGE_KEYS.buildPrefix}${id}`, null);
    },

    async saveBuild(card: StoredCard): Promise<void> {
      safeSetItem(`${STORAGE_KEYS.buildPrefix}${card.id}`, JSON.stringify(card));
      const summary: CardSummary = {
        id: card.id,
        name: card.name,
        className: card.className,
        ascendancyName: card.ascendancyName,
        level: card.level,
        source: card.source,
        note: card.note,
        updatedAt: card.updatedAt,
        hasPob: card.hasPob,
        revision: card.revision,
      };
      const next = readBuildIndex().filter((b) => b.id !== card.id);
      next.push(summary);
      safeSetItem(STORAGE_KEYS.buildsIndex, JSON.stringify(next));
    },

    async deleteBuild(id: string): Promise<void> {
      store.removeItem(`${STORAGE_KEYS.buildPrefix}${id}`);
      const next = readBuildIndex().filter((b) => b.id !== id);
      safeSetItem(STORAGE_KEYS.buildsIndex, JSON.stringify(next));
    },

    // Trees
    async listTrees(): Promise<TreePlan[]> {
      const ids = readTreeIndex();
      const trees: TreePlan[] = [];
      for (const id of ids) {
        const plan = readJson<TreePlan | null>(`${STORAGE_KEYS.treePrefix}${id}`, null);
        if (plan) trees.push(plan);
      }
      return trees.sort((a, b) => b.updatedAt - a.updatedAt);
    },

    async getTree(id: string): Promise<TreePlan | null> {
      return readJson<TreePlan | null>(`${STORAGE_KEYS.treePrefix}${id}`, null);
    },

    async saveTree(plan: TreePlan): Promise<void> {
      safeSetItem(`${STORAGE_KEYS.treePrefix}${plan.id}`, JSON.stringify(plan));
      const ids = readTreeIndex();
      if (!ids.includes(plan.id)) {
        ids.push(plan.id);
        safeSetItem(STORAGE_KEYS.treesIndex, JSON.stringify(ids));
      }
    },

    async deleteTree(id: string): Promise<void> {
      store.removeItem(`${STORAGE_KEYS.treePrefix}${id}`);
      const ids = readTreeIndex().filter((item) => item !== id);
      safeSetItem(STORAGE_KEYS.treesIndex, JSON.stringify(ids));
    },

    // Conversations (Hot plaintext / Cold fflate z1: compressed)
    async listConversations(): Promise<ConvMeta[]> {
      return readConvIndex().sort((a, b) => b.updatedAt - a.updatedAt);
    },

    async getConversation(id: string): Promise<Conversation | null> {
      const raw = store.getItem(`${STORAGE_KEYS.convPrefix}${id}`);
      if (raw === null) return null;
      const json = decompressConversation(raw);
      return JSON.parse(json) as Conversation;
    },

    async saveConversation(conv: Conversation): Promise<void> {
      const serialized = JSON.stringify(conv);
      const key = `${STORAGE_KEYS.convPrefix}${conv.id}`;
      safeSetItem(key, serialized);

      const meta: ConvMeta = {
        id: conv.id,
        title: conv.title,
        createdAt: conv.createdAt,
        updatedAt: conv.updatedAt,
        messageCount: conv.messages.length,
        approxBytes: byteLengthUtf16(serialized),
        compressed: false,
        pinned: conv.pinned,
      };

      const nextIndex = readConvIndex().filter((item) => item.id !== conv.id);
      nextIndex.push(meta);
      const rebalanced = rebalanceConversationCompression(nextIndex);
      writeConvIndex(rebalanced);
    },

    async deleteConversation(id: string): Promise<void> {
      store.removeItem(`${STORAGE_KEYS.convPrefix}${id}`);
      const nextIndex = readConvIndex().filter((item) => item.id !== id);
      writeConvIndex(nextIndex);
    },

    async pruneConversations(ids: string[]): Promise<number> {
      if (ids.length === 0) return 0;
      const toRemove = new Set(ids);
      const current = readConvIndex();
      const remaining: ConvMeta[] = [];
      let removedCount = 0;

      for (const meta of current) {
        if (toRemove.has(meta.id)) {
          store.removeItem(`${STORAGE_KEYS.convPrefix}${meta.id}`);
          removedCount++;
        } else {
          remaining.push(meta);
        }
      }

      // Also clean up any orphaned keys matching listed ids
      for (const id of toRemove) {
        const key = `${STORAGE_KEYS.convPrefix}${id}`;
        if (store.getItem(key) !== null) {
          store.removeItem(key);
          removedCount++;
        }
      }

      if (removedCount > 0) {
        const sorted = [...remaining].sort((a, b) => b.updatedAt - a.updatedAt);
        // Write index directly so pruning succeeds even when storage is at 100% quota
        store.setItem(STORAGE_KEYS.convsIndex, JSON.stringify(sorted));
      }

      return removedCount;
    },

    async clearConversations(): Promise<void> {
      const idx = readConvIndex();
      for (const meta of idx) {
        store.removeItem(`${STORAGE_KEYS.convPrefix}${meta.id}`);
      }
      store.removeItem(STORAGE_KEYS.convsIndex);
    },

    // Preferences, Logic, Tags & Secrets
    async getPrefs<T = Partial<RuntimeSettings>>(): Promise<T> {
      return readJson<T>(STORAGE_KEYS.prefs, {} as T);
    },

    async savePrefs<T = Partial<RuntimeSettings>>(prefs: T): Promise<void> {
      safeSetItem(STORAGE_KEYS.prefs, JSON.stringify(prefs));
    },

    async getCustomLogic(lang: Lang): Promise<string> {
      return store.getItem(`${STORAGE_KEYS.logicPrefix}${lang}`) ?? '';
    },

    async saveCustomLogic(lang: Lang, content: string): Promise<void> {
      safeSetItem(`${STORAGE_KEYS.logicPrefix}${lang}`, content);
    },

    async getUniqueTags(): Promise<Record<string, string[]>> {
      return readJson<Record<string, string[]>>(STORAGE_KEYS.uniqueTags, {});
    },

    async saveUniqueTags(tags: Record<string, string[]>): Promise<void> {
      safeSetItem(STORAGE_KEYS.uniqueTags, JSON.stringify(tags));
    },

    async getProviders(): Promise<ProviderProfile[]> {
      return readJson<ProviderProfile[]>(STORAGE_KEYS.providers, []);
    },

    async saveProviders(providers: ProviderProfile[]): Promise<void> {
      safeSetItem(STORAGE_KEYS.providers, JSON.stringify(providers));
    },

    async getSecrets(): Promise<ProviderSecrets> {
      return readJson<ProviderSecrets>(STORAGE_KEYS.secrets, { api_keys: {} });
    },

    async saveSecrets(secrets: ProviderSecrets): Promise<void> {
      safeSetItem(STORAGE_KEYS.secrets, JSON.stringify(secrets));
    },

    // Quota & Diagnostics
    async getQuotaBreakdown(): Promise<StorageQuotaBreakdown> {
      return computeQuotaBreakdown();
    },

    onQuotaWarning(listener: (warning: QuotaWarning) => void): () => void {
      warningListeners.add(listener);
      return () => {
        warningListeners.delete(listener);
      };
    },
  };
}
