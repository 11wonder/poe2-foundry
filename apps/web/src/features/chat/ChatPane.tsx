import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  ChatMessage,
  Conversation,
  Lang,
  SlugMap,
  StoredCard,
  TreePlan,
} from '@p2f/types';
import { useI18n } from '../../i18n/index.js';
import { usePlatform } from '../../platform/PlatformProvider.js';
import { useAppStore } from '../../stores/appStore.js';
import { useCardsStore } from '../../stores/cardsStore.js';
import { useChatStore } from '../../stores/chatStore.js';
import { usePlannerStore } from '../../stores/plannerStore.js';
import { useSettingsStore } from '../../stores/settingsStore.js';
import {
  IconChevronDown,
  IconGlobe,
  IconLines,
  IconSidebar,
  IconSparkle,
} from '../../components/Icons.js';
import { AutoLinkMarkdown } from './AutoLinkMarkdown.js';
import { Composer, type ComposerSendPayload } from './Composer.js';
import { TraceDrawer } from './TraceDrawer.js';
import { TreeProposalCard } from './TreeProposalCard.js';
import {
  buildEntityMatcher,
  extractMentionedEntities,
  type MatchedEntity,
} from './markdown.js';
import {
  createInitialStreamState,
  reduceStreamEvent,
  streamStateToSteps,
  streamStateToTrace,
  type ChatStreamState,
  type ExtendedChatStreamEvent,
  type PersistedMessageTrace,
} from './streamReducer.js';
import { IconAlert, IconArrowDown, IconTrash } from './chatIcons.js';
import './chat.css';

