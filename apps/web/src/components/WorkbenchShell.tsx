import { useEffect } from 'react';
import type { AtlasTabId } from '@p2f/types';
import { useI18n } from '../i18n/index.js';
import { usePlatform } from '../platform/PlatformProvider.js';
import { useAppStore } from '../stores/index.js';
import { AtlasPanel } from '../features/atlas/index.js';
import { BdCardsView } from '../features/cards/index.js';
import { ChatPane, ConversationRail } from '../features/chat/index.js';
import { PassivePlannerView } from '../features/planner/index.js';
import { SettingsModal } from '../features/settings/index.js';
import {
  FloatingTooltipPortal,
  QuotaExportModal,
} from '../features/shell/index.js';
import { TimelessWorkbenchView } from '../features/timeless/index.js';
import { IconBook, IconClock, IconMessage } from './Icons.js';

const ATLAS_TABS: Array<{
  id: AtlasTabId;
  key?: keyof ReturnType<typeof useI18n>['dict']['tabs'];
}> = [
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

export function WorkbenchShell() {
  const { lang, dict, t, tabLabel } = useI18n();
  const { storage } = usePlatform();

  const activeTab = useAppStore((s) => s.activeTab);
  const setActiveTab = useAppStore((s) => s.setActiveTab);
  const railOpen = useAppStore((s) => s.railOpen);
  const atlasFullscreen = useAppStore((s) => s.atlasFullscreen);
  const toggleAtlasFullscreen = useAppStore((s) => s.toggleAtlasFullscreen);
  const mobilePane = useAppStore((s) => s.mobilePane);
  const setMobilePane = useAppStore((s) => s.setMobilePane);
  const quotaWarning = useAppStore((s) => s.quotaWarning);
  const setQuotaWarning = useAppStore((s) => s.setQuotaWarning);
  const setQuotaModalOpen = useAppStore((s) => s.setQuotaModalOpen);
  const setQuotaBreakdown = useAppStore((s) => s.setQuotaBreakdown);

  useEffect(() => {
    document.title = dict.docTitle;
    document.documentElement.lang =
      lang === 'en' ? 'en' : lang === 'tw' ? 'zh-TW' : 'zh-CN';
  }, [lang, dict.docTitle]);

  useEffect(() => {
    void storage
      .getQuotaBreakdown()
      .then(setQuotaBreakdown)
      .catch(() => {});
    if (!storage.onQuotaWarning) return;
    return storage.onQuotaWarning((warning) => {
      setQuotaBreakdown(warning.breakdown);
      setQuotaWarning(warning);
    });
  }, [storage, setQuotaBreakdown, setQuotaWarning]);

  const shellClass = [
    'p2f-shell',
    railOpen ? '' : 'rail-hidden',
    atlasFullscreen ? 'atlas-fullscreen' : '',
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <div className={shellClass} data-mobile-pane={mobilePane}>
      {/* Left Conversation Rail */}
      <ConversationRail />

      {/* Center AI Workbench Pane */}
      <main className="p2f-chat-pane">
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
                className="p2f-btn p2f-btn-primary"
                onClick={() => setQuotaModalOpen(true)}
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
        <ChatPane />
      </main>

      {/* Right PoE2 Compendium, Planner, Timeless & BD Cards Pane */}
      <section className="p2f-atlas-pane" aria-label={t('atlasTitle')}>
        <header className="p2f-pane-header">
          <div className="p2f-pane-header-left">
            <span className="p2f-header-title">{t('atlasTitle')}</span>
          </div>
          <div className="p2f-pane-header-right">
            <button
              type="button"
              className="p2f-btn p2f-btn-ghost"
              onClick={toggleAtlasFullscreen}
            >
              {atlasFullscreen
                ? lang === 'en'
                  ? 'Exit Full'
                  : lang === 'tw'
                    ? '退出全屏'
                    : '退出全屏'
                : lang === 'en'
                  ? 'Expand'
                  : lang === 'tw'
                    ? '展開'
                    : '展开'}
            </button>
          </div>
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

        <div className="p2f-atlas-body-full">
          {activeTab === 'tree' ? (
            <PassivePlannerView />
          ) : activeTab === 'timeless' ? (
            <TimelessWorkbenchView />
          ) : activeTab === 'bdcards' ? (
            <BdCardsView />
          ) : (
            <AtlasPanel activeTab={activeTab} />
          )}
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

      {/* Global Portals & Modals */}
      <FloatingTooltipPortal />
      <QuotaExportModal />
      <SettingsModal />
    </div>
  );
}
