import { useCallback, useEffect, useState } from 'react';
import { useI18n } from '../../i18n/index.js';
import { usePlatform } from '../../platform/PlatformProvider.js';
import { isSafeLocalIcon } from './affixTipModel.js';
import { isGroupReadOnly, pickText } from './cardState.js';
import { IconArrowLeft, IconClose, IconLock, IconPlus, IconTrash } from './CardIcons.js';
import type {
  CardGem,
  CardSkillGroup,
  EditorOperation,
  PobGemSearchItem,
} from './types.js';

export interface SkillPickerModalProps {
  open: boolean;
  groups: CardSkillGroup[];
  initialGroupIndex?: number | null;
  onClose: () => void;
  requestEditor: (
    action: 'gem-search',
    payload: Record<string, unknown>
  ) => Promise<Record<string, unknown>>;
  onCommitOp: (op: EditorOperation) => Promise<boolean>;
}

interface GemDraft {
  level: string;
  quality: string;
  enabled: boolean;
  origLevel: number;
  origQuality: number;
  origEnabled: boolean;
  group: number;
  gem: number;
}

type AtlasMode = 'add_group' | 'add_support' | 'replace_gem';

export function SkillPickerModal({
  open,
  groups,
  initialGroupIndex,
  onClose,
  requestEditor,
  onCommitOp,
}: SkillPickerModalProps) {
  const { lang } = useI18n();
  const { transport } = usePlatform();
  const isEn = lang === 'en';

  const [view, setView] = useState<'manager' | 'atlas'>('manager');
  const [atlasMode, setAtlasMode] = useState<AtlasMode>('add_group');
  const [targetGroup, setTargetGroup] = useState<number | null>(null);
  const [targetGem, setTargetGem] = useState<CardGem | null>(null);

  const [edits, setEdits] = useState<Record<string, GemDraft>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Atlas search state
  const [searchQuery, setSearchQuery] = useState('');
  const [searchRole, setSearchRole] = useState<'active' | 'support'>('active');
  const [searchResults, setSearchResults] = useState<PobGemSearchItem[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [searching, setSearching] = useState(false);
  const [chosenGem, setChosenGem] = useState<PobGemSearchItem | null>(null);
  const [newLevel, setNewLevel] = useState('1');
  const [newQuality, setNewQuality] = useState('0');
  const [newEnabled, setNewEnabled] = useState(true);

  useEffect(() => {
    if (!open) return;
    setView('manager');
    setEdits({});
    setError(null);
    setChosenGem(null);
  }, [open, groups]);

  const runGemSearch = useCallback(
    async (offset = 0) => {
      setSearching(true);
      setError(null);
      try {
        const res = await requestEditor('gem-search', {
          role: searchRole,
          query: searchQuery.trim(),
          offset,
        });
        const items = Array.isArray(res.items) ? (res.items as PobGemSearchItem[]) : [];
        setSearchResults((prev) => (offset === 0 ? items : [...prev, ...items]));
        setHasMore(Boolean(res.more));
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        setSearching(false);
      }
    },
    [requestEditor, searchRole, searchQuery]
  );

  useEffect(() => {
    if (!open || view !== 'atlas') return;
    const timer = setTimeout(() => {
      void runGemSearch(0);
    }, 200);
    return () => clearTimeout(timer);
  }, [open, view, searchRole, searchQuery, runGemSearch]);

  if (!open) return null;

  const gemDisplayName = (g: Pick<CardGem, 'name' | 'english_name' | 'db_name'>) =>
    isEn ? g.english_name || g.name || g.db_name || '' : g.db_name || g.name || g.english_name || '';

  const groupLabel = (group: CardSkillGroup, idx: number): string => {
    const d = group.display;
    if (d && !Array.isArray(d) && typeof d === 'object') {
      return (isEn ? d.en || d.english_name || d.name : d.zh || d.name || d.cn) || group.label || '';
    }
    return (isEn && group.label_en) || group.label || group.db_name || group.name || `#${idx + 1}`;
  };

  const dirtyEdits = Object.values(edits).filter(
    (e) =>
      Number(e.level) !== e.origLevel ||
      Number(e.quality) !== e.origQuality ||
      e.enabled !== e.origEnabled
  );

  const openAtlas = (mode: AtlasMode, group?: CardSkillGroup, gem?: CardGem) => {
    if (dirtyEdits.length > 0) {
      setError(
        pickText(
          lang,
          '请先保存或重置尚未提交的宝石数值修改。',
          '請先儲存或重設尚未提交的寶石數值修改。',
          'Save or reset pending gem edits first.'
        )
      );
      return;
    }
    if (group && isGroupReadOnly(group) && mode !== 'add_group') {
      return;
    }
    setAtlasMode(mode);
    setTargetGroup(group?.index ?? null);
    setTargetGem(gem ?? null);
    setSearchRole(
      mode === 'add_group'
        ? 'active'
        : mode === 'add_support'
          ? 'support'
          : gem?.role === 'support'
            ? 'support'
            : 'active'
    );
    setNewLevel(String(gem?.level ?? 1));
    setNewQuality(String(gem?.quality ?? 0));
    setNewEnabled(gem?.enabled !== false);
    setChosenGem(null);
    setSearchQuery('');
    setError(null);
    setView('atlas');
  };

  const updateGemEdit = (groupId: number, gemId: number, orig: CardGem, patch: Partial<GemDraft>) => {
    const key = `${groupId}:${gemId}`;
    setEdits((prev) => {
      const existing: GemDraft = prev[key] ?? {
        level: String(orig.level ?? 1),
        quality: String(orig.quality ?? 0),
        enabled: orig.enabled !== false,
        origLevel: orig.level ?? 1,
        origQuality: orig.quality ?? 0,
        origEnabled: orig.enabled !== false,
        group: groupId,
        gem: gemId,
      };
      return {
        ...prev,
        [key]: { ...existing, ...patch },
      };
    });
  };

  const commitPendingGemEdits = async () => {
    if (dirtyEdits.length === 0 || busy) return;
    const changes: Array<Record<string, unknown>> = [];
    for (const entry of dirtyEdits) {
      const lv = Number(entry.level);
      const q = Number(entry.quality);
      if (!Number.isInteger(lv) || lv < 1 || lv > 100) {
        setError(pickText(lang, '宝石等级须为 1–100 整数。', '寶石等級須為 1–100 整數。', 'Level must be an integer between 1 and 100.'));
        return;
      }
      if (!Number.isInteger(q) || q < 0 || q > 100) {
        setError(pickText(lang, '宝石品质须为 0–100 整数。', '寶石品質須為 0–100 整數。', 'Quality must be an integer between 0 and 100.'));
        return;
      }
      changes.push({
        kind: 'gem',
        group: entry.group,
        gem: entry.gem,
        level: lv,
        quality: q,
        enabled: entry.enabled,
      });
    }
    setBusy(true);
    setError(null);
    try {
      const op: EditorOperation =
        changes.length === 1
          ? (changes[0] as EditorOperation)
          : { kind: 'gem_values', changes };
      const ok = await onCommitOp(op);
      if (ok) setEdits({});
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const commitImmediate = async (op: EditorOperation) => {
    if (busy) return;
    if (dirtyEdits.length > 0) {
      setError(
        pickText(
          lang,
          '请先保存未提交的宝石数值修改。',
          '請先儲存未提交的寶石數值修改。',
          'Save pending gem edits first.'
        )
      );
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const ok = await onCommitOp(op);
      if (ok && view === 'atlas') {
        setView('manager');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const commitAtlasSelection = async () => {
    if (!chosenGem || busy) return;
    const lv = Number(newLevel);
    const q = Number(newQuality);
    if (!Number.isInteger(lv) || lv < 1 || lv > 100) {
      setError(pickText(lang, '等级须为 1–100 的整数。', '等級須為 1–100 的整數。', 'Level must be 1–100.'));
      return;
    }
    if (!Number.isInteger(q) || q < 0 || q > 100) {
      setError(pickText(lang, '品质须为 0–100 的整数。', '品質須為 0–100 的整數。', 'Quality must be 0–100.'));
      return;
    }
    if (atlasMode === 'replace_gem' && targetGroup !== null && targetGem) {
      await commitImmediate({
        kind: 'replace_gem',
        group: targetGroup,
        gem: targetGem.index ?? 0,
        id: chosenGem.id,
        level: lv,
        quality: q,
        enabled: newEnabled,
      });
    } else if (atlasMode === 'add_support' && targetGroup !== null) {
      await commitImmediate({
        kind: 'add_support',
        group: targetGroup,
        id: chosenGem.id,
        level: lv,
        quality: q,
        enabled: newEnabled,
      });
    } else {
      await commitImmediate({
        kind: 'add_group',
        id: chosenGem.id,
        level: lv,
        quality: q,
        enabled: newEnabled,
      });
    }
  };

  return (
    <div className="bd-modal-mask" onClick={onClose}>
      <div
        className="bd-modal bd-modal-wide"
        role="dialog"
        aria-modal="true"
        aria-label={pickText(lang, '技能组编辑', '技能組編輯', 'Skill groups')}
        onClick={(e) => e.stopPropagation()}
      >
        <header className="bd-modal-hd">
          <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            {view === 'atlas' && (
              <button
                type="button"
                className="bd-btn bd-btn-sm bd-btn-ghost"
                onClick={() => setView('manager')}
              >
                <IconArrowLeft size={13} />
                <span>{pickText(lang, '返回', '返回', 'Back')}</span>
              </button>
            )}
            <h3>
              {view === 'manager'
                ? pickText(lang, '管理技能组', '管理技能組', 'Skill groups')
                : atlasMode === 'add_group'
                  ? pickText(lang, '新增技能组', '新增技能組', 'New skill group')
                  : atlasMode === 'add_support'
                    ? pickText(lang, '添加辅助宝石', '新增輔助寶石', 'Add support gem')
                    : pickText(lang, '从图鉴替换宝石', '從圖鑑替換寶石', 'Replace gem from atlas')}
            </h3>
          </div>
          <button type="button" className="bd-btn bd-btn-ghost bd-btn-icon" onClick={onClose}>
            <IconClose size={15} />
          </button>
        </header>

        <div className="bd-modal-body">
          {error && <div className="bd-notice bd-notice-err" role="alert">{error}</div>}

          {view === 'manager' ? (
            <>
              <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                <span className="bd-panel-hint">
                  {pickText(
                    lang,
                    'Generated / 侍从技能组为只读保护；调整宝石数值后点击右下角保存。',
                    'Generated / 侍從技能組為唯讀保護；調整寶石數值後點擊右下角儲存。',
                    'Generated and Squire groups are read-only protected. Save numeric gem edits below.'
                  )}
                </span>
                <button
                  type="button"
                  className="bd-btn bd-btn-primary bd-btn-sm"
                  disabled={busy}
                  onClick={() => openAtlas('add_group')}
                >
                  <IconPlus size={12} />
                  <span>{pickText(lang, '新增技能组', '新增技能組', 'New group')}</span>
                </button>
              </div>

              {groups.length === 0 ? (
                <div className="bd-empty">
                  {pickText(lang, '当前技能套为空。', '當前技能套為空。', 'No skill groups in this build.')}
                </div>
              ) : (
                groups.map((group, gIdx) => {
                  const groupId = group.index ?? gIdx;
                  const readOnly = isGroupReadOnly(group);
                  const gems = (group.gems ?? group.socketedGems ?? []) as CardGem[];
                  const isFocused = initialGroupIndex !== null && initialGroupIndex === groupId;

                  return (
                    <section
                      key={`grp-${groupId}-${gIdx}`}
                      className="bd-group-card"
                      style={isFocused ? { borderColor: 'var(--accent-bronze)' } : undefined}
                    >
                      <div className="bd-panel-hd">
                        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
                          <strong style={{ fontSize: 13 }}>
                            {pickText(lang, '技能组', '技能組', 'Group')} {groupId + 1} · {groupLabel(group, gIdx)}
                          </strong>
                          {group.primary && (
                            <span className="bd-badge bd-badge-bronze">
                              {pickText(lang, '主组', '主組', 'Primary')}
                            </span>
                          )}
                          {group.enabled === false && (
                            <span className="bd-badge">
                              {pickText(lang, '已停用', '已停用', 'Disabled')}
                            </span>
                          )}
                          {readOnly && (
                            <span className="bd-badge bd-badge-copper">
                              <IconLock size={10} />
                              <span>
                                {group.skill_source === 'companion'
                                  ? pickText(lang, '侍从只读', '侍從唯讀', 'Squire · Read-only')
                                  : pickText(lang, '生成只读', '生成唯讀', 'Generated · Read-only')}
                              </span>
                            </span>
                          )}
                        </div>

                        <div className="bd-toolbar-group">
                          {!group.primary && gems.some((gm) => gm.role === 'active') && !readOnly && (
                            <button
                              type="button"
                              className="bd-btn bd-btn-sm"
                              disabled={busy}
                              onClick={() => void commitImmediate({ kind: 'primary_group', group: groupId })}
                            >
                              {pickText(lang, '设为主组', '設為主組', 'Set primary')}
                            </button>
                          )}
                          {!readOnly && (
                            <>
                              <button
                                type="button"
                                className="bd-btn bd-btn-sm"
                                disabled={busy}
                                onClick={() => openAtlas('add_support', group)}
                              >
                                <IconPlus size={11} />
                                <span>{pickText(lang, '辅助', '輔助', 'Support')}</span>
                              </button>
                              <button
                                type="button"
                                className="bd-btn bd-btn-sm bd-btn-danger"
                                disabled={busy}
                                onClick={() => void commitImmediate({ kind: 'remove_group', group: groupId })}
                              >
                                <IconTrash size={11} />
                              </button>
                            </>
                          )}
                        </div>
                      </div>

                      {gems.map((gem, gemIdx) => {
                        const gemId = gem.index ?? gemIdx;
                        const editKey = `${groupId}:${gemId}`;
                        const draft = edits[editKey];
                        const lvVal = draft ? draft.level : String(gem.level ?? 1);
                        const qVal = draft ? draft.quality : String(gem.quality ?? 0);
                        const onVal = draft ? draft.enabled : gem.enabled !== false;

                        return (
                          <div className="bd-gem-edit-row" key={`gem-${editKey}`}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                              {isSafeLocalIcon(gem.icon) && (
                                <img src={transport.assetUrl(gem.icon!)} alt="" style={{ width: 18, height: 18, objectFit: 'contain' }} />
                              )}
                              <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                {gemDisplayName(gem)}
                              </span>
                              <span className={`bd-badge${gem.role === 'support' ? ' bd-badge-blue' : ' bd-badge-verdigris'}`}>
                                {gem.role === 'support'
                                  ? pickText(lang, '辅助', '輔助', 'Support')
                                  : pickText(lang, '主动', '主動', 'Active')}
                              </span>
                            </div>

                            <input
                              type="number"
                              min={1}
                              max={100}
                              className="bd-input bd-input-mono"
                              disabled={readOnly || busy}
                              aria-label="Level"
                              title={pickText(lang, '等级', '等級', 'Level')}
                              value={lvVal}
                              onChange={(e) => updateGemEdit(groupId, gemId, gem, { level: e.target.value })}
                            />
                            <input
                              type="number"
                              min={0}
                              max={100}
                              className="bd-input bd-input-mono"
                              disabled={readOnly || busy}
                              aria-label="Quality"
                              title={pickText(lang, '品质 %', '品質 %', 'Quality %')}
                              value={qVal}
                              onChange={(e) => updateGemEdit(groupId, gemId, gem, { quality: e.target.value })}
                            />
                            <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 11.5, color: 'var(--ink-muted)' }}>
                              <input
                                type="checkbox"
                                disabled={readOnly || busy}
                                checked={onVal}
                                onChange={(e) => updateGemEdit(groupId, gemId, gem, { enabled: e.target.checked })}
                              />
                              <span>{pickText(lang, '启用', '啟用', 'On')}</span>
                            </label>

                            {!readOnly && (
                              <div style={{ display: 'inline-flex', gap: 4 }}>
                                <button
                                  type="button"
                                  className="bd-btn bd-btn-sm"
                                  disabled={busy}
                                  onClick={() => openAtlas('replace_gem', group, gem)}
                                >
                                  {pickText(lang, '替换', '替換', 'Swap')}
                                </button>
                                {gem.role === 'support' && (
                                  <button
                                    type="button"
                                    className="bd-btn bd-btn-sm bd-btn-danger"
                                    disabled={busy}
                                    onClick={() =>
                                      void commitImmediate({
                                        kind: 'remove_support',
                                        group: groupId,
                                        gem: gemId,
                                      })
                                    }
                                  >
                                    <IconClose size={11} />
                                  </button>
                                )}
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </section>
                  );
                })
              )}
            </>
          ) : (
            <>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                <label className="bd-field" style={{ flex: 1, minWidth: 180 }}>
                  <span>{pickText(lang, '搜索宝石', '搜尋寶石', 'Search gems')}</span>
                  <input
                    type="search"
                    className="bd-input"
                    maxLength={100}
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder={pickText(lang, '中文名、英文名或效果', '中文名、英文名或效果', 'Chinese, English, or effect')}
                  />
                </label>
                <label className="bd-field" style={{ width: 150 }}>
                  <span>{pickText(lang, '类型', '型別', 'Type')}</span>
                  <select
                    className="bd-select"
                    disabled={atlasMode === 'add_support'}
                    value={searchRole}
                    onChange={(e) => setSearchRole(e.target.value as 'active' | 'support')}
                  >
                    <option value="active">{pickText(lang, '主动与增益', '主動與增益', 'Active & aura')}</option>
                    <option value="support">{pickText(lang, '辅助', '輔助', 'Support')}</option>
                  </select>
                </label>
              </div>

              <div className="bd-picker-grid">
                <div className="bd-picker-list">
                  {searching && searchResults.length === 0 ? (
                    <div className="bd-skeleton-card">
                      <div className="bd-skeleton-bar" style={{ width: '70%' }} />
                      <div className="bd-skeleton-bar" style={{ width: '50%' }} />
                    </div>
                  ) : searchResults.length === 0 ? (
                    <div className="bd-empty">
                      {pickText(lang, '没有匹配的宝石。', '沒有匹配的寶石。', 'No matching gems.')}
                    </div>
                  ) : (
                    searchResults.map((item) => (
                      <button
                        key={item.id}
                        type="button"
                        className={`bd-picker-item${chosenGem?.id === item.id ? ' is-selected' : ''}`}
                        onClick={() => setChosenGem(item)}
                      >
                        {isSafeLocalIcon(item.icon) && <img src={transport.assetUrl(item.icon!)} alt="" />}
                        <div style={{ minWidth: 0 }}>
                          <div style={{ fontSize: 12.5, fontWeight: 500 }}>
                            {gemDisplayName(item)}
                          </div>
                          {item.description && (
                            <div className="bd-panel-hint" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                              {item.description}
                            </div>
                          )}
                        </div>
                      </button>
                    ))
                  )}
                  {hasMore && (
                    <button
                      type="button"
                      className="bd-btn bd-btn-sm"
                      disabled={searching}
                      onClick={() => void runGemSearch(searchResults.length)}
                    >
                      {pickText(lang, '加载更多', '載入更多', 'Load more')}
                    </button>
                  )}
                </div>

                <div className="bd-picker-preview">
                  {!chosenGem ? (
                    <div className="bd-empty" style={{ borderStyle: 'none' }}>
                      {pickText(lang, '选择一颗宝石以预览并设置等级品质。', '選擇一顆寶石以預覽並設定等級品質。', 'Select a gem to preview and configure level/quality.')}
                    </div>
                  ) : (
                    <>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                        {isSafeLocalIcon(chosenGem.icon) && (
                          <img src={transport.assetUrl(chosenGem.icon!)} alt="" style={{ width: 28, height: 28, objectFit: 'contain' }} />
                        )}
                        <strong>{gemDisplayName(chosenGem)}</strong>
                      </div>
                      {chosenGem.description && (
                        <p style={{ margin: 0, fontSize: 12, color: 'var(--ink-muted)' }}>
                          {chosenGem.description}
                        </p>
                      )}
                      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                        <label className="bd-field">
                          <span>{pickText(lang, '等级', '等級', 'Level')}</span>
                          <input
                            type="number"
                            min={1}
                            max={100}
                            className="bd-input bd-input-mono"
                            value={newLevel}
                            onChange={(e) => setNewLevel(e.target.value)}
                          />
                        </label>
                        <label className="bd-field">
                          <span>{pickText(lang, '品质 %', '品質 %', 'Quality %')}</span>
                          <input
                            type="number"
                            min={0}
                            max={100}
                            className="bd-input bd-input-mono"
                            value={newQuality}
                            onChange={(e) => setNewQuality(e.target.value)}
                          />
                        </label>
                      </div>
                      <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12 }}>
                        <input
                          type="checkbox"
                          checked={newEnabled}
                          onChange={(e) => setNewEnabled(e.target.checked)}
                        />
                        <span>{pickText(lang, '启用宝石', '啟用寶石', 'Enabled')}</span>
                      </label>
                    </>
                  )}
                </div>
              </div>
            </>
          )}
        </div>

        <footer className="bd-modal-ft">
          <button type="button" className="bd-btn" onClick={onClose}>
            {pickText(lang, '关闭', '關閉', 'Close')}
          </button>
          {view === 'manager' && dirtyEdits.length > 0 && (
            <button
              type="button"
              className="bd-btn bd-btn-primary"
              disabled={busy}
              onClick={() => void commitPendingGemEdits()}
            >
              {pickText(
                lang,
                `保存宝石修改 (${dirtyEdits.length})`,
                `儲存寶石修改 (${dirtyEdits.length})`,
                `Save gem edits (${dirtyEdits.length})`
              )}
            </button>
          )}
          {view === 'atlas' && chosenGem && (
            <button
              type="button"
              className="bd-btn bd-btn-primary"
              disabled={busy}
              onClick={() => void commitAtlasSelection()}
            >
              {atlasMode === 'add_group'
                ? pickText(lang, '创建技能组', '建立技能組', 'Create group')
                : atlasMode === 'add_support'
                  ? pickText(lang, '添加辅助', '新增輔助', 'Add support')
                  : pickText(lang, '替换宝石', '替換寶石', 'Replace gem')}
            </button>
          )}
        </footer>
      </div>
    </div>
  );
}
