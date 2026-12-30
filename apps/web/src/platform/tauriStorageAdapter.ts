import type {
  CardSummary,
  ConvMeta,
  Conversation,
  Lang,
  ProviderProfile,
  ProviderSecrets,
  RuntimeSettings,
  StorageAdapter,
  StorageQuotaBreakdown,
  StoredCard,
  TreePlan,
} from '@p2f/types';

interface TauriStoreInternals {
  invoke<T = unknown>(cmd: string, args?: Record<string, unknown>): Promise<T>;
}

function getInvoke(): TauriStoreInternals['invoke'] {
  const internals =
    typeof window !== 'undefined'
      ? (window as unknown as { __TAURI_INTERNALS__?: TauriStoreInternals })
          .__TAURI_INTERNALS__
      : undefined;
  if (!internals || typeof internals.invoke !== 'function') {
    throw new Error('Tauri runtime internals are not available for SQLite storage.');
  }
  return internals.invoke.bind(internals);
}

/**
 * Desktop `StorageAdapter` backed by unified SQLite (`p2f.db`) and
 * OS Credential Manager / portable Argon2id+AES-256-GCM vault (`vault.enc`).
 */
export function createTauriStorageAdapter(): StorageAdapter {
  const invoke = <T>(cmd: string, args?: Record<string, unknown>) =>
    getInvoke()<T>(cmd, args);

  return {
    kind: 'sqlite',

    // Builds
    listBuilds: () => invoke<CardSummary[]>('p2f_store_list_builds'),
    getBuild: (id: string) => invoke<StoredCard | null>('p2f_store_get_build', { id }),
    saveBuild: (card: StoredCard) => invoke<void>('p2f_store_save_build', { card }),
    deleteBuild: (id: string) => invoke<void>('p2f_store_delete_build', { id }),

    // Passive Tree Plans
    listTrees: () => invoke<TreePlan[]>('p2f_store_list_trees'),
    getTree: (id: string) => invoke<TreePlan | null>('p2f_store_get_tree', { id }),
    saveTree: (plan: TreePlan) => invoke<void>('p2f_store_save_tree', { plan }),
    deleteTree: (id: string) => invoke<void>('p2f_store_delete_tree', { id }),

    // Conversations
    listConversations: () => invoke<ConvMeta[]>('p2f_store_list_convs'),
    getConversation: (id: string) =>
      invoke<Conversation | null>('p2f_store_get_conv', { id }),
    saveConversation: (conv: Conversation) =>
      invoke<void>('p2f_store_save_conv', { conv }),
    deleteConversation: (id: string) =>
      invoke<void>('p2f_store_delete_conv', { id }),
    pruneConversations: (ids: string[]) =>
      invoke<number>('p2f_store_prune_convs', { ids }),
    clearConversations: () => invoke<void>('p2f_store_clear_convs'),

    // Preferences, Custom Logic, Unique Tags, Providers, and Secrets
    getPrefs: <T = Partial<RuntimeSettings>>() => invoke<T>('p2f_store_get_prefs'),
    savePrefs: <T = Partial<RuntimeSettings>>(prefs: T) =>
      invoke<void>('p2f_store_save_prefs', { prefs }),
    getCustomLogic: (lang: Lang) =>
      invoke<string>('p2f_store_get_custom_logic', { lang }),
    saveCustomLogic: (lang: Lang, content: string) =>
      invoke<void>('p2f_store_save_custom_logic', { lang, content }),
    getUniqueTags: () =>
      invoke<Record<string, string[]>>('p2f_store_get_unique_tags'),
    saveUniqueTags: (tags: Record<string, string[]>) =>
      invoke<void>('p2f_store_save_unique_tags', { tags }),
    getProviders: () => invoke<ProviderProfile[]>('p2f_store_get_providers'),
    saveProviders: (providers: ProviderProfile[]) =>
      invoke<void>('p2f_store_save_providers', { providers }),
    getSecrets: () => invoke<ProviderSecrets>('p2f_store_get_secrets'),
    saveSecrets: (secrets: ProviderSecrets) =>
      invoke<void>('p2f_store_save_secrets', { secrets }),

    // Quota & Diagnostics
    getQuotaBreakdown: () => invoke<StorageQuotaBreakdown>('p2f_store_quota'),
  };
}
