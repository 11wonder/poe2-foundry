import { strFromU8, strToU8, unzipSync, zipSync, type UnzipFileInfo } from 'fflate';
import type {
  BackupBundle,
  BackupManifest,
  ConflictPolicy,
  Conversation,
  Lang,
  ProviderProfile,
  RuntimeSettings,
  StoredCard,
  TreePlan,
} from '@p2f/types';
import {
  BUNDLE_FILE_PATHS,
  BUNDLE_FORMAT,
  BUNDLE_SCHEMA_VERSION,
  DEFAULT_CONFLICT_POLICY,
  MAX_BUNDLE_ENTRIES,
  MAX_BUNDLE_UNCOMPRESSED_BYTES,
  PBKDF2_DEFAULT_ITERATIONS,
  SECRETS_ENVELOPE_FORMAT,
  SECRETS_ENVELOPE_SCHEMA_VERSION,
  isOAuthSecretKey,
  type EncryptedSecretsEnvelope,
} from './schema.js';

export interface BundleExportInput {
  settings?: Partial<RuntimeSettings>;
  providers?: ProviderProfile[];
  customLogic?: Partial<Record<Lang, string>>;
  uniqueTags?: Record<string, string[]>;
  trees?: TreePlan[];
  builds?: StoredCard[];
  conversations?: Conversation[];
  /**
   * Optional secret key/value map (e.g. `{ "deepseek": "sk-...", "vision": "sk-..." }`).
   * OAuth tokens are ALWAYS stripped prior to encryption.
   */
  secrets?: Record<string, string>;
}

export interface ExportBackupOptions {
  sourceApp?: BackupManifest['source_app'];
  appVersion?: string;
  dataVersion?: string;
  /** Required when `input.secrets` contains any non-OAuth secrets. */
  passphrase?: string;
  /** PBKDF2-HMAC-SHA256 iterations (defaults to 600,000). */
  pbkdf2Iterations?: number;
  createdAt?: string;
}

export interface ExistingBackupState {
  settings?: Partial<RuntimeSettings>;
  providers?: ProviderProfile[];
  customLogic?: Partial<Record<Lang, string>>;
  uniqueTags?: Record<string, string[]>;
  trees?: TreePlan[];
  builds?: StoredCard[];
  conversations?: Conversation[];
}

export interface ImportPreview {
  manifest: BackupManifest;
  hasEncryptedSecrets: boolean;
  conflictingBuildIds: string[];
  conflictingTreeIds: string[];
  conflictingConversationIds: string[];
  conflictingCustomLogicLangs: string[];
  hasSettingsConflict: boolean;
  hasUniqueTagsConflict: boolean;
  providerCount: number;
  verifiedFileCount: number;
}

export interface ParseBackupOptions {
  passphrase?: string;
  /** When true, throws if `secrets.enc.json` exists and no passphrase is supplied. */
  requireSecretsPassphrase?: boolean;
}

export interface BundleParseResult {
  bundle: BackupBundle;
  hasEncryptedSecrets: boolean;
  secrets?: Record<string, string>;
  oauthSecretsFiltered: number;
}

export interface MergeReport {
  buildsImported: number;
  buildsSkipped: number;
  buildsRenamed: number;
  treesImported: number;
  treesSkipped: number;
  treesRenamed: number;
  conversationsImported: number;
  conversationsSkipped: number;
  conversationsRenamed: number;
  providersMerged: number;
  customLogicApplied: number;
  customLogicSkipped: number;
  settingsApplied: boolean;
  uniqueTagsApplied: boolean;
}

export interface MergeBundleResult {
  state: Required<ExistingBackupState>;
  report: MergeReport;
}

const RESERVED_WIN_NAMES = new Set([
  'CON',
  'PRN',
  'AUX',
  'NUL',
  'COM1',
  'COM2',
  'COM3',
  'COM4',
  'COM5',
  'COM6',
  'COM7',
  'COM8',
  'COM9',
  'LPT1',
  'LPT2',
  'LPT3',
  'LPT4',
  'LPT5',
  'LPT6',
  'LPT7',
  'LPT8',
  'LPT9',
]);

function getSubtle(): SubtleCrypto {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) {
    throw new Error('WebCrypto subtle API is unavailable in this environment.');
  }
  return subtle;
}

function getRandomBytes(length: number): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(new ArrayBuffer(length));
  if (!globalThis.crypto?.getRandomValues) {
    throw new Error('WebCrypto getRandomValues is unavailable in this environment.');
  }
  globalThis.crypto.getRandomValues(out);
  return out;
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(new ArrayBuffer(bytes.byteLength));
  copy.set(bytes);
  return copy.buffer;
}

