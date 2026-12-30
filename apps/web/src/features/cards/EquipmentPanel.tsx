import { useCallback, useEffect, useRef, useState } from 'react';
import { useI18n } from '../../i18n/index.js';
import { usePlatform } from '../../platform/PlatformProvider.js';
import {
  closeTipIfUnpinned,
  createAffixTipState,
  getDisplayItemName,
  getRarityTone,
  isSafeLocalIcon,
  showHoverTip,
  togglePinTip,
  type AffixTipState,
} from './affixTipModel.js';
import {
  MAX_SQUIRE_LENGTH,
  hasWeaponSet3Support,
  isKnightWithSquire,
  pickText,
  sanitizeSquireText,
} from './cardState.js';
import { IconClose, IconEdit, IconLock } from './CardIcons.js';
import { AffixTipPopover } from './AffixTipPopover.js';
import type { CardItem, CardSkillGroup, CardSnapshot } from './types.js';

const POB_SLOT_MAP: Record<string, string> = {
  Weapon: 'Weapon 1',
  Offhand: 'Weapon 2',
  Weapon2: 'Weapon 1 Swap',
  Offhand2: 'Weapon 2 Swap',
  Weapon3: 'Weapon 1 Set 3',
  Offhand3: 'Weapon 2 Set 3',
  Helm: 'Helmet',
  BodyArmour: 'Body Armour',
  Ring: 'Ring 1',
  Ring2: 'Ring 2',
  Ring3: 'Ring 3',
  Gloves: 'Gloves',
  Belt: 'Belt',
  Boots: 'Boots',
  Amulet: 'Amulet',
};

export interface EquipmentPanelProps {
  snapshot: CardSnapshot;
  skills: CardSkillGroup[];
  unavailable: Set<string>;
  canEditPob: boolean;
  squireText: string;
  onSaveSquireText: (text: string) => Promise<void>;
  onEditSlot?: (pobSlotName: string) => void;
  onOpenUnique?: (slug: string) => void;
}

