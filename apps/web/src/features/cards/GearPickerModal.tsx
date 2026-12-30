import { useCallback, useEffect, useState } from 'react';
import { useI18n } from '../../i18n/index.js';
import { usePlatform } from '../../platform/PlatformProvider.js';
import { isSafeLocalIcon } from './affixTipModel.js';
import { pickText } from './cardState.js';
import { IconClose, IconPlus, IconSearch, IconTrash } from './CardIcons.js';
import {
  ItemValueEditor,
  buildItemValueEditOp,
  createInitialItemValueDraft,
  type ItemValueDraft,
} from './ItemValueEditor.js';
import type {
  EditorOperation,
  PobCatalogModifier,
  PobEditorSlotSummary,
  PobGearItem,
} from './types.js';

export interface GearPickerModalProps {
  open: boolean;
  slots: PobEditorSlotSummary[];
  initialSlot?: string;
  onClose: () => void;
  requestEditor: (
    action: 'gear' | 'gear-search' | 'gear-mods',
    payload: Record<string, unknown>
  ) => Promise<Record<string, unknown>>;
  onCommitOp: (op: EditorOperation) => Promise<boolean>;
}

const SLOT_LABELS_ZH: Record<string, string> = {
  'Weapon 1': '主手 I',
  'Weapon 2': '副手 I',
  'Weapon 1 Swap': '主手 II',
  'Weapon 2 Swap': '副手 II',
  'Weapon 1 Set 3': '主手 III',
  'Weapon 2 Set 3': '副手 III',
  Helmet: '头盔',
  'Body Armour': '胸甲',
  Gloves: '手套',
  Boots: '鞋子',
  Amulet: '项链',
  Belt: '腰带',
};

function formatSlotName(name: string, isEn: boolean): string {
  if (isEn) return name;
  return (
    SLOT_LABELS_ZH[name] ??
    name
      .replace(/^Ring /, '戒指 ')
      .replace(/^Charm /, '咒符 ')
      .replace(/^Flask /, '药剂 ')
  );
}