const BASE64_CHARS =
  'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

function bytesToBase64(bytes: Uint8Array): string {
  if (typeof btoa === 'function') {
    let binary = '';
    const chunkSize = 0x8000;
    for (let i = 0; i < bytes.length; i += chunkSize) {
      binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
    }
    return btoa(binary);
  }
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i];
    const b1 = i + 1 < bytes.length ? bytes[i + 1] : 0;
    const b2 = i + 2 < bytes.length ? bytes[i + 2] : 0;
    const triple = (b0 << 16) | (b1 << 8) | b2;
    out += BASE64_CHARS[(triple >> 18) & 0x3f];
    out += BASE64_CHARS[(triple >> 12) & 0x3f];
    out += i + 1 < bytes.length ? BASE64_CHARS[(triple >> 6) & 0x3f] : '=';
    out += i + 2 < bytes.length ? BASE64_CHARS[triple & 0x3f] : '=';
  }
  return out;
}

function base64ToBytes(encoded: string): Uint8Array<ArrayBuffer> {
  if (typeof atob === 'function') {
    const binary = atob(encoded);
    const out = new Uint8Array(new ArrayBuffer(binary.length));
    for (let i = 0; i < binary.length; i++) {
      out[i] = binary.charCodeAt(i);
    }
    return out;
  }
  const clean = encoded.replace(/=+$/, '');
  const out = new Uint8Array(new ArrayBuffer(Math.floor((clean.length * 3) / 4)));
  let pos = 0;
  for (let i = 0; i < clean.length; i += 4) {
    const c0 = BASE64_CHARS.indexOf(clean[i]);
    const c1 = BASE64_CHARS.indexOf(clean[i + 1]);
    const c2 = i + 2 < clean.length ? BASE64_CHARS.indexOf(clean[i + 2]) : 0;
    const c3 = i + 3 < clean.length ? BASE64_CHARS.indexOf(clean[i + 3]) : 0;
    const triple = (c0 << 18) | (c1 << 12) | (c2 << 6) | c3;
    if (pos < out.length) out[pos++] = (triple >> 16) & 0xff;
    if (pos < out.length) out[pos++] = (triple >> 8) & 0xff;
    if (pos < out.length) out[pos++] = triple & 0xff;
  }
  return out;
}

function bytesToHex(bytes: Uint8Array): string {
  let hex = '';
  for (let i = 0; i < bytes.length; i++) {
    hex += bytes[i].toString(16).padStart(2, '0');
  }
  return hex;
}

export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await getSubtle().digest('SHA-256', toArrayBuffer(bytes));
  return bytesToHex(new Uint8Array(digest));
}

function safeSegment(raw: string): string {
  const cleaned = raw
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, '_')
    .replace(/^_+|_+$/g, '');
  if (!cleaned) return 'item';
  return cleaned.slice(0, 64);
}

function uniqueSafeSegment(
  rawId: string,
  prefix: string,
  ext: string,
  used: Set<string>
): string {
  const base = safeSegment(rawId);
  let candidate = `${prefix}${base}.${ext}`;
  let idx = 2;
  while (used.has(candidate)) {
    candidate = `${prefix}${base}_${idx}.${ext}`;
    idx++;
  }
  used.add(candidate);
  return candidate;
}

/**
 * Validates a ZIP entry path against zip-slip, absolute paths, backslashes,
 * NUL bytes, drive letters, trailing spaces/dots, and Windows reserved names.
 */
export function validateZipEntryPath(name: string): void {
  if (
    !name ||
    name.startsWith('/') ||
    name.startsWith('\\') ||
    name.includes('\\') ||
    name.includes('\0') ||
    name.includes(':')
  ) {
    throw new Error(`Unsafe zip entry path rejected: "${name}"`);
  }

  for (const part of name.split('/')) {
    if (
      !part ||
      part === '.' ||
      part === '..' ||
      part.endsWith(' ') ||
      part.endsWith('.')
    ) {
      throw new Error(`Unsafe zip entry path component "${part}" in "${name}"`);
    }
    const stem = part.split('.')[0].toUpperCase();
    if (RESERVED_WIN_NAMES.has(stem)) {
      throw new Error(`Reserved filename "${part}" rejected in zip entry "${name}"`);
    }
  }
}

