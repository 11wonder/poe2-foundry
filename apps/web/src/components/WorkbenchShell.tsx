import { useEffect } from 'react';
import type { AtlasTabId, Lang } from '@p2f/types';
import { createConversationExport } from '@p2f/backup-ts';
import { useI18n } from '../i18n/index.js';
import { usePlatform } from '../platform/PlatformProvider.js';
import {
  useAppStore,
  useChatStore,
  useSettingsStore,
} from '../stores/index.js';
import {
  IconBook,
  IconClock,
  IconDownload,
  IconMessage,
  IconPlus,
  IconSend,
  IconSettings,
  IconSidebar,
} from './Icons.js';

const ATLAS_TABS: Array<{ id: AtlasTabId; key?: keyof ReturnType<typeof useI18n>['dict']['tabs'] }> = [
  { id: 'uniques', key: 'uniques' },
  { id: 'mods', key: 'mods' },
  { id: 'bases', key: 'bases' },
  { id: 'craft', key: 'craft' },
  { id: 'skills', key: 'skills' },
  { id: 'tree', key: 'tree' },
  { id: 'asc', key: 'asc' },
  { id: 'timeless', key: 'timeless' },
  { id: 'anoint', key: 'anoint' },
  { id: 'monsters', key: 'monsters' },
  { id: 'logic', key: 'logic' },
  { id: 'bdcards' },
];

