import { useEffect, useRef, useState } from 'react';
import type { ConvMeta, Conversation } from '@p2f/types';
import { useI18n } from '../../i18n/index.js';
import { usePlatform } from '../../platform/PlatformProvider.js';
import { useAppStore } from '../../stores/appStore.js';
import { useChatStore } from '../../stores/chatStore.js';
import { useSettingsStore } from '../../stores/settingsStore.js';
import {
  IconConvBubble,
  IconLayers,
  IconPlus,
  IconSettings,
  IconSidebar,
} from '../../components/Icons.js';
import { IconCheck, IconClose, IconEdit, IconTrash } from './chatIcons.js';

export interface ConversationRailProps {
  onBeforeSwitch?: () => void;
}

export function ConversationRail({ onBeforeSwitch }: ConversationRailProps) {
  const { lang, t } = useI18n();
  const { storage, transport } = usePlatform();

  const toggleRail = useAppStore((s) => s.toggleRail);
  const setMobilePane = useAppStore((s) => s.setMobilePane);

  const conversations = useChatStore((s) => s.conversations);
  const activeConvId = useChatStore((s) => s.activeConvId);
  const isStreaming = useChatStore((s) => s.isStreaming);
  const setConversations = useChatStore((s) => s.setConversations);
  const setActiveConv = useChatStore((s) => s.setActiveConv);

  const setSettingsModalOpen = useSettingsStore((s) => s.setModalOpen);
  const activeModel = useSettingsStore((s) => s.settings.model);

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

  async function refreshList() {
    try {
      const list = await storage.listConversations();
      setConversations(list);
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
    await refreshList();
  }

  async function handleDeleteConversation(meta: ConvMeta) {
    if (meta.id === activeConvId && isStreaming) onBeforeSwitch?.();
    await storage.deleteConversation(meta.id);
    if (meta.id === activeConvId) {
      setActiveConv(null, []);
    }
    await refreshList();
  }

  async function handleClearAll() {
    if (isStreaming) onBeforeSwitch?.();
    await storage.clearConversations();
    setActiveConv(null, []);
    setConfirmClearAll(false);
    await refreshList();
  }

  return (
    <aside className="p2f-conv-rail" aria-label={t('wbConversations')}>
      <div className="p2f-conv-rail-head">
        <div className="p2f-brand">
          <img
            className="p2f-brand-logo"
            src={transport.assetUrl('/assets/p2f-icon-embossed.jpg')}
            alt="P2F"
          />
          <span>PoE2 Foundry</span>
        </div>
        <button
          type="button"
          className="p2f-btn p2f-btn-ghost p2f-btn-icon p2f-rail-collapse-btn"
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
          className="p2f-btn p2f-btn-block p2f-new-conv-btn"
          onClick={handleNewConversation}
        >
          <IconPlus size={16} />
          <span>{t('newConv')}</span>
        </button>
      </div>

      <div className="p2f-conv-rail-meta">
        <span>{t('wbConversations')}</span>
        <span className="p2f-conv-meta-right">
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
          <small className="p2f-conv-count">{conversations.length}</small>
        </span>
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
                      <IconConvBubble size={15} className="p2f-conv-bubble-ic" />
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
        <button
          type="button"
          className="p2f-btn p2f-btn-ghost p2f-btn-block p2f-settings-trigger"
          onClick={() => setSettingsModalOpen(true)}
        >
          <IconSettings size={16} />
          <span>{t('settingsBtn')}</span>
        </button>
        {activeModel && (
          <div className="p2f-model-badge mono-num" title={activeModel}>
            <IconLayers size={14} className="p2f-model-ic" />
            <span className="p2f-model-text">{activeModel}</span>
          </div>
        )}
      </div>
    </aside>
  );
}