function stripOAuthKeysFromRecord(
  input: Record<string, unknown>
): { clean: Record<string, unknown>; filtered: number } {
  const clean: Record<string, unknown> = {};
  let filtered = 0;
  for (const [k, v] of Object.entries(input)) {
    if (isOAuthSecretKey(k)) {
      filtered++;
      continue;
    }
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      const nested = stripOAuthKeysFromRecord(v as Record<string, unknown>);
      clean[k] = nested.clean;
      filtered += nested.filtered;
    } else {
      clean[k] = v;
    }
  }
  return { clean, filtered };
}

function stripOAuthSecrets(secrets: Record<string, string>): {
  clean: Record<string, string>;
  filtered: number;
} {
  const clean: Record<string, string> = {};
  let filtered = 0;
  for (const [k, v] of Object.entries(secrets)) {
    if (isOAuthSecretKey(k)) {
      filtered++;
      continue;
    }
    if (typeof v === 'string' && v.length > 0) {
      clean[k] = v;
    }
  }
  return { clean, filtered };
}

async function deriveAesKey(
  passphrase: string,
  salt: Uint8Array<ArrayBuffer>,
  iterations: number,
  usage: KeyUsage[]
): Promise<CryptoKey> {
  const subtle = getSubtle();
  const baseKey = await subtle.importKey(
    'raw',
    toArrayBuffer(strToU8(passphrase)),
    'PBKDF2',
    false,
    ['deriveKey']
  );
  return subtle.deriveKey(
    {
      name: 'PBKDF2',
      salt,
      iterations,
      hash: 'SHA-256',
    },
    baseKey,
    { name: 'AES-GCM', length: 256 },
    false,
    usage
  );
}

/**
 * Encrypts a non-OAuth secrets map using PBKDF2-HMAC-SHA256 + AES-256-GCM.
 * Wire-compatible with `crates/p2f-adapters/src/backup.rs`.
 */
export async function encryptSecretsEnvelope(
  secrets: Record<string, string>,
  passphrase: string,
  iterations: number = PBKDF2_DEFAULT_ITERATIONS
): Promise<EncryptedSecretsEnvelope> {
  if (!passphrase) {
    throw new Error('Passphrase is required to encrypt secrets.');
  }
  const safeIters = Math.max(1, Math.floor(iterations));
  const { clean } = stripOAuthSecrets(secrets);
  const salt = getRandomBytes(16);
  const nonce = getRandomBytes(12);
  const key = await deriveAesKey(passphrase, salt, safeIters, ['encrypt']);
  const plaintext = strToU8(JSON.stringify(clean));
  const ciphertext = new Uint8Array(
    await getSubtle().encrypt({ name: 'AES-GCM', iv: nonce }, key, toArrayBuffer(plaintext))
  );

  return {
    format: SECRETS_ENVELOPE_FORMAT,
    schema_version: SECRETS_ENVELOPE_SCHEMA_VERSION,
    kdf: 'pbkdf2-hmac-sha256',
    iterations: safeIters,
    cipher: 'aes-256-gcm',
    salt_b64: bytesToBase64(salt),
    nonce_b64: bytesToBase64(nonce),
    ciphertext_b64: bytesToBase64(ciphertext),
  };
}

/**
 * Decrypts an `EncryptedSecretsEnvelope` using PBKDF2-HMAC-SHA256 + AES-256-GCM.
 */
export async function decryptSecretsEnvelope(
  env: EncryptedSecretsEnvelope,
  passphrase: string
): Promise<{ secrets: Record<string, string>; oauthSecretsFiltered: number }> {
  if (!passphrase) {
    throw new Error('Passphrase is required to decrypt secrets.');
  }
  if (
    env.format !== SECRETS_ENVELOPE_FORMAT ||
    env.schema_version !== SECRETS_ENVELOPE_SCHEMA_VERSION
  ) {
    throw new Error(
      `Unsupported secrets envelope "${String(env.format)}" v${String(env.schema_version)}.`
    );
  }
  if (env.kdf !== 'pbkdf2-hmac-sha256' || env.cipher !== 'aes-256-gcm') {
    throw new Error(
      `Unsupported secrets envelope algorithms: kdf=${String(env.kdf)} cipher=${String(env.cipher)}.`
    );
  }
  if (!Number.isInteger(env.iterations) || env.iterations <= 0) {
    throw new Error('Invalid PBKDF2 iteration count in secrets envelope.');
  }

  const salt = base64ToBytes(env.salt_b64);
  const nonce = base64ToBytes(env.nonce_b64);
  if (nonce.byteLength !== 12) {
    throw new Error('AES-GCM nonce must be 12 bytes.');
  }
  const ciphertext = base64ToBytes(env.ciphertext_b64);

  const key = await deriveAesKey(passphrase, salt, env.iterations, ['decrypt']);
  let plainBytes: Uint8Array;
  try {
    const buf = await getSubtle().decrypt({ name: 'AES-GCM', iv: nonce }, key, ciphertext);
    plainBytes = new Uint8Array(buf);
  } catch {
    throw new Error('Wrong backup passphrase or corrupted secrets envelope.');
  }

  const parsed = JSON.parse(strFromU8(plainBytes)) as unknown;
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Invalid decrypted secrets payload: expected a JSON object.');
  }

  const { clean, filtered } = stripOAuthSecrets(parsed as Record<string, string>);
  return { secrets: clean, oauthSecretsFiltered: filtered };
}