function formatKb(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function WorkbenchShell() {
  const { lang, setLang, dict, t, tabLabel } = useI18n();
  const { storage, transport } = usePlatform();

  const activeTab = useAppStore((s) => s.activeTab);
  const setActiveTab = useAppStore((s) => s.setActiveTab);
  const railOpen = useAppStore((s) => s.railOpen);
  const toggleRail = useAppStore((s) => s.toggleRail);
  const mobilePane = useAppStore((s) => s.mobilePane);
  const setMobilePane = useAppStore((s) => s.setMobilePane);
  const quotaBreakdown = useAppStore((s) => s.quotaBreakdown);
  const quotaWarning = useAppStore((s) => s.quotaWarning);
  const setQuotaWarning = useAppStore((s) => s.setQuotaWarning);

  const conversations = useChatStore((s) => s.conversations);
  const activeConvId = useChatStore((s) => s.activeConvId);
  const setConversations = useChatStore((s) => s.setConversations);
  const setActiveConv = useChatStore((s) => s.setActiveConv);
  const agentMode = useChatStore((s) => s.agentMode);
  const setAgentMode = useChatStore((s) => s.setAgentMode);
  const draft = useChatStore((s) => s.draft);
  const setDraft = useChatStore((s) => s.setDraft);

  const setModalOpen = useSettingsStore((s) => s.setModalOpen);

  useEffect(() => {
    document.title = dict.docTitle;
    document.documentElement.lang =
      lang === 'en' ? 'en' : lang === 'tw' ? 'zh-TW' : 'zh-CN';
  }, [lang, dict.docTitle]);

  useEffect(() => {
    void storage
      .listConversations()
      .then(setConversations)
      .catch(() => {});
  }, [storage, setConversations]);

  async function handleExportConversations() {
    const metas = await storage.listConversations();
    const full = [];
    for (const meta of metas) {
      const conv = await storage.getConversation(meta.id);
      if (conv) full.push(conv);
    }
    const payload = createConversationExport(full);
    const blob = new Blob([JSON.stringify(payload, null, 2)], {
      type: 'application/json',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `p2f-conversations-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
  }

  const quotaRatio =
    quotaBreakdown && quotaBreakdown.limitBytes > 0
      ? Math.min(1, quotaBreakdown.totalBytes / quotaBreakdown.limitBytes)
      : 0;
  const quotaPct = Math.round(quotaRatio * 100);

  return (
    <div
      className={`p2f-shell${railOpen ? '' : ' rail-hidden'}`}
      data-mobile-pane={mobilePane}
    >
      {/* Left Conversation Rail */}
      <aside className="p2f-rail" aria-label={t('wbConversations')}>
        <div className="p2f-rail-header">
          <div className="p2f-brand">
            <span className="p2f-brand-mark">P2F</span>
            <span>PoE2 Foundry</span>
          </div>
          <button
            type="button"
            className="p2f-btn p2f-btn-ghost p2f-btn-icon"
            onClick={toggleRail}
            title={t('wbHistoryPane')}
          >
            <IconSidebar size={15} />
          </button>
        </div>

        <div className="p2f-rail-actions">
          <button
            type="button"
            className="p2f-btn p2f-btn-primary p2f-btn-block"
            onClick={() => setActiveConv(null, [])}
          >
            <IconPlus size={14} />
            <span>{t('newConv')}</span>
          </button>
        </div>

        <div className="p2f-conv-section-label">{t('wbConversations')}</div>

        <div className="p2f-conv-list">
          {conversations.length === 0 ? (
            <div className="p2f-conv-empty">{t('wbNoConversations')}</div>
          ) : (
            conversations.map((conv) => (
              <button
                key={conv.id}
                type="button"
                className={`p2f-conv-item${conv.id === activeConvId ? ' active' : ''}`}
                onClick={async () => {
                  const full = await storage.getConversation(conv.id);
                  setActiveConv(conv.id, full?.messages ?? []);
                  setMobilePane('chat');
                }}
              >
                <span className="p2f-conv-title">{conv.title}</span>
              </button>
            ))
          )}
        </div>

        <div className="p2f-rail-footer">
          {quotaBreakdown && (
            <div className="p2f-quota-meter">
              <div className="p2f-quota-row">
                <span>{t('wbStorageQuota')}</span>
                <span className="mono-num">
                  {formatKb(quotaBreakdown.totalBytes)} / {quotaPct}%
                </span>
              </div>
              <div className="p2f-quota-bar">
                <div
                  className={`p2f-quota-fill${quotaRatio >= 0.8 ? ' warn' : ''}`}
                  style={{ transform: `scaleX(${Math.max(0.02, quotaRatio)})` }}
                />
              </div>
              <div className="p2f-quota-row mono-num">
                <span>
                  {t('wbStorageDetail', {
                    conv: formatKb(quotaBreakdown.conversationsBytes),
                    builds: formatKb(quotaBreakdown.buildsBytes),
                    trees: formatKb(quotaBreakdown.treesBytes),
                  })}
                </span>
              </div>
            </div>
          )}

          <button
            type="button"
            className="p2f-btn p2f-btn-block"
            onClick={() => void handleExportConversations()}
          >
            <IconDownload size={14} />
            <span>{t('wbExportConvs')}</span>
          </button>

          <button
            type="button"
            className="p2f-btn p2f-btn-ghost p2f-btn-block"
            onClick={() => setModalOpen(true)}
          >
            <IconSettings size={14} />
            <span>{t('settingsBtn')}</span>
          </button>
        </div>
      </aside>

      {/* Center AI Workbench Pane */}
      <main className="p2f-chat-pane">
        <header className="p2f-pane-header">
          <div className="p2f-pane-header-left">
            {!railOpen && (
              <button
                type="button"
                className="p2f-btn p2f-btn-ghost p2f-btn-icon"
                onClick={toggleRail}
                title={t('wbHistoryPane')}
              >
                <IconSidebar size={15} />
              </button>
            )}
            <span className="p2f-header-title">{t('defaultConvTitle')}</span>
          </div>

          <div className="p2f-pane-header-right">
            <select
              className="p2f-select"
              aria-label={t('wbChatPane')}
              value={agentMode}
              onChange={(e) => setAgentMode(e.target.value as 'single' | 'multi')}
            >
              <option value="single">{t('singleMode')}</option>
              <option value="multi">{t('multiMode')}</option>
            </select>

            <select
              className="p2f-select mono-num"
              aria-label={t('wbLangLabel')}
              value={lang}
              onChange={(e) => setLang(e.target.value as Lang)}
            >
              <option value="zh">简中</option>
              <option value="tw">繁中</option>
              <option value="en">EN</option>
            </select>
          </div>
        </header>

        {quotaWarning && (
          <div className="p2f-quota-banner" role="alert">
            <div className="p2f-quota-banner-text">
              <span className="p2f-quota-banner-title">
                {t('wbQuotaWarnTitle')}
              </span>
              <span>
                {t('wbQuotaWarnBody', {
                  pct: Math.round(quotaWarning.ratio * 100),
                })}
              </span>
            </div>
            <div style={{ display: 'flex', gap: 6 }}>
              <button
                type="button"
                className="p2f-btn"
                onClick={() => void handleExportConversations()}
              >
                {t('wbExportConvs')}
              </button>
              <button
                type="button"
                className="p2f-btn p2f-btn-ghost"
                onClick={() => setQuotaWarning(null)}
              >
                {t('wbClose')}
              </button>
            </div>
          </div>
        )}

        <div className="p2f-chat-scroll">
          <section className="p2f-welcome">
            <div className="p2f-welcome-eyebrow">
              <span className="p2f-status-dot" />
              <span>{t('wbOfflineReady')}</span>
              <span className="mono-num">({transport.kind})</span>
            </div>
            <h1>{t('welcomeTitle')}</h1>
            <p>{t('welcomeDesc')}</p>
            <div className="p2f-starters">
              {dict.examples.map((prompt) => (
                <button
                  key={prompt}
                  type="button"
                  className="p2f-starter-btn"
                  onClick={() => setDraft(prompt)}
                >
                  {prompt}
                </button>
              ))}
            </div>
          </section>
        </div>

        <footer className="p2f-composer">
          <div className="p2f-composer-box">
            <textarea
              className="p2f-composer-textarea"
              placeholder={t('inputPh')}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
            />
            <div className="p2f-composer-footer">
              <span className="p2f-composer-hint">{t('wbPromptHint')}</span>
              <button type="button" className="p2f-btn p2f-btn-primary">
                <span>{t('send')}</span>
                <IconSend size={14} />
              </button>
            </div>
          </div>
        </footer>
      </main>

      {/* Right PoE2 Compendium & Planner Pane */}
      <section className="p2f-atlas-pane" aria-label={t('atlasTitle')}>
        <header className="p2f-pane-header">
          <span className="p2f-header-title">{t('atlasTitle')}</span>
          <span className="mono-num" style={{ fontSize: 11, color: 'var(--ink-graphite)' }}>
            {activeTab}
          </span>
        </header>

        <nav className="p2f-atlas-tabs" role="tablist">
          {ATLAS_TABS.map((tab) => {
            const label = tab.key ? tabLabel(tab.key) : t('wbLocalBdCards');
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={activeTab === tab.id}
                className={`p2f-atlas-tab${activeTab === tab.id ? ' active' : ''}`}
                onClick={() => setActiveTab(tab.id)}
              >
                {label}
              </button>
            );
          })}
        </nav>

        <div className="p2f-atlas-body">
          <div className="p2f-atlas-card">
            <div className="p2f-atlas-card-head">
              <h2 className="p2f-atlas-card-title">
                {activeTab === 'bdcards' ? t('wbLocalBdCards') : tabLabel(activeTab)}
              </h2>
              <span className="mono-num" style={{ fontSize: 11, color: 'var(--ink-muted)' }}>
                {storage.kind}
              </span>
            </div>
            <p style={{ margin: 0, fontSize: 13, color: 'var(--ink-muted)' }}>
              {t('modsMetaInit')}
            </p>
            <div className="p2f-token-swatches">
              <span className="p2f-swatch">
                <span className="p2f-swatch-dot" style={{ background: 'var(--poe-unique-copper)' }} />
                <span>Unique</span>
              </span>
              <span className="p2f-swatch">
                <span className="p2f-swatch-dot" style={{ background: 'var(--poe-affix-blue)' }} />
                <span>Affix</span>
              </span>
              <span className="p2f-swatch">
                <span className="p2f-swatch-dot" style={{ background: 'var(--poe-gem-verdigris)' }} />
                <span>Gem</span>
              </span>
            </div>
            <div className="p2f-skeleton" style={{ width: '78%' }} />
            <div className="p2f-skeleton" style={{ width: '54%' }} />
          </div>
        </div>
      </section>

      {/* Responsive Single-Column Pane Switcher (<960px) */}
      <nav className="p2f-mobile-nav" aria-label="Pane switcher">
        <button
          type="button"
          className={`p2f-mobile-tab${mobilePane === 'rail' ? ' active' : ''}`}
          onClick={() => setMobilePane('rail')}
        >
          <IconClock size={15} />
          <span>{t('wbHistoryPane')}</span>
        </button>
        <button
          type="button"
          className={`p2f-mobile-tab${mobilePane === 'chat' ? ' active' : ''}`}
          onClick={() => setMobilePane('chat')}
        >
          <IconMessage size={15} />
          <span>{t('wbChatPane')}</span>
        </button>
        <button
          type="button"
          className={`p2f-mobile-tab${mobilePane === 'atlas' ? ' active' : ''}`}
          onClick={() => setMobilePane('atlas')}
        >
          <IconBook size={15} />
          <span>{t('wbAtlasPane')}</span>
        </button>
      </nav>
    </div>
  );
}
