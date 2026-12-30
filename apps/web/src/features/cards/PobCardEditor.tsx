import { useCallback, useEffect, useState } from 'react';
import type { StoredCard } from '@p2f/types';
import { useI18n } from '../../i18n/index.js';
import { usePlatform } from '../../platform/PlatformProvider.js';
import { usePlannerStore } from '../../stores/index.js';
import {
  canRedoStack,
  canUndoStack,
  checkRevisionConflict,
  computeTreeNodeDiff,
  createUndoStack,
  currentUndoValue,
  deriveCardSummary,
  isModifiedFromOriginal,
  pickText,
  pushUndoRevision,
  redoStackStep,
  restoreOriginalStack,
  undoStackStep,
} from './cardState.js';
import {
  IconClose,
  IconCopy,
  IconDownload,
  IconLayers,
  IconRedo,
  IconRestore,
  IconTree,
  IconUndo,
} from './CardIcons.js';
import { GearPickerModal } from './GearPickerModal.js';
import { SkillPickerModal } from './SkillPickerModal.js';
import type {
  CardSnapshot,
  EditorOperation,
  ExtendedCard,
  PobEditorState,
  PobPreviewResult,
  UndoStackState,
} from './types.js';

export interface PobCardEditorProps {
  card: ExtendedCard;
  onCardUpdated: (next: StoredCard) => Promise<void> | void;
  gearModalSlot?: string | null;
  onClearGearModalSlot?: () => void;
  skillModalGroup?: number | null;
  onClearSkillModalGroup?: () => void;
  onEditorReady?: (state: PobEditorState | null) => void;
}

function downloadTextFile(filename: string, content: string): void {
  const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 15_000);
}