/**
 * Exports a zero-knowledge `.p2f.zip` backup bundle.
 */
export async function exportBackupZip(
  input: BundleExportInput,
  opts: ExportBackupOptions = {}
): Promise<Uint8Array> {
  const files: Record<string, Uint8Array> = {};

  if (input.settings) {
    const { clean } = stripOAuthKeysFromRecord(input.settings as Record<string, unknown>);
    files[BUNDLE_FILE_PATHS.settings] = strToU8(JSON.stringify(clean, null, 2));
  }

  if (input.providers && input.providers.length > 0) {
    files[BUNDLE_FILE_PATHS.providers] = strToU8(JSON.stringify(input.providers, null, 2));
  }

  if (input.uniqueTags && Object.keys(input.uniqueTags).length > 0) {
    files[BUNDLE_FILE_PATHS.uniqueTags] = strToU8(JSON.stringify(input.uniqueTags, null, 2));
  }

  if (input.customLogic) {
    for (const [lang, content] of Object.entries(input.customLogic)) {
      if (typeof content !== 'string') continue;
      const seg = safeSegment(lang);
      files[`${BUNDLE_FILE_PATHS.customLogicPrefix}${seg}.md`] = strToU8(content);
    }
  }

  const usedPaths = new Set<string>();
  const trees = input.trees ?? [];
  for (const tree of trees) {
    const path = uniqueSafeSegment(tree.id, BUNDLE_FILE_PATHS.treesPrefix, 'json', usedPaths);
    files[path] = strToU8(JSON.stringify(tree, null, 2));
  }

  const builds = input.builds ?? [];
  for (const build of builds) {
    const path = uniqueSafeSegment(build.id, BUNDLE_FILE_PATHS.buildsPrefix, 'json', usedPaths);
    files[path] = strToU8(JSON.stringify(build, null, 2));
  }

  const conversations = input.conversations ?? [];
  for (const conv of conversations) {
    const path = uniqueSafeSegment(
      conv.id,
      BUNDLE_FILE_PATHS.conversationsPrefix,
      'json',
      usedPaths
    );
    files[path] = strToU8(JSON.stringify(conv, null, 2));
  }

  let encrypted = false;
  if (input.secrets) {
    const { clean } = stripOAuthSecrets(input.secrets);
    if (Object.keys(clean).length > 0) {
      if (!opts.passphrase) {
        throw new Error('A passphrase is required to encrypt secrets.enc.json.');
      }
      const env = await encryptSecretsEnvelope(
        clean,
        opts.passphrase,
        opts.pbkdf2Iterations ?? PBKDF2_DEFAULT_ITERATIONS
      );
      files[BUNDLE_FILE_PATHS.secretsEnc] = strToU8(JSON.stringify(env, null, 2));
      encrypted = true;
    }
  }

  const checksums: Record<string, string> = {};
  for (const [path, bytes] of Object.entries(files)) {
    validateZipEntryPath(path);
    checksums[path] = await sha256Hex(bytes);
  }

  const manifest: BackupManifest = {
    format: BUNDLE_FORMAT,
    schema_version: BUNDLE_SCHEMA_VERSION,
    created_at: opts.createdAt ?? new Date().toISOString(),
    source_app: opts.sourceApp ?? 'web',
    app_version: opts.appVersion ?? '1.0.0',
    data_version: opts.dataVersion,
    encrypted,
    counts: {
      builds: builds.length,
      trees: trees.length,
      conversations: conversations.length,
      unique_tags: input.uniqueTags ? Object.keys(input.uniqueTags).length : 0,
      has_custom_logic: Boolean(
        input.customLogic && Object.values(input.customLogic).some((v) => typeof v === 'string')
      ),
      has_settings: Boolean(input.settings),
    },
    checksums,
  };

  files[BUNDLE_FILE_PATHS.manifest] = strToU8(JSON.stringify(manifest, null, 2));

  return zipSync(files, { level: 6 });
}

