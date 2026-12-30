import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { CardSummary, StoredCard } from '@p2f/types';
import { useI18n } from '../../i18n/index.js';
import { usePlatform } from '../../platform/PlatformProvider.js';
import { useCardsStore } from '../../stores/index.js';
import {
  MAX_NOTE_LENGTH,
  createTicketManager,
  deriveCardSummary,
  formatCompareRow,
  getDisplayTitle,
  pickText,
  sanitizeNote,
  sourceBadgeLabel,
} from './cardState.js';
import {
  IconCheck,
  IconClose,
  IconCompare,
  IconEdit,
  IconMessage,
  IconPlus,
  IconTrash,
} from './CardIcons.js';
import { BdCardDetail } from './BdCardDetail.js';
import { BdImportModal } from './BdImportModal.js';
import type { CardSnapshot, CompareMetricRow, ExtendedCard } from './types.js';
import './cards.css';

export function BdCardsView() {
  const { lang } = useI18n();
  const { storage } = usePlatform();

  const cards = useCardsStore((s) => s.cards);
  const selectedCard = useCardsStore((s) => s.selectedCard);
  const attachedBuildIds = useCardsStore((s) => s.attachedBuildIds);
  const loading = useCardsStore((s) => s.loading);
  const setCards = useCardsStore((s) => s.setCards);
  const setSelectedCard = useCardsStore((s) => s.setSelectedCard);
  const toggleAttachedBuild = useCardsStore((s) => s.toggleAttachedBuild);
  const setLoading = useCardsStore((s) => s.setLoading);

  const ticketRef = useRef(createTicketManager());

  const [importOpen, setImportOpen] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [inlineNoteId, setInlineNoteId] = useState<string | null>(null);
  const [inlineNoteVal, setInlineNoteVal] = useState('');
  const [deleteTarget, setDeleteTarget] = useState<CardSummary | null>(null);
  const [compareIds, setCompareIds] = useState<string[]>([]);
  const [compareSnapshots, setCompareSnapshots] = useState<Record<string, CardSnapshot | null>>({});
  const [compareOpen, setCompareOpen] = useState(false);

  const loadList = useCallback(async () => {
    const valid = ticketRef.current.next(null, lang, null);
    setLoading(true);
    try {
      const list = await storage.listBuilds();
      if (!valid(null, lang, null)) return;
      setCards(list);
    } catch {
      if (!valid(null, lang, null)) return;
      setCards([]);
    } finally {
      setLoading(false);
    }
  }, [storage, lang, setCards, setLoading]);

  useEffect(() => {
    if (!selectedCard) {
      void loadList();
    }
  }, [selectedCard, loadList]);

  useEffect(() => {
    if (!compareOpen || compareIds.length === 0) return;
    let cancelled = false;
    void (async () => {
      const entries: Record<string, CardSnapshot | null> = {};
      for (const id of compareIds) {
        const rec = await storage.getBuild(id);
        entries[id] = (rec?.snapshot as CardSnapshot | undefined) ?? null;
      }
      if (!cancelled) setCompareSnapshots(entries);
    })();
    return () => {
      cancelled = true;
    };
  }, [compareOpen, compareIds, storage]);

  const handleOpenCard = async (id: string) => {
    const valid = ticketRef.current.next(id, lang, null);
    setLoading(true);
    setNotice(null);
    try {
      const full = await storage.getBuild(id);
      if (!valid(id, lang, null)) return;
      if (!full) {
        setNotice(pickText(lang, '未找到该 BD 卡片。', '未找到該 BD 卡片。', 'Build card not found.'));
        await loadList();
        return;
      }
      setSelectedCard(full);
    } finally {
      setLoading(false);
    }
  };

  const handleSaveInlineNote = async (summary: CardSummary) => {
    const clean = sanitizeNote(inlineNoteVal);
    setInlineNoteId(null);
    const full = await storage.getBuild(summary.id);
    if (!full) return;
    const updated: StoredCard = { ...full, note: clean, updatedAt: Date.now() };
    await storage.saveBuild(updated);
    const nextSummary = deriveCardSummary(updated);
    setCards(cards.map((c) => (c.id === summary.id ? nextSummary : c)));
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget) return;
    const id = deleteTarget.id;
    setDeleteTarget(null);
    await storage.deleteBuild(id);
    if (attachedBuildIds.includes(id)) toggleAttachedBuild(id);
    setCompareIds((prev) => prev.filter((x) => x !== id));
    if (selectedCard?.id === id) setSelectedCard(null);
    await loadList();
  };

  const toggleCompare = (id: string) => {
    setCompareIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : prev.length >= 4 ? prev : [...prev, id]
    );
  };

  const compareRows = useMemo<CompareMetricRow[]>(() => {
    return compareIds
      .map((id) => cards.find((c) => c.id === id))
      .filter((c): c is CardSummary => Boolean(c))
      .map((c) => formatCompareRow(c, compareSnapshots[c.id], lang));
  }, [compareIds, cards, compareSnapshots, lang]);

  if (selectedCard) {
    return (
      <BdCardDetail
        card={selectedCard as ExtendedCard}
        onBack={() => {
          ticketRef.current.invalidate();
          setSelectedCard(null);
          void loadList();
        }}
        onCardUpdated={async (next) => {
          setSelectedCard(next);
          const nextSummary = deriveCardSummary(next);
          setCards(cards.map((c) => (c.id === next.id ? nextSummary : c)));
        }}
      />
    );
  }

  return (
    <div className="bd-view">
      {/* Library Toolbar */}
      <div className="bd-toolbar">
        <div className="bd-toolbar-group">
          <strong style={{ fontSize: 13.5, letterSpacing: '-0.01em' }}>
            {pickText(lang, '本地 BD 卡片库', '本地 BD 卡片庫', 'BD Library')}
          </strong>
          <span className="bd-badge mono-num">{cards.length}</span>
        </div>
        <div className="bd-toolbar-group">
          {compareIds.length >= 2 && (
            <button
              type="button"
              className={`bd-btn bd-btn-sm${compareOpen ? ' bd-btn-active' : ''}`}
              onClick={() => setCompareOpen((v) => !v)}
            >
              <IconCompare size={13} />
              <span>
                {pickText(lang, `对比 (${compareIds.length})`, `對比 (${compareIds.length})`, `Compare (${compareIds.length})`)}
              </span>
            </button>
          )}
          <button
            type="button"
            className="bd-btn bd-btn-primary bd-btn-sm"
            onClick={() => setImportOpen(true)}
          >
            <IconPlus size={13} />
            <span>{pickText(lang, '导入构筑', '匯入構築', 'Import Build')}</span>
          </button>
        </div>
      </div>

      {notice && (
        <div className="bd-notice bd-notice-warn" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <span>{notice}</span>
          <button type="button" className="bd-btn bd-btn-sm bd-btn-ghost" onClick={() => setNotice(null)}>
            <IconClose size={12} />
          </button>
        </div>
      )}

      {/* Multi-Compare Drawer */}
      {compareOpen && compareRows.length >= 2 && (
        <section className="bd-compare-panel">
          <div className="bd-panel-hd">
            <span className="bd-panel-title">
              {pickText(lang, '多构筑横向对比', '多構築橫向對比', 'Multi-build comparison')}
            </span>
            <button
              type="button"
              className="bd-btn bd-btn-sm bd-btn-ghost"
              onClick={() => {
                setCompareOpen(false);
                setCompareIds([]);
              }}
            >
              <IconClose size={12} />
              <span>{pickText(lang, '关闭', '關閉', 'Close')}</span>
            </button>
          </div>
          <div className="bd-compare-scroll">
            <table className="bd-compare-table">
              <thead>
                <tr>
                  <th>{pickText(lang, '构筑', '構築', 'Build')}</th>
                  <th>Lv</th>
                  <th>{pickText(lang, '生命', '生命', 'Life')}</th>
                  <th>{pickText(lang, '护盾', '護盾', 'ES')}</th>
                  <th>EHP</th>
                  <th>{pickText(lang, '抗性', '抗性', 'Res')}</th>
                  <th>{pickText(lang, '天赋', '天賦', 'Passives')}</th>
                  <th>{pickText(lang, '主技能', '主技能', 'Main Skill')}</th>
                </tr>
              </thead>
              <tbody>
                {compareRows.map((row) => (
                  <tr key={row.card.id}>
                    <td style={{ fontWeight: 500 }}>{getDisplayTitle(row.card, lang)}</td>
                    <td className="mono-num">{row.level}</td>
                    <td className="mono-num">{row.life}</td>
                    <td className="mono-num">{row.energyShield}</td>
                    <td className="mono-num">{row.ehp}</td>
                    <td className="mono-num">{row.resistances}</td>
                    <td className="mono-num">{row.passives}</td>
                    <td>{row.mainSkill}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* Cards List */}
      {loading && cards.length === 0 ? (
        <div className="bd-list">
          {[0, 1, 2].map((i) => (
            <div className="bd-skeleton-card" key={i}>
              <div className="bd-skeleton-bar" style={{ width: '48%' }} />
              <div className="bd-skeleton-bar" style={{ width: '76%' }} />
            </div>
          ))}
        </div>
      ) : cards.length === 0 ? (
        <div className="bd-empty">
          {pickText(
            lang,
            '暂无本地 BD 卡片。点击右上角「导入构筑」，支持 PoB2 导出码、.xml/.build 文件、pobb.in、WeGame 与 poe.ninja。',
            '暫無本地 BD 卡片。點擊右上角「匯入構築」，支援 PoB2 匯出碼、.xml/.build 檔案、pobb.in、WeGame 與 poe.ninja。',
            'No local BD cards yet. Click "Import Build" to import PoB2 codes, .xml/.build files, pobb.in, WeGame, or poe.ninja links.'
          )}
        </div>
      ) : (
        <div className="bd-list">
          {cards.map((card) => {
            const isAttached = attachedBuildIds.includes(card.id);
            const isComparing = compareIds.includes(card.id);
            const title = getDisplayTitle(card, lang);
            const ascDisp = card.ascendancyName || card.className || pickText(lang, '流放者', '流放者', 'Exile');

            return (
              <article
                key={card.id}
                className={`bd-card-row${isComparing ? ' is-comparing' : ''}`}
                onClick={() => void handleOpenCard(card.id)}
              >
                <div className="bd-avatar">
                  <span>{ascDisp.slice(0, 1)}</span>
                </div>

                <div className="bd-card-main">
                  <div className="bd-card-top">
                    <div className="bd-card-title-wrap">
                      <span className="bd-card-name" title={title}>
                        {title}
                      </span>
                      <span className="bd-badge mono-num">
                        {ascDisp} Lv.{card.level > 0 ? card.level : '?'}
                      </span>
                      <span className="bd-badge bd-badge-bronze">
                        {sourceBadgeLabel(card.source, lang)}
                      </span>
                    </div>

                    <div
                      className="bd-card-actions"
                      onClick={(e) => e.stopPropagation()}
                    >
                      {inlineNoteId === card.id ? (
                        <span className="bd-note-editor">
                          <input
                            type="text"
                            className="bd-note-input"
                            maxLength={MAX_NOTE_LENGTH}
                            autoFocus
                            value={inlineNoteVal}
                            onChange={(e) => setInlineNoteVal(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') void handleSaveInlineNote(card);
                              if (e.key === 'Escape') setInlineNoteId(null);
                            }}
                          />
                          <button
                            type="button"
                            className="bd-btn bd-btn-sm bd-btn-primary"
                            onClick={() => void handleSaveInlineNote(card)}
                          >
                            {pickText(lang, '保存', '儲存', 'Save')}
                          </button>
                        </span>
                      ) : (
                        <button
                          type="button"
                          className="bd-btn bd-btn-sm bd-btn-ghost"
                          title={pickText(lang, '编辑备注（≤80字）', '編輯備註（≤80字）', 'Edit note (≤80 chars)')}
                          onClick={() => {
                            setInlineNoteId(card.id);
                            setInlineNoteVal(card.note || '');
                          }}
                        >
                          <IconEdit size={12} />
                        </button>
                      )}

                      <button
                        type="button"
                        className={`bd-btn bd-btn-sm${isComparing ? ' bd-btn-active' : ' bd-btn-ghost'}`}
                        title={pickText(lang, '加入对比', '加入對比', 'Toggle compare')}
                        onClick={() => toggleCompare(card.id)}
                      >
                        <IconCompare size={12} />
                      </button>

                      <button
                        type="button"
                        className={`bd-btn bd-btn-sm${isAttached ? ' bd-btn-active' : ''}`}
                        onClick={() => toggleAttachedBuild(card.id)}
                      >
                        {isAttached ? <IconCheck size={12} /> : <IconMessage size={12} />}
                        <span>
                          {isAttached
                            ? pickText(lang, '已附加', '已附加', 'In Chat')
                            : pickText(lang, '对话', '對話', 'Chat')}
                        </span>
                      </button>

                      <button
                        type="button"
                        className="bd-btn bd-btn-sm bd-btn-ghost"
                        aria-label={pickText(lang, '删除卡片', '刪除卡片', 'Delete card')}
                        style={{ color: 'var(--status-crimson)' }}
                        onClick={() => setDeleteTarget(card)}
                      >
                        <IconTrash size={12} />
                      </button>
                    </div>
                  </div>

                  <div className="bd-card-foot">
                    <span>
                      {card.note && card.name && card.note !== card.name ? card.name : card.className || '—'}
                      {card.hasPob
                        ? ` · ${pickText(lang, '可无损编辑 PoB2', '可無損編輯 PoB2', 'Editable PoB2')}`
                        : ''}
                    </span>
                    <span className="mono-num">
                      r{card.revision} · {new Date(card.updatedAt).toLocaleDateString()}
                    </span>
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}

      {/* Import Modal */}
      <BdImportModal
        open={importOpen}
        onClose={() => setImportOpen(false)}
        onImported={(card, warnings) => {
          setSelectedCard(card);
          if (warnings.length > 0) {
            setNotice(warnings.join(' · '));
          }
          void loadList();
        }}
      />

      {/* Delete Confirmation Modal */}
      {deleteTarget && (
        <div className="bd-modal-mask" onClick={() => setDeleteTarget(null)}>
          <div
            className="bd-modal"
            style={{ maxWidth: 420 }}
            role="dialog"
            aria-modal="true"
            onClick={(e) => e.stopPropagation()}
          >
            <header className="bd-modal-hd">
              <h3>{pickText(lang, '删除 BD 卡片', '刪除 BD 卡片', 'Delete BD card')}</h3>
              <button
                type="button"
                className="bd-btn bd-btn-ghost bd-btn-icon"
                onClick={() => setDeleteTarget(null)}
              >
                <IconClose size={14} />
              </button>
            </header>
            <div className="bd-modal-body">
              <p style={{ margin: 0, fontSize: 13 }}>
                {pickText(
                  lang,
                  `确定永久删除「${getDisplayTitle(deleteTarget, lang)}」吗？`,
                  `確定永久刪除「${getDisplayTitle(deleteTarget, lang)}」嗎？`,
                  `Permanently delete "${getDisplayTitle(deleteTarget, lang)}"?`
                )}
              </p>
              <p style={{ margin: 0, fontSize: 12, color: 'var(--ink-muted)' }}>
                {pickText(
                  lang,
                  '删除后不可恢复，同时会从当前对话附加列表中移除。',
                  '刪除後不可恢復，同時會從當前對話附加列表中移除。',
                  'This cannot be undone and removes the card from chat attachments.'
                )}
              </p>
            </div>
            <footer className="bd-modal-ft">
              <button type="button" className="bd-btn" onClick={() => setDeleteTarget(null)}>
                {pickText(lang, '取消', '取消', 'Cancel')}
              </button>
              <button
                type="button"
                className="bd-btn bd-btn-danger"
                onClick={() => void handleConfirmDelete()}
              >
                {pickText(lang, '确认删除', '確認刪除', 'Delete')}
              </button>
            </footer>
          </div>
        </div>
      )}
    </div>
  );
}
