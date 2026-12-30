import {
  useRef,
  useState,
  type ClipboardEvent,
  type DragEvent,
  type KeyboardEvent,
} from 'react';
import type { VisionAnalyzeResult } from '@p2f/types';
import { useI18n } from '../../i18n/index.js';
import { usePlatform } from '../../platform/PlatformProvider.js';
import { useAppStore } from '../../stores/appStore.js';
import { useCardsStore } from '../../stores/cardsStore.js';
import { useChatStore } from '../../stores/chatStore.js';
import { usePlannerStore } from '../../stores/plannerStore.js';
import { useSettingsStore } from '../../stores/settingsStore.js';
import { IconSend } from '../../components/Icons.js';
import {
  MAX_VISION_IMAGES,
  formatBytesCompact,
  readFileAsVisionCandidate,
  validateVisionAttachmentBatch,
  type StagedVisionAttachment,
} from './attachments.js';
import { IconClose, IconImage, IconStop, IconTree } from './chatIcons.js';
import { VisionReviewModal } from './VisionReviewModal.js';

export interface ComposerSendPayload {
  text: string;
  images: StagedVisionAttachment[];
  visionResult?: VisionAnalyzeResult | null;
  includeLiveTree: boolean;
}

export interface ComposerProps {
  onSend: (payload: ComposerSendPayload) => void | Promise<void>;
  onStop: () => void;
}

