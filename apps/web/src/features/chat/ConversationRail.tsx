import { useEffect, useRef, useState } from 'react';
import { createConversationExport } from '@p2f/backup-ts';
import type { ConvMeta, Conversation } from '@p2f/types';
import { useI18n } from '../../i18n/index.js';
import { usePlatform } from '../../platform/PlatformProvider.js';
import { useAppStore } from '../../stores/appStore.js';
import { useChatStore } from '../../stores/chatStore.js';
import { useSettingsStore } from '../../stores/settingsStore.js';
import {
  IconDownload,
  IconPlus,
  IconSettings,
  IconSidebar,
} from '../../components/Icons.js';
import { IconCheck, IconClose, IconEdit, IconTrash } from './chatIcons.js';
import { formatBytesCompact } from './attachments.js';

export interface ConversationRailProps {
  onBeforeSwitch?: () => void;
}

export function ConversationRail({ onBeforeSwitch }: ConversationRailProps) {
  const { lang, t } = useI18n();
  const { storage } = usePlatform();

  const toggleRail = useAppStore((s) => s.toggleRail);
  const setMobilePane = useAppStore((s) => s.setMobilePane);
  const quotaBreakdown = useAppStore((s) => s.quotaBreakdown);
  const setQuotaBreakdown = useAppStore((s) => s.setQuotaBreakdown);
  const setQuotaModalOpen = useAppStore((s) => s.setQuotaModalOpen);

  const conversations = useChatStore((s) => s.conversations);
  const activeConvId = useChatStore((s) => s.activeConvId);
  const isStreaming = useChatStore((s) => s.isStreaming);
  const setConversations = useChatStore((s) => s.setConversations);
  const setActiveConv = useChatStore((s) => s.setActiveConv);

  const setSettingsModalOpen = useSettingsStore((s) => s.setModalOpen);

  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingTitle, setEditingTitle] = useState('');
  const [confirmClearAll, setConfirmClearAll] = useState(false);
  const renameInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    void storage
      .listConversations()
      .then(setConversations)
      .catch(() => {});
  }, [storage, setConversations]);

  useEffect(() => {
    if (editingId && renameInputRef.current) {
      renameInputRef.current.focus();
      renameInputRef.current.select();
    }
  }, [editingId]);

  async function refreshQuotaAndList() {
    try {
      const [list, breakdown] = await Promise.all([
        storage.listConversations(),
        storage.getQuotaBreakdown(),
      ]);
      setConversations(list);
      setQuotaBreakdown(breakdown);
    } catch {
      // Ignore transient storage errors
    }
  }

  function handleNewConversation() {
    if (isStreaming) onBeforeSwitch?.();
    setActiveConv(null, []);
    setMobilePane('chat');
  }

  async function handleSelectConversation(meta: ConvMeta) {
    if (meta.id === activeConvId) {
      setMobilePane('chat');
      return;
    }
    if (isStreaming) onBeforeSwitch?.();
    const full = await storage.getConversation(meta.id);
    setActiveConv(meta.id, full?.messages ?? []);
    setMobilePane('chat');
  }

  function beginRename(meta: ConvMeta) {
    setEditingId(meta.id);
    setEditingTitle(meta.title);
  }

  function cancelRename() {
    setEditingId(null);
    setEditingTitle('');
  }

  async function commitRename(meta: ConvMeta) {
    const trimmed = editingTitle.trim();
    setEditingId(null);
    setEditingTitle('');
    if (!trimmed || trimmed === meta.title) return;

    const full = await storage.getConversation(meta.id);
    const updated: Conversation = full
      ? { ...full, title: trimmed, updatedAt: Date.now() }
      : {
          id: meta.id,
          title: trimmed,
          createdAt: meta.createdAt,
          updatedAt: Date.now(),
          messages: [],
        };
    await storage.saveConversation(updated);
    await refreshQuotaAndList();
  }

  async function handleDeleteConversation(meta: ConvMeta) {
    if (meta.id === activeConvId && isStreaming) onBeforeSwitch?.();
    await storage.deleteConversation(meta.id);
    if (meta.id === activeConvId) {
      setActiveConv(null, []);
    }
    await refreshQuotaAndList();
  }

  async function handleClearAll() {
    if (isStreaming) onBeforeSwitch?.();
    await storage.clearConversations();
    setActiveConv(null, []);
    setConfirmClearAll(false);
    await refreshQuotaAndList();
  }

  async function handleExportConversations() {
    const metas = await storage.listConversations();
    const full: Conversation[] = [];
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
    <aside className="p2f-conv-rail" aria-label={t('wbConversations')}>
      <div className="p2f-conv-rail-head">
        <div className="p2f-brand">
          <span className="p2f-brand-mark">P2F</span>
          <span>PoE2 Foundry</span>
        </div>
        <button
          type="button"
          className="p2f-btn p2f-btn-ghost p2f-btn-icon"
          onClick={toggleRail}
          title={t('wbHistoryPane')}
          aria-label={t('wbHistoryPane')}
        >
          <IconSidebar size={15} />
        </button>
      </div>

      <div className="p2f-conv-rail-actions">
        <button
          type="button"
          className="p2f-btn p2f-btn-primary p2f-btn-block"
          onClick={handleNewConversation}
        >
          <IconPlus size={14} />
          <span>{t('newConv')}</span>
        </button>
      </div>

      <div className="p2f-conv-rail-meta">
        <span>
          {t('wbConversations')} ({conversations.length})
        </span>
        {conversations.length > 0 && !confirmClearAll && (
          <button
            type="button"
            className="p2f-conv-clear-all"
            onClick={() => setConfirmClearAll(true)}
            title={lang === 'en' ? 'Clear all conversations' : '清空全部对话'}
          >
            {t('clear')}
          </button>
        )}
        {confirmClearAll && (
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 2 }}>
            <button
              type="button"
              className="p2f-conv-icon-btn danger"
              onClick={() => void handleClearAll()}
              title={lang === 'en' ? 'Confirm clear all' : '确认清空'}
              aria-label={lang === 'en' ? 'Confirm clear all' : '确认清空'}
            >
              <IconCheck size={12} />
            </button>
            <button
              type="button"
              className="p2f-conv-icon-btn"
              onClick={() => setConfirmClearAll(false)}
              title={t('cancelBtn')}
              aria-label={t('cancelBtn')}
            >
              <IconClose size={12} />
            </button>
          </span>
        )}
      </div>

      <div className="p2f-conv-list">
        {conversations.length === 0 ? (
          <div className="p2f-conv-empty">{t('wbNoConversations')}</div>
        ) : (
          conversations.map((conv) => {
            const isActive = conv.id === activeConvId;
            const isEditing = editingId === conv.id;
            return (
              <div
                key={conv.id}
                className={`p2f-conv-row${isActive ? ' active' : ''}`}
                onDoubleClick={() => beginRename(conv)}
              >
                {isEditing ? (
                  <>
                    <input
                      ref={renameInputRef}
                      type="text"
                      className="p2f-conv-rename-input"
                      value={editingTitle}
                      onChange={(e) => setEditingTitle(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          void commitRename(conv);
                        } else if (e.key === 'Escape') {
                          e.preventDefault();
                          cancelRename();
                        }
                      }}
                      onBlur={() => void commitRename(conv)}
                      aria-label={lang === 'en' ? 'Rename conversation' : '重命名对话'}
                    />
                  </>
                ) : (
                  <>
                    <button
                      type="button"
                      className="p2f-conv-row-main"
                      onClick={() => void handleSelectConversation(conv)}
                      title={conv.title}
                    >
                      <span className="p2f-conv-row-title">{conv.title}</span>
                      {conv.compressed && (
                        <span
                          className="p2f-conv-compressed-badge"
                          title={
                            lang === 'en'
                              ? 'Auto-compressed archive'
                              : lang === 'tw'
                                ? '已自動壓縮存檔'
                                : '已自动压缩存档'
                          }
                        >
                          Z
                        </span>
                      )}
                    </button>
                    <span className="p2f-conv-row-actions">
                      <button
                        type="button"
                        className="p2f-conv-icon-btn"
                        onClick={(e) => {
                          e.stopPropagation();
                          beginRename(conv);
                        }}
                        title={lang === 'en' ? 'Rename' : '重命名'}
                        aria-label={lang === 'en' ? 'Rename' : '重命名'}
                      >
                        <IconEdit size={12} />
                      </button>
                      <button
                        type="button"
                        className="p2f-conv-icon-btn danger"
                        onClick={(e) => {
                          e.stopPropagation();
                          void handleDeleteConversation(conv);
                        }}
                        title={lang === 'en' ? 'Delete' : '删除'}
                        aria-label={lang === 'en' ? 'Delete' : '删除'}
                      >
                        <IconTrash size={12} />
                      </button>
                    </span>
                  </>
                )}
              </div>
            );
          })
        )}
      </div>

      <div className="p2f-rail-footer">
        {quotaBreakdown && (
          <button
            type="button"
            className="p2f-quota-btn"
            onClick={() => setQuotaModalOpen(true)}
            title={
              lang === 'en'
                ? 'Click to manage storage & export'
                : lang === 'tw'
                  ? '點選管理本地儲存與匯出'
                  : '点击管理本地存储与导出'
            }
          >
            <div className="p2f-quota-row">
              <span>{t('wbStorageQuota')}</span>
              <span className="mono-num">
                {formatBytesCompact(quotaBreakdown.totalBytes)} / {quotaPct}%
              </span>
            </div>
            <div className="p2f-quota-bar">
              <div
                className={`p2f-quota-fill${quotaRatio >= 0.8 ? ' warn' : ''}`}
                style={{ transform: `scaleX(${Math.max(0.02, quotaRatio)})` }}
              />
            </div>
            <div className="p2f-quota-row p2f-quota-breakdown mono-num">
              <span>
                {t('wbStorageDetail', {
                  conv: formatBytesCompact(quotaBreakdown.conversationsBytes),
                  builds: formatBytesCompact(quotaBreakdown.buildsBytes),
                  trees: formatBytesCompact(quotaBreakdown.treesBytes),
                })}
              </span>
            </div>
          </button>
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
          onClick={() => setSettingsModalOpen(true)}
        >
          <IconSettings size={14} />
          <span>{t('settingsBtn')}</span>
        </button>
      </div>
    </aside>
  );
}