interface VerifiedArchive {
  manifest: BackupManifest;
  entries: Record<string, Uint8Array>;
}

/**
 * Safely unpacks, checks path safety (zip-slip, backslashes, reserved names),
 * detects duplicate entries, enforces 100 MiB bomb ceiling, and verifies
 * every SHA-256 checksum recorded in `manifest.json`.
 */
async function readAndVerifyArchive(zipBytes: Uint8Array): Promise<VerifiedArchive> {
  if (!(zipBytes instanceof Uint8Array) || zipBytes.byteLength === 0) {
    throw new Error('Invalid backup archive: empty input.');
  }

  let entryCount = 0;
  let declaredTotalBytes = 0;
  const seenNames = new Set<string>();

  const filter = (file: UnzipFileInfo): boolean => {
    const name = file.name;
    // Reject directory traversal / absolute / backslash / reserved names even for dirs
    if (name.endsWith('/')) {
      validateZipEntryPath(name.slice(0, -1));
      return false;
    }
    validateZipEntryPath(name);

    if (seenNames.has(name)) {
      throw new Error(`Duplicate zip entry rejected: "${name}"`);
    }
    seenNames.add(name);

    entryCount++;
    if (entryCount > MAX_BUNDLE_ENTRIES) {
      throw new Error(`Backup archive exceeds maximum entry count (${MAX_BUNDLE_ENTRIES}).`);
    }

    declaredTotalBytes += file.originalSize || 0;
    if (declaredTotalBytes > MAX_BUNDLE_UNCOMPRESSED_BYTES) {
      throw new Error('Backup archive exceeds 100 MiB uncompressed safety limit.');
    }
    return true;
  };

  const entries = unzipSync(zipBytes, { filter });

  // Double-check actual inflated byte total in case zip headers lied about originalSize
  let actualTotalBytes = 0;
  for (const bytes of Object.values(entries)) {
    actualTotalBytes += bytes.byteLength;
    if (actualTotalBytes > MAX_BUNDLE_UNCOMPRESSED_BYTES) {
      throw new Error('Backup archive exceeds 100 MiB uncompressed safety limit.');
    }
  }

  const manifestBytes = entries[BUNDLE_FILE_PATHS.manifest];
  if (!manifestBytes) {
    throw new Error('Invalid backup archive: missing manifest.json.');
  }

  const manifest = JSON.parse(strFromU8(manifestBytes)) as BackupManifest;
  if (manifest.format !== BUNDLE_FORMAT) {
    throw new Error(
      `Unsupported backup format "${String(manifest.format)}" (expected "${BUNDLE_FORMAT}").`
    );
  }
  if (manifest.schema_version !== BUNDLE_SCHEMA_VERSION) {
    throw new Error(
      `Unsupported backup schema_version ${String(manifest.schema_version)} (expected ${BUNDLE_SCHEMA_VERSION}).`
    );
  }

  const checksums = manifest.checksums ?? {};
  for (const [path, expectedHex] of Object.entries(checksums)) {
    validateZipEntryPath(path);
    const bytes = entries[path];
    if (!bytes) {
      throw new Error(`Backup integrity error: missing file "${path}" referenced by manifest.`);
    }
    const actualHex = await sha256Hex(bytes);
    if (actualHex !== expectedHex) {
      throw new Error(
        `Backup integrity error: SHA-256 checksum mismatch for "${path}".`
      );
    }
  }

  // Reject unexpected extra unchecksummed files when checksums map is populated
  if (Object.keys(checksums).length > 0) {
    for (const path of Object.keys(entries)) {
      if (path !== BUNDLE_FILE_PATHS.manifest && !(path in checksums)) {
        throw new Error(`Backup integrity error: unverified entry "${path}" not in manifest.`);
      }
    }
  }

  return { manifest, entries };
}

