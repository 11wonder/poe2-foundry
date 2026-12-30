import { useEffect, useRef, useState } from 'react';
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

const PRIMARY_ATLAS_TABS: Array<{
  id: AtlasTabId;
  key: keyof ReturnType<typeof useI18n>['dict']['tabs'];
}> = [
  { id: 'uniques', key: 'uniques' },
  { id: 'tree', key: 'tree' },
  { id: 'skills', key: 'skills' },
  { id: 'asc', key: 'asc' },
  { id: 'timeless', key: 'timeless' },
];

const SECONDARY_ATLAS_TABS: Array<{
  id: AtlasTabId;
  key: keyof ReturnType<typeof useI18n>['dict']['tabs'];
}> = [
  { id: 'mods', key: 'mods' },
  { id: 'bases', key: 'bases' },
  { id: 'craft', key: 'craft' },
  { id: 'anoint', key: 'anoint' },
  { id: 'monsters', key: 'monsters' },
  { id: 'logic', key: 'logic' },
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
  const setQuotaModalOpen = useAppStore((s) => s.setQuotaModalOpen);
  const setQuotaBreakdown = useAppStore((s) => s.setQuotaBreakdown);
  const [moreOpen, setMoreOpen] = useState(false);
  const moreRef = useRef<HTMLDivElement | null>(null);

  const isSecondaryActive = SECONDARY_ATLAS_TABS.some((tItem) => tItem.id === activeTab);

  useEffect(() => {
    if (!moreOpen) return;
    const onDocClick = (ev: MouseEvent) => {
      if (moreRef.current && !moreRef.current.contains(ev.target as Node)) {
        setMoreOpen(false);
      }
    };
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') setMoreOpen(false);
    };
    document.addEventListener('mousedown', onDocClick);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onDocClick);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [moreOpen]);

  useEffect(() => {
    document.title = dict.docTitle;
    document.documentElement.lang =
      lang === 'en' ? 'en' : lang === 'tw' ? 'zh-TW' : 'zh-CN';
  }, [lang, dict.docTitle]);

  useEffect(() => {
    if (storage.kind !== 'localStorage') return;
    void storage
      .getQuotaBreakdown()
      .then(setQuotaBreakdown)
      .catch(() => {});
    if (!storage.onQuotaWarning) return;
    return storage.onQuotaWarning((warning) => {
      setQuotaBreakdown(warning.breakdown);
      setQuotaModalOpen(true);
    });
  }, [storage, setQuotaBreakdown, setQuotaModalOpen]);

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
        <ChatPane />
      </main>

      {/* Right PoE2 Compendium, Planner, Timeless & BD Cards Pane */}
      <section className="p2f-atlas-pane" aria-label={t('atlasTitle')}>
        <header className="p2f-pane-header p2f-atlas-header-top">
          <div className="p2f-pane-header-left">
            <span className="p2f-atlas-title-icon" aria-hidden="true">
              <IconBook size={15} />
            </span>
            <span className="p2f-header-title p2f-atlas-title-text">{t('atlasTitle')}</span>
          </div>
          <div className="p2f-pane-header-right p2f-atlas-header-actions">
            <button
              type="button"
              className={`p2f-btn p2f-btn-ghost p2f-bdcards-btn${activeTab === 'bdcards' ? ' active' : ''}`}
              onClick={() => setActiveTab('bdcards')}
            >
              <IconBook size={14} />
              <span>{t('wbLocalBdCards')}</span>
            </button>
            <button
              type="button"
              className="p2f-btn p2f-btn-ghost p2f-btn-icon"
              onClick={toggleAtlasFullscreen}
              title={
                atlasFullscreen
                  ? lang === 'en'
                    ? 'Exit fullscreen'
                    : '退出全屏'
                  : lang === 'en'
                    ? 'Expand'
                    : '展开'
              }
              aria-label={atlasFullscreen ? 'Exit fullscreen' : 'Expand atlas'}
            >
              <svg
                width="15"
                height="15"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                {atlasFullscreen ? (
                  <path d="M4 14h6v6M20 10h-6V4M14 10l7-7M10 14l-7 7" />
                ) : (
                  <path d="M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7" />
                )}
              </svg>
            </button>
          </div>
        </header>

        <nav className="p2f-atlas-tabs" role="tablist">
          <div className="p2f-atlas-tabs-primary">
            {PRIMARY_ATLAS_TABS.map((tab) => (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={activeTab === tab.id}
                className={`p2f-atlas-tab${activeTab === tab.id ? ' active' : ''}`}
                onClick={() => {
                  setMoreOpen(false);
                  setActiveTab(tab.id);
                }}
              >
                {tabLabel(tab.key)}
              </button>
            ))}
          </div>

          <div className="p2f-more-wrap" ref={moreRef}>
            <button
              type="button"
              className={`p2f-btn p2f-btn-ghost p2f-btn-icon p2f-more-btn${isSecondaryActive || moreOpen ? ' active' : ''}`}
              aria-haspopup="menu"
              aria-expanded={moreOpen}
              aria-label={lang === 'en' ? 'More sections' : '更多分类'}
              onClick={() => setMoreOpen((v) => !v)}
            >
              <svg
                width="18"
                height="18"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.6"
                strokeLinecap="round"
                aria-hidden="true"
              >
                <path d="M5 12h.01M12 12h.01M19 12h.01" />
              </svg>
            </button>
            {moreOpen && (
              <div className="p2f-more-menu" role="menu">
                {SECONDARY_ATLAS_TABS.map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    role="menuitem"
                    className={`p2f-more-item${activeTab === tab.id ? ' active' : ''}`}
                    onClick={() => {
                      setMoreOpen(false);
                      setActiveTab(tab.id);
                    }}
                  >
                    {tabLabel(tab.key)}
                  </button>
                ))}
              </div>
            )}
          </div>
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