function makeAttachmentId(): string {
  return `img_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

function extractImageFilesFromTransfer(data: DataTransfer | null): File[] {
  if (!data) return [];
  const files: File[] = Array.from(data.files ?? []);
  if (files.length === 0 && data.items) {
    for (const item of Array.from(data.items)) {
      if (item.kind === 'file') {
        const f = item.getAsFile();
        if (f) files.push(f);
      }
    }
  }
  return files.filter((f) => f && (!f.type || f.type.startsWith('image/')));
}

export function Composer({ onSend, onStop }: ComposerProps) {
  const { lang, t } = useI18n();
  const { transport, storage } = usePlatform();

  const setActiveTab = useAppStore((s) => s.setActiveTab);
  const setMobilePane = useAppStore((s) => s.setMobilePane);

  const agentMode = useChatStore((s) => s.agentMode);
  const setAgentMode = useChatStore((s) => s.setAgentMode);
  const concise = useChatStore((s) => s.concise);
  const setConcise = useChatStore((s) => s.setConcise);
  const draft = useChatStore((s) => s.draft);
  const setDraft = useChatStore((s) => s.setDraft);
  const isStreaming = useChatStore((s) => s.isStreaming);

  const cards = useCardsStore((s) => s.cards);
  const attachedBuildIds = useCardsStore((s) => s.attachedBuildIds);
  const toggleAttachedBuild = useCardsStore((s) => s.toggleAttachedBuild);

  const allocatedIds = usePlannerStore((s) => s.allocatedIds);

  const settings = useSettingsStore((s) => s.settings);
  const providers = useSettingsStore((s) => s.providers);
  const updateSettings = useSettingsStore((s) => s.updateSettings);

  const [images, setImages] = useState<StagedVisionAttachment[]>([]);
  const [attachError, setAttachError] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const [liveTreeAttached, setLiveTreeAttached] = useState(true);
  const [visionBusy, setVisionBusy] = useState(false);
  const [reviewOpen, setReviewOpen] = useState(false);
  const [reviewResult, setReviewResult] = useState<VisionAnalyzeResult | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const visionAbortRef = useRef<AbortController | null>(null);

  const attachedBuilds = cards.filter((c) => attachedBuildIds.includes(c.id));
  const totalImageBytes = images.reduce((sum, img) => sum + img.sizeBytes, 0);
  const hasLiveTreeChip = allocatedIds.length > 0;
  const reviewBeforeSend = settings.vision.review_before_send;

  async function ingestFiles(files: File[]) {
    if (files.length === 0 || isStreaming || visionBusy) return;
    setAttachError(null);
    const candidates = [];
    for (const file of files) {
      try {
        candidates.push(await readFileAsVisionCandidate(file));
      } catch (err) {
        setAttachError(err instanceof Error ? err.message : 'Failed to read image file.');
      }
    }
    const { accepted, rejected } = validateVisionAttachmentBatch(images, candidates);
    if (accepted.length > 0) {
      setImages((prev) => [
        ...prev,
        ...accepted.map((item) => ({ ...item, id: makeAttachmentId() })),
      ]);
    }
    if (rejected.length > 0) {
      setAttachError(rejected[0].detail);
    }
  }

  function removeImage(id: string) {
    setImages((prev) => prev.filter((item) => item.id !== id));
    setAttachError(null);
  }

  async function runVisionAnalysis(): Promise<VisionAnalyzeResult | null> {
    if (images.length === 0) return null;
    setVisionBusy(true);
    setAttachError(null);
    const ctrl = new AbortController();
    visionAbortRef.current = ctrl;

    try {
      const secrets = await storage.getSecrets().catch(() => ({ api_keys: {} as Record<string, string>, vision_api_key: undefined }));
      const activeProvider = providers.find((p) => p.id === settings.provider_id);
      const apiKey = secrets.api_keys?.[settings.provider_id];
      const result = await transport.analyzeVision(
        {
          lang,
          images: images.map((img) => ({
            name: img.name,
            mimeType: img.mimeType,
            dataUrl: img.dataUrl,
          })),
          prompt: draft.trim() || undefined,
          settings,
          provider: activeProvider,
          apiKey,
          visionApiKey: secrets.vision_api_key,
        },
        ctrl.signal
      );
      return result;
    } catch (err) {
      if ((err as { name?: string })?.name === 'AbortError') return null;
      const msg = err instanceof Error ? err.message : String(err);
      setAttachError(`${t('visionError')}: ${msg}`);
      return null;
    } finally {
      visionAbortRef.current = null;
      setVisionBusy(false);
    }
  }

  async function dispatchMessage(visionResult?: VisionAnalyzeResult | null, clearImages = true) {
    const text = draft.trim();
    const sentImages = clearImages ? images : [];
    const includeLiveTree = hasLiveTreeChip && liveTreeAttached;
    if (!text && sentImages.length === 0 && attachedBuilds.length === 0 && !includeLiveTree) {
      return;
    }
    setDraft('');
    if (clearImages) setImages([]);
    setReviewOpen(false);
    setReviewResult(null);
    await onSend({
      text,
      images: sentImages,
      visionResult,
      includeLiveTree,
    });
  }

  async function handleSubmit() {
    if (isStreaming || visionBusy) return;
    const text = draft.trim();
    const hasPayload =
      text.length > 0 ||
      images.length > 0 ||
      attachedBuilds.length > 0 ||
      (hasLiveTreeChip && liveTreeAttached);
    if (!hasPayload) return;

    if (images.length > 0) {
      const result = await runVisionAnalysis();
      if (!result) return;
      if (reviewBeforeSend) {
        setReviewResult(result);
        setReviewOpen(true);
        return;
      }
      await dispatchMessage(result, true);
      return;
    }

    await dispatchMessage(null, false);
  }

  function handleKeyDown(ev: KeyboardEvent<HTMLTextAreaElement>) {
    if (ev.key === 'Enter' && !ev.shiftKey) {
      ev.preventDefault();
      void handleSubmit();
    }
  }

  function handlePaste(ev: ClipboardEvent<HTMLTextAreaElement>) {
    const files = extractImageFilesFromTransfer(ev.clipboardData);
    if (files.length > 0) {
      ev.preventDefault();
      void ingestFiles(files);
    }
  }

  function handleDragOver(ev: DragEvent<HTMLDivElement>) {
    if (!Array.from(ev.dataTransfer?.types ?? []).includes('Files')) return;
    ev.preventDefault();
    setDragOver(true);
  }

  function handleDragLeave(ev: DragEvent<HTMLDivElement>) {
    if (!ev.currentTarget.contains(ev.relatedTarget as Node | null)) {
      setDragOver(false);
    }
  }

  function handleDrop(ev: DragEvent<HTMLDivElement>) {
    setDragOver(false);
    const files = extractImageFilesFromTransfer(ev.dataTransfer);
    if (files.length > 0) {
      ev.preventDefault();
      void ingestFiles(files);
    }
  }

  const canSend =
    !visionBusy &&
    (draft.trim().length > 0 ||
      images.length > 0 ||
      attachedBuilds.length > 0 ||
      (hasLiveTreeChip && liveTreeAttached));

  return (
    <footer className="p2f-composer-wrap">
      <div
        className={`p2f-composer-card${dragOver ? ' drag-over' : ''}`}
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={handleDrop}
      >
        {(attachedBuilds.length > 0 || hasLiveTreeChip) && (
          <div className="p2f-attach-strip">
            {attachedBuilds.map((card) => {
              const title = card.note.trim() || card.name;
              return (
                <span key={card.id} className="p2f-attach-chip build">
                  <button
                    type="button"
                    className="p2f-attach-chip-btn"
                    onClick={() => {
                      setActiveTab('bdcards');
                      setMobilePane('atlas');
                    }}
                    title={`${title} · Lv.${card.level}`}
                  >
                    {title}
                    {card.level ? ` · ${card.level}` : ''}
                  </button>
                  <button
                    type="button"
                    className="p2f-attach-chip-rm"
                    onClick={() => toggleAttachedBuild(card.id)}
                    aria-label={lang === 'en' ? 'Remove build' : '移除构筑'}
                  >
                    <IconClose size={11} />
                  </button>
                </span>
              );
            })}

            {hasLiveTreeChip && (
              <span
                className="p2f-attach-chip tree"
                style={{ opacity: liveTreeAttached ? 1 : 0.48 }}
              >
                <IconTree size={12} />
                <button
                  type="button"
                  className="p2f-attach-chip-btn mono-num"
                  onClick={() => {
                    setActiveTab('tree');
                    setMobilePane('atlas');
                  }}
                >
                  {lang === 'en'
                    ? `Live Tree (${allocatedIds.length})`
                    : lang === 'tw'
                      ? `即時天賦樹 (${allocatedIds.length})`
                      : `实时天赋树 (${allocatedIds.length})`}
                </button>
                <button
                  type="button"
                  className="p2f-attach-chip-rm"
                  onClick={() => setLiveTreeAttached((v) => !v)}
                  title={
                    liveTreeAttached
                      ? lang === 'en'
                        ? 'Detach live tree'
                        : '取消挂载天赋树'
                      : lang === 'en'
                        ? 'Attach live tree'
                        : '挂载天赋树'
                  }
                  aria-label="Toggle live tree attachment"
                >
                  <IconClose size={11} />
                </button>
              </span>
            )}
          </div>
        )}

        {images.length > 0 && (
          <div className="p2f-img-strip">
            {images.map((img) => (
              <div key={img.id} className="p2f-img-card" title={img.name}>
                <img src={img.dataUrl} alt={img.name} />
                <button
                  type="button"
                  className="p2f-img-card-rm"
                  onClick={() => removeImage(img.id)}
                  aria-label={`Remove ${img.name}`}
                >
                  <IconClose size={11} />
                </button>
              </div>
            ))}
            <span className="p2f-img-meta mono-num">
              {images.length}/{MAX_VISION_IMAGES} · {formatBytesCompact(totalImageBytes)}
            </span>
          </div>
        )}

        {attachError && (
          <div className="p2f-attach-err" role="alert">
            <span>{attachError}</span>
            <button
              type="button"
              className="p2f-conv-icon-btn"
              onClick={() => setAttachError(null)}
              aria-label={t('wbClose')}
            >
              <IconClose size={12} />
            </button>
          </div>
        )}

        <textarea
          className="p2f-composer-textarea"
          placeholder={t('inputPh')}
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={handleKeyDown}
          onPaste={handlePaste}
          disabled={visionBusy}
        />

        <div className="p2f-composer-toolbar">
          <div className="p2f-composer-toggles">
            <div className="p2f-segmented" role="group" aria-label="Agent mode">
              <button
                type="button"
                className={`p2f-segmented-btn${agentMode === 'single' ? ' active' : ''}`}
                onClick={() => setAgentMode('single')}
              >
                {t('singleMode')}
              </button>
              <button
                type="button"
                className={`p2f-segmented-btn${agentMode === 'multi' ? ' active' : ''}`}
                onClick={() => setAgentMode('multi')}
              >
                {t('multiMode')}
              </button>
            </div>

            <div className="p2f-segmented" role="group" aria-label="Verbosity">
              <button
                type="button"
                className={`p2f-segmented-btn${concise ? ' active' : ''}`}
                onClick={() => setConcise(true)}
              >
                {t('concise')}
              </button>
              <button
                type="button"
                className={`p2f-segmented-btn${!concise ? ' active' : ''}`}
                onClick={() => setConcise(false)}
              >
                {t('detailed')}
              </button>
            </div>

            <button
              type="button"
              className="p2f-btn p2f-btn-ghost"
              disabled={isStreaming || visionBusy || images.length >= MAX_VISION_IMAGES}
              onClick={() => fileInputRef.current?.click()}
              title={t('visionImageBtnTitle')}
            >
              <IconImage size={14} />
              <span>{t('visionImageBtn')}</span>
            </button>
            <input
              ref={fileInputRef}
              type="file"
              accept="image/png,image/jpeg,image/webp"
              multiple
              hidden
              onChange={(e) => {
                if (e.target.files) {
                  void ingestFiles(Array.from(e.target.files));
                }
                e.target.value = '';
              }}
            />

            {images.length > 0 && (
              <label className="p2f-review-opt">
                <input
                  type="checkbox"
                  checked={reviewBeforeSend}
                  onChange={(e) =>
                    updateSettings({
                      vision: {
                        ...settings.vision,
                        review_before_send: e.target.checked,
                      },
                    })
                  }
                />
                <span>{t('visionReviewOptIn')}</span>
              </label>
            )}
          </div>

          <div className="p2f-composer-actions">
            {visionBusy && (
              <span
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 6,
                  fontSize: 12,
                  color: 'var(--accent-bronze)',
                }}
              >
                <span className="p2f-chat-dot" />
                <span>{t('visionBusy')}</span>
              </span>
            )}

            {isStreaming ? (
              <button
                type="button"
                className="p2f-btn p2f-btn-danger"
                onClick={onStop}
              >
                <IconStop size={12} />
                <span>{t('wbStop')}</span>
              </button>
            ) : (
              <button
                type="button"
                className="p2f-btn p2f-btn-primary"
                disabled={!canSend}
                onClick={() => void handleSubmit()}
              >
                <span>{t('send')}</span>
                <IconSend size={14} />
              </button>
            )}
          </div>
        </div>
      </div>

      {reviewResult && (
        <VisionReviewModal
          open={reviewOpen}
          images={images}
          initialResult={reviewResult}
          busy={visionBusy}
          onConfirm={(confirmed) => void dispatchMessage(confirmed, true)}
          onReidentify={() => {
            setReviewOpen(false);
            void (async () => {
              const next = await runVisionAnalysis();
              if (next) {
                setReviewResult(next);
                setReviewOpen(true);
              }
            })();
          }}
          onSendTextOnly={() => {
            setReviewOpen(false);
            setReviewResult(null);
            setImages([]);
            void dispatchMessage(null, false);
          }}
          onCancel={() => {
            setReviewOpen(false);
          }}
        />
      )}
    </footer>
  );
}