function normalizeConversationRecord(raw: unknown): Conversation {
  if (!raw || typeof raw !== 'object') {
    throw new Error('Invalid conversation entry in backup archive.');
  }
  const obj = raw as Record<string, unknown>;
  // Support Rust `ConversationWithMessages` shape `{ conversation: {...}, messages: [...] }`
  if (obj.conversation && typeof obj.conversation === 'object') {
    const meta = obj.conversation as Record<string, unknown>;
    const msgs = Array.isArray(obj.messages) ? (obj.messages as Conversation['messages']) : [];
    const now = Date.now();
    return {
      id: String(meta.id ?? ''),
      title: String(meta.title ?? 'Untitled'),
      createdAt: Number(meta.created_at ?? meta.createdAt ?? now),
      updatedAt: Number(meta.updated_at ?? meta.updatedAt ?? now),
      messages: msgs,
      pinned: typeof meta.pinned === 'boolean' ? meta.pinned : undefined,
    };
  }
  return raw as Conversation;
}

function parseArchiveBundle(verified: VerifiedArchive): {
  bundle: BackupBundle;
  hasEncryptedSecrets: boolean;
  secretsEnvelope?: EncryptedSecretsEnvelope;
} {
  const { manifest, entries } = verified;

  let settings: Partial<RuntimeSettings> | undefined;
  if (entries[BUNDLE_FILE_PATHS.settings]) {
    const parsed = JSON.parse(strFromU8(entries[BUNDLE_FILE_PATHS.settings])) as Record<
      string,
      unknown
    >;
    settings = stripOAuthKeysFromRecord(parsed).clean as Partial<RuntimeSettings>;
  }

  let providers: ProviderProfile[] | undefined;
  if (entries[BUNDLE_FILE_PATHS.providers]) {
    providers = JSON.parse(strFromU8(entries[BUNDLE_FILE_PATHS.providers])) as ProviderProfile[];
  }

  let uniqueTags: Record<string, string[]> | undefined;
  if (entries[BUNDLE_FILE_PATHS.uniqueTags]) {
    uniqueTags = JSON.parse(strFromU8(entries[BUNDLE_FILE_PATHS.uniqueTags])) as Record<
      string,
      string[]
    >;
  }

  const customLogic: Partial<Record<Lang, string>> = {};
  const trees: TreePlan[] = [];
  const builds: StoredCard[] = [];
  const conversations: Conversation[] = [];
  let secretsEnvelope: EncryptedSecretsEnvelope | undefined;

  for (const [path, bytes] of Object.entries(entries)) {
    if (path === BUNDLE_FILE_PATHS.secretsEnc) {
      secretsEnvelope = JSON.parse(strFromU8(bytes)) as EncryptedSecretsEnvelope;
    } else if (path.startsWith(BUNDLE_FILE_PATHS.customLogicPrefix) && path.endsWith('.md')) {
      const langKey = path.slice(BUNDLE_FILE_PATHS.customLogicPrefix.length, -3) as Lang;
      customLogic[langKey] = strFromU8(bytes);
    } else if (path.startsWith(BUNDLE_FILE_PATHS.treesPrefix) && path.endsWith('.json')) {
      trees.push(JSON.parse(strFromU8(bytes)) as TreePlan);
    } else if (path.startsWith(BUNDLE_FILE_PATHS.buildsPrefix) && path.endsWith('.json')) {
      builds.push(JSON.parse(strFromU8(bytes)) as StoredCard);
    } else if (path.startsWith(BUNDLE_FILE_PATHS.conversationsPrefix) && path.endsWith('.json')) {
      conversations.push(normalizeConversationRecord(JSON.parse(strFromU8(bytes))));
    }
  }

  const bundle: BackupBundle = {
    manifest,
    settings,
    providers,
    customLogic: Object.keys(customLogic).length > 0 ? customLogic : undefined,
    uniqueTags,
    trees,
    builds,
    conversations,
  };

  return {
    bundle,
    hasEncryptedSecrets: Boolean(secretsEnvelope),
    secretsEnvelope,
  };
}

/**
 * Phase 1 (dry-run): validates security & checksums and computes conflicts
 * against the existing local state without modifying anything.
 */