export function EquipmentPanel({
  snapshot,
  skills,
  unavailable,
  canEditPob,
  squireText,
  onSaveSquireText,
  onEditSlot,
  onOpenUnique,
}: EquipmentPanelProps) {
  const { lang } = useI18n();
  const { transport } = usePlatform();
  const isEn = lang === 'en';

  const items = Array.isArray(snapshot.items) ? snapshot.items : [];
  const jewels = Array.isArray(snapshot.jewels) ? snapshot.jewels : [];
  const hasWs3 = hasWeaponSet3Support(snapshot);

  const [weaponSet, setWeaponSet] = useState<1 | 2 | 3>(() => {
    const active = Number(snapshot.active_weapon_set);
    if (active === 3 && hasWs3) return 3;
    if (active === 2) return 2;
    return 1;
  });

  const [tipState, setTipState] = useState<AffixTipState>(() => createAffixTipState());
  const [anchorRect, setAnchorRect] = useState<DOMRect | null>(null);
  const leaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const [squireDialogOpen, setSquireDialogOpen] = useState(false);
  const [squireDraft, setSquireDraft] = useState(squireText);
  const [squireSaving, setSquireSaving] = useState(false);
  const [squireError, setSquireError] = useState<string | null>(null);

  useEffect(() => {
    setSquireDraft(squireText);
  }, [squireText]);

  useEffect(() => {
    return () => {
      if (leaveTimerRef.current) clearTimeout(leaveTimerRef.current);
    };
  }, []);

  const clearLeaveTimer = useCallback(() => {
    if (leaveTimerRef.current) {
      clearTimeout(leaveTimerRef.current);
      leaveTimerRef.current = null;
    }
  }, []);

  const scheduleLeave = useCallback(() => {
    clearLeaveTimer();
    leaveTimerRef.current = setTimeout(() => {
      setTipState((prev) => closeTipIfUnpinned(prev));
    }, 260);
  }, [clearLeaveTimer]);

  const handleHoverItem = (item: CardItem, anchorId: string, el: HTMLElement) => {
    clearLeaveTimer();
    setAnchorRect(el.getBoundingClientRect());
    setTipState((prev) => showHoverTip(prev, item, anchorId));
  };

  const handlePinItem = (item: CardItem, anchorId: string, el: HTMLElement) => {
    clearLeaveTimer();
    setAnchorRect(el.getBoundingClientRect());
    setTipState((prev) => togglePinTip(prev, item, anchorId));
  };

  const bySlot: Record<string, CardItem> = {};
  const flasks: CardItem[] = [];
  for (const it of items) {
    if (it.slot === 'Flask') {
      flasks.push(it);
    } else if (it.slot && !bySlot[it.slot]) {
      bySlot[it.slot] = it;
    }
  }

  const effectiveSet = weaponSet === 3 && !hasWs3 ? 1 : weaponSet;
  const mainHandKey = effectiveSet === 1 ? 'Weapon' : `Weapon${effectiveSet}`;
  const offHandKey = effectiveSet === 1 ? 'Offhand' : `Offhand${effectiveSet}`;
  const setBadge = ['', 'I', 'II', 'III'][effectiveSet];
  const hasRing3 = Boolean(bySlot.Ring3);

  const renderSlot = (slotKey: string, label: string, sizeClass: string, badge?: string) => {
    const it = bySlot[slotKey] ?? null;
    const pobSlotName = POB_SLOT_MAP[slotKey] ?? slotKey;
    const tone = it ? getRarityTone(it.rarity) : 'normal';
    const anchorId = `slot-${slotKey}`;

    return (
      <div
        key={slotKey}
        className={`bd-slot ${sizeClass}${it ? ` r-${tone}` : ''}`}
        data-bd-tip-anchor={anchorId}
        tabIndex={it ? 0 : undefined}
        role={it ? 'button' : undefined}
        onMouseEnter={(e) => it && handleHoverItem(it, anchorId, e.currentTarget)}
        onMouseLeave={() => it && scheduleLeave()}
        onClick={(e) => it && handlePinItem(it, anchorId, e.currentTarget)}
        onKeyDown={(e) => {
          if (!it) return;
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            handlePinItem(it, anchorId, e.currentTarget);
          }
        }}
      >
        <div className="bd-slot-lbl">
          <span>{label}</span>
          {badge && <span className="bd-badge bd-badge-bronze" style={{ padding: '0 4px', fontSize: 10 }}>{badge}</span>}
        </div>

        {it ? (
          <>
            <div className="bd-slot-art">
              {isSafeLocalIcon(it.icon) ? (
                <img src={transport.assetUrl(it.icon!)} alt="" loading="lazy" />
              ) : (
                <span className="bd-slot-empty" style={{ fontSize: 10.5 }}>
                  {(isEn && it.base_type_en) || it.base_type || ''}
                </span>
              )}
            </div>
            <div className={`bd-slot-name r-${tone}`}>{getDisplayItemName(it, lang)}</div>
          </>
        ) : (
          <div className="bd-slot-empty">—</div>
        )}

        {canEditPob && onEditSlot && (
          <button
            type="button"
            className="bd-slot-edit"
            aria-label={`${pickText(lang, '编辑', '編輯', 'Edit')} ${label}`}
            title={`${pickText(lang, '编辑', '編輯', 'Edit')} ${label}`}
            onClick={(e) => {
              e.stopPropagation();
              onEditSlot(pobSlotName);
            }}
          >
            <IconEdit size={11} />
          </button>
        )}
      </div>
    );
  };

  const { isKnight, squireGroup } = isKnightWithSquire(snapshot, skills);
  const squireItems = Array.isArray(snapshot.squire_items) ? snapshot.squire_items : [];
  const squireSlotZh: Record<string, string> = {
    Weapon: '主手',
    Offhand: '副手',
    Helm: '头盔',
    BodyArmour: '胸甲',
    Gloves: '手套',
    Boots: '鞋子',
    Amulet: '项链',
    Ring: '戒指 1',
    Ring2: '戒指 2',
    Belt: '腰带',
  };

  const handleSaveSquire = async () => {
    setSquireSaving(true);
    setSquireError(null);
    try {
      await onSaveSquireText(sanitizeSquireText(squireDraft));
      setSquireDialogOpen(false);
    } catch (err) {
      setSquireError(err instanceof Error ? err.message : String(err));
    } finally {
      setSquireSaving(false);
    }
  };

  return (
    <>
      <section className="bd-panel" id="bd-sec-paperdoll">
        <div className="bd-panel-hd">
          <span className="bd-panel-title">
            {pickText(lang, '装备人偶', '裝備人偶', 'Equipment')}
            <span className="bd-panel-hint">
              {pickText(lang, '悬停看词缀 · 点击固定', '懸停看詞綴 · 點擊固定', 'Hover for affixes · click to pin')}
            </span>
          </span>
          <div className="bd-wset-tabs" role="tablist" aria-label={pickText(lang, '武器套切换', '武器套切換', 'Weapon sets')}>
            <button
              type="button"
              role="tab"
              aria-selected={effectiveSet === 1}
              className={`bd-wset-btn${effectiveSet === 1 ? ' active' : ''}`}
              onClick={() => setWeaponSet(1)}
            >
              {pickText(lang, '武器套 I', '武器套 I', 'Set I')}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={effectiveSet === 2}
              className={`bd-wset-btn${effectiveSet === 2 ? ' active' : ''}`}
              onClick={() => setWeaponSet(2)}
            >
              {pickText(lang, '武器套 II', '武器套 II', 'Set II')}
            </button>
            {hasWs3 && (
              <button
                type="button"
                role="tab"
                aria-selected={effectiveSet === 3}
                className={`bd-wset-btn${effectiveSet === 3 ? ' active' : ''}`}
                onClick={() => setWeaponSet(3)}
              >
                {pickText(lang, '武器套 III', '武器套 III', 'Set III')}
              </button>
            )}
          </div>
        </div>

        {unavailable.has('items') && (
          <div className="bd-notice">
            {pickText(
              lang,
              '本次导入未提供装备数据；空槽位不代表角色未穿戴装备。',
              '本次匯入未提供裝備資料；空槽位不代表角色未穿戴裝備。',
              'Equipment data was not included in this import; empty slots do not mean unequipped.'
            )}
          </div>
        )}

        <div className="bd-doll-stage">
          <div className="bd-doll-top">
            {renderSlot(mainHandKey, pickText(lang, '主手', '主手', 'Main Hand'), 'weapon', setBadge)}
            <div className="bd-doll-mid-col">
              {renderSlot('Helm', pickText(lang, '头盔', '頭盔', 'Helmet'), 'helm')}
              {renderSlot('BodyArmour', pickText(lang, '胸甲', '胸甲', 'Body Armour'), 'body')}
            </div>
            {renderSlot(offHandKey, pickText(lang, '副手', '副手', 'Off Hand'), 'weapon', setBadge)}
          </div>

          <div className={`bd-doll-acc${hasRing3 ? ' cols-4' : ''}`}>
            {renderSlot('Ring', pickText(lang, '戒指 1', '戒指 1', 'Ring 1'), 'acc')}
            {renderSlot('Amulet', pickText(lang, '项链', '項鍊', 'Amulet'), 'acc')}
            {renderSlot('Ring2', pickText(lang, '戒指 2', '戒指 2', 'Ring 2'), 'acc')}
            {hasRing3 && renderSlot('Ring3', pickText(lang, '戒指 3', '戒指 3', 'Ring 3'), 'acc')}
          </div>

          <div className="bd-doll-bot">
            {renderSlot('Gloves', pickText(lang, '手套', '手套', 'Gloves'), 'armour-bot')}
            {renderSlot('Belt', pickText(lang, '腰带', '腰帶', 'Belt'), 'armour-bot')}
            {renderSlot('Boots', pickText(lang, '鞋子', '鞋子', 'Boots'), 'armour-bot')}
          </div>
        </div>

        {flasks.length > 0 && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: 4 }}>
            <div className="bd-panel-hint">
              {pickText(lang, '药剂与咒符', '藥劑與咒符', 'Flasks & Charms')} ({flasks.length})
            </div>
            <div className="bd-mini-strip">
              {flasks.map((fl, i) => {
                const tone = getRarityTone(fl.rarity);
                const anchorId = `flask-${i}`;
                const lbl =
                  fl.subkind === 'charm'
                    ? pickText(lang, `咒符 ${i + 1}`, `咒符 ${i + 1}`, `Charm ${i + 1}`)
                    : pickText(lang, `药剂 ${i + 1}`, `藥劑 ${i + 1}`, `Flask ${i + 1}`);
                return (
                  <div
                    key={anchorId}
                    className={`bd-mini-slot r-${tone}`}
                    data-bd-tip-anchor={anchorId}
                    tabIndex={0}
                    role="button"
                    onMouseEnter={(e) => handleHoverItem(fl, anchorId, e.currentTarget)}
                    onMouseLeave={scheduleLeave}
                    onClick={(e) => handlePinItem(fl, anchorId, e.currentTarget)}
                  >
                    <span className="bd-panel-hint">{lbl}</span>
                    {isSafeLocalIcon(fl.icon) && <img src={transport.assetUrl(fl.icon!)} alt="" loading="lazy" />}
                    <span className={`bd-slot-name r-${tone}`}>{getDisplayItemName(fl, lang)}</span>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {jewels.length > 0 && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: 4 }}>
            <div className="bd-panel-hint">
              {pickText(lang, '天赋珠宝', '天賦珠寶', 'Jewels')} ({jewels.length})
            </div>
            <div className="bd-mini-strip">
              {jewels.map((jw, i) => {
                const tone = getRarityTone(jw.rarity);
                const anchorId = `jewel-${i}`;
                return (
                  <div
                    key={anchorId}
                    className={`bd-mini-slot r-${tone}`}
                    data-bd-tip-anchor={anchorId}
                    tabIndex={0}
                    role="button"
                    onMouseEnter={(e) => handleHoverItem(jw, anchorId, e.currentTarget)}
                    onMouseLeave={scheduleLeave}
                    onClick={(e) => handlePinItem(jw, anchorId, e.currentTarget)}
                  >
                    <span className="bd-panel-hint">{pickText(lang, '珠宝', '珠寶', 'Jewel')}</span>
                    {isSafeLocalIcon(jw.icon) && <img src={transport.assetUrl(jw.icon!)} alt="" loading="lazy" />}
                    <span className={`bd-slot-name r-${tone}`}>{getDisplayItemName(jw, lang)}</span>
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </section>

      {isKnight && (
        <section className="bd-panel" id="bd-sec-squire">
          <div className="bd-panel-hd">
            <span className="bd-panel-title">
              {pickText(lang, '骑士 · 侍从', '騎士 · 侍從', 'Knight · Squire')}
              {squireGroup?.level ? ` · Lv.${squireGroup.level}` : ''}
              <span className="bd-badge bd-badge-copper">
                <IconLock size={10} />
                <span>{pickText(lang, '侍从只读', '侍從唯讀', 'Squire · Read-only')}</span>
              </span>
            </span>
            <button
              type="button"
              className="bd-btn bd-btn-sm"
              onClick={() => {
                setSquireDraft(squireText);
                setSquireError(null);
                setSquireDialogOpen(true);
              }}
            >
              <IconEdit size={12} />
              <span>
                {squireText
                  ? pickText(lang, '编辑补录', '編輯補錄', 'Edit gear text')
                  : pickText(lang, '补充侍从装备', '補充侍從裝備', 'Add gear text')}
              </span>
            </button>
          </div>

          {squireItems.length > 0 ? (
            <div className="bd-mini-strip">
              {squireItems.map((it, idx) => {
                const anchorId = `squire-${idx}`;
                const tone = getRarityTone(it.rarity);
                return (
                  <div
                    key={anchorId}
                    className={`bd-mini-slot r-${tone}`}
                    data-bd-tip-anchor={anchorId}
                    tabIndex={0}
                    role="button"
                    onMouseEnter={(e) => handleHoverItem(it, anchorId, e.currentTarget)}
                    onMouseLeave={scheduleLeave}
                    onClick={(e) => handlePinItem(it, anchorId, e.currentTarget)}
                  >
                    <span className="bd-panel-hint">
                      {isEn ? it.slot : squireSlotZh[it.slot ?? ''] ?? it.slot}
                    </span>
                    {isSafeLocalIcon(it.icon) && <img src={transport.assetUrl(it.icon!)} alt="" loading="lazy" />}
                    <span className={`bd-slot-name r-${tone}`}>{getDisplayItemName(it, lang)}</span>
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="bd-panel-hint">
              {pickText(
                lang,
                '导入数据未包含侍从装备。可手动补录游戏内复制的装备文本。',
                '匯入資料未包含侍從裝備。可手動補錄遊戲內複製的裝備文字。',
                'No Squire gear in this import. Add copied item text for AI analysis.'
              )}
            </div>
          )}

          {squireText && (
            <details open>
              <summary style={{ cursor: 'pointer', fontSize: 12, color: 'var(--accent-bronze)' }}>
                {pickText(lang, '手动补录的侍从装备', '手動補錄的侍從裝備', 'Manually added Squire gear')}
              </summary>
              <pre
                style={{
                  margin: '8px 0 0',
                  padding: 10,
                  borderRadius: 8,
                  background: 'var(--bg-obsidian)',
                  border: '1px solid var(--border-soft)',
                  whiteSpace: 'pre-wrap',
                  overflowWrap: 'anywhere',
                  maxHeight: 220,
                  overflowY: 'auto',
                  fontSize: 12,
                  color: 'var(--ink-muted)',
                }}
              >
                {squireText}
              </pre>
            </details>
          )}
        </section>
      )}

      {squireDialogOpen && (
        <div className="bd-modal-mask" onClick={() => setSquireDialogOpen(false)}>
          <div className="bd-modal" onClick={(e) => e.stopPropagation()}>
            <header className="bd-modal-hd">
              <h3>{pickText(lang, '侍从装备补录', '侍從裝備補錄', 'Squire gear text')}</h3>
              <button
                type="button"
                className="bd-btn bd-btn-ghost bd-btn-icon"
                onClick={() => setSquireDialogOpen(false)}
              >
                <IconClose size={14} />
              </button>
            </header>
            <div className="bd-modal-body">
              <p style={{ margin: 0, fontSize: 12.5, color: 'var(--ink-muted)' }}>
                {pickText(
                  lang,
                  '按部位粘贴游戏内复制的侍从装备文本（最多 16,000 字符），清空保存即可删除。引用本卡片到对话时会一并发送给 AI。',
                  '按部位貼上遊戲內複製的侍從裝備文字（最多 16,000 字元），清空儲存即可刪除。引用本卡片到對話時會一併發送給 AI。',
                  'Paste copied Squire item text with slot names (up to 16,000 chars). Clear and save to remove.'
                )}
              </p>
              <textarea
                className="bd-textarea"
                rows={12}
                maxLength={MAX_SQUIRE_LENGTH}
                value={squireDraft}
                onChange={(e) => setSquireDraft(e.target.value)}
                placeholder={pickText(
                  lang,
                  '主手、头盔、胸甲等装备名称和词缀…',
                  '主手、頭盔、胸甲等裝備名稱和詞綴…',
                  'Weapon, helmet, body armour…'
                )}
              />
              <div className="bd-panel-hint mono-num" style={{ textAlign: 'right' }}>
                {squireDraft.length} / {MAX_SQUIRE_LENGTH}
              </div>
              {squireError && (
                <div className="bd-notice bd-notice-err" role="alert">
                  {squireError}
                </div>
              )}
            </div>
            <footer className="bd-modal-ft">
              <button type="button" className="bd-btn" onClick={() => setSquireDialogOpen(false)}>
                {pickText(lang, '取消', '取消', 'Cancel')}
              </button>
              <button
                type="button"
                className="bd-btn bd-btn-primary"
                disabled={squireSaving}
                onClick={() => void handleSaveSquire()}
              >
                {pickText(lang, '保存', '儲存', 'Save')}
              </button>
            </footer>
          </div>
        </div>
      )}

      <AffixTipPopover
        tipState={tipState}
        anchorRect={anchorRect}
        onChangeState={setTipState}
        onPointerEnter={clearLeaveTimer}
        onPointerLeave={scheduleLeave}
        onOpenUnique={onOpenUnique}
      />
    </>
  );
}