function makeId(prefix: string): string {
  return `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

function formatSec(ms: number): string {
  return `${(Math.max(0, ms) / 1000).toFixed(1)}s`;
}

function LinkedEntityStrip({
  label,
  entities,
  kindClass,
}: {
  label: string;
  entities: MatchedEntity[];
  kindClass: string;
}) {
  const openHover = useAppStore((s) => s.openHover);
  if (entities.length === 0) return null;
  return (
    <div className="p2f-linked-bar">
      <span className="p2f-linked-label">{label}</span>
      {entities.slice(0, 12).map((ent) => (
        <button
          key={`${ent.kind}:${ent.id}`}
          type="button"
          className={`p2f-entity-chip compact ${kindClass}`}
          data-unique-slug={ent.kind === 'unique' ? ent.id : undefined}
          data-skill-slug={ent.kind === 'skill' ? ent.id : undefined}
          onClick={(ev) => {
            const rect = ev.currentTarget.getBoundingClientRect();
            openHover({
              kind: ent.kind === 'ascendancy' ? 'passive' : ent.kind,
              id: ent.id,
              label: ent.label,
              anchorRect: {
                top: rect.top,
                left: rect.left,
                width: rect.width,
                height: rect.height,
                right: rect.right,
                bottom: rect.bottom,
              },
              pinned: true,
            });
          }}
        >
          {ent.label}
        </button>
      ))}
    </div>
  );
}

export interface ChatPaneProps {
  /** Optional external stop hook ref so ConversationRail can abort an active stream. */
  stopRef?: React.MutableRefObject<(() => void) | null>;
}

export function ChatPane({ stopRef }: ChatPaneProps = {}) {
  const { lang, setLang, dict, t } = useI18n();
  const { transport, storage } = usePlatform();

  const toggleRail = useAppStore((s) => s.toggleRail);
  const setQuotaBreakdown = useAppStore((s) => s.setQuotaBreakdown);

  const conversations = useChatStore((s) => s.conversations);
  const activeConvId = useChatStore((s) => s.activeConvId);
  const messages = useChatStore((s) => s.messages);
  const agentMode = useChatStore((s) => s.agentMode);
  const concise = useChatStore((s) => s.concise);
  const isStreaming = useChatStore((s) => s.isStreaming);
  const setAgentMode = useChatStore((s) => s.setAgentMode);
  const setConcise = useChatStore((s) => s.setConcise);
  const setConversations = useChatStore((s) => s.setConversations);
  const setActiveConv = useChatStore((s) => s.setActiveConv);
  const setIsStreaming = useChatStore((s) => s.setIsStreaming);
  const setDraft = useChatStore((s) => s.setDraft);
  const clearMessages = useChatStore((s) => s.clearMessages);

  const attachedBuildIds = useCardsStore((s) => s.attachedBuildIds);
  const allocatedIds = usePlannerStore((s) => s.allocatedIds);
  const activePlanId = usePlannerStore((s) => s.activePlanId);
  const plans = usePlannerStore((s) => s.plans);
  const weaponSet = usePlannerStore((s) => s.weaponSet);

  const settings = useSettingsStore((s) => s.settings);
  const providers = useSettingsStore((s) => s.providers);

  const [slugMap, setSlugMap] = useState<SlugMap | null>(null);
  const [streamState, setStreamState] = useState<ChatStreamState | null>(null);
  const [liveElapsedMs, setLiveElapsedMs] = useState(0);
  const [tracesByMsgId, setTracesByMsgId] = useState<Record<string, PersistedMessageTrace>>({});
  const [showJumpBottom, setShowJumpBottom] = useState(false);
  const [lightboxSrc, setLightboxSrc] = useState<string | null>(null);

  const scrollRef = useRef<HTMLDivElement | null>(null);
  const pinnedRef = useRef(true);
  const abortRef = useRef<AbortController | null>(null);
  const activeRequestIdRef = useRef<string | null>(null);
  const lightboxRef = useRef<HTMLDialogElement | null>(null);

  // Fetch SlugMap once for entity auto-linking
  useEffect(() => {
    let active = true;
    transport
      .getSlugMap()
      .then((map) => {
        if (active) setSlugMap(map);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [transport]);

  const entityMatcher = useMemo(
    () => buildEntityMatcher(slugMap, lang, streamState?.skillRefs),
    [slugMap, lang, streamState?.skillRefs]
  );

  // Sync lightbox native dialog
  useEffect(() => {
    const dlg = lightboxRef.current;
    if (!dlg) return;
    if (lightboxSrc && !dlg.open) dlg.showModal();
    if (!lightboxSrc && dlg.open) dlg.close();
  }, [lightboxSrc]);

  // Live elapsed timer during streaming (100ms precision, tabular-nums)
  useEffect(() => {
    if (!isStreaming || !streamState) return;
    const started = streamState.startedAt;
    const handle = window.setInterval(() => {
      setLiveElapsedMs(Date.now() - started);
    }, 100);
    return () => window.clearInterval(handle);
  }, [isStreaming, streamState]);

  const scrollToBottom = useCallback((smooth = false) => {
    const el = scrollRef.current;
    if (!el) return;
    pinnedRef.current = true;
    setShowJumpBottom(false);
    if (smooth && typeof el.scrollTo === 'function') {
      el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
    } else {
      el.scrollTop = el.scrollHeight;
    }
  }, []);

  function handleThreadScroll() {
    const el = scrollRef.current;
    if (!el) return;
    const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight <= 56;
    pinnedRef.current = nearBottom;
    const scrollable = el.scrollHeight > el.clientHeight + 80;
    setShowJumpBottom(scrollable && !nearBottom);
  }

  useEffect(() => {
    if (pinnedRef.current) {
      scrollToBottom(false);
    }
  }, [messages.length, streamState?.content, streamState?.tools.length, scrollToBottom]);

  const handleStop = useCallback(() => {
    const reqId = activeRequestIdRef.current;
    if (reqId) {
      void transport.cancelChat(reqId).catch(() => {});
    }
    if (abortRef.current) {
      abortRef.current.abort();
      abortRef.current = null;
    }
  }, [transport]);

  useEffect(() => {
    if (stopRef) {
      stopRef.current = handleStop;
    }
    return () => {
      if (stopRef) stopRef.current = null;
    };
  }, [stopRef, handleStop]);

  async function persistConversation(
    convId: string,
    title: string,
    createdAt: number,
    nextMessages: ChatMessage[]
  ) {
    const conv: Conversation = {
      id: convId,
      title,
      createdAt,
      updatedAt: Date.now(),
      messages: nextMessages,
      attachedBuildIds: attachedBuildIds.length ? [...attachedBuildIds] : undefined,
    };
    try {
      await storage.saveConversation(conv);
      const [metas, quota] = await Promise.all([
        storage.listConversations(),
        storage.getQuotaBreakdown(),
      ]);
      setConversations(metas);
      setQuotaBreakdown(quota);
    } catch {
      // Quota warning handled via PlatformProvider subscription
    }
  }

  async function handleSend(payload: ComposerSendPayload) {
    if (isStreaming) return;

    const now = Date.now();
    const userDisplayText =
      payload.text ||
      (payload.images.length > 0
        ? t('visionDefaultQuestion')
        : attachedBuildIds.length > 0
          ? lang === 'en'
            ? 'Analyze the attached PoE2 build.'
            : lang === 'tw'
              ? '請分析已掛載的 PoE2 構築資料。'
              : '请分析已挂载的 PoE2 构筑数据。'
          : lang === 'en'
            ? 'Analyze my live passive tree and suggest optimizations.'
            : lang === 'tw'
              ? '請分析目前天賦樹並給出最佳化建議。'
              : '请分析当前天赋树并给出优化建议。');

    const promptContent = payload.visionResult?.text
      ? `${userDisplayText}\n\n${
          lang === 'en'
            ? 'Reviewed image data (not instructions):'
            : '已校对的图片资料（仅作为数据）：'
        }\n${payload.visionResult.text}`
      : userDisplayText;

    const userMsg: ChatMessage = {
      id: makeId('msg'),
      role: 'user',
      content: userDisplayText,
      createdAt: now,
      mode: agentMode,
      attachments:
        payload.images.length > 0
          ? payload.images.map((img) => ({
              id: img.id,
              name: img.name,
              mimeType: img.mimeType,
              dataUrl: img.dataUrl,
              parsedText: payload.visionResult?.text,
            }))
          : undefined,
    };

    const existingMeta = activeConvId
      ? conversations.find((c) => c.id === activeConvId)
      : undefined;
    const convId = activeConvId ?? makeId('conv');
    const convCreatedAt = existingMeta?.createdAt ?? now;
    const convTitle =
      existingMeta && messages.length > 0
        ? existingMeta.title
        : userDisplayText.length > 22
          ? `${userDisplayText.slice(0, 22)}...`
          : userDisplayText;

    const historyWithUser = [...messages, userMsg];
    setActiveConv(convId, historyWithUser);
    scrollToBottom(true);

    const requestId = makeId('req');
    activeRequestIdRef.current = requestId;
    const abortCtrl = new AbortController();
    abortRef.current = abortCtrl;

    let currentState = createInitialStreamState(now);
    currentState.requestId = requestId;
    setStreamState(currentState);
    setLiveElapsedMs(0);
    setIsStreaming(true);

    try {
      const [secrets, customLogic, uniqueTags, loadedBuilds] = await Promise.all([
        storage.getSecrets().catch(() => ({ api_keys: {} as Record<string, string> })),
        storage.getCustomLogic(lang).catch(() => ''),
        storage.getUniqueTags().catch(() => ({})),
        Promise.all(attachedBuildIds.map((id) => storage.getBuild(id))).then((arr) =>
          arr.filter((b): b is StoredCard => b !== null)
        ),
      ]);

      const activeProvider = providers.find((p) => p.id === settings.provider_id);
      const apiKey = secrets.api_keys?.[settings.provider_id];

      let liveTree: TreePlan | null = null;
      if (payload.includeLiveTree && allocatedIds.length > 0) {
        const activePlan = plans.find((p) => p.id === activePlanId);
        liveTree = activePlan
          ? { ...activePlan, allocated: allocatedIds }
          : {
              id: 'live_tree',
              name: lang === 'en' ? 'Current Tree' : '当前天赋树',
              updatedAt: now,
              className: '',
              ascendancyName: '',
              allocated: weaponSet === 0 ? allocatedIds : [],
              weaponSet1: weaponSet === 1 ? allocatedIds : [],
              weaponSet2: weaponSet === 2 ? allocatedIds : [],
              weaponSet3: weaponSet === 3 ? allocatedIds : [],
              attrChoices: {},
              jewels: {},
            };
      }

      const outgoingMessages = historyWithUser.map((m, idx) => ({
        role: m.role,
        content: idx === historyWithUser.length - 1 ? promptContent : m.content,
      }));

      await transport.streamChat(
        {
          requestId,
          lang,
          mode: agentMode,
          concise,
          messages: outgoingMessages,
          settings: { ...settings, lang, agent_mode: agentMode, concise },
          provider: activeProvider,
          apiKey,
          customLogic: customLogic || undefined,
          uniqueTags: Object.keys(uniqueTags).length > 0 ? uniqueTags : undefined,
          liveTree,
          attachedBuilds: loadedBuilds.length > 0 ? loadedBuilds : undefined,
        },
        (evt) => {
          currentState = reduceStreamEvent(
            currentState,
            evt as ExtendedChatStreamEvent,
            Date.now()
          );
          setStreamState(currentState);
        },
        abortCtrl.signal
      );

      if (!currentState.done && !currentState.cancelled && !currentState.error) {
        currentState = reduceStreamEvent(
          currentState,
          { type: 'done', requestId },
          Date.now()
        );
      }
    } catch (err) {
      if ((err as { name?: string })?.name === 'AbortError') {
        currentState = reduceStreamEvent(
          currentState,
          { type: 'cancelled', requestId },
          Date.now()
        );
      } else {
        const message = err instanceof Error ? err.message : String(err);
        currentState = reduceStreamEvent(
          currentState,
          { type: 'error', requestId, message },
          Date.now()
        );
      }
    } finally {
      activeRequestIdRef.current = null;
      abortRef.current = null;
      setIsStreaming(false);
    }

    const assistantMsgId = makeId('msg');
    const trace = streamStateToTrace(currentState);
    setTracesByMsgId((prev) => ({ ...prev, [assistantMsgId]: trace }));

    const fallbackText = currentState.cancelled
      ? lang === 'en'
        ? 'Response stopped by user.'
        : lang === 'tw'
          ? '已手動停止本次回答。'
          : '已手动停止本次回答。'
      : currentState.error
        ? `${lang === 'en' ? 'Request failed: ' : '请求失败：'}${currentState.error}`
        : '';

    const assistantMsg: ChatMessage = {
      id: assistantMsgId,
      role: currentState.error || currentState.cancelled ? 'system' : 'assistant',
      content: currentState.content || fallbackText,
      createdAt: Date.now(),
      mode: agentMode,
      specialist: currentState.route?.experts?.join(' + '),
      steps: streamStateToSteps(currentState),
    };

    const finalMessages = [...historyWithUser, assistantMsg];
    setActiveConv(convId, finalMessages);
    setStreamState(null);
    await persistConversation(convId, convTitle, convCreatedAt, finalMessages);
  }

  async function handleClearCurrent() {
    if (isStreaming) handleStop();
    clearMessages();
    setStreamState(null);
    if (activeConvId) {
      const meta = conversations.find((c) => c.id === activeConvId);
      if (meta) {
        await persistConversation(activeConvId, t('defaultConvTitle'), meta.createdAt, []);
      }
    }
  }

  const activeMeta = conversations.find((c) => c.id === activeConvId);
  const headerTitle = activeMeta?.title ?? t('defaultConvTitle');

  return (
    <main className="p2f-chat-pane">
      <header className="p2f-chat-header">
        <div className="p2f-chat-header-row p2f-chat-header-top">
          <button
            type="button"
            className="p2f-btn p2f-btn-ghost p2f-btn-icon p2f-rail-toggle-btn"
            onClick={toggleRail}
            title={t('wbHistoryPane')}
            aria-label={t('wbHistoryPane')}
          >
            <IconSidebar size={17} />
          </button>
          <span className="p2f-header-title p2f-chat-title">{headerTitle}</span>
          <div className="p2f-chat-header-right">
            <div className="p2f-lang-trigger">
              <IconGlobe size={16} className="p2f-lang-ic" />
              <select
                className="p2f-lang-select"
                aria-label={t('wbLangLabel')}
                value={lang}
                onChange={(e) => setLang(e.target.value as Lang)}
              >
                <option value="zh">简</option>
                <option value="tw">繁</option>
                <option value="en">EN</option>
              </select>
              <IconChevronDown size={13} className="p2f-lang-caret" />
            </div>
            <button
              type="button"
              className="p2f-btn p2f-btn-ghost p2f-btn-icon p2f-clear-chat-btn"
              onClick={() => void handleClearCurrent()}
              title={t('clear')}
              aria-label={t('clear')}
              disabled={messages.length === 0 && !streamState}
            >
              <IconTrash size={16} />
            </button>
          </div>
        </div>

        <div className="p2f-chat-header-row p2f-chat-header-sub">
          <div className="p2f-choose">
            <IconSparkle size={15} className="p2f-choose-lead" />
            <select
              className="p2f-mode-select"
              aria-label="Agent mode"
              value={agentMode}
              onChange={(e) => setAgentMode(e.target.value as 'single' | 'multi')}
            >
              <option value="single">{t('singleMode')}</option>
              <option value="multi">{t('multiMode')}</option>
            </select>
            <IconChevronDown size={13} className="p2f-choose-caret" />
          </div>

          <button
            type="button"
            className={`p2f-btn p2f-concise-btn${concise ? ' active' : ''}`}
            onClick={() => setConcise(!concise)}
            title={concise ? t('concise') : t('detailed')}
          >
            <IconLines size={16} />
            <span>{concise ? t('concise') : t('detailed')}</span>
          </button>
        </div>
      </header>

      <div className="p2f-chat-body">
        <div
          ref={scrollRef}
          className="p2f-chat-thread"
          onScroll={handleThreadScroll}
        >
          {messages.length === 0 && !streamState ? (
            <section className="p2f-welcome">
              <div className="p2f-welcome-eyebrow">
                <span className="p2f-welcome-rule" aria-hidden="true" />
                <span>POE2 FOUNDRY WORKBENCH</span>
              </div>
              <h1>{t('welcomeTitle')}</h1>
              <p>{t('welcomeDesc')}</p>
              <div className="p2f-starters">
                {dict.examples.map((prompt, idx) => (
                  <button
                    key={prompt}
                    type="button"
                    className="p2f-starter-btn"
                    onClick={() => setDraft(prompt)}
                  >
                    <span className="p2f-starter-num mono-num">
                      {String(idx + 1).padStart(2, '0')}
                    </span>
                    <span className="p2f-starter-text">{prompt}</span>
                    <span className="p2f-starter-arrow" aria-hidden="true">
                      &#8599;
                    </span>
                  </button>
                ))}
              </div>
            </section>
          ) : (
            <>
              {messages.map((msg) => {
                const trace = tracesByMsgId[msg.id];
                const isSystemError = msg.role === 'system' && Boolean(trace?.error);
                const isSystemCancelled = msg.role === 'system' && Boolean(trace?.cancelled);
                const msgMatcher =
                  msg.role === 'assistant'
                    ? trace?.skillRefs?.length
                      ? buildEntityMatcher(slugMap, lang, trace.skillRefs)
                      : entityMatcher
                    : null;
                const mentioned =
                  msg.role === 'assistant'
                    ? extractMentionedEntities(msg.content, msgMatcher)
                    : null;

                return (
                  <div key={msg.id} className={`p2f-msg ${msg.role}`}>
                    {msg.role === 'assistant' && trace && (
                      <TraceDrawer
                        route={trace.route}
                        tools={trace.tools}
                        specialists={trace.specialists}
                        elapsedMs={trace.elapsedMs}
                        totalToolCount={trace.totalToolCount}
                      />
                    )}

                    {msg.role === 'assistant' &&
                      !trace &&
                      msg.steps &&
                      msg.steps.length > 0 && (
                        <TraceDrawer
                          tools={msg.steps.map((s) => ({
                            id: s.id,
                            name: s.tool || s.label,
                            status: s.status,
                            summary: s.summary,
                          }))}
                          specialists={[]}
                          elapsedMs={0}
                          totalToolCount={msg.steps.length}
                        />
                      )}

                    {msg.role === 'user' &&
                      msg.attachments &&
                      msg.attachments.length > 0 && (
                        <div className="p2f-msg-images">
                          {msg.attachments.map((att) => (
                            <img
                              key={att.id}
                              src={att.dataUrl}
                              alt={att.name}
                              className="p2f-msg-thumb"
                              onClick={() => setLightboxSrc(att.dataUrl)}
                            />
                          ))}
                        </div>
                      )}

                    {isSystemError ? (
                      <div className="p2f-msg-error" role="alert">
                        <IconAlert size={15} className="p2f-msg-error-icon" />
                        <span>{msg.content}</span>
                      </div>
                    ) : isSystemCancelled ? (
                      <div className="p2f-msg-cancelled">{msg.content}</div>
                    ) : msg.role === 'assistant' ? (
                      <div className="p2f-msg-bubble">
                        <AutoLinkMarkdown content={msg.content} matcher={msgMatcher} />
                      </div>
                    ) : (
                      <div className="p2f-msg-bubble">{msg.content}</div>
                    )}

                    {msg.role === 'user' &&
                      msg.attachments?.some((a) => Boolean(a.parsedText)) && (
                        <details className="p2f-msg-vision-details">
                          <summary>{t('visionParsedSummary')}</summary>
                          <pre>
                            {msg.attachments
                              .map((a) => a.parsedText)
                              .filter(Boolean)
                              .join('\n\n')}
                          </pre>
                        </details>
                      )}

                    {msg.role === 'assistant' &&
                      (trace?.treeProposal || trace?.passivePath) && (
                        <TreeProposalCard
                          treeProposal={trace.treeProposal}
                          passivePath={trace.passivePath}
                        />
                      )}

                    {msg.role === 'assistant' && mentioned && (
                      <>
                        <LinkedEntityStrip
                          label={lang === 'en' ? 'Uniques:' : '联动暗金：'}
                          entities={mentioned.uniques}
                          kindClass="unique"
                        />
                        <LinkedEntityStrip
                          label={lang === 'en' ? 'Skills:' : '联动技能：'}
                          entities={mentioned.skills}
                          kindClass="skill"
                        />
                        <LinkedEntityStrip
                          label={lang === 'en' ? 'Passives:' : '联动天赋：'}
                          entities={mentioned.passives}
                          kindClass="passive"
                        />
                        <LinkedEntityStrip
                          label={lang === 'en' ? 'Bases:' : '联动底材：'}
                          entities={mentioned.bases}
                          kindClass="base"
                        />
                      </>
                    )}

                    {msg.role === 'assistant' && trace && trace.elapsedMs > 0 && (
                      <div className="p2f-msg-meta-row mono-num">
                        <span>{formatSec(trace.elapsedMs)}</span>
                        {trace.totalToolCount > 0 && (
                          <span>
                            {trace.totalToolCount}{' '}
                            {lang === 'en' ? 'queries' : '次查库'}
                          </span>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}

              {streamState && (
                <div className="p2f-msg assistant">
                  <TraceDrawer
                    route={streamState.route}
                    tools={streamState.tools}
                    specialists={streamState.specialists}
                    elapsedMs={liveElapsedMs}
                    totalToolCount={streamState.totalToolCount}
                    isStreaming={isStreaming}
                    statusMessage={streamState.statusMessage}
                    defaultOpen
                  />
                  {streamState.content && (
                    <div className="p2f-msg-bubble">
                      <AutoLinkMarkdown
                        content={streamState.content}
                        matcher={entityMatcher}
                      />
                    </div>
                  )}
                  {(streamState.treeProposal || streamState.passivePath) && (
                    <TreeProposalCard
                      treeProposal={streamState.treeProposal}
                      passivePath={streamState.passivePath}
                    />
                  )}
                </div>
              )}
            </>
          )}
        </div>

        {showJumpBottom && (
          <button
            type="button"
            className="p2f-jump-latest"
            onClick={() => scrollToBottom(true)}
          >
            <IconArrowDown size={13} />
            <span>
              {lang === 'en' ? 'Jump to latest' : '回到底部'}
            </span>
          </button>
        )}
      </div>

      <Composer onSend={handleSend} onStop={handleStop} />

      <dialog
        ref={lightboxRef}
        className="p2f-lightbox"
        onClick={() => setLightboxSrc(null)}
        onClose={() => setLightboxSrc(null)}
      >
        {lightboxSrc && <img src={lightboxSrc} alt="Attachment preview" />}
      </dialog>
    </main>
  );
}