export async function previewBackupZip(
  zipBytes: Uint8Array,
  existing?: ExistingBackupState
): Promise<ImportPreview> {
  const verified = await readAndVerifyArchive(zipBytes);
  const { bundle, hasEncryptedSecrets } = parseArchiveBundle(verified);

  const existingBuildIds = new Set((existing?.builds ?? []).map((b) => b.id));
  const existingTreeIds = new Set((existing?.trees ?? []).map((t) => t.id));
  const existingConvIds = new Set((existing?.conversations ?? []).map((c) => c.id));
  const existingLogic = existing?.customLogic ?? {};

  const conflictingBuildIds = (bundle.builds ?? [])
    .map((b) => b.id)
    .filter((id) => existingBuildIds.has(id));
  const conflictingTreeIds = (bundle.trees ?? [])
    .map((t) => t.id)
    .filter((id) => existingTreeIds.has(id));
  const conflictingConversationIds = (bundle.conversations ?? [])
    .map((c) => c.id)
    .filter((id) => existingConvIds.has(id));
  const conflictingCustomLogicLangs = Object.keys(bundle.customLogic ?? {}).filter((lang) => {
    const val = existingLogic[lang as Lang];
    return typeof val === 'string' && val.trim().length > 0;
  });

  const hasSettingsConflict = Boolean(
    bundle.settings && existing?.settings && Object.keys(existing.settings).length > 0
  );
  const hasUniqueTagsConflict = Boolean(
    bundle.uniqueTags && existing?.uniqueTags && Object.keys(existing.uniqueTags).length > 0
  );

  return {
    manifest: verified.manifest,
    hasEncryptedSecrets,
    conflictingBuildIds,
    conflictingTreeIds,
    conflictingConversationIds,
    conflictingCustomLogicLangs,
    hasSettingsConflict,
    hasUniqueTagsConflict,
    providerCount: bundle.providers?.length ?? 0,
    verifiedFileCount: Object.keys(verified.manifest.checksums ?? {}).length,
  };
}

/**
 * Phase 2: verifies integrity, parses all entities, and optionally decrypts
 * `secrets.enc.json` (OAuth tokens are always stripped).
 */
export async function parseBackupZip(
  zipBytes: Uint8Array,
  opts: ParseBackupOptions = {}
): Promise<BundleParseResult> {
  const verified = await readAndVerifyArchive(zipBytes);
  const { bundle, hasEncryptedSecrets, secretsEnvelope } = parseArchiveBundle(verified);

  let secrets: Record<string, string> | undefined;
  let oauthSecretsFiltered = 0;

  if (hasEncryptedSecrets && secretsEnvelope) {
    if (opts.passphrase) {
      const decrypted = await decryptSecretsEnvelope(secretsEnvelope, opts.passphrase);
      secrets = decrypted.secrets;
      oauthSecretsFiltered = decrypted.oauthSecretsFiltered;
    } else if (opts.requireSecretsPassphrase) {
      throw new Error('Passphrase is required to decrypt secrets.enc.json.');
    }
  }

  return {
    bundle,
    hasEncryptedSecrets,
    secrets,
    oauthSecretsFiltered,
  };
}

function makeUniqueId(base: string, used: Set<string>): string {
  let candidate = `${base}-imported`;
  let idx = 2;
  while (used.has(candidate)) {
    candidate = `${base}-imported-${idx}`;
    idx++;
  }
  used.add(candidate);
  return candidate;
}

/**
 * Pure conflict-resolution merger applying `skip` / `overwrite` / `keep_both` /
 * `merge_union` policies between existing state and an imported `BackupBundle`.
 */
