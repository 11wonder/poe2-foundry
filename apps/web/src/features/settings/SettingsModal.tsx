import { useEffect, useMemo, useRef, useState } from 'react';
import {
  DEFAULT_CONFLICT_POLICY,
  buildLegacyBrowserBookmarklet,
  buildLegacyBrowserExportSnippet,
  createConversationExport,
  exportBackupZip,
  mergeBundleWithState,
  parseBackupZip,
  previewBackupZip,
  type ExistingBackupState,
  type ImportPreview,
} from '@p2f/backup-ts';
import type {
  AgentMode,
  ConflictPolicy,
  Conversation,
  Lang,
  ProviderProfile,
  ProviderSecrets,
  RuntimeSettings,
  StoredCard,
  TreePlan,
} from '@p2f/types';
import { useI18n } from '../../i18n/index.js';
import { usePlatform } from '../../platform/PlatformProvider.js';
import { useAppStore } from '../../stores/appStore.js';
import { useChatStore } from '../../stores/chatStore.js';
import {
  DEFAULT_RUNTIME_SETTINGS,
  useSettingsStore,
} from '../../stores/settingsStore.js';
import '../shell/shell.css';
import './settings.css';

type SettingsTabId = 'providers' | 'runtime' | 'backup' | 'desktop';

const SESSION_SECRETS_KEY = 'p2f.session_secrets';

const BUILTIN_PROVIDERS: ProviderProfile[] = [
  {
    id: 'deepseek',
    name: 'DeepSeek',
    base_url: 'https://api.deepseek.com/v1',
    protocol: 'openai-chat',
    default_model: 'deepseek-chat',
    models: ['deepseek-chat', 'deepseek-reasoner'],
  },
  {
    id: 'openai',
    name: 'OpenAI',
    base_url: 'https://api.openai.com/v1',
    protocol: 'openai-responses',
    default_model: 'gpt-4.1-mini',
    models: ['gpt-4.1', 'gpt-4.1-mini', 'gpt-4o-mini'],
  },
  {
    id: 'anthropic',
    name: 'Anthropic',
    base_url: 'https://api.anthropic.com/v1',
    protocol: 'anthropic-messages',
    default_model: 'claude-3-7-sonnet-latest',
    models: ['claude-3-7-sonnet-latest', 'claude-3-5-haiku-latest'],
  },
];

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

function readSessionSecrets(): ProviderSecrets {
  if (typeof window === 'undefined' || !window.sessionStorage) {
    return { api_keys: {} };
  }
  try {
    const raw = window.sessionStorage.getItem(SESSION_SECRETS_KEY);
    if (!raw) return { api_keys: {} };
    const parsed = JSON.parse(raw) as Partial<ProviderSecrets>;
    return {
      api_keys: parsed.api_keys ?? {},
      vision_api_key: parsed.vision_api_key,
    };
  } catch {
    return { api_keys: {} };
  }
}

function writeSessionSecrets(secrets: ProviderSecrets): void {
  if (typeof window === 'undefined' || !window.sessionStorage) return;
  try {
    window.sessionStorage.setItem(SESSION_SECRETS_KEY, JSON.stringify(secrets));
  } catch {
    // Ignore restricted sessionStorage
  }
}

function clearSessionSecrets(): void {
  if (typeof window === 'undefined' || !window.sessionStorage) return;
  try {
    window.sessionStorage.removeItem(SESSION_SECRETS_KEY);
  } catch {
    // Ignore
  }
}

function ensureBuiltins(existing: ProviderProfile[]): ProviderProfile[] {
  const byId = new Map<string, ProviderProfile>();
  for (const p of BUILTIN_PROVIDERS) {
    byId.set(p.id, { ...p, models: [...p.models] });
  }
  for (const p of existing) {
    byId.set(p.id, { ...p, models: [...(p.models ?? [])] });
  }
  return Array.from(byId.values());
}

async function gatherExistingState(storage: ReturnType<typeof usePlatform>['storage']): Promise<Required<ExistingBackupState>> {
  const [settings, providers, uniqueTags, logicZh, logicTw, logicEn, trees, buildSummaries, convMetas] =
    await Promise.all([
      storage.getPrefs<Partial<RuntimeSettings>>(),
      storage.getProviders(),
      storage.getUniqueTags(),
      storage.getCustomLogic('zh'),
      storage.getCustomLogic('tw'),
      storage.getCustomLogic('en'),
      storage.listTrees(),
      storage.listBuilds(),
      storage.listConversations(),
    ]);

  const builds: StoredCard[] = [];
  for (const summary of buildSummaries) {
    const card = await storage.getBuild(summary.id);
    if (card) builds.push(card);
  }

  const conversations: Conversation[] = [];
  for (const meta of convMetas) {
    const conv = await storage.getConversation(meta.id);
    if (conv) conversations.push(conv);
  }

  const customLogic: Partial<Record<Lang, string>> = {};
  if (logicZh) customLogic.zh = logicZh;
  if (logicTw) customLogic.tw = logicTw;
  if (logicEn) customLogic.en = logicEn;

  return {
    settings,
    providers,
    uniqueTags,
    customLogic,
    trees: trees as TreePlan[],
    builds,
    conversations,
  };
}

const LICENSE_SUMMARY = [
  'PoE2 Foundry (P2F) — GNU General Public License v3.0 (GPL-3.0)',
  'Source code from v0.4.0 onward is licensed under GPL-3.0 (see LICENSE).',
  'Prior contributions (v0.1.0 - v0.3.4) remain attributed under the MIT License (see NOTICE).',
  'TinyMT32 Timeless Jewel algorithm is compatible with Path of Building (PoE2) (MIT).',
  'All Path of Exile 2 text, numeric data, icons, and artwork belong to Grinding Gear Games.',
].join('\n');