export function GearPickerModal({
  open,
  slots,
  initialSlot,
  onClose,
  requestEditor,
  onCommitOp,
}: GearPickerModalProps) {
  const { lang } = useI18n();
  const { transport } = usePlatform();
  const isEn = lang === 'en';

  const defaultSlot =
    initialSlot || slots.find((s) => s.filled)?.name || slots[0]?.name || 'Weapon 1';

  const [slot, setSlot] = useState(defaultSlot);
  const [mode, setMode] = useState<'current' | 'choose'>('current');
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [currentItem, setCurrentItem] = useState<PobGearItem | null>(null);
  const [spares, setSpares] = useState<PobGearItem[]>([]);
  const [valueDraft, setValueDraft] = useState<ItemValueDraft | null>(null);

  // Search state
  const [query, setQuery] = useState('');
  const [rarity, setRarity] = useState<'all' | 'unique' | 'base'>('all');
  const [results, setResults] = useState<PobGearItem[]>([]);
  const [moreResults, setMoreResults] = useState(false);
  const [selectedCatalogItem, setSelectedCatalogItem] = useState<PobGearItem | null>(null);
  const [ilvl, setIlvl] = useState('82');
  const [rollPct, setRollPct] = useState(50);

  // Base modifier picker state
  const [modQuery, setModQuery] = useState('');
  const [modChoices, setModChoices] = useState<PobCatalogModifier[]>([]);
  const [selectedModId, setSelectedModId] = useState('');
  const [addedMods, setAddedMods] = useState<PobCatalogModifier[]>([]);

  useEffect(() => {
    if (!open) return;
    setSlot(initialSlot || slots.find((s) => s.filled)?.name || slots[0]?.name || 'Weapon 1');
    setMode('current');
    setError(null);
  }, [open, initialSlot, slots]);

  const loadSlot = useCallback(
    async (targetSlot: string) => {
      setLoading(true);
      setError(null);
      try {
        const res = await requestEditor('gear', { slot: targetSlot });
        const item = (res.item as PobGearItem | null | undefined) ?? null;
        const spareList = Array.isArray(res.spares) ? (res.spares as PobGearItem[]) : [];
        setCurrentItem(item);
        setSpares(spareList);
        setValueDraft(item ? createInitialItemValueDraft(item) : null);
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        setLoading(false);
      }
    },
    [requestEditor]
  );

  useEffect(() => {
    if (!open || mode !== 'current') return;
    void loadSlot(slot);
  }, [open, slot, mode, loadSlot]);

  const searchGear = useCallback(
    async (offset = 0) => {
      setLoading(true);
      setError(null);
      try {
        const res = await requestEditor('gear-search', {
          slot,
          query: query.trim(),
          rarity,
          offset,
        });
        const items = Array.isArray(res.items) ? (res.items as PobGearItem[]) : [];
        setResults((prev) => (offset === 0 ? items : [...prev, ...items]));
        setMoreResults(Boolean(res.more));
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        setLoading(false);
      }
    },
    [requestEditor, slot, query, rarity]
  );

  useEffect(() => {
    if (!open || mode !== 'choose') return;
    const timer = setTimeout(() => {
      void searchGear(0);
    }, 180);
    return () => clearTimeout(timer);
  }, [open, mode, slot, query, rarity, searchGear]);

  const searchMods = useCallback(
    async (targetItem: PobGearItem, q: string) => {
      if (String(targetItem.rarity).toLowerCase() === 'unique' || !targetItem.id) {
        setModChoices([]);
        return;
      }
      try {
        const res = await requestEditor('gear-mods', {
          slot,
          item: targetItem.id,
          query: q.trim(),
          offset: 0,
        });
        const items = Array.isArray(res.items) ? (res.items as PobCatalogModifier[]) : [];
        setModChoices(items);
        if (items[0]) setSelectedModId(items[0].id);
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      }
    },
    [requestEditor, slot]
  );

  useEffect(() => {
    if (!open || mode !== 'choose' || !selectedCatalogItem) return;
    void searchMods(selectedCatalogItem, modQuery);
  }, [open, mode, selectedCatalogItem, modQuery, searchMods]);

  if (!open) return null;

  const handleSaveValues = async () => {
    if (!currentItem || !valueDraft || busy) return;
    const { op, error: valErr } = buildItemValueEditOp(slot, currentItem, valueDraft);
    if (valErr) {
      setError(valErr);
      return;
    }
    if (!op) {
      setError(pickText(lang, '没有数值变化。', '沒有數值變化。', 'No changes to save.'));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const ok = await onCommitOp(op as EditorOperation);
      if (ok) onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleEquipSelected = async () => {
    if (!selectedCatalogItem?.id || busy) return;
    const ilvlNum = Math.max(1, Math.min(100, Math.round(Number(ilvl) || 82)));
    setBusy(true);
    setError(null);
    try {
      const ok = await onCommitOp({
        kind: 'equip',
        slot,
        item: selectedCatalogItem.id,
        ilvl: ilvlNum,
        roll: rollPct,
        mods: addedMods.map((m) => m.id),
      });
      if (ok) onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleSpareEquip = async (itemId: string) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const ok = await onCommitOp({ kind: 'equip_spare', slot, item: itemId });
      if (ok) onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleUnequip = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const ok = await onCommitOp({ kind: 'unequip', slot });
      if (ok) onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="bd-modal-mask" onClick={onClose}>
      <div
        className="bd-modal bd-modal-wide"
        role="dialog"
        aria-modal="true"
        aria-label={pickText(lang, '装备与词缀编辑', '裝備與詞綴編輯', 'Equipment & modifiers')}
        onClick={(e) => e.stopPropagation()}
      >
        <header className="bd-modal-hd">
          <h3>{pickText(lang, '装备与词缀', '裝備與詞綴', 'Equipment & modifiers')}</h3>
          <button type="button" className="bd-btn bd-btn-ghost bd-btn-icon" onClick={onClose}>
            <IconClose size={15} />
          </button>
        </header>

        <div className="bd-modal-body">
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'flex-end' }}>
            <label className="bd-field" style={{ minWidth: 200, flex: '0 0 auto' }}>
              <span>{pickText(lang, '装备栏位', '裝備欄位', 'Equipment slot')}</span>
              <select
                className="bd-select"
                value={slot}
                onChange={(e) => {
                  setSlot(e.target.value);
                  setMode('current');
                  setSelectedCatalogItem(null);
                  setAddedMods([]);
                }}
              >
                {slots.map((s) => (
                  <option key={s.name} value={s.name}>
                    {formatSlotName(s.name, isEn)}
                    {s.filled ? '' : ' —'}
                  </option>
                ))}
              </select>
            </label>

            {mode === 'current' ? (
              <>
                <button
                  type="button"
                  className="bd-btn"
                  onClick={() => {
                    setMode('choose');
                    setSelectedCatalogItem(null);
                    setAddedMods([]);
                  }}
                >
                  <IconSearch size={13} />
                  <span>
                    {currentItem
                      ? pickText(lang, '更换装备', '更換裝備', 'Replace item')
                      : pickText(lang, '选择装备', '選擇裝備', 'Choose item')}
                  </span>
                </button>
                {currentItem && (
                  <button
                    type="button"
                    className="bd-btn bd-btn-danger"
                    disabled={busy}
                    onClick={() => void handleUnequip()}
                  >
                    <IconTrash size={13} />
                    <span>{pickText(lang, '卸下装备', '卸下裝備', 'Unequip')}</span>
                  </button>
                )}
              </>
            ) : (
              <button type="button" className="bd-btn" onClick={() => setMode('current')}>
                {pickText(lang, '返回当前装备', '返回當前裝備', 'Back to equipped item')}
              </button>
            )}
          </div>

          {error && <div className="bd-notice bd-notice-err" role="alert">{error}</div>}

          {loading && mode === 'current' ? (
            <div className="bd-skeleton-card">
              <div className="bd-skeleton-bar" style={{ width: '58%' }} />
              <div className="bd-skeleton-bar" style={{ width: '82%' }} />
              <div className="bd-skeleton-bar" style={{ width: '44%' }} />
            </div>
          ) : mode === 'current' ? (
            <>
              {currentItem && valueDraft ? (
                <div className="bd-panel" style={{ background: 'var(--bg-obsidian)' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                    {isSafeLocalIcon(currentItem.icon) && (
                      <img src={transport.assetUrl(currentItem.icon!)} alt="" style={{ width: 34, height: 34, objectFit: 'contain' }} />
                    )}
                    <div>
                      <div style={{ fontWeight: 600 }}>
                        {currentItem.name || currentItem.base}
                      </div>
                      <div className="bd-panel-hint">
                        {currentItem.base && currentItem.base !== currentItem.name ? `${currentItem.base} · ` : ''}
                        {pickText(lang, '物等', '物等', 'iLvl')} {currentItem.ilvl ?? '—'} ·{' '}
                        {pickText(lang, '插槽', '插槽', 'Sockets')} {currentItem.sockets_total ?? 0}
                        {currentItem.corrupted
                          ? ` · ${pickText(lang, '已腐化', '已腐化', 'Corrupted')}`
                          : ''}
                      </div>
                    </div>
                  </div>
                  <ItemValueEditor
                    slot={slot}
                    item={currentItem}
                    draft={valueDraft}
                    onChangeDraft={setValueDraft}
                  />
                </div>
              ) : (
                <div className="bd-empty">
                  {pickText(lang, '此栏位当前未装备物品。', '此欄位當前未裝備物品。', 'Nothing equipped in this slot.')}
                </div>
              )}

              {spares.length > 0 && (
                <section style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                  <div className="bd-panel-hint">
                    {pickText(lang, '备用物品（点击重新装备）', '備用物品（點擊重新裝備）', 'Spare items (click to re-equip)')}
                  </div>
                  <div className="bd-mini-strip">
                    {spares.map((sp) => (
                      <button
                        key={sp.id ?? sp.name}
                        type="button"
                        className="bd-mini-slot"
                        disabled={busy || !sp.id}
                        onClick={() => sp.id && void handleSpareEquip(sp.id)}
                      >
                        {isSafeLocalIcon(sp.icon) && <img src={transport.assetUrl(sp.icon!)} alt="" />}
                        <span style={{ color: 'var(--ink-primary)', fontWeight: 500 }}>
                          {sp.name || sp.base}
                        </span>
                      </button>
                    ))}
                  </div>
                </section>
              )}
            </>
          ) : (
            <>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                <label className="bd-field" style={{ flex: 1, minWidth: 180 }}>
                  <span>{pickText(lang, '搜索装备、底材或词缀', '搜尋裝備、底材或詞綴', 'Search items, bases or modifiers')}</span>
                  <input
                    type="search"
                    className="bd-input"
                    maxLength={100}
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                  />
                </label>
                <label className="bd-field" style={{ width: 130 }}>
                  <span>{pickText(lang, '稀有度', '稀有度', 'Rarity')}</span>
                  <select
                    className="bd-select"
                    value={rarity}
                    onChange={(e) => setRarity(e.target.value as 'all' | 'unique' | 'base')}
                  >
                    <option value="all">{pickText(lang, '全部', '全部', 'All')}</option>
                    <option value="unique">{pickText(lang, '传奇', '傳奇', 'Unique')}</option>
                    <option value="base">{pickText(lang, '底材', '底材', 'Base')}</option>
                  </select>
                </label>
              </div>

              <div className="bd-picker-grid">
                <div className="bd-picker-list">
                  {loading && results.length === 0 ? (
                    <div className="bd-skeleton-card">
                      <div className="bd-skeleton-bar" style={{ width: '75%' }} />
                      <div className="bd-skeleton-bar" style={{ width: '60%' }} />
                    </div>
                  ) : results.length === 0 ? (
                    <div className="bd-empty">
                      {pickText(lang, '没有匹配的物品。', '沒有匹配的物品。', 'No matching items.')}
                    </div>
                  ) : (
                    results.map((item) => (
                      <button
                        key={item.id ?? `${item.name}-${item.base}`}
                        type="button"
                        className={`bd-picker-item${selectedCatalogItem?.id === item.id ? ' is-selected' : ''}`}
                        onClick={() => {
                          setSelectedCatalogItem(item);
                          setAddedMods([]);
                        }}
                      >
                        {isSafeLocalIcon(item.icon) && <img src={transport.assetUrl(item.icon!)} alt="" />}
                        <div style={{ minWidth: 0 }}>
                          <div style={{ fontSize: 12.5, fontWeight: 500 }}>
                            {item.name || item.base}
                          </div>
                          {item.base && item.base !== item.name && (
                            <div className="bd-panel-hint">{item.base}</div>
                          )}
                        </div>
                      </button>
                    ))
                  )}
                  {moreResults && (
                    <button
                      type="button"
                      className="bd-btn bd-btn-sm"
                      disabled={loading}
                      onClick={() => void searchGear(results.length)}
                    >
                      {pickText(lang, '加载更多', '載入更多', 'Load more')}
                    </button>
                  )}
                </div>

                <div className="bd-picker-preview">
                  {!selectedCatalogItem ? (
                    <div className="bd-empty" style={{ borderStyle: 'none' }}>
                      {pickText(lang, '选择左侧物品以预览并配置词缀。', '選擇左側物品以預覽並設定詞綴。', 'Select an item to preview and configure modifiers.')}
                    </div>
                  ) : (
                    <>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                        {isSafeLocalIcon(selectedCatalogItem.icon) && (
                          <img src={transport.assetUrl(selectedCatalogItem.icon!)} alt="" style={{ width: 32, height: 32, objectFit: 'contain' }} />
                        )}
                        <div>
                          <div style={{ fontWeight: 600 }}>
                            {selectedCatalogItem.name || selectedCatalogItem.base}
                          </div>
                          {selectedCatalogItem.requirements && (
                            <div className="bd-panel-hint">{selectedCatalogItem.requirements}</div>
                          )}
                        </div>
                      </div>

                      {(selectedCatalogItem.description ?? []).map((line, i) => (
                        <div key={`desc-${i}`} style={{ fontSize: 12, color: 'var(--poe-affix-blue)' }}>
                          {line}
                        </div>
                      ))}

                      <div style={{ display: 'grid', gridTemplateColumns: '100px 1fr', gap: 10 }}>
                        <label className="bd-field">
                          <span>{pickText(lang, '物品等级', '物品等級', 'Item level')}</span>
                          <input
                            type="number"
                            min={1}
                            max={100}
                            className="bd-input bd-input-mono"
                            value={ilvl}
                            onChange={(e) => setIlvl(e.target.value)}
                          />
                        </label>
                        <label className="bd-field">
                          <span>
                            {pickText(lang, '词缀范围取值', '詞綴範圍取值', 'Modifier roll')} ·{' '}
                            <span className="mono-num">{rollPct}%</span>
                          </span>
                          <input
                            type="range"
                            min={0}
                            max={100}
                            value={rollPct}
                            onChange={(e) => setRollPct(Number(e.target.value))}
                          />
                        </label>
                      </div>

                      {String(selectedCatalogItem.rarity).toLowerCase() !== 'unique' && (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                          <label className="bd-field">
                            <span>{pickText(lang, '搜索前后缀', '搜尋前字尾', 'Search affixes')}</span>
                            <input
                              type="text"
                              className="bd-input"
                              maxLength={100}
                              value={modQuery}
                              onChange={(e) => setModQuery(e.target.value)}
                            />
                          </label>
                          <div style={{ display: 'flex', gap: 6 }}>
                            <select
                              className="bd-select"
                              style={{ flex: 1 }}
                              value={selectedModId}
                              onChange={(e) => setSelectedModId(e.target.value)}
                            >
                              {modChoices.length === 0 ? (
                                <option value="">
                                  {pickText(lang, '无匹配词缀', '無匹配詞綴', 'No matching affixes')}
                                </option>
                              ) : (
                                modChoices.map((m) => (
                                  <option key={m.id} value={m.id}>
                                    {m.side === 'prefix'
                                      ? pickText(lang, '前缀', '字首', 'Prefix')
                                      : pickText(lang, '后缀', '字尾', 'Suffix')}{' '}
                                    · iLvl {m.level} · {m.text}
                                  </option>
                                ))
                              )}
                            </select>
                            <button
                              type="button"
                              className="bd-btn"
                              disabled={!selectedModId}
                              onClick={() => {
                                const mod = modChoices.find((m) => m.id === selectedModId);
                                if (!mod) return;
                                setAddedMods((prev) =>
                                  prev.some((x) => x.id === mod.id) ? prev : [...prev, mod]
                                );
                              }}
                            >
                              <IconPlus size={13} />
                            </button>
                          </div>

                          {addedMods.length > 0 && (
                            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                              {addedMods.map((m) => (
                                <button
                                  key={m.id}
                                  type="button"
                                  className="bd-btn bd-btn-sm"
                                  onClick={() =>
                                    setAddedMods((prev) => prev.filter((x) => x.id !== m.id))
                                  }
                                >
                                  <span>{m.text}</span>
                                  <IconClose size={11} />
                                </button>
                              ))}
                            </div>
                          )}
                        </div>
                      )}
                    </>
                  )}
                </div>
              </div>
            </>
          )}
        </div>

        <footer className="bd-modal-ft">
          <button type="button" className="bd-btn" onClick={onClose}>
            {pickText(lang, '取消', '取消', 'Cancel')}
          </button>
          {mode === 'current' && currentItem && (
            <button
              type="button"
              className="bd-btn bd-btn-primary"
              disabled={busy}
              onClick={() => void handleSaveValues()}
            >
              {pickText(lang, '保存数值修改', '儲存數值修改', 'Save value edits')}
            </button>
          )}
          {mode === 'choose' && selectedCatalogItem && (
            <button
              type="button"
              className="bd-btn bd-btn-primary"
              disabled={busy}
              onClick={() => void handleEquipSelected()}
            >
              {pickText(lang, '装备此物品', '裝備此物品', 'Equip item')}
            </button>
          )}
        </footer>
      </div>
    </div>
  );
}
