import type { ConflictPolicy, Conversation } from '@p2f/types';

export const BUNDLE_FORMAT = 'poe2-foundry-bundle' as const;
export const BUNDLE_SCHEMA_VERSION = 1 as const;
export const CONVERSATION_EXPORT_FORMAT = 'poe2-foundry-conversations' as const;
export const CONVERSATION_EXPORT_SCHEMA_VERSION = 1 as const;

export const SECRETS_ENVELOPE_FORMAT = 'p2f-secrets-envelope' as const;
export const SECRETS_ENVELOPE_SCHEMA_VERSION = 1 as const;
export const PBKDF2_DEFAULT_ITERATIONS = 600_000;
export const MAX_BUNDLE_UNCOMPRESSED_BYTES = 100 * 1024 * 1024; // 100 MiB
export const MAX_BUNDLE_ENTRIES = 10_000;

export const BUNDLE_FILE_PATHS = {
  manifest: 'manifest.json',
  settings: 'settings.json',
  providers: 'providers.json',
  uniqueTags: 'unique_tags.json',
  secretsEnc: 'secrets.enc.json',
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

export interface EncryptedSecretsEnvelope {
  format: typeof SECRETS_ENVELOPE_FORMAT;
  schema_version: typeof SECRETS_ENVELOPE_SCHEMA_VERSION;
  kdf: 'pbkdf2-hmac-sha256';
  iterations: number;
  cipher: 'aes-256-gcm';
  salt_b64: string;
  nonce_b64: string;
  ciphertext_b64: string;
}

/**
 * Returns true if a secret key looks like an OAuth credential or token.
 * Matches the Rust `p2f_adapters::secrets::is_oauth_secret_key` contract.
 * OAuth credentials MUST NEVER be exported into or imported from backups.
 */
export function isOAuthSecretKey(key: string): boolean {
  const lc = key.trim().toLowerCase();
  return (
    lc.startsWith('oauth:') ||
    lc.startsWith('oauth_') ||
    lc.includes('chatgpt_oauth') ||
    lc.includes('refresh_token') ||
    lc.includes('access_token') ||
    lc.includes('id_token')
  );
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

export function parseConversationExport(raw: string | unknown): ConversationOnlyExport {
  const parsed: unknown = typeof raw === 'string' ? JSON.parse(raw) : raw;
  if (!parsed || typeof parsed !== 'object') {
    throw new Error('Invalid conversation export: expected a JSON object.');
  }
  const obj = parsed as Record<string, unknown>;
  if (obj.format !== CONVERSATION_EXPORT_FORMAT) {
    throw new Error(
      `Unsupported conversation export format: expected "${CONVERSATION_EXPORT_FORMAT}".`
    );
  }
  if (obj.schema_version !== CONVERSATION_EXPORT_SCHEMA_VERSION) {
    throw new Error(
      `Unsupported conversation export schema_version: ${String(obj.schema_version)}.`
    );
  }
  if (!Array.isArray(obj.conversations)) {
    throw new Error('Invalid conversation export: "conversations" must be an array.');
  }

  const conversations: Conversation[] = obj.conversations.map((item, idx) => {
    if (!item || typeof item !== 'object') {
      throw new Error(`Invalid conversation entry at index ${idx}.`);
    }
    const rec = item as Record<string, unknown>;
    if (typeof rec.id !== 'string' || !rec.id.trim()) {
      throw new Error(`Conversation at index ${idx} is missing a valid string "id".`);
    }
    if (!Array.isArray(rec.messages)) {
      throw new Error(`Conversation "${rec.id}" is missing a valid "messages" array.`);
    }
    const now = Date.now();
    return {
      id: rec.id,
      title: typeof rec.title === 'string' ? rec.title : 'Untitled',
      createdAt: typeof rec.createdAt === 'number' ? rec.createdAt : now,
      updatedAt: typeof rec.updatedAt === 'number' ? rec.updatedAt : now,
      messages: rec.messages as Conversation['messages'],
      attachedBuildIds: Array.isArray(rec.attachedBuildIds)
        ? (rec.attachedBuildIds as string[])
        : undefined,
      pinned: typeof rec.pinned === 'boolean' ? rec.pinned : undefined,
    };
  });

  return {
    format: CONVERSATION_EXPORT_FORMAT,
    schema_version: CONVERSATION_EXPORT_SCHEMA_VERSION,
    exported_at:
      typeof obj.exported_at === 'string' ? obj.exported_at : new Date().toISOString(),
    conversations,
  };
}