export function mergeBundleWithState(
  existing: ExistingBackupState,
  bundle: BackupBundle,
  policy: ConflictPolicy = DEFAULT_CONFLICT_POLICY
): MergeBundleResult {
  const report: MergeReport = {
    buildsImported: 0,
    buildsSkipped: 0,
    buildsRenamed: 0,
    treesImported: 0,
    treesSkipped: 0,
    treesRenamed: 0,
    conversationsImported: 0,
    conversationsSkipped: 0,
    conversationsRenamed: 0,
    providersMerged: 0,
    customLogicApplied: 0,
    customLogicSkipped: 0,
    settingsApplied: false,
    uniqueTagsApplied: false,
  };

  // Builds
  const buildsById = new Map<string, StoredCard>((existing.builds ?? []).map((b) => [b.id, b]));
  const buildIds = new Set(buildsById.keys());
  for (const incoming of bundle.builds ?? []) {
    if (!buildsById.has(incoming.id)) {
      buildsById.set(incoming.id, incoming);
      buildIds.add(incoming.id);
      report.buildsImported++;
      continue;
    }
    if (policy.builds === 'skip') {
      report.buildsSkipped++;
    } else if (policy.builds === 'overwrite') {
      buildsById.set(incoming.id, incoming);
      report.buildsImported++;
    } else {
      const nextId = makeUniqueId(incoming.id, buildIds);
      buildsById.set(nextId, { ...incoming, id: nextId, name: `${incoming.name} (imported)` });
      report.buildsImported++;
      report.buildsRenamed++;
    }
  }

  // Trees
  const treesById = new Map<string, TreePlan>((existing.trees ?? []).map((t) => [t.id, t]));
  const treeIds = new Set(treesById.keys());
  for (const incoming of bundle.trees ?? []) {
    if (!treesById.has(incoming.id)) {
      treesById.set(incoming.id, incoming);
      treeIds.add(incoming.id);
      report.treesImported++;
      continue;
    }
    if (policy.trees === 'skip') {
      report.treesSkipped++;
    } else if (policy.trees === 'overwrite') {
      treesById.set(incoming.id, incoming);
      report.treesImported++;
    } else {
      const nextId = makeUniqueId(incoming.id, treeIds);
      treesById.set(nextId, { ...incoming, id: nextId, name: `${incoming.name} (imported)` });
      report.treesImported++;
      report.treesRenamed++;
    }
  }

  // Conversations
  const convsById = new Map<string, Conversation>(
    (existing.conversations ?? []).map((c) => [c.id, c])
  );
  const convIds = new Set(convsById.keys());
  for (const incoming of bundle.conversations ?? []) {
    if (!convsById.has(incoming.id)) {
      convsById.set(incoming.id, incoming);
      convIds.add(incoming.id);
      report.conversationsImported++;
      continue;
    }
    if (policy.conversations === 'skip') {
      report.conversationsSkipped++;
    } else if (policy.conversations === 'overwrite') {
      convsById.set(incoming.id, incoming);
      report.conversationsImported++;
    } else {
      const nextId = makeUniqueId(incoming.id, convIds);
      convsById.set(nextId, {
        ...incoming,
        id: nextId,
        title: `${incoming.title} (imported)`,
      });
      report.conversationsImported++;
      report.conversationsRenamed++;
    }
  }

  // Providers (merge by id)
  const providersById = new Map<string, ProviderProfile>(
    (existing.providers ?? []).map((p) => [p.id, p])
  );
  for (const incoming of bundle.providers ?? []) {
    providersById.set(incoming.id, incoming);
    report.providersMerged++;
  }

  // Settings
  let nextSettings: Partial<RuntimeSettings> = { ...(existing.settings ?? {}) };
  if (bundle.settings) {
    if (policy.settings === 'overwrite' || Object.keys(nextSettings).length === 0) {
      nextSettings = { ...nextSettings, ...bundle.settings };
      report.settingsApplied = true;
    }
  }

  // Unique Tags
  let nextUniqueTags: Record<string, string[]> = {};
  for (const [slug, tags] of Object.entries(existing.uniqueTags ?? {})) {
    nextUniqueTags[slug] = [...tags];
  }
  if (bundle.uniqueTags) {
    if (policy.uniqueTags === 'overwrite') {
      nextUniqueTags = {};
      for (const [slug, tags] of Object.entries(bundle.uniqueTags)) {
        nextUniqueTags[slug] = Array.from(new Set(tags));
      }
      report.uniqueTagsApplied = true;
    } else if (policy.uniqueTags === 'merge_union') {
      for (const [slug, tags] of Object.entries(bundle.uniqueTags)) {
        const prev = nextUniqueTags[slug] ?? [];
        nextUniqueTags[slug] = Array.from(new Set([...prev, ...tags]));
      }
      report.uniqueTagsApplied = true;
    }
  }

  // Custom Logic
  const nextCustomLogic: Partial<Record<Lang, string>> = { ...(existing.customLogic ?? {}) };
  for (const [rawLang, content] of Object.entries(bundle.customLogic ?? {})) {
    if (typeof content !== 'string') continue;
    const lang = rawLang as Lang;
    const prev = nextCustomLogic[lang];
    if (!prev || !prev.trim()) {
      nextCustomLogic[lang] = content;
      report.customLogicApplied++;
      continue;
    }
    if (policy.customLogic === 'skip') {
      report.customLogicSkipped++;
    } else if (policy.customLogic === 'overwrite') {
      nextCustomLogic[lang] = content;
      report.customLogicApplied++;
    } else {
      if (prev.trim() === content.trim()) {
        report.customLogicSkipped++;
      } else {
        nextCustomLogic[lang] = `${prev.trimEnd()}\n\n<!-- imported -->\n${content}`;
        report.customLogicApplied++;
      }
    }
  }

  return {
    state: {
      settings: nextSettings,
      providers: Array.from(providersById.values()),
      customLogic: nextCustomLogic,
      uniqueTags: nextUniqueTags,
      trees: Array.from(treesById.values()),
      builds: Array.from(buildsById.values()),
      conversations: Array.from(convsById.values()),
    },
    report,
  };
}
