import { describe, expect, it } from 'vitest';
import { strToU8, zipSync } from 'fflate';
import type { Conversation, StoredCard, TreePlan } from '@p2f/types';
import {
  BUNDLE_FILE_PATHS,
  BUNDLE_FORMAT,
  BUNDLE_SCHEMA_VERSION,
  CONVERSATION_EXPORT_FORMAT,
  DEFAULT_CONFLICT_POLICY,
  PBKDF2_DEFAULT_ITERATIONS,
  createConversationExport,
  isOAuthSecretKey,
  parseConversationExport,
} from './schema.js';
import {
  decryptSecretsEnvelope,
  encryptSecretsEnvelope,
  exportBackupZip,
  mergeBundleWithState,
  parseBackupZip,
  previewBackupZip,
  validateZipEntryPath,
  type BundleExportInput,
  type ExistingBackupState,
} from './bundle-codec.js';
import {
  buildLegacyBrowserBookmarklet,
  buildLegacyBrowserExportSnippet,
} from './legacy-migration.js';

function makeSampleCard(id: string, name: string): StoredCard {
  return {
    id,
    name,
    className: 'Witch',
    ascendancyName: 'Blood Mage',
    level: 92,
    source: 'pob',
    note: 'Life stacking',
    updatedAt: 1735560000000,
    hasPob: true,
    revision: 1,
    pobOriginal: '<PathOfBuilding2/>',
  };
}

function makeSampleTree(id: string, name: string): TreePlan {
  return {
    id,
    name,
    updatedAt: 1735560000000,
    className: 'Witch',
    ascendancyName: 'Stormweaver',
    allocated: [1, 2, 3],
    weaponSet1: [],
    weaponSet2: [],
    weaponSet3: [],
    attrChoices: { '2': 'int' },
    jewels: {},
  };
}

function makeSampleConv(id: string, title: string): Conversation {
  return {
    id,
    title,
    createdAt: 1735560000000,
    updatedAt: 1735560005000,
    messages: [
      { id: `${id}-m1`, role: 'user', content: 'Test question', createdAt: 1735560001000 },
      { id: `${id}-m2`, role: 'assistant', content: 'Test answer', createdAt: 1735560002000 },
    ],
  };
}