export function SettingsModal() {
  const { lang, setLang, t } = useI18n();
  const { transport, storage, desktop } = usePlatform();

  const modalOpen = useSettingsStore((s) => s.modalOpen);
  const setModalOpen = useSettingsStore((s) => s.setModalOpen);
  const activeSection = useSettingsStore((s) => s.activeSection);
  const settings = useSettingsStore((s) => s.settings);
  const updateSettings = useSettingsStore((s) => s.updateSettings);
  const storedProviders = useSettingsStore((s) => s.providers);
  const setStoredProviders = useSettingsStore((s) => s.setProviders);
  const resetDefaults = useSettingsStore((s) => s.resetDefaults);

  const quotaBreakdown = useAppStore((s) => s.quotaBreakdown);
  const setQuotaBreakdown = useAppStore((s) => s.setQuotaBreakdown);
  const setQuotaModalOpen = useAppStore((s) => s.setQuotaModalOpen);
  const setConversations = useChatStore((s) => s.setConversations);

  const [tab, setTab] = useState<SettingsTabId>('providers');
  const [draftSettings, setDraftSettings] = useState<RuntimeSettings>(settings);
  const [providers, setProviders] = useState<ProviderProfile[]>(() => ensureBuiltins(storedProviders));
  const [secrets, setSecrets] = useState<ProviderSecrets>({ api_keys: {} });
  const [rememberInBrowser, setRememberInBrowser] = useState(true);
  const [showKey, setShowKey] = useState(false);
  const [statusMsg, setStatusMsg] = useState<{ kind: 'info' | 'error'; text: string } | null>(null);
  const [fetchingModels, setFetchingModels] = useState(false);

  // Custom provider editor
  const [addingCustom, setAddingCustom] = useState(false);
  const [customForm, setCustomForm] = useState({
    name: '',
    base_url: '',
    protocol: 'openai-chat' as ProviderProfile['protocol'],
    default_model: '',
    models: '',
    api_key: '',
  });

  // Desktop-only SIWC OAuth state
  const [siwcStatus, setSiwcStatus] = useState<'unknown' | 'signed_out' | 'signed_in'>('unknown');
  const [siwcLabel, setSiwcLabel] = useState<string>('');

  // Backup & migration state
  const [includeEncryptedKeys, setIncludeEncryptedKeys] = useState(false);
  const [exportPassphrase, setExportPassphrase] = useState('');
  const [importBytes, setImportBytes] = useState<Uint8Array | null>(null);
  const [importPreview, setImportPreview] = useState<ImportPreview | null>(null);
  const [importPassphrase, setImportPassphrase] = useState('');
  const [conflictPolicy, setConflictPolicy] = useState<ConflictPolicy>(DEFAULT_CONFLICT_POLICY);
  const [backupBusy, setBackupBusy] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // Desktop & Updates state
  const [dataDir, setDataDir] = useState<string>('');
  const [packVersion, setPackVersion] = useState<string | null>(null);
  const [appUpdateInfo, setAppUpdateInfo] = useState<{ available: boolean; version?: string; notes?: string } | null>(null);
  const [packUpdateInfo, setPackUpdateInfo] = useState<{ available: boolean; version?: string; notes?: string } | null>(null);
  const [desktopBusy, setDesktopBusy] = useState(false);

  const legacySnippet = useMemo(() => buildLegacyBrowserExportSnippet(), []);
  const legacyBookmarklet = useMemo(() => buildLegacyBrowserBookmarklet(), []);

  // Sync modal open initialization
  useEffect(() => {
    if (!modalOpen) return;
    setStatusMsg(null);
    setAddingCustom(false);
    setImportBytes(null);
    setImportPreview(null);
    setImportPassphrase('');

    // Map legacy activeSection hint cleanly
    if (activeSection === 'limits') setTab('runtime');
    else if (activeSection === 'stats') setTab(desktop.isDesktop ? 'desktop' : 'backup');
    else setTab('providers');

    let cancelled = false;
    void (async () => {
      try {
        const [prefs, loadedProviders, persistedSecrets, quota] = await Promise.all([
          storage.getPrefs<Partial<RuntimeSettings>>(),
          storage.getProviders(),
          storage.getSecrets(),
          storage.getQuotaBreakdown(),
        ]);
        if (cancelled) return;

        const mergedSettings: RuntimeSettings = {
          ...DEFAULT_RUNTIME_SETTINGS,
          ...settings,
          ...prefs,
          search_limits: {
            ...DEFAULT_RUNTIME_SETTINGS.search_limits,
            ...(settings.search_limits ?? {}),
            ...(prefs.search_limits ?? {}),
          },
          vision: {
            ...DEFAULT_RUNTIME_SETTINGS.vision,
            ...(settings.vision ?? {}),
            ...(prefs.vision ?? {}),
          },
        };
        setDraftSettings(mergedSettings);
        setProviders(ensureBuiltins(loadedProviders.length > 0 ? loadedProviders : storedProviders));
        setQuotaBreakdown(quota);

        const sessionSec = readSessionSecrets();
        const hasSessionKeys =
          Object.keys(sessionSec.api_keys ?? {}).length > 0 || Boolean(sessionSec.vision_api_key);
        const hasPersistedKeys =
          Object.keys(persistedSecrets.api_keys ?? {}).length > 0 ||
          Boolean(persistedSecrets.vision_api_key);

        if (!desktop.isDesktop && hasSessionKeys && !hasPersistedKeys) {
          setRememberInBrowser(false);
          setSecrets(sessionSec);
        } else {
          setRememberInBrowser(true);
          setSecrets({
            api_keys: { ...(persistedSecrets.api_keys ?? {}) },
            vision_api_key: persistedSecrets.vision_api_key,
          });
        }
      } catch {
        // Fallback to in-memory store values
        setDraftSettings(settings);
        setProviders(ensureBuiltins(storedProviders));
      }

      if (desktop.isDesktop) {
        try {
          const [dir, pv] = await Promise.all([
            desktop.getDataDir?.() ?? Promise.resolve(''),
            desktop.packs?.getActiveVersion() ?? Promise.resolve(null),
          ]);
          if (!cancelled) {
            setDataDir(dir);
            setPackVersion(pv);
          }
        } catch {
          // Ignore unavailable desktop probes
        }
        try {
          const invoke = (window as unknown as {
            __TAURI_INTERNALS__?: { invoke?: <T>(cmd: string) => Promise<T> };
          }).__TAURI_INTERNALS__?.invoke;
          if (invoke) {
            const st = await invoke<{ signed_in?: boolean; account?: string }>('p2f_oauth_status');
            if (!cancelled) {
              setSiwcStatus(st?.signed_in ? 'signed_in' : 'signed_out');
              setSiwcLabel(st?.account ?? '');
            }
          }
        } catch {
          if (!cancelled) setSiwcStatus('signed_out');
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [modalOpen]);

  // Escape & Ctrl+S shortcuts
  useEffect(() => {
    if (!modalOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setModalOpen(false);
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        void handleSaveAndClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  });

  if (!modalOpen) return null;

  const activeProvider =
    providers.find((p) => p.id === draftSettings.provider_id) ?? providers[0];

  const handleSelectProvider = (provider: ProviderProfile) => {
    setDraftSettings((prev) => ({
      ...prev,
      provider_id: provider.id,
      model: provider.default_model || provider.models[0] || prev.model,
    }));
  };

  const handleUpdateProvider = (id: string, patch: Partial<ProviderProfile>) => {
    setProviders((prev) => prev.map((p) => (p.id === id ? { ...p, ...patch } : p)));
  };

  const handleDeleteCustomProvider = (id: string) => {
    const next = providers.filter((p) => p.id !== id);
    setProviders(next);
    setSecrets((prev) => {
      const apiKeys = { ...prev.api_keys };
      delete apiKeys[id];
      return { ...prev, api_keys: apiKeys };
    });
    if (draftSettings.provider_id === id && next[0]) {
      handleSelectProvider(next[0]);
    }
  };

  const handleAddCustomProvider = () => {
    const name = customForm.name.trim();
    const baseUrl = customForm.base_url.trim();
    if (!name || !baseUrl) {
      setStatusMsg({ kind: 'error', text: 'Provider name and Base URL are required.' });
      return;
    }
    const slug = `custom-${name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${Date.now().toString(36).slice(-4)}`;
    const modelList = customForm.models
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    const defaultModel = customForm.default_model.trim() || modelList[0] || '';
    const profile: ProviderProfile = {
      id: slug,
      name,
      base_url: baseUrl,
      protocol: customForm.protocol,
      default_model: defaultModel,
      models: modelList.length > 0 ? modelList : defaultModel ? [defaultModel] : [],
      is_custom: true,
    };

    setProviders((prev) => [...prev, profile]);
    if (customForm.api_key.trim()) {
      setSecrets((prev) => ({
        ...prev,
        api_keys: { ...prev.api_keys, [slug]: customForm.api_key.trim() },
      }));
    }
    setDraftSettings((prev) => ({ ...prev, provider_id: slug, model: defaultModel }));
    setCustomForm({
      name: '',
      base_url: '',
      protocol: 'openai-chat',
      default_model: '',
      models: '',
      api_key: '',
    });
    setAddingCustom(false);
    setStatusMsg({ kind: 'info', text: `Added custom provider "${name}".` });
  };

  const handleFetchModels = async () => {
    if (!activeProvider) return;
    setFetchingModels(true);
    setStatusMsg(null);
    try {
      const apiKey = secrets.api_keys[activeProvider.id];
      const fetched = await transport.fetchModels({
        baseUrl: activeProvider.base_url,
        protocol: activeProvider.protocol,
        apiKey,
      });
      if (fetched.length > 0) {
        handleUpdateProvider(activeProvider.id, { models: fetched });
        if (!draftSettings.model) {
          setDraftSettings((prev) => ({ ...prev, model: fetched[0] }));
        }
        setStatusMsg({ kind: 'info', text: `Fetched ${fetched.length} models.` });
      } else {
        setStatusMsg({ kind: 'info', text: 'Endpoint returned an empty model list.' });
      }
    } catch (err) {
      setStatusMsg({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Failed to fetch models.',
      });
    } finally {
      setFetchingModels(false);
    }
  };

  const handleSaveAndClose = async () => {
    try {
      await storage.savePrefs(draftSettings);
      await storage.saveProviders(providers);

      if (!desktop.isDesktop && !rememberInBrowser) {
        writeSessionSecrets(secrets);
        await storage.saveSecrets({ api_keys: {} });
      } else {
        clearSessionSecrets();
        await storage.saveSecrets(secrets);
      }

      updateSettings(draftSettings);
      setStoredProviders(providers);
      if (draftSettings.lang !== lang) setLang(draftSettings.lang);
      const q = await storage.getQuotaBreakdown();
      setQuotaBreakdown(q);
      setModalOpen(false);
    } catch (err) {
      setStatusMsg({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Failed to save settings.',
      });
    }
  };

  const handleResetRuntime = () => {
    resetDefaults();
    setDraftSettings(DEFAULT_RUNTIME_SETTINGS);
    setStatusMsg({ kind: 'info', text: 'Runtime settings reset to defaults (click Save to persist).' });
  };

  const handleExportZip = async () => {
    if (includeEncryptedKeys && !exportPassphrase) {
      setStatusMsg({ kind: 'error', text: 'Enter a passphrase to encrypt API keys.' });
      return;
    }
    setBackupBusy(true);
    setStatusMsg(null);
    try {
      const existing = await gatherExistingState(storage);
      const exportSecrets: Record<string, string> = {};
      if (includeEncryptedKeys) {
        for (const [k, v] of Object.entries(secrets.api_keys)) {
          if (v) exportSecrets[k] = v;
        }
        if (secrets.vision_api_key) exportSecrets.vision = secrets.vision_api_key;
      }

      const zipBytes = await exportBackupZip(
        {
          ...existing,
          settings: draftSettings,
          providers,
          secrets: includeEncryptedKeys ? exportSecrets : undefined,
        },
        {
          sourceApp: desktop.isDesktop ? 'desktop' : 'web',
          appVersion: '1.0.0',
          passphrase: includeEncryptedKeys ? exportPassphrase : undefined,
        }
      );

      const copyBuf = new ArrayBuffer(zipBytes.byteLength);
      new Uint8Array(copyBuf).set(zipBytes);
      downloadBlob(
        new Blob([copyBuf], { type: 'application/zip' }),
        `p2f-backup-${new Date().toISOString().slice(0, 10)}.p2f.zip`
      );
      setStatusMsg({
        kind: 'info',
        text: includeEncryptedKeys
          ? 'Exported encrypted .p2f.zip backup (OAuth tokens excluded).'
          : 'Exported .p2f.zip backup without API keys.',
      });
    } catch (err) {
      setStatusMsg({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Backup export failed.',
      });
    } finally {
      setBackupBusy(false);
    }
  };

  const handleExportConversationsOnly = async () => {
    setBackupBusy(true);
    setStatusMsg(null);
    try {
      const existing = await gatherExistingState(storage);
      const payload = createConversationExport(existing.conversations);
      downloadBlob(
        new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' }),
        `p2f-conversations-${new Date().toISOString().slice(0, 10)}.json`
      );
      setStatusMsg({
        kind: 'info',
        text: `Exported ${existing.conversations.length} conversation(s) as JSON.`,
      });
    } catch (err) {
      setStatusMsg({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Conversation export failed.',
      });
    } finally {
      setBackupBusy(false);
    }
  };

  const handleSelectImportFile = async (file: File | null) => {
    if (!file) return;
    setBackupBusy(true);
    setStatusMsg(null);
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const existing = await gatherExistingState(storage);
      const preview = await previewBackupZip(bytes, existing);
      setImportBytes(bytes);
      setImportPreview(preview);
      setStatusMsg({
        kind: 'info',
        text: `Verified ${preview.verifiedFileCount} file(s). Review conflicts and click Apply Import.`,
      });
    } catch (err) {
      setImportBytes(null);
      setImportPreview(null);
      setStatusMsg({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Failed to inspect backup archive.',
      });
    } finally {
      setBackupBusy(false);
    }
  };

  const handleApplyImport = async () => {
    if (!importBytes || !importPreview) return;
    setBackupBusy(true);
    setStatusMsg(null);
    try {
      const parsed = await parseBackupZip(importBytes, {
        passphrase: importPreview.hasEncryptedSecrets && importPassphrase ? importPassphrase : undefined,
      });
      const existing = await gatherExistingState(storage);
      const { state, report } = mergeBundleWithState(existing, parsed.bundle, conflictPolicy);

      await storage.savePrefs(state.settings);
      await storage.saveProviders(state.providers);
      await storage.saveUniqueTags(state.uniqueTags);
      for (const [l, text] of Object.entries(state.customLogic)) {
        if (typeof text === 'string') {
          await storage.saveCustomLogic(l as Lang, text);
        }
      }
      for (const card of state.builds) await storage.saveBuild(card);
      for (const tree of state.trees) await storage.saveTree(tree);
      for (const conv of state.conversations) await storage.saveConversation(conv);

      if (parsed.secrets && Object.keys(parsed.secrets).length > 0) {
        const nextApiKeys = { ...secrets.api_keys };
        let nextVisionKey = secrets.vision_api_key;
        for (const [k, v] of Object.entries(parsed.secrets)) {
          if (k === 'vision') nextVisionKey = v;
          else nextApiKeys[k] = v;
        }
        const nextSecrets: ProviderSecrets = {
          api_keys: nextApiKeys,
          vision_api_key: nextVisionKey,
        };
        setSecrets(nextSecrets);
        if (!desktop.isDesktop && !rememberInBrowser) writeSessionSecrets(nextSecrets);
        else await storage.saveSecrets(nextSecrets);
      }

      setDraftSettings((prev) => ({ ...prev, ...state.settings }));
      updateSettings(state.settings);
      setProviders(ensureBuiltins(state.providers));
      setStoredProviders(state.providers);

      const [nextMetas, nextQuota] = await Promise.all([
        storage.listConversations(),
        storage.getQuotaBreakdown(),
      ]);
      setConversations(nextMetas);
      setQuotaBreakdown(nextQuota);

      setImportBytes(null);
      setImportPreview(null);
      setImportPassphrase('');
      setStatusMsg({
        kind: 'info',
        text: `Import complete: ${report.buildsImported} builds, ${report.treesImported} trees, ${report.conversationsImported} conversations.`,
      });
    } catch (err) {
      setStatusMsg({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Failed to apply backup import.',
      });
    } finally {
      setBackupBusy(false);
    }
  };

  const handleCopyText = async (text: string, label: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setStatusMsg({ kind: 'info', text: `Copied ${label} to clipboard.` });
    } catch {
      setStatusMsg({ kind: 'error', text: `Could not copy ${label}.` });
    }
  };

  const handleDesktopSiwc = async (action: 'login' | 'logout') => {
    const invoke = (window as unknown as {
      __TAURI_INTERNALS__?: { invoke?: <T>(cmd: string) => Promise<T> };
    }).__TAURI_INTERNALS__?.invoke;
    if (!invoke) return;
    setStatusMsg(null);
    try {
      if (action === 'login') {
        const res = await invoke<{ account?: string }>('p2f_oauth_login');
        setSiwcStatus('signed_in');
        setSiwcLabel(res?.account ?? 'Connected');
        setStatusMsg({ kind: 'info', text: 'ChatGPT OAuth connected (stored in OS keyring).' });
      } else {
        await invoke('p2f_oauth_logout');
        setSiwcStatus('signed_out');
        setSiwcLabel('');
        setStatusMsg({ kind: 'info', text: 'ChatGPT OAuth disconnected.' });
      }
    } catch (err) {
      setStatusMsg({
        kind: 'error',
        text: err instanceof Error ? err.message : `OAuth ${action} unavailable.`,
      });
    }
  };

  const handleDesktopLegacyImport = async () => {
    if (!desktop.native) return;
    setBackupBusy(true);
    setStatusMsg(null);
    try {
      const paths = await desktop.native.openFileDialog({
        extensions: ['json', 'db', 'sqlite', 'md'],
        multiple: true,
      });
      if (paths.length === 0) return;
      const invoke = (window as unknown as {
        __TAURI_INTERNALS__?: { invoke?: <T>(cmd: string, args?: Record<string, unknown>) => Promise<T> };
      }).__TAURI_INTERNALS__?.invoke;
      if (!invoke) return;
      await invoke('p2f_import_legacy_folder', { paths });
      setStatusMsg({ kind: 'info', text: `Imported legacy data from ${paths.length} selected path(s).` });
    } catch (err) {
      setStatusMsg({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Legacy folder import failed.',
      });
    } finally {
      setBackupBusy(false);
    }
  };

  const limitBytes = quotaBreakdown?.limitBytes || 5 * 1024 * 1024;
  const totalBytes = quotaBreakdown?.totalBytes || 0;
  const quotaPct = Math.min(100, Math.round((totalBytes / limitBytes) * 100));

  const setSearchLimit = (
    key: keyof RuntimeSettings['search_limits'],
    rawValue: string
  ) => {
    const val = Math.max(1, Number.parseInt(rawValue, 10) || 1);
    setDraftSettings((prev) => ({
      ...prev,
      search_limits: { ...prev.search_limits, [key]: val },
    }));
  };

  return (
    <div
      className="p2f-modal-backdrop"
      role="presentation"
      onClick={(e) => {
        if (e.target === e.currentTarget) setModalOpen(false);
      }}
    >
      <div className="p2f-settings-modal" role="dialog" aria-modal="true" aria-label={t('settingsBtn')}>
        <div className="p2f-modal-head">
          <div className="p2f-modal-title-group">
            <h2 className="p2f-modal-title">{t('settingsBtn')}</h2>
            <span className="p2f-modal-subtitle">
              {tab === 'providers'
                ? 'Providers, API keys, Vision, and authentication'
                : tab === 'runtime'
                  ? 'Agent parameters and deterministic search limits'
                  : tab === 'backup'
                    ? 'Storage quota, zero-knowledge .p2f.zip backups, and 0.4.x migration'
                    : 'Desktop storage path, updates, and GPL-3.0 notices'}
            </span>
          </div>
          <button type="button" className="p2f-btn p2f-btn-ghost" onClick={() => setModalOpen(false)}>
            {t('closeEscBtn')}
          </button>
        </div>

        <div className="p2f-settings-shell">
          <nav className="p2f-settings-nav" aria-label="Settings tabs">
            <button
              type="button"
              className={`p2f-settings-tab${tab === 'providers' ? ' active' : ''}`}
              onClick={() => setTab('providers')}
            >
              <span>Providers & Keys</span>
            </button>
            <button
              type="button"
              className={`p2f-settings-tab${tab === 'runtime' ? ' active' : ''}`}
              onClick={() => setTab('runtime')}
            >
              <span>Runtime & Agent</span>
            </button>
            <button
              type="button"
              className={`p2f-settings-tab${tab === 'backup' ? ' active' : ''}`}
              onClick={() => setTab('backup')}
            >
              <span>Backup & Migration</span>
            </button>
            {desktop.isDesktop && (
              <button
                type="button"
                className={`p2f-settings-tab${tab === 'desktop' ? ' active' : ''}`}
                onClick={() => setTab('desktop')}
              >
                <span>Desktop & Updates</span>
              </button>
            )}
          </nav>

          <div className="p2f-settings-content">
            {statusMsg && (
              <div
                className={`p2f-settings-banner${statusMsg.kind === 'error' ? ' error' : ''}`}
                role="status"
              >
                {statusMsg.text}
              </div>
            )}

            {/* Tab 1: Providers & Keys */}
            {tab === 'providers' && (
              <>
                <section className="p2f-settings-card">
                  <div className="p2f-settings-card-head">
                    <h3 className="p2f-settings-card-title">{t('providersTitle')}</h3>
                    <button
                      type="button"
                      className="p2f-btn"
                      onClick={() => setAddingCustom((v) => !v)}
                    >
                      {addingCustom ? t('cancelBtn') : t('addCustomProvBtn')}
                    </button>
                  </div>

                  <div className="p2f-provider-strip">
                    {providers.map((p) => (
                      <button
                        key={p.id}
                        type="button"
                        className={`p2f-provider-pill${p.id === activeProvider?.id ? ' active' : ''}`}
                        onClick={() => handleSelectProvider(p)}
                      >
                        <span>{p.name}</span>
                      </button>
                    ))}
                  </div>

                  {addingCustom && (
                    <div className="p2f-preview-box">
                      <div className="p2f-form-grid">
                        <label className="p2f-field">
                          <span className="p2f-field-label">{t('peNameLabel')}</span>
                          <input
                            className="p2f-input"
                            placeholder={t('peNamePh')}
                            value={customForm.name}
                            onChange={(e) => setCustomForm((f) => ({ ...f, name: e.target.value }))}
                          />
                        </label>
                        <label className="p2f-field">
                          <span className="p2f-field-label">Protocol</span>
                          <select
                            className="p2f-input"
                            value={customForm.protocol}
                            onChange={(e) =>
                              setCustomForm((f) => ({
                                ...f,
                                protocol: e.target.value as ProviderProfile['protocol'],
                              }))
                            }
                          >
                            <option value="openai-chat">openai-chat</option>
                            <option value="openai-responses">openai-responses</option>
                            <option value="anthropic-messages">anthropic-messages</option>
                          </select>
                        </label>
                        <label className="p2f-field span-2">
                          <span className="p2f-field-label">Base URL (OpenAI-compatible)</span>
                          <input
                            className="p2f-input mono-num"
                            placeholder="http://localhost:11434/v1"
                            value={customForm.base_url}
                            onChange={(e) => setCustomForm((f) => ({ ...f, base_url: e.target.value }))}
                          />
                        </label>
                        <label className="p2f-field">
                          <span className="p2f-field-label">{t('peDefModelLabel')}</span>
                          <input
                            className="p2f-input mono-num"
                            value={customForm.default_model}
                            onChange={(e) =>
                              setCustomForm((f) => ({ ...f, default_model: e.target.value }))
                            }
                          />
                        </label>
                        <label className="p2f-field">
                          <span className="p2f-field-label">{t('peKeyLabel')}</span>
                          <input
                            type="password"
                            className="p2f-input mono-num"
                            value={customForm.api_key}
                            onChange={(e) =>
                              setCustomForm((f) => ({ ...f, api_key: e.target.value }))
                            }
                          />
                        </label>
                        <label className="p2f-field span-2">
                          <span className="p2f-field-label">{t('peModelsLabel')}</span>
                          <input
                            className="p2f-input mono-num"
                            placeholder="qwen2.5:14b, llama3.3"
                            value={customForm.models}
                            onChange={(e) => setCustomForm((f) => ({ ...f, models: e.target.value }))}
                          />
                        </label>
                      </div>
                      <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
                        <button
                          type="button"
                          className="p2f-btn p2f-btn-primary"
                          onClick={handleAddCustomProvider}
                        >
                          {t('peSaveUseBtn')}
                        </button>
                      </div>
                    </div>
                  )}

                  {activeProvider && (
                    <div className="p2f-form-grid">
                      <label className="p2f-field">
                        <span className="p2f-field-label">Base URL</span>
                        <input
                          className="p2f-input mono-num"
                          value={activeProvider.base_url}
                          onChange={(e) =>
                            handleUpdateProvider(activeProvider.id, { base_url: e.target.value })
                          }
                        />
                      </label>
                      <label className="p2f-field">
                        <span className="p2f-field-label">Protocol</span>
                        <select
                          className="p2f-input"
                          value={activeProvider.protocol}
                          onChange={(e) =>
                            handleUpdateProvider(activeProvider.id, {
                              protocol: e.target.value as ProviderProfile['protocol'],
                            })
                          }
                        >
                          <option value="openai-chat">openai-chat</option>
                          <option value="openai-responses">openai-responses</option>
                          <option value="anthropic-messages">anthropic-messages</option>
                        </select>
                      </label>

                      <label className="p2f-field span-2">
                        <span className="p2f-field-label">API Key ({activeProvider.name})</span>
                        <div className="p2f-input-row">
                          <input
                            type={showKey ? 'text' : 'password'}
                            className="p2f-input mono-num"
                            placeholder="sk-..."
                            value={secrets.api_keys[activeProvider.id] ?? ''}
                            onChange={(e) =>
                              setSecrets((prev) => ({
                                ...prev,
                                api_keys: { ...prev.api_keys, [activeProvider.id]: e.target.value },
                              }))
                            }
                          />
                          <button
                            type="button"
                            className="p2f-btn"
                            onClick={() => setShowKey((v) => !v)}
                          >
                            {showKey ? 'Hide' : 'Show'}
                          </button>
                        </div>
                      </label>

                      {!desktop.isDesktop && (
                        <div className="p2f-field span-2">
                          <label className="p2f-check-row">
                            <input
                              type="checkbox"
                              checked={rememberInBrowser}
                              onChange={(e) => setRememberInBrowser(e.target.checked)}
                            />
                            <span>
                              Remember API keys in this browser (uncheck for session-only storage)
                            </span>
                          </label>
                        </div>
                      )}

                      <label className="p2f-field span-2">
                        <span className="p2f-field-label">{t('mainModelLabel')}</span>
                        <div className="p2f-input-row">
                          <input
                            list="p2f-model-options"
                            className="p2f-input mono-num"
                            placeholder={t('mainModelPh')}
                            value={draftSettings.model}
                            onChange={(e) =>
                              setDraftSettings((prev) => ({ ...prev, model: e.target.value }))
                            }
                          />
                          <datalist id="p2f-model-options">
                            {activeProvider.models.map((m) => (
                              <option key={m} value={m} />
                            ))}
                          </datalist>
                          <button
                            type="button"
                            className="p2f-btn"
                            disabled={fetchingModels}
                            onClick={() => void handleFetchModels()}
                          >
                            {fetchingModels ? 'Loading...' : t('fetchModelsBtn')}
                          </button>
                        </div>
                      </label>

                      <label className="p2f-field span-2">
                        <span className="p2f-field-label">{t('fastModelLabel')}</span>
                        <input
                          className="p2f-input mono-num"
                          placeholder={t('fastModelPh')}
                          value={draftSettings.fast_model}
                          onChange={(e) =>
                            setDraftSettings((prev) => ({ ...prev, fast_model: e.target.value }))
                          }
                        />
                      </label>

                      {activeProvider.is_custom && (
                        <div className="p2f-field span-2">
                          <button
                            type="button"
                            className="p2f-btn p2f-btn-danger"
                            style={{ alignSelf: 'flex-start' }}
                            onClick={() => handleDeleteCustomProvider(activeProvider.id)}
                          >
                            Delete Custom Provider ({activeProvider.name})
                          </button>
                        </div>
                      )}
                    </div>
                  )}
                </section>

                <section className="p2f-settings-card">
                  <div className="p2f-settings-card-head">
                    <h3 className="p2f-settings-card-title">{t('visionSettingsTitle')}</h3>
                  </div>
                  <div className="p2f-form-grid">
                    <label className="p2f-field">
                      <span className="p2f-field-label">{t('visionModelLabel')}</span>
                      <input
                        className="p2f-input mono-num"
                        placeholder={t('visionModelPh')}
                        value={draftSettings.vision.model}
                        onChange={(e) =>
                          setDraftSettings((prev) => ({
                            ...prev,
                            vision: { ...prev.vision, model: e.target.value },
                          }))
                        }
                      />
                    </label>
                    <label className="p2f-field">
                      <span className="p2f-field-label">{t('visionProtocolLabel')}</span>
                      <select
                        className="p2f-input"
                        value={draftSettings.vision.protocol}
                        onChange={(e) =>
                          setDraftSettings((prev) => ({
                            ...prev,
                            vision: {
                              ...prev.vision,
                              protocol: e.target.value as RuntimeSettings['vision']['protocol'],
                            },
                          }))
                        }
                      >
                        <option value="">Reuse primary</option>
                        <option value="openai-chat">openai-chat</option>
                        <option value="openai-responses">openai-responses</option>
                        <option value="anthropic-messages">anthropic-messages</option>
                      </select>
                    </label>
                    <label className="p2f-field">
                      <span className="p2f-field-label">{t('visionBaseUrlLabel')}</span>
                      <input
                        className="p2f-input mono-num"
                        placeholder={t('visionBaseUrlPh')}
                        value={draftSettings.vision.base_url}
                        onChange={(e) =>
                          setDraftSettings((prev) => ({
                            ...prev,
                            vision: { ...prev.vision, base_url: e.target.value },
                          }))
                        }
                      />
                    </label>
                    <label className="p2f-field">
                      <span className="p2f-field-label">{t('visionApiKeyLabel')}</span>
                      <input
                        type={showKey ? 'text' : 'password'}
                        className="p2f-input mono-num"
                        placeholder={t('visionApiKeyPh')}
                        value={secrets.vision_api_key ?? ''}
                        onChange={(e) =>
                          setSecrets((prev) => ({ ...prev, vision_api_key: e.target.value }))
                        }
                      />
                    </label>
                    <div className="p2f-field span-2">
                      <label className="p2f-check-row">
                        <input
                          type="checkbox"
                          checked={draftSettings.vision.review_before_send}
                          onChange={(e) =>
                            setDraftSettings((prev) => ({
                              ...prev,
                              vision: { ...prev.vision, review_before_send: e.target.checked },
                            }))
                          }
                        />
                        <span>{t('visionReviewOptIn')}</span>
                      </label>
                    </div>
                  </div>
                </section>

                {desktop.isDesktop && (
                  <section className="p2f-settings-card">
                    <div className="p2f-settings-card-head">
                      <h3 className="p2f-settings-card-title">ChatGPT OAuth (SIWC · Desktop Only)</h3>
                      <span className="mono-num" style={{ fontSize: 11, color: 'var(--ink-muted)' }}>
                        {siwcStatus === 'signed_in' ? `Connected${siwcLabel ? ` (${siwcLabel})` : ''}` : 'Signed out'}
                      </span>
                    </div>
                    <p className="p2f-settings-note" style={{ margin: 0 }}>
                      OAuth credentials are stored exclusively in the OS keyring and are never exported into .p2f.zip backups.
                    </p>
                    <div style={{ display: 'flex', gap: 8 }}>
                      <button
                        type="button"
                        className="p2f-btn p2f-btn-primary"
                        onClick={() => void handleDesktopSiwc('login')}
                      >
                        Sign In with ChatGPT
                      </button>
                      <button
                        type="button"
                        className="p2f-btn"
                        disabled={siwcStatus !== 'signed_in'}
                        onClick={() => void handleDesktopSiwc('logout')}
                      >
                        Sign Out
                      </button>
                    </div>
                  </section>
                )}
              </>
            )}

            {/* Tab 2: Runtime & Agent (all RuntimeSettings knobs) */}
            {tab === 'runtime' && (
              <>
                <section className="p2f-settings-card">
                  <div className="p2f-settings-card-head">
                    <h3 className="p2f-settings-card-title">{t('ctxGroupTitle')}</h3>
                    <button type="button" className="p2f-btn" onClick={handleResetRuntime}>
                      {t('resetDefaultsBtn')}
                    </button>
                  </div>
                  <div className="p2f-form-grid-3">
                    <label className="p2f-field">
                      <span className="p2f-field-label">{t('wbLangLabel')}</span>
                      <select
                        className="p2f-input"
                        value={draftSettings.lang}
                        onChange={(e) =>
                          setDraftSettings((prev) => ({ ...prev, lang: e.target.value as Lang }))
                        }
                      >
                        <option value="zh">简体中文 (zh)</option>
                        <option value="tw">繁體中文 (tw)</option>
                        <option value="en">English (en)</option>
                      </select>
                    </label>
                    <label className="p2f-field">
                      <span className="p2f-field-label">Agent Mode</span>
                      <select
                        className="p2f-input"
                        value={draftSettings.agent_mode}
                        onChange={(e) =>
                          setDraftSettings((prev) => ({
                            ...prev,
                            agent_mode: e.target.value as AgentMode,
                          }))
                        }
                      >
                        <option value="single">{t('singleMode')}</option>
                        <option value="multi">{t('multiMode')}</option>
                      </select>
                    </label>
                    <label className="p2f-field">
                      <span className="p2f-field-label">Trade Server</span>
                      <select
                        className="p2f-input"
                        value={draftSettings.trade_server}
                        onChange={(e) =>
                          setDraftSettings((prev) => ({
                            ...prev,
                            trade_server: e.target.value as RuntimeSettings['trade_server'],
                          }))
                        }
                      >
                        <option value="cn">CN</option>
                        <option value="intl">INTL</option>
                        <option value="tw">TW</option>
                      </select>
                    </label>
                    <label className="p2f-field">
                      <span className="p2f-field-label">Trade League</span>
                      <input
                        className="p2f-input"
                        placeholder="Default active league"
                        value={draftSettings.trade_league}
                        onChange={(e) =>
                          setDraftSettings((prev) => ({ ...prev, trade_league: e.target.value }))
                        }
                      />
                    </label>
                    <label className="p2f-field">
                      <span className="p2f-field-label">{t('ctxWindowLabel')}</span>
                      <input
                        type="number"
                        className="p2f-input mono-num"
                        value={draftSettings.context_window}
                        onChange={(e) =>
                          setDraftSettings((prev) => ({
                            ...prev,
                            context_window: Number.parseInt(e.target.value, 10) || 128000,
                          }))
                        }
                      />
                    </label>
                    <label className="p2f-field">
                      <span className="p2f-field-label">{t('maxOutLabel')}</span>
                      <input
                        type="number"
                        className="p2f-input mono-num"
                        value={draftSettings.max_output_tokens}
                        onChange={(e) =>
                          setDraftSettings((prev) => ({
                            ...prev,
                            max_output_tokens: Math.max(0, Number.parseInt(e.target.value, 10) || 0),
                          }))
                        }
                      />
                    </label>
                    <label className="p2f-field">
                      <span className="p2f-field-label">{t('reqTimeoutLabel')}</span>
                      <input
                        type="number"
                        className="p2f-input mono-num"
                        value={draftSettings.request_timeout_sec}
                        onChange={(e) =>
                          setDraftSettings((prev) => ({
                            ...prev,
                            request_timeout_sec: Math.max(10, Number.parseInt(e.target.value, 10) || 120),
                          }))
                        }
                      />
                    </label>
                    <label className="p2f-field">
                      <span className="p2f-field-label">{t('tempLabel')}</span>
                      <input
                        type="number"
                        step="0.1"
                        min="0"
                        max="2"
                        className="p2f-input mono-num"
                        value={draftSettings.temperature}
                        onChange={(e) =>
                          setDraftSettings((prev) => ({
                            ...prev,
                            temperature: Math.min(2, Math.max(0, Number.parseFloat(e.target.value) || 0)),
                          }))
                        }
                      />
                    </label>
                    <label className="p2f-field">
                      <span className="p2f-field-label">{t('singleMaxStepsLabel')}</span>
                      <input
                        type="number"
                        min="1"
                        className="p2f-input mono-num"
                        value={draftSettings.single_max_steps}
                        onChange={(e) =>
                          setDraftSettings((prev) => ({
                            ...prev,
                            single_max_steps: Math.max(1, Number.parseInt(e.target.value, 10) || 10),
                          }))
                        }
                      />
                    </label>
                    <label className="p2f-field">
                      <span className="p2f-field-label">{t('expertMaxStepsLabel')}</span>
                      <input
                        type="number"
                        min="1"
                        className="p2f-input mono-num"
                        value={draftSettings.expert_max_steps}
                        onChange={(e) =>
                          setDraftSettings((prev) => ({
                            ...prev,
                            expert_max_steps: Math.max(1, Number.parseInt(e.target.value, 10) || 8),
                          }))
                        }
                      />
                    </label>
                  </div>

                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 18 }}>
                    <label className="p2f-check-row">
                      <input
                        type="checkbox"
                        checked={draftSettings.concise}
                        onChange={(e) =>
                          setDraftSettings((prev) => ({ ...prev, concise: e.target.checked }))
                        }
                      />
                      <span>{t('concise')}</span>
                    </label>
                    <label className="p2f-check-row">
                      <input
                        type="checkbox"
                        checked={draftSettings.require_tool_first}
                        onChange={(e) =>
                          setDraftSettings((prev) => ({
                            ...prev,
                            require_tool_first: e.target.checked,
                          }))
                        }
                      />
                      <span>{t('reqToolFirstLabel')}</span>
                    </label>
                  </div>
                </section>

                <section className="p2f-settings-card">
                  <div className="p2f-settings-card-head">
                    <h3 className="p2f-settings-card-title">{t('limitsToolsTitle')}</h3>
                  </div>
                  <div className="p2f-form-grid-3">
                    <label className="p2f-field">
                      <span className="p2f-field-label">{t('limUniquesLabel')}</span>
                      <input
                        type="number"
                        min="1"
                        className="p2f-input mono-num"
                        value={draftSettings.search_limits.uniques}
                        onChange={(e) => setSearchLimit('uniques', e.target.value)}
                      />
                    </label>
                    <label className="p2f-field">
                      <span className="p2f-field-label">{t('limModsLabel')}</span>
                      <input
                        type="number"
                        min="1"
                        className="p2f-input mono-num"
                        value={draftSettings.search_limits.mods}
                        onChange={(e) => setSearchLimit('mods', e.target.value)}
                      />
                    </label>
                    <label className="p2f-field">
                      <span className="p2f-field-label">{t('limBasesLabel')}</span>
                      <input
                        type="number"
                        min="1"
                        className="p2f-input mono-num"
                        value={draftSettings.search_limits.bases}
                        onChange={(e) => setSearchLimit('bases', e.target.value)}
                      />
                    </label>
                    <label className="p2f-field">
                      <span className="p2f-field-label">{t('limSkillsLabel')}</span>
                      <input
                        type="number"
                        min="1"
                        className="p2f-input mono-num"
                        value={draftSettings.search_limits.skills}
                        onChange={(e) => setSearchLimit('skills', e.target.value)}
                      />
                    </label>
                    <label className="p2f-field">
                      <span className="p2f-field-label">{t('limRankLabel')}</span>
                      <input
                        type="number"
                        min="1"
                        className="p2f-input mono-num"
                        value={draftSettings.search_limits.rank_skills}
                        onChange={(e) => setSearchLimit('rank_skills', e.target.value)}
                      />
                    </label>
                    <label className="p2f-field">
                      <span className="p2f-field-label">{t('limPassivesLabel')}</span>
                      <input
                        type="number"
                        min="1"
                        className="p2f-input mono-num"
                        value={draftSettings.search_limits.passives}
                        onChange={(e) => setSearchLimit('passives', e.target.value)}
                      />
                    </label>
                    <label className="p2f-field">
                      <span className="p2f-field-label">{t('limAnointsLabel')}</span>
                      <input
                        type="number"
                        min="1"
                        className="p2f-input mono-num"
                        value={draftSettings.search_limits.anoints}
                        onChange={(e) => setSearchLimit('anoints', e.target.value)}
                      />
                    </label>
                    <label className="p2f-field">
                      <span className="p2f-field-label">{t('limKeywordsLabel')}</span>
                      <input
                        type="number"
                        min="1"
                        className="p2f-input mono-num"
                        value={draftSettings.search_limits.keywords}
                        onChange={(e) => setSearchLimit('keywords', e.target.value)}
                      />
                    </label>
                    <label className="p2f-field">
                      <span className="p2f-field-label">{t('limMechUniquesLabel')}</span>
                      <input
                        type="number"
                        min="1"
                        className="p2f-input mono-num"
                        value={draftSettings.search_limits.mechanism_uniques}
                        onChange={(e) => setSearchLimit('mechanism_uniques', e.target.value)}
                      />
                    </label>
                    <label className="p2f-field">
                      <span className="p2f-field-label">{t('limMechModsLabel')}</span>
                      <input
                        type="number"
                        min="1"
                        className="p2f-input mono-num"
                        value={draftSettings.search_limits.mechanism_mods}
                        onChange={(e) => setSearchLimit('mechanism_mods', e.target.value)}
                      />
                    </label>
                    <label className="p2f-field">
                      <span className="p2f-field-label">{t('limMechSkillsLabel')}</span>
                      <input
                        type="number"
                        min="1"
                        className="p2f-input mono-num"
                        value={draftSettings.search_limits.mechanism_skills}
                        onChange={(e) => setSearchLimit('mechanism_skills', e.target.value)}
                      />
                    </label>
                  </div>
                  <p className="p2f-settings-note" style={{ margin: 0 }}>{t('limitsStepNote')}</p>
                </section>
              </>
            )}

            {/* Tab 3: Backup & Migration */}
            {tab === 'backup' && (
              <>
                {storage.kind === 'localStorage' ? (
                  <section className="p2f-settings-card">
                    <div className="p2f-settings-card-head">
                      <h3 className="p2f-settings-card-title">Live Storage Quota</h3>
                      <div style={{ display: 'flex', gap: 6 }}>
                        <button
                          type="button"
                          className="p2f-btn"
                          onClick={() => void storage.getQuotaBreakdown().then(setQuotaBreakdown)}
                        >
                          Refresh
                        </button>
                        <button
                          type="button"
                          className="p2f-btn"
                          onClick={() => setQuotaModalOpen(true)}
                        >
                          Export & Prune
                        </button>
                      </div>
                    </div>
                    <div className="p2f-quota-summary-top">
                      <span className="p2f-settings-note">{storage.kind}</span>
                      <span className="mono-num" style={{ fontSize: 12.5 }}>
                        {formatBytes(totalBytes)} / {formatBytes(limitBytes)} ({quotaPct}%)
                      </span>
                    </div>
                    <div className="p2f-quota-stacked-bar">
                      <div
                        className="p2f-quota-seg convs"
                        style={{
                          width: `${Math.min(100, ((quotaBreakdown?.conversationsBytes ?? 0) / limitBytes) * 100)}%`,
                        }}
                      />
                      <div
                        className="p2f-quota-seg builds"
                        style={{
                          width: `${Math.min(100, ((quotaBreakdown?.buildsBytes ?? 0) / limitBytes) * 100)}%`,
                        }}
                      />
                      <div
                        className="p2f-quota-seg trees"
                        style={{
                          width: `${Math.min(100, ((quotaBreakdown?.treesBytes ?? 0) / limitBytes) * 100)}%`,
                        }}
                      />
                      <div
                        className="p2f-quota-seg other"
                        style={{
                          width: `${Math.min(100, ((quotaBreakdown?.otherBytes ?? 0) / limitBytes) * 100)}%`,
                        }}
                      />
                    </div>
                  </section>
                ) : (
                  <section className="p2f-settings-card">
                    <div className="p2f-settings-card-head">
                      <h3 className="p2f-settings-card-title">Conversations</h3>
                      <button
                        type="button"
                        className="p2f-btn"
                        onClick={() => setQuotaModalOpen(true)}
                      >
                        Export & Prune
                      </button>
                    </div>
                  </section>
                )}

                <section className="p2f-settings-card">
                  <div className="p2f-settings-card-head">
                    <h3 className="p2f-settings-card-title">Zero-Knowledge .p2f.zip Export</h3>
                  </div>
                  <label className="p2f-check-row">
                    <input
                      type="checkbox"
                      checked={includeEncryptedKeys}
                      onChange={(e) => setIncludeEncryptedKeys(e.target.checked)}
                    />
                    <span>
                      Include API keys encrypted with PBKDF2-SHA256 (600,000 iters) + AES-256-GCM (OAuth tokens are never exported)
                    </span>
                  </label>
                  {includeEncryptedKeys && (
                    <label className="p2f-field">
                      <span className="p2f-field-label">Backup Encryption Passphrase</span>
                      <input
                        type="password"
                        className="p2f-input"
                        placeholder="Required to seal secrets.enc.json"
                        value={exportPassphrase}
                        onChange={(e) => setExportPassphrase(e.target.value)}
                      />
                    </label>
                  )}
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                    <button
                      type="button"
                      className="p2f-btn p2f-btn-primary"
                      disabled={backupBusy}
                      onClick={() => void handleExportZip()}
                    >
                      Export .p2f.zip Archive
                    </button>
                    <button
                      type="button"
                      className="p2f-btn"
                      disabled={backupBusy}
                      onClick={() => void handleExportConversationsOnly()}
                    >
                      Export Conversations JSON
                    </button>
                  </div>
                </section>

                <section className="p2f-settings-card">
                  <div className="p2f-settings-card-head">
                    <h3 className="p2f-settings-card-title">2-Phase Dry-Run Import (.p2f.zip)</h3>
                    <button
                      type="button"
                      className="p2f-btn"
                      disabled={backupBusy}
                      onClick={() => fileInputRef.current?.click()}
                    >
                      Select .p2f.zip
                    </button>
                    <input
                      ref={fileInputRef}
                      type="file"
                      accept=".zip,.p2f.zip"
                      style={{ display: 'none' }}
                      onChange={(e) => {
                        void handleSelectImportFile(e.target.files?.[0] ?? null);
                        e.target.value = '';
                      }}
                    />
                  </div>

                  {!importPreview ? (
                    <p className="p2f-settings-note" style={{ margin: 0 }}>
                      Phase 1 validates zip paths, bomb ceiling (100 MiB), and SHA-256 checksums without touching local data.
                    </p>
                  ) : (
                    <div className="p2f-preview-box">
                      <div className="mono-num" style={{ fontSize: 12, color: 'var(--ink-primary)' }}>
                        Builds: {importPreview.manifest.counts.builds} (conflicts: {importPreview.conflictingBuildIds.length}) ·
                        Trees: {importPreview.manifest.counts.trees} (conflicts: {importPreview.conflictingTreeIds.length}) ·
                        Chats: {importPreview.manifest.counts.conversations} (conflicts: {importPreview.conflictingConversationIds.length}) ·
                        Providers: {importPreview.providerCount}
                      </div>

                      <div className="p2f-conflict-grid">
                        <label className="p2f-field">
                          <span className="p2f-field-label">Builds conflict</span>
                          <select
                            className="p2f-input"
                            value={conflictPolicy.builds}
                            onChange={(e) =>
                              setConflictPolicy((p) => ({
                                ...p,
                                builds: e.target.value as ConflictPolicy['builds'],
                              }))
                            }
                          >
                            <option value="keep_both">keep_both</option>
                            <option value="overwrite">overwrite</option>
                            <option value="skip">skip</option>
                          </select>
                        </label>
                        <label className="p2f-field">
                          <span className="p2f-field-label">Trees conflict</span>
                          <select
                            className="p2f-input"
                            value={conflictPolicy.trees}
                            onChange={(e) =>
                              setConflictPolicy((p) => ({
                                ...p,
                                trees: e.target.value as ConflictPolicy['trees'],
                              }))
                            }
                          >
                            <option value="keep_both">keep_both</option>
                            <option value="overwrite">overwrite</option>
                            <option value="skip">skip</option>
                          </select>
                        </label>
                        <label className="p2f-field">
                          <span className="p2f-field-label">Conversations conflict</span>
                          <select
                            className="p2f-input"
                            value={conflictPolicy.conversations}
                            onChange={(e) =>
                              setConflictPolicy((p) => ({
                                ...p,
                                conversations: e.target.value as ConflictPolicy['conversations'],
                              }))
                            }
                          >
                            <option value="keep_both">keep_both</option>
                            <option value="overwrite">overwrite</option>
                            <option value="skip">skip</option>
                          </select>
                        </label>
                        <label className="p2f-field">
                          <span className="p2f-field-label">Settings conflict</span>
                          <select
                            className="p2f-input"
                            value={conflictPolicy.settings}
                            onChange={(e) =>
                              setConflictPolicy((p) => ({
                                ...p,
                                settings: e.target.value as ConflictPolicy['settings'],
                              }))
                            }
                          >
                            <option value="overwrite">overwrite</option>
                            <option value="skip">skip</option>
                          </select>
                        </label>
                        <label className="p2f-field">
                          <span className="p2f-field-label">Unique tags conflict</span>
                          <select
                            className="p2f-input"
                            value={conflictPolicy.uniqueTags}
                            onChange={(e) =>
                              setConflictPolicy((p) => ({
                                ...p,
                                uniqueTags: e.target.value as ConflictPolicy['uniqueTags'],
                              }))
                            }
                          >
                            <option value="merge_union">merge_union</option>
                            <option value="overwrite">overwrite</option>
                            <option value="skip">skip</option>
                          </select>
                        </label>
                        <label className="p2f-field">
                          <span className="p2f-field-label">Custom logic conflict</span>
                          <select
                            className="p2f-input"
                            value={conflictPolicy.customLogic}
                            onChange={(e) =>
                              setConflictPolicy((p) => ({
                                ...p,
                                customLogic: e.target.value as ConflictPolicy['customLogic'],
                              }))
                            }
                          >
                            <option value="keep_both">keep_both</option>
                            <option value="overwrite">overwrite</option>
                            <option value="skip">skip</option>
                          </select>
                        </label>
                      </div>

                      {importPreview.hasEncryptedSecrets && (
                        <label className="p2f-field">
                          <span className="p2f-field-label">
                            Decrypt secrets.enc.json passphrase (optional)
                          </span>
                          <input
                            type="password"
                            className="p2f-input"
                            placeholder="Leave blank to skip encrypted API keys"
                            value={importPassphrase}
                            onChange={(e) => setImportPassphrase(e.target.value)}
                          />
                        </label>
                      )}

                      <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
                        <button
                          type="button"
                          className="p2f-btn"
                          onClick={() => {
                            setImportBytes(null);
                            setImportPreview(null);
                          }}
                        >
                          Cancel
                        </button>
                        <button
                          type="button"
                          className="p2f-btn p2f-btn-primary"
                          disabled={backupBusy}
                          onClick={() => void handleApplyImport()}
                        >
                          Apply Import
                        </button>
                      </div>
                    </div>
                  )}
                </section>

                <section className="p2f-settings-card">
                  <div className="p2f-settings-card-head">
                    <h3 className="p2f-settings-card-title">Legacy 0.4.x Migration</h3>
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                      <button
                        type="button"
                        className="p2f-btn"
                        onClick={() => void handleCopyText(legacySnippet, 'console snippet')}
                      >
                        Copy Snippet
                      </button>
                      <button
                        type="button"
                        className="p2f-btn"
                        onClick={() => void handleCopyText(legacyBookmarklet, 'bookmarklet')}
                      >
                        Copy Bookmarklet
                      </button>
                      {desktop.isDesktop && (
                        <button
                          type="button"
                          className="p2f-btn p2f-btn-primary"
                          disabled={backupBusy}
                          onClick={() => void handleDesktopLegacyImport()}
                        >
                          Import Legacy Folder
                        </button>
                      )}
                    </div>
                  </div>
                  <p className="p2f-settings-note" style={{ margin: 0 }}>
                    Run this snippet in your old 0.4.x browser tab console to download localStorage conversations, trees, and settings without exposing OAuth tokens or API keys.
                  </p>
                  <textarea className="p2f-textarea" readOnly value={legacySnippet} />
                </section>
              </>
            )}

            {/* Tab 4: Desktop & Updates (Desktop only) */}
            {tab === 'desktop' && desktop.isDesktop && (
              <>
                <section className="p2f-settings-card">
                  <div className="p2f-settings-card-head">
                    <h3 className="p2f-settings-card-title">Local Data Directory</h3>
                  </div>
                  <div className="p2f-input-row">
                    <input
                      className="p2f-input mono-num"
                      readOnly
                      value={dataDir || 'Unavailable'}
                    />
                    {dataDir && (
                      <button
                        type="button"
                        className="p2f-btn"
                        onClick={() => void handleCopyText(dataDir, 'data directory')}
                      >
                        Copy
                      </button>
                    )}
                  </div>
                </section>

                <section className="p2f-settings-card">
                  <div className="p2f-settings-card-head">
                    <h3 className="p2f-settings-card-title">Application & DataPack Updates</h3>
                  </div>
                  <div className="p2f-form-grid">
                    <div className="p2f-preview-box">
                      <span className="p2f-field-label">App Binary Update</span>
                      <span className="mono-num" style={{ fontSize: 12 }}>
                        {appUpdateInfo
                          ? appUpdateInfo.available
                            ? `Update available: ${appUpdateInfo.version ?? 'latest'}`
                            : 'Up to date'
                          : 'Not checked'}
                      </span>
                      <div style={{ display: 'flex', gap: 6 }}>
                        <button
                          type="button"
                          className="p2f-btn"
                          disabled={desktopBusy || !desktop.updater}
                          onClick={async () => {
                            if (!desktop.updater) return;
                            setDesktopBusy(true);
                            try {
                              setAppUpdateInfo(await desktop.updater.checkUpdate());
                            } catch (err) {
                              setStatusMsg({
                                kind: 'error',
                                text: err instanceof Error ? err.message : 'App update check failed.',
                              });
                            } finally {
                              setDesktopBusy(false);
                            }
                          }}
                        >
                          {t('checkUpdBtn')}
                        </button>
                        {appUpdateInfo?.available && (
                          <button
                            type="button"
                            className="p2f-btn p2f-btn-primary"
                            disabled={desktopBusy}
                            onClick={async () => {
                              setDesktopBusy(true);
                              try {
                                await desktop.updater?.installAndRestart();
                              } finally {
                                setDesktopBusy(false);
                              }
                            }}
                          >
                            {t('applyUpdBtn')}
                          </button>
                        )}
                      </div>
                    </div>

                    <div className="p2f-preview-box">
                      <span className="p2f-field-label">DataPack ({packVersion ?? 'none'})</span>
                      <span className="mono-num" style={{ fontSize: 12 }}>
                        {packUpdateInfo
                          ? packUpdateInfo.available
                            ? `Pack update: ${packUpdateInfo.version ?? 'latest'}`
                            : 'Up to date'
                          : 'Not checked'}
                      </span>
                      <div style={{ display: 'flex', gap: 6 }}>
                        <button
                          type="button"
                          className="p2f-btn"
                          disabled={desktopBusy || !desktop.packs}
                          onClick={async () => {
                            if (!desktop.packs) return;
                            setDesktopBusy(true);
                            try {
                              setPackUpdateInfo(await desktop.packs.checkUpdate());
                            } catch (err) {
                              setStatusMsg({
                                kind: 'error',
                                text: err instanceof Error ? err.message : 'DataPack check failed.',
                              });
                            } finally {
                              setDesktopBusy(false);
                            }
                          }}
                        >
                          Check Pack
                        </button>
                        {packUpdateInfo?.available && packUpdateInfo.version && (
                          <button
                            type="button"
                            className="p2f-btn p2f-btn-primary"
                            disabled={desktopBusy}
                            onClick={async () => {
                              if (!desktop.packs || !packUpdateInfo.version) return;
                              setDesktopBusy(true);
                              try {
                                await desktop.packs.installUpdate(packUpdateInfo.version);
                                setPackVersion(packUpdateInfo.version);
                                setPackUpdateInfo({ available: false });
                                setStatusMsg({ kind: 'info', text: `Installed DataPack ${packUpdateInfo.version}.` });
                              } finally {
                                setDesktopBusy(false);
                              }
                            }}
                          >
                            Install Pack
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                </section>

                <section className="p2f-settings-card">
                  <div className="p2f-settings-card-head">
                    <h3 className="p2f-settings-card-title">About / LICENSE & NOTICE</h3>
                  </div>
                  <pre className="p2f-about-pre">{LICENSE_SUMMARY}</pre>
                </section>
              </>
            )}
          </div>
        </div>

        <div className="p2f-modal-foot">
          <span className="p2f-settings-note">
            {t('saveShortcutBtn')} · Esc
          </span>
          <div style={{ display: 'flex', gap: 8 }}>
            <button type="button" className="p2f-btn" onClick={() => setModalOpen(false)}>
              {t('cancelBtn')}
            </button>
            <button
              type="button"
              className="p2f-btn p2f-btn-primary"
              onClick={() => void handleSaveAndClose()}
            >
              {t('saveCloseBtn')}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
