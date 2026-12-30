import type { ConflictPolicy, Conversation } from '@p2f/types';

export const BUNDLE_FORMAT = 'poe2-foundry-bundle' as const;
export const BUNDLE_SCHEMA_VERSION = 1 as const;
export const CONVERSATION_EXPORT_FORMAT = 'poe2-foundry-conversations' as const;
export const CONVERSATION_EXPORT_SCHEMA_VERSION = 1 as const;

export const BUNDLE_FILE_PATHS = {
  manifest: 'manifest.json',
  settings: 'settings.json',
  providers: 'providers.json',
  uniqueTags: 'unique_tags.json',
  customLogicPrefix: 'custom_logic/',
  treesPrefix: 'trees/',
  buildsPrefix: 'builds/',
  conversationsPrefix: 'conversations/',
} as const;

export const DEFAULT_CONFLICT_POLICY: ConflictPolicy = {
  builds: 'keep_both',
  trees: 'keep_both',
  conversations: 'keep_both',
  settings: 'overwrite',
  uniqueTags: 'merge_union',
  customLogic: 'keep_both',
};

export interface ConversationOnlyExport {
  format: typeof CONVERSATION_EXPORT_FORMAT;
  schema_version: typeof CONVERSATION_EXPORT_SCHEMA_VERSION;
  exported_at: string;
  conversations: Conversation[];
}

export function createConversationExport(
  conversations: Conversation[],
  exportedAt: string = new Date().toISOString()
): ConversationOnlyExport {
  return {
    format: CONVERSATION_EXPORT_FORMAT,
    schema_version: CONVERSATION_EXPORT_SCHEMA_VERSION,
    exported_at: exportedAt,
    conversations,
  };
}
