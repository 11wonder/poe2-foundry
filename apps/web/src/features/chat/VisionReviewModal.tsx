import { useEffect, useState } from 'react';
import type { VisionAnalyzeResult } from '@p2f/types';
import { useI18n } from '../../i18n/index.js';
import type { StagedVisionAttachment } from './attachments.js';
import { IconCheck, IconClose } from './chatIcons.js';

export interface VisionReviewModalProps {
  open: boolean;
  images: StagedVisionAttachment[];
  initialResult: VisionAnalyzeResult;
  busy?: boolean;
  onConfirm: (result: VisionAnalyzeResult) => void;
  onReidentify: () => void;
  onSendTextOnly: () => void;
  onCancel: () => void;
}

export function VisionReviewModal({
  open,
  images,
  initialResult,
  busy = false,
  onConfirm,
  onReidentify,
  onSendTextOnly,
  onCancel,
}: VisionReviewModalProps) {
  const { lang, t } = useI18n();
  const [imageIndex, setImageIndex] = useState(0);
  const [text, setText] = useState(initialResult.text);
  const [affixes, setAffixes] = useState(initialResult.affixes);

  useEffect(() => {
    setText(initialResult.text);
    setAffixes(initialResult.affixes.map((row) => ({ ...row })));
    setImageIndex(0);
  }, [initialResult]);

  useEffect(() => {
    if (!open) return;
    function onKeyDown(ev: KeyboardEvent) {
      if (ev.key === 'Escape') {
        ev.preventDefault();
        onCancel();
      } else if (
        ev.key === 'ArrowLeft' &&
        images.length > 1 &&
        !(ev.target instanceof HTMLTextAreaElement || ev.target instanceof HTMLInputElement)
      ) {
        setImageIndex((prev) => (prev - 1 + images.length) % images.length);
      } else if (
        ev.key === 'ArrowRight' &&
        images.length > 1 &&
        !(ev.target instanceof HTMLTextAreaElement || ev.target instanceof HTMLInputElement)
      ) {
        setImageIndex((prev) => (prev + 1) % images.length);
      }
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, images.length, onCancel]);

  if (!open) return null;

  const activeImage = images[Math.min(imageIndex, Math.max(0, images.length - 1))];
  const candidates = initialResult.candidates ?? [];

  function updateAffix(
    idx: number,
    field: 'text' | 'section' | 'label' | 'color',
    value: string
  ) {
    setAffixes((prev) => {
      const next = [...prev];
      next[idx] = { ...next[idx], [field]: value };
      return next;
    });
  }

  function appendCandidate(candidate: string) {
    setText((prev) => (prev.trim() ? `${prev}\n${candidate}` : candidate));
  }

  return (
    <div
      className="p2f-vision-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={t('visionReviewTitle')}
      onClick={(ev) => {
        if (ev.target === ev.currentTarget) onCancel();
      }}
    >
      <div className="p2f-vision-modal">
        <div className="p2f-vision-head">
          <div>
            <h3>{t('visionReviewTitle')}</h3>
            <p>{t('visionReviewHint')}</p>
          </div>
          <button
            type="button"
            className="p2f-btn p2f-btn-ghost p2f-btn-icon"
            onClick={onCancel}
            aria-label={t('wbClose')}
          >
            <IconClose size={15} />
          </button>
        </div>

        <div className="p2f-vision-body">
          <div className="p2f-vision-stage">
            <div className="p2f-vision-img-frame">
              {activeImage ? (
                <img src={activeImage.dataUrl} alt={activeImage.name} />
              ) : (
                <span style={{ fontSize: 12, color: 'var(--ink-graphite)' }}>
                  No preview
                </span>
              )}
            </div>
            {images.length > 0 && (
              <div className="p2f-vision-nav">
                <button
                  type="button"
                  className="p2f-btn"
                  disabled={images.length < 2}
                  onClick={() =>
                    setImageIndex((prev) => (prev - 1 + images.length) % images.length)
                  }
                >
                  {lang === 'en' ? 'Prev' : '上一张'}
                </button>
                <span className="mono-num">
                  {imageIndex + 1} / {images.length}
                </span>
                <button
                  type="button"
                  className="p2f-btn"
                  disabled={images.length < 2}
                  onClick={() => setImageIndex((prev) => (prev + 1) % images.length)}
                >
                  {lang === 'en' ? 'Next' : '下一张'}
                </button>
              </div>
            )}
          </div>

          <div className="p2f-vision-editor">
            <div>
              <label className="p2f-vision-label" htmlFor="p2f-vision-text">
                {lang === 'en'
                  ? 'Extracted text (sent to agents)'
                  : lang === 'tw'
                    ? '辨識文字（確認後僅傳送文字給 Agent）'
                    : '识别文字（确认后仅发送文字给 Agent）'}
              </label>
              <textarea
                id="p2f-vision-text"
                className="p2f-vision-textarea"
                value={text}
                onChange={(e) => setText(e.target.value)}
                disabled={busy}
              />
            </div>

            {affixes.length > 0 && (
              <div className="p2f-vision-affixes">
                <div className="p2f-vision-label">
                  {lang === 'en'
                    ? 'Structured equipment affixes'
                    : lang === 'tw'
                      ? '結構化裝備詞綴'
                      : '结构化装备词缀'}
                </div>
                <div className="p2f-vision-affix-row head">
                  <span>{lang === 'en' ? 'Affix text' : '词缀原文'}</span>
                  <span>{lang === 'en' ? 'Section' : '分区'}</span>
                  <span>{lang === 'en' ? 'Label' : '标签'}</span>
                  <span>{lang === 'en' ? 'Color' : '颜色'}</span>
                </div>
                {affixes.map((row, idx) => (
                  <div key={idx} className="p2f-vision-affix-row">
                    <input
                      type="text"
                      value={row.text}
                      onChange={(e) => updateAffix(idx, 'text', e.target.value)}
                      aria-label={`affix-text-${idx}`}
                    />
                    <input
                      type="text"
                      value={row.section}
                      onChange={(e) => updateAffix(idx, 'section', e.target.value)}
                      aria-label={`affix-section-${idx}`}
                    />
                    <input
                      type="text"
                      value={row.label}
                      onChange={(e) => updateAffix(idx, 'label', e.target.value)}
                      aria-label={`affix-label-${idx}`}
                    />
                    <input
                      type="text"
                      value={row.color ?? ''}
                      onChange={(e) => updateAffix(idx, 'color', e.target.value)}
                      aria-label={`affix-color-${idx}`}
                    />
                  </div>
                ))}
              </div>
            )}

            {candidates.length > 0 && (
              <div>
                <div className="p2f-vision-label">{t('visionLocalCandLabel')}</div>
                <div className="p2f-vision-candidates">
                  {candidates.map((cand, idx) => (
                    <button
                      key={`${cand}-${idx}`}
                      type="button"
                      className="p2f-vision-cand-chip"
                      onClick={() => appendCandidate(cand)}
                      title={lang === 'en' ? 'Click to append' : '点击插入到文本'}
                    >
                      {cand}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>

        <div className="p2f-vision-foot">
          <div className="p2f-vision-foot-group">
            <button type="button" className="p2f-btn" onClick={onReidentify} disabled={busy}>
              {t('visionReidentifyBtn')}
            </button>
            <button
              type="button"
              className="p2f-btn p2f-btn-ghost"
              onClick={onSendTextOnly}
              disabled={busy}
            >
              {t('visionTextOnly')}
            </button>
          </div>

          <div className="p2f-vision-foot-group">
            <button type="button" className="p2f-btn" onClick={onCancel} disabled={busy}>
              {t('visionBackBtn')}
            </button>
            <button
              type="button"
              className="p2f-btn p2f-btn-primary"
              disabled={busy}
              onClick={() =>
                onConfirm({
                  text,
                  affixes,
                  candidates,
                })
              }
            >
              <IconCheck size={14} />
              <span>{t('visionConfirmBtn')}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