describe('@p2f/backup-ts bundle codec', () => {
  it('defaults PBKDF2 iterations to 600,000', () => {
    expect(PBKDF2_DEFAULT_ITERATIONS).toBe(600_000);
  });

  it('round-trips encrypted .p2f.zip with all sections and strips OAuth tokens', async () => {
    const input: BundleExportInput = {
      settings: {
        lang: 'zh',
        model: 'deepseek-chat',
        temperature: 0.1,
        ...({ chatgpt_oauth_token: 'secret-must-drop' } as Record<string, unknown>),
      },
      providers: [
        {
          id: 'deepseek',
          name: 'DeepSeek',
          base_url: 'https://api.deepseek.com/v1',
          protocol: 'openai-chat',
          default_model: 'deepseek-chat',
          models: ['deepseek-chat'],
        },
      ],
      uniqueTags: { 'rathpith-globe': ['life', 'crit'] },
      customLogic: { zh: '# 自定义规则\n优先检查精魂保留。' },
      trees: [makeSampleTree('t1', 'EB MoM')],
      builds: [makeSampleCard('b1', 'Blood Mage')],
      conversations: [makeSampleConv('c1', 'Life Stack')],
      secrets: {
        deepseek: 'sk-test-deepseek-1234',
        vision: 'sk-test-vision-5678',
        'oauth:chatgpt': 'MUST-NEVER-EXPORT',
        chatgpt_oauth_refresh_token: 'MUST-NEVER-EXPORT',
        user_access_token: 'MUST-NEVER-EXPORT',
      },
    };

    const zipBytes = await exportBackupZip(input, {
      sourceApp: 'web',
      appVersion: '1.0.0',
      dataVersion: '1.0.1',
      passphrase: 'correct-horse-battery-staple',
      pbkdf2Iterations: 1_000, // fast unit test iteration override
      createdAt: '2026-12-30T12:00:00.000Z',
    });

    const preview = await previewBackupZip(zipBytes, {
      builds: [makeSampleCard('b1', 'Existing Build')],
      customLogic: { zh: 'Existing logic' },
      uniqueTags: { 'rathpith-globe': ['spell'] },
    });

    expect(preview.manifest.format).toBe(BUNDLE_FORMAT);
    expect(preview.manifest.schema_version).toBe(BUNDLE_SCHEMA_VERSION);
    expect(preview.manifest.encrypted).toBe(true);
    expect(preview.hasEncryptedSecrets).toBe(true);
    expect(preview.conflictingBuildIds).toEqual(['b1']);
    expect(preview.conflictingCustomLogicLangs).toEqual(['zh']);
    expect(preview.hasUniqueTagsConflict).toBe(true);
    expect(preview.providerCount).toBe(1);
    expect(preview.verifiedFileCount).toBeGreaterThanOrEqual(7);

    const parsed = await parseBackupZip(zipBytes, {
      passphrase: 'correct-horse-battery-staple',
    });

    expect(parsed.hasEncryptedSecrets).toBe(true);
    expect(parsed.secrets).toEqual({
      deepseek: 'sk-test-deepseek-1234',
      vision: 'sk-test-vision-5678',
    });
    expect((parsed.bundle.settings as Record<string, unknown>)?.chatgpt_oauth_token).toBeUndefined();
    expect(parsed.bundle.builds?.[0].id).toBe('b1');
    expect(parsed.bundle.trees?.[0].id).toBe('t1');
    expect(parsed.bundle.conversations?.[0].id).toBe('c1');
    expect(parsed.bundle.customLogic?.zh).toContain('优先检查精魂保留');
  });

  it('rejects wrong passphrase when decrypting secrets.enc.json', async () => {
    const zipBytes = await exportBackupZip(
      {
        secrets: { deepseek: 'sk-secret' },
      },
      {
        passphrase: 'right-password',
        pbkdf2Iterations: 1_000,
      }
    );

    await expect(
      parseBackupZip(zipBytes, { passphrase: 'wrong-password' })
    ).rejects.toThrow(/passphrase/i);

    const env = await encryptSecretsEnvelope({ openai: 'sk-abc' }, 'pw-1', 1_000);
    await expect(decryptSecretsEnvelope(env, 'pw-2')).rejects.toThrow(/passphrase/i);
  });

  it('recognizes OAuth secret keys to exclude', () => {
    expect(isOAuthSecretKey('oauth:chatgpt')).toBe(true);
    expect(isOAuthSecretKey('oauth_token')).toBe(true);
    expect(isOAuthSecretKey('chatgpt_oauth')).toBe(true);
    expect(isOAuthSecretKey('my_refresh_token')).toBe(true);
    expect(isOAuthSecretKey('access_token')).toBe(true);
    expect(isOAuthSecretKey('id_token')).toBe(true);
    expect(isOAuthSecretKey('deepseek')).toBe(false);
    expect(isOAuthSecretKey('openai_api_key')).toBe(false);
  });

  it('rejects zip-slip, backslashes, absolute paths, drive letters, and reserved names', async () => {
    expect(() => validateZipEntryPath('../evil.json')).toThrow();
    expect(() => validateZipEntryPath('builds/../../evil.json')).toThrow();
    expect(() => validateZipEntryPath('builds\\evil.json')).toThrow();
    expect(() => validateZipEntryPath('/etc/passwd')).toThrow();
    expect(() => validateZipEntryPath('C:evil.json')).toThrow();
    expect(() => validateZipEntryPath('builds/CON.json')).toThrow();

    const evilZip = zipSync({
      'manifest.json': strToU8(
        JSON.stringify({
          format: BUNDLE_FORMAT,
          schema_version: BUNDLE_SCHEMA_VERSION,
          created_at: '2026-12-30T00:00:00.000Z',
          source_app: 'web',
          app_version: '1.0.0',
          encrypted: false,
          counts: {
            builds: 0,
            trees: 0,
            conversations: 0,
            unique_tags: 0,
            has_custom_logic: false,
            has_settings: false,
          },
          checksums: {},
        })
      ),
      '../escape.json': strToU8('{}'),
    });

    await expect(previewBackupZip(evilZip)).rejects.toThrow(/unsafe zip entry/i);

    const backslashZip = zipSync({
      'builds\\b1.json': strToU8('{}'),
    });
    await expect(previewBackupZip(backslashZip)).rejects.toThrow(/unsafe zip entry/i);
  });

  it('rejects archives whose SHA-256 checksum does not match manifest', async () => {
    const valid = await exportBackupZip({
      uniqueTags: { item: ['a'] },
    });
    // Tamper by rebuilding zip with wrong checksum inside manifest
    const tampered = zipSync({
      [BUNDLE_FILE_PATHS.manifest]: strToU8(
        JSON.stringify({
          format: BUNDLE_FORMAT,
          schema_version: BUNDLE_SCHEMA_VERSION,
          created_at: '2026-12-30T00:00:00.000Z',
          source_app: 'web',
          app_version: '1.0.0',
          encrypted: false,
          counts: {
            builds: 0,
            trees: 0,
            conversations: 0,
            unique_tags: 1,
            has_custom_logic: false,
            has_settings: false,
          },
          checksums: {
            [BUNDLE_FILE_PATHS.uniqueTags]: '0'.repeat(64),
          },
        })
      ),
      [BUNDLE_FILE_PATHS.uniqueTags]: strToU8(JSON.stringify({ item: ['tampered'] })),
    });

    expect(valid.byteLength).toBeGreaterThan(0);
    await expect(previewBackupZip(tampered)).rejects.toThrow(/checksum mismatch/i);
  });

  it('applies skip, overwrite, keep_both, and merge_union conflict policies', async () => {
    const existing: ExistingBackupState = {
      settings: { lang: 'zh', temperature: 0 },
      uniqueTags: { 'unique-a': ['life', 'boss'] },
      customLogic: { zh: 'Local note' },
      builds: [makeSampleCard('b1', 'Local Build')],
      trees: [makeSampleTree('t1', 'Local Tree')],
      conversations: [makeSampleConv('c1', 'Local Conv')],
    };

    const incomingZip = await exportBackupZip({
      settings: { lang: 'en', temperature: 0.7 },
      uniqueTags: { 'unique-a': ['boss', 'crit'], 'unique-b': ['es'] },
      customLogic: { zh: 'Imported note' },
      builds: [makeSampleCard('b1', 'Remote Build'), makeSampleCard('b2', 'New Build')],
      trees: [makeSampleTree('t1', 'Remote Tree')],
      conversations: [makeSampleConv('c1', 'Remote Conv')],
    });
    const { bundle } = await parseBackupZip(incomingZip);

    // keep_both + merge_union + overwrite settings (default)
    const keepBothRes = mergeBundleWithState(existing, bundle, DEFAULT_CONFLICT_POLICY);
    expect(keepBothRes.state.builds.length).toBe(3);
    expect(keepBothRes.report.buildsRenamed).toBe(1);
    expect(keepBothRes.state.trees.length).toBe(2);
    expect(keepBothRes.state.conversations.length).toBe(2);
    expect(keepBothRes.state.settings.lang).toBe('en');
    expect(keepBothRes.state.uniqueTags['unique-a']).toEqual(['life', 'boss', 'crit']);
    expect(keepBothRes.state.uniqueTags['unique-b']).toEqual(['es']);
    expect(keepBothRes.state.customLogic.zh).toContain('Local note');
    expect(keepBothRes.state.customLogic.zh).toContain('Imported note');

    // skip everywhere
    const skipRes = mergeBundleWithState(existing, bundle, {
      builds: 'skip',
      trees: 'skip',
      conversations: 'skip',
      settings: 'skip',
      uniqueTags: 'skip',
      customLogic: 'skip',
    });
    expect(skipRes.state.builds.length).toBe(2);
    expect(skipRes.state.builds.find((b) => b.id === 'b1')?.name).toBe('Local Build');
    expect(skipRes.state.settings.lang).toBe('zh');
    expect(skipRes.state.uniqueTags['unique-a']).toEqual(['life', 'boss']);
    expect(skipRes.state.customLogic.zh).toBe('Local note');

    // overwrite everywhere
    const overwriteRes = mergeBundleWithState(existing, bundle, {
      builds: 'overwrite',
      trees: 'overwrite',
      conversations: 'overwrite',
      settings: 'overwrite',
      uniqueTags: 'overwrite',
      customLogic: 'overwrite',
    });
    expect(overwriteRes.state.builds.find((b) => b.id === 'b1')?.name).toBe('Remote Build');
    expect(overwriteRes.state.trees.find((t) => t.id === 't1')?.name).toBe('Remote Tree');
    expect(overwriteRes.state.conversations.find((c) => c.id === 'c1')?.title).toBe('Remote Conv');
    expect(overwriteRes.state.uniqueTags['unique-a']).toEqual(['boss', 'crit']);
    expect(overwriteRes.state.customLogic.zh).toBe('Imported note');
  });

  it('validates conversation-only export round-trip and rejects invalid envelopes', () => {
    const exported = createConversationExport([makeSampleConv('c1', 'Demo')]);
    const parsed = parseConversationExport(JSON.stringify(exported));
    expect(parsed.format).toBe(CONVERSATION_EXPORT_FORMAT);
    expect(parsed.conversations.length).toBe(1);
    expect(parsed.conversations[0].id).toBe('c1');

    expect(() => parseConversationExport('{"format":"wrong"}')).toThrow();
  });

  it('generates legacy 0.4.x browser export snippet and bookmarklet', () => {
    const snippet = buildLegacyBrowserExportSnippet();
    expect(snippet).toContain('localStorage');
    expect(snippet).toContain('poe2-foundry-legacy-browser-export');
    expect(snippet).toContain('oauth');

    const bookmarklet = buildLegacyBrowserBookmarklet();
    expect(bookmarklet.startsWith('javascript:')).toBe(true);
  });
});