export function PobCardEditor({
  card,
  onCardUpdated,
  gearModalSlot,
  onClearGearModalSlot,
  skillModalGroup,
  onClearSkillModalGroup,
  onEditorReady,
}: PobCardEditorProps) {
  const { lang } = useI18n();
  const { transport, storage } = usePlatform();
  const activePlanId = usePlannerStore((s) => s.activePlanId);
  const plans = usePlannerStore((s) => s.plans);

  const initialCode = card.pobCurrent ?? card.pobOriginal ?? '';
  const [undoStack, setUndoStack] = useState<UndoStackState>(() =>
    createUndoStack(card.pobOriginal ?? initialCode)
  );
  const [editorState, setEditorState] = useState<PobEditorState | null>(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string>('');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Modals
  const [levelOpen, setLevelOpen] = useState(false);
  const [levelInput, setLevelInput] = useState(String(card.level || 1));
  const [gearOpen, setGearOpen] = useState(false);
  const [gearInitialSlot, setGearInitialSlot] = useState<string | undefined>(undefined);
  const [skillOpen, setSkillOpen] = useState(false);
  const [skillInitialGroup, setSkillInitialGroup] = useState<number | null>(null);
  const [treeOpen, setTreeOpen] = useState(false);
  const [keepMissingNodes, setKeepMissingNodes] = useState(true);
  const [restoreConfirmOpen, setRestoreConfirmOpen] = useState(false);

  // Diff review confirmation
  const [pendingPreview, setPendingPreview] = useState<{
    op: EditorOperation;
    preview: PobPreviewResult;
    resolve: (confirmed: boolean) => void;
  } | null>(null);

  // Reset RAM undo stack when switching cards
  useEffect(() => {
    const base = card.pobOriginal ?? card.pobCurrent ?? '';
    const stack = createUndoStack(base);
    setUndoStack(
      card.pobCurrent && card.pobCurrent !== base ? pushUndoRevision(stack, card.pobCurrent) : stack
    );
    setErrorMsg(null);
    setStatusMsg('');
  }, [card.id]);

  // Open gear/skill modal when requested from EquipmentPanel / Skill cards
  useEffect(() => {
    if (gearModalSlot) {
      setGearInitialSlot(gearModalSlot);
      setGearOpen(true);
      onClearGearModalSlot?.();
    }
  }, [gearModalSlot, onClearGearModalSlot]);

  useEffect(() => {
    if (skillModalGroup !== undefined && skillModalGroup !== null) {
      setSkillInitialGroup(skillModalGroup);
      setSkillOpen(true);
      onClearSkillModalGroup?.();
    }
  }, [skillModalGroup, onClearSkillModalGroup]);

  const currentCode = currentUndoValue(undoStack);

  const inspect = useCallback(
    async (codeToInspect: string) => {
      if (!codeToInspect) {
        setEditorState({ readonly: true });
        onEditorReady?.({ readonly: true });
        return;
      }
      setLoading(true);
      setErrorMsg(null);
      try {
        const res = await transport.pobEditorAction('inspect', {
          lang,
          pobCode: codeToInspect,
          revision: card.edit_revision ?? card.revision,
        });
        const nextState = res as unknown as PobEditorState;
        const conflict = checkRevisionConflict(
          card.edit_revision ?? card.revision,
          nextState.revision,
          nextState.readonly
        );
        if (conflict === 'conflict') {
          setErrorMsg(
            pickText(
              lang,
              '检测到版本冲突，请刷新卡片后重试。',
              '檢測到版本衝突，請重新整理卡片後重試。',
              'Revision conflict detected. Reopen the card to refresh.'
            )
          );
        }
        setEditorState(nextState);
        onEditorReady?.(nextState);
        if (nextState.level) setLevelInput(String(nextState.level));
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : String(err));
        setEditorState(null);
        onEditorReady?.(null);
      } finally {
        setLoading(false);
      }
    },
    [transport, lang, card.edit_revision, card.revision, onEditorReady]
  );

  useEffect(() => {
    if (!card.hasPob && !card.pobCurrent && !card.pobOriginal) {
      setEditorState({ readonly: true });
      onEditorReady?.({ readonly: true });
      return;
    }
    void inspect(currentCode);
  }, [card.id, card.hasPob]);

  const requestScopedEditor = useCallback(
    (
      action:
        | 'inspect'
        | 'preview'
        | 'edit'
        | 'export'
        | 'apply-tree'
        | 'gear'
        | 'gear-search'
        | 'gear-mods'
        | 'gem-search',
      payload: Record<string, unknown>
    ) =>
      transport.pobEditorAction(action, {
        lang,
        pobCode: currentCode,
        revision: editorState?.revision ?? card.edit_revision ?? card.revision,
        ...payload,
      }),
    [transport, lang, currentCode, editorState?.revision, card.edit_revision, card.revision]
  );

  const persistUpdatedBuild = useCallback(
    async (
      nextCode: string,
      nextSnapshot: Record<string, unknown> | undefined,
      nextStack: UndoStackState,
      label: string
    ) => {
      const nextRev = (Number(card.revision) || 1) + 1;
      const mergedSnapshot = (nextSnapshot ?? card.snapshot ?? {}) as CardSnapshot;
      const ch = mergedSnapshot.character ?? {};
      const updatedCard: ExtendedCard = {
        ...card,
        pobCurrent: nextCode,
        snapshot: mergedSnapshot as Record<string, unknown>,
        level: Number(ch.level || card.level || 0),
        updatedAt: Date.now(),
        hasPob: true,
        revision: nextRev,
      };
      const summary = deriveCardSummary(updatedCard);
      const saved: StoredCard = { ...updatedCard, ...summary };
      await storage.saveBuild(saved);
      setUndoStack(nextStack);
      await onCardUpdated(saved);
      setStatusMsg(label);
      await inspect(nextCode);
    },
    [card, storage, onCardUpdated, inspect]
  );

  const commitOperation = useCallback(
    async (op: EditorOperation): Promise<boolean> => {
      if (busy) return false;
      setBusy(true);
      setErrorMsg(null);
      try {
        const previewRes = (await requestScopedEditor('preview', { op })) as unknown as PobPreviewResult;
        if (previewRes.changed === false) {
          setErrorMsg(pickText(lang, '没有产生任何改动。', '沒有產生任何改動。', 'No changes produced.'));
          return false;
        }
        const confirmed = await new Promise<boolean>((resolve) => {
          setPendingPreview({ op, preview: previewRes, resolve });
        });
        if (!confirmed) return false;

        const action = op.kind === 'apply_tree' || op.kind === 'tree' ? 'apply-tree' : 'edit';
        const outcome = await requestScopedEditor(action, { op });
        const newCode = String(outcome.new_code ?? outcome.pobCode ?? currentCode);
        const nextSnapshot = (outcome.snapshot as Record<string, unknown> | undefined) ?? card.snapshot;
        const nextStack = pushUndoRevision(undoStack, newCode);

        await persistUpdatedBuild(
          newCode,
          nextSnapshot,
          nextStack,
          pickText(lang, '已保存并更新本地卡片', '已儲存並更新本地卡片', 'Saved locally · stats pending')
        );
        return true;
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : String(err));
        return false;
      } finally {
        setBusy(false);
      }
    },
    [busy, requestScopedEditor, lang, currentCode, card.snapshot, undoStack, persistUpdatedBuild]
  );

  const handleUndo = async () => {
    if (!canUndoStack(undoStack) || busy) return;
    setBusy(true);
    setErrorMsg(null);
    try {
      const nextStack = undoStackStep(undoStack);
      const nextCode = currentUndoValue(nextStack);
      const res = await transport.parseDecorateBuild({ lang, pobCode: nextCode });
      await persistUpdatedBuild(
        nextCode,
        (res.snapshot as Record<string, unknown> | undefined) ?? card.snapshot,
        nextStack,
        pickText(lang, '已撤销一步', '已撤銷一步', 'Undid last change')
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleRedo = async () => {
    if (!canRedoStack(undoStack) || busy) return;
    setBusy(true);
    setErrorMsg(null);
    try {
      const nextStack = redoStackStep(undoStack);
      const nextCode = currentUndoValue(nextStack);
      const res = await transport.parseDecorateBuild({ lang, pobCode: nextCode });
      await persistUpdatedBuild(
        nextCode,
        (res.snapshot as Record<string, unknown> | undefined) ?? card.snapshot,
        nextStack,
        pickText(lang, '已重做一步', '已重做一步', 'Redid change')
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleRestoreOriginal = async () => {
    if (!isModifiedFromOriginal(undoStack) || busy) return;
    setRestoreConfirmOpen(false);
    setBusy(true);
    setErrorMsg(null);
    try {
      const nextStack = restoreOriginalStack(undoStack);
      const nextCode = currentUndoValue(nextStack);
      const res = await transport.parseDecorateBuild({ lang, pobCode: nextCode });
      await persistUpdatedBuild(
        nextCode,
        (res.snapshot as Record<string, unknown> | undefined) ?? card.snapshot,
        nextStack,
        pickText(lang, '已恢复导入原稿（可撤销）', '已恢復匯入原稿（可撤銷）', 'Restored original import (undoable)')
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleExport = async (format: 'code' | 'xml') => {
    setErrorMsg(null);
    try {
      const res = await requestScopedEditor('export', {});
      const code = String(res.code ?? currentCode);
      const xml = String(res.xml ?? '');
      if (format === 'xml') {
        downloadTextFile(`PoB2-${card.id}.xml`, xml || code);
        setStatusMsg(pickText(lang, '已导出 XML 文件', '已匯出 XML 檔案', 'XML exported'));
      } else {
        try {
          await navigator.clipboard.writeText(code);
          setStatusMsg(pickText(lang, '已复制 PoB2 分享码', '已複製 PoB2 分享碼', 'PoB2 code copied'));
        } catch {
          downloadTextFile(`PoB2-${card.id}.txt`, code);
          setStatusMsg(
            pickText(
              lang,
              '剪贴板不可用，已下载分享码文件',
              '剪貼簿不可用，已下載分享碼檔案',
              'Clipboard unavailable · downloaded code file'
            )
          );
        }
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    }
  };

  const activePlan = plans.find((p) => p.id === activePlanId) ?? plans[0] ?? null;
  const treeDiff =
    activePlan && treeOpen
      ? computeTreeNodeDiff((card.snapshot as CardSnapshot | undefined)?.tree_build, activePlan)
      : null;

  const isReadonly = Boolean(editorState?.readonly) || (!card.hasPob && !card.pobCurrent && !card.pobOriginal);
  const edited = isModifiedFromOriginal(undoStack) || Boolean(editorState?.edited);

  return (
    <>
      <div className="pce-bar">
        <span className="pce-status" role="status">
          <span className="pce-status-dot" />
          <span>
            {loading
              ? pickText(lang, '正在读取 PoB2 原档…', '正在讀取 PoB2 原檔…', 'Loading PoB2 source…')
              : statusMsg
                ? statusMsg
                : isReadonly
                  ? pickText(lang, '只读卡片（无 PoB2 原档）', '唯讀卡片（無 PoB2 原檔）', 'Read-only card (no PoB2 source)')
                  : edited
                    ? pickText(lang, '已修改 · 待 PoB2 重算', '已修改 · 待 PoB2 重算', 'Edited locally · stats pending')
                    : pickText(lang, 'PoB2 · 原始版本', 'PoB2 · 原始版本', 'PoB2 · original')}
          </span>
        </span>

        {!isReadonly && (
          <>
            <button
              type="button"
              className="bd-btn bd-btn-sm"
              disabled={busy}
              onClick={() => {
                setLevelInput(String(editorState?.level ?? card.level ?? 1));
                setLevelOpen(true);
              }}
            >
              {pickText(lang, '等级', '等級', 'Level')}
            </button>
            <button
              type="button"
              className="bd-btn bd-btn-sm"
              disabled={busy}
              onClick={() => {
                setGearInitialSlot(undefined);
                setGearOpen(true);
              }}
            >
              {pickText(lang, '装备', '裝備', 'Gear')}
            </button>
            <button
              type="button"
              className="bd-btn bd-btn-sm"
              disabled={busy}
              onClick={() => {
                setSkillInitialGroup(null);
                setSkillOpen(true);
              }}
            >
              <IconLayers size={12} />
              <span>{pickText(lang, '技能组', '技能組', 'Skills')}</span>
            </button>
            <button
              type="button"
              className="bd-btn bd-btn-sm"
              disabled={busy}
              onClick={() => {
                setKeepMissingNodes(true);
                setTreeOpen(true);
              }}
            >
              <IconTree size={12} />
              <span>{pickText(lang, '应用天赋', '應用天賦', 'Apply tree')}</span>
            </button>

            <button
              type="button"
              className="bd-btn bd-btn-sm"
              title={pickText(lang, '撤销（最多 20 步）', '撤銷（最多 20 步）', 'Undo (up to 20 steps)')}
              disabled={!canUndoStack(undoStack) || busy}
              onClick={() => void handleUndo()}
            >
              <IconUndo size={12} />
              <span>{pickText(lang, '撤销', '撤銷', 'Undo')}</span>
            </button>
            <button
              type="button"
              className="bd-btn bd-btn-sm"
              disabled={!canRedoStack(undoStack) || busy}
              onClick={() => void handleRedo()}
            >
              <IconRedo size={12} />
              <span>{pickText(lang, '重做', '重做', 'Redo')}</span>
            </button>
            <button
              type="button"
              className="bd-btn bd-btn-sm"
              disabled={!isModifiedFromOriginal(undoStack) || busy}
              onClick={() => setRestoreConfirmOpen(true)}
            >
              <IconRestore size={12} />
              <span>{pickText(lang, '恢复原稿', '恢復原稿', 'Restore')}</span>
            </button>
            <button
              type="button"
              className="bd-btn bd-btn-sm"
              disabled={busy}
              onClick={() => void handleExport('code')}
            >
              <IconCopy size={12} />
              <span>{pickText(lang, '复制 PoB2 码', '複製 PoB2 碼', 'Copy PoB2')}</span>
            </button>
            <button
              type="button"
              className="bd-btn bd-btn-sm"
              disabled={busy}
              onClick={() => void handleExport('xml')}
            >
              <IconDownload size={12} />
              <span>{pickText(lang, '导出 XML', '匯出 XML', 'Export XML')}</span>
            </button>
          </>
        )}
      </div>

      {errorMsg && (
        <div className="bd-notice bd-notice-err" role="alert">
          {errorMsg}
        </div>
      )}

      {/* Level Edit Modal */}
      {levelOpen && (
        <div className="bd-modal-mask" onClick={() => setLevelOpen(false)}>
          <div className="bd-modal" style={{ maxWidth: 420 }} onClick={(e) => e.stopPropagation()}>
            <header className="bd-modal-hd">
              <h3>{pickText(lang, '修改角色等级', '修改角色等級', 'Character level')}</h3>
              <button type="button" className="bd-btn bd-btn-ghost bd-btn-icon" onClick={() => setLevelOpen(false)}>
                <IconClose size={14} />
              </button>
            </header>
            <div className="bd-modal-body">
              <label className="bd-field">
                <span>{pickText(lang, '等级 · 1–100', '等級 · 1–100', 'Level · 1–100')}</span>
                <input
                  type="number"
                  min={1}
                  max={100}
                  className="bd-input bd-input-mono"
                  value={levelInput}
                  onChange={(e) => setLevelInput(e.target.value)}
                />
              </label>
            </div>
            <footer className="bd-modal-ft">
              <button type="button" className="bd-btn" onClick={() => setLevelOpen(false)}>
                {pickText(lang, '取消', '取消', 'Cancel')}
              </button>
              <button
                type="button"
                className="bd-btn bd-btn-primary"
                disabled={busy}
                onClick={() => {
                  const lv = Math.max(1, Math.min(100, Math.round(Number(levelInput) || 1)));
                  setLevelOpen(false);
                  void commitOperation({ kind: 'level', level: lv });
                }}
              >
                {pickText(lang, '预览并保存', '預覽並儲存', 'Preview & save')}
              </button>
            </footer>
          </div>
        </div>
      )}

      {/* Gear Picker Modal */}
      <GearPickerModal
        open={gearOpen}
        slots={editorState?.slots ?? []}
        initialSlot={gearInitialSlot}
        onClose={() => setGearOpen(false)}
        requestEditor={(action, payload) => requestScopedEditor(action, payload)}
        onCommitOp={commitOperation}
      />

      {/* Skill Picker Modal */}
      <SkillPickerModal
        open={skillOpen}
        groups={editorState?.groups ?? []}
        initialGroupIndex={skillInitialGroup}
        onClose={() => setSkillOpen(false)}
        requestEditor={(action, payload) => requestScopedEditor(action, payload)}
        onCommitOp={commitOperation}
      />

      {/* Apply Tree Modal */}
      {treeOpen && (
        <div className="bd-modal-mask" onClick={() => setTreeOpen(false)}>
          <div className="bd-modal" onClick={(e) => e.stopPropagation()}>
            <header className="bd-modal-hd">
              <h3>{pickText(lang, '应用当前天赋规划', '應用當前天賦規劃', 'Apply current tree plan')}</h3>
              <button type="button" className="bd-btn bd-btn-ghost bd-btn-icon" onClick={() => setTreeOpen(false)}>
                <IconClose size={14} />
              </button>
            </header>
            <div className="bd-modal-body">
              {!activePlan ? (
                <div className="bd-empty">
                  {pickText(
                    lang,
                    '天赋规划器中暂无方案，请先「载入天赋树」调整后再返回应用。',
                    '天賦規劃器中暫無方案，請先「載入天賦樹」調整後再返回應用。',
                    'No active plan in the tree planner yet. Load into the planner first.'
                  )}
                </div>
              ) : (
                <>
                  <div style={{ fontSize: 13 }}>
                    <strong>{activePlan.name}</strong>
                    <span className="bd-panel-hint" style={{ marginLeft: 8 }}>
                      {activePlan.className} {activePlan.ascendancyName}
                    </span>
                  </div>
                  {treeDiff && (
                    <div className="bd-notice mono-num">
                      {treeDiff.beforeCount} → {treeDiff.afterCount} (+{treeDiff.added.length} / −{treeDiff.removed.length})
                    </div>
                  )}
                  {treeDiff && treeDiff.removed.length > 0 && (
                    <label style={{ display: 'inline-flex', alignItems: 'center', gap: 8, fontSize: 12.5 }}>
                      <input
                        type="checkbox"
                        checked={keepMissingNodes}
                        onChange={(e) => setKeepMissingNodes(e.target.checked)}
                      />
                      <span>
                        {pickText(
                          lang,
                          `保留规划器中缺少的 ${treeDiff.removed.length} 个旧节点（推荐）`,
                          `保留規劃器中缺少的 ${treeDiff.removed.length} 個舊節點（推薦）`,
                          `Keep ${treeDiff.removed.length} nodes missing from planner (recommended)`
                        )}
                      </span>
                    </label>
                  )}
                </>
              )}
            </div>
            <footer className="bd-modal-ft">
              <button type="button" className="bd-btn" onClick={() => setTreeOpen(false)}>
                {pickText(lang, '取消', '取消', 'Cancel')}
              </button>
              {activePlan && (
                <button
                  type="button"
                  className="bd-btn bd-btn-primary"
                  disabled={busy}
                  onClick={() => {
                    const op: EditorOperation = {
                      kind: 'apply_tree',
                      plan: activePlan,
                      keepMissingNodes,
                    };
                    setTreeOpen(false);
                    void commitOperation(op);
                  }}
                >
                  {pickText(lang, '预览差异并应用', '預覽差異並應用', 'Preview diff & apply')}
                </button>
              )}
            </footer>
          </div>
        </div>
      )}

      {/* Restore Original Confirm Modal */}
      {restoreConfirmOpen && (
        <div className="bd-modal-mask" onClick={() => setRestoreConfirmOpen(false)}>
          <div className="bd-modal" style={{ maxWidth: 420 }} onClick={(e) => e.stopPropagation()}>
            <header className="bd-modal-hd">
              <h3>{pickText(lang, '恢复导入原稿', '恢復匯入原稿', 'Restore original import')}</h3>
              <button type="button" className="bd-btn bd-btn-ghost bd-btn-icon" onClick={() => setRestoreConfirmOpen(false)}>
                <IconClose size={14} />
              </button>
            </header>
            <div className="bd-modal-body">
              <p style={{ margin: 0, fontSize: 13, color: 'var(--ink-muted)' }}>
                {pickText(
                  lang,
                  '将当前 PoB2 内容恢复至首次导入时的原稿。该操作会压入撤销栈，可随时撤销。',
                  '將當前 PoB2 內容恢復至首次匯入時的原稿。該操作會壓入撤銷棧，可隨時撤銷。',
                  'Restore the build to the original imported PoB2 document. You can undo this afterwards.'
                )}
              </p>
            </div>
            <footer className="bd-modal-ft">
              <button type="button" className="bd-btn" onClick={() => setRestoreConfirmOpen(false)}>
                {pickText(lang, '取消', '取消', 'Cancel')}
              </button>
              <button
                type="button"
                className="bd-btn bd-btn-primary"
                onClick={() => void handleRestoreOriginal()}
              >
                {pickText(lang, '确认恢复', '確認恢復', 'Restore')}
              </button>
            </footer>
          </div>
        </div>
      )}

      {/* Diff Review Confirmation Modal */}
      {pendingPreview && (
        <div
          className="bd-modal-mask"
          onClick={() => {
            pendingPreview.resolve(false);
            setPendingPreview(null);
          }}
        >
          <div className="bd-modal" onClick={(e) => e.stopPropagation()}>
            <header className="bd-modal-hd">
              <h3>{pickText(lang, '确认修改差异', '確認修改差異', 'Review changes')}</h3>
              <button
                type="button"
                className="bd-btn bd-btn-ghost bd-btn-icon"
                onClick={() => {
                  pendingPreview.resolve(false);
                  setPendingPreview(null);
                }}
              >
                <IconClose size={14} />
              </button>
            </header>
            <div className="bd-modal-body">
              {(pendingPreview.preview.changes ?? []).length > 0 ? (
                pendingPreview.preview.changes!.map((row, i) => (
                  <div key={`${row.field}-${i}`} style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                    <strong style={{ fontSize: 12.5 }}>{row.field}</strong>
                    <pre className="bd-diff-block bd-diff-before">− {row.before || '—'}</pre>
                    <pre className="bd-diff-block bd-diff-after">+ {row.after || '—'}</pre>
                  </div>
                ))
              ) : (
                <pre className="bd-diff-block bd-diff-after">
                  {JSON.stringify(pendingPreview.preview.diff ?? pendingPreview.op, null, 2)}
                </pre>
              )}
            </div>
            <footer className="bd-modal-ft">
              <button
                type="button"
                className="bd-btn"
                onClick={() => {
                  pendingPreview.resolve(false);
                  setPendingPreview(null);
                }}
              >
                {pickText(lang, '取消', '取消', 'Cancel')}
              </button>
              <button
                type="button"
                className="bd-btn bd-btn-primary"
                onClick={() => {
                  pendingPreview.resolve(true);
                  setPendingPreview(null);
                }}
              >
                {pickText(lang, '确认应用', '確認應用', 'Apply changes')}
              </button>
            </footer>
          </div>
        </div>
      )}
    </>
  );
}
