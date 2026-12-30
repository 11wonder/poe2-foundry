import { useEffect, useMemo, useRef, useState } from 'react';
import { useI18n } from '../../i18n/index.js';
import { usePlatform } from '../../platform/PlatformProvider.js';
import { useAppStore } from '../../stores/index.js';
import {
  AFFIX_BLOCK_ORDER,
  clearDetailState,
  createAffixTipState,
  formatRequirementRow,
  formatSkillStatLines,
  getDisplayBaseType,
  getDisplayItemName,
  getRarityTone,
  groupAffixRows,
  handleEscapeTip,
  inspectDetailState,
  isSafeLocalIcon,
  setTipPinned,
  sourceDescriptionForLang,
  sourceGuideText,
  sourceName,
  sourceTypeName,
  type AffixTipState,
  type GroupedAffixRow,
} from './affixTipModel.js';
import { pickText } from './cardState.js';
import { IconClose, IconExternal, IconPin } from './CardIcons.js';
import type { AffixSource, GrantedSkillDetail } from './types.js';

interface DetailPayload {
  kind: 'mod' | 'source' | 'gem';
  title: string;
  row?: GroupedAffixRow;
  source?: AffixSource;
  gem?: GrantedSkillDetail;
}

export interface AffixTipPopoverProps {
  tipState: AffixTipState;
  anchorRect: DOMRect | null;
  onChangeState: (next: AffixTipState) => void;
  onPointerEnter?: () => void;
  onPointerLeave?: () => void;
  onOpenUnique?: (slug: string) => void;
}

function clampCoord(val: number, max: number, gutter = 8): number {
  return Math.max(gutter, Math.min(val, Math.max(gutter, max - gutter)));
}

export function AffixTipPopover({
  tipState,
  anchorRect,
  onChangeState,
  onPointerEnter,
  onPointerLeave,
  onOpenUnique,
}: AffixTipPopoverProps) {
  const { lang } = useI18n();
  const { transport } = usePlatform();
  const openHover = useAppStore((s) => s.openHover);
  const setActiveTab = useAppStore((s) => s.setActiveTab);

  const tipRef = useRef<HTMLElement | null>(null);
  const detailRef = useRef<HTMLElement | null>(null);
  const [detailPayload, setDetailPayload] = useState<DetailPayload | null>(null);
  const [detailTop, setDetailTop] = useState(80);
  const [pos, setPos] = useState({ left: 24, top: 24 });

  useEffect(() => {
    if (!tipState.open || !tipState.detailOpen) {
      setDetailPayload(null);
    }
  }, [tipState.open, tipState.detailOpen]);

  useEffect(() => {
    if (!tipState.open) return;
    const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
    const vh = typeof window !== 'undefined' ? window.innerHeight : 720;
    const tipWidth = 332;
    const tipHeight = Math.min(vh * 0.76, 520);
    if (!anchorRect) {
      setPos({ left: clampCoord((vw - tipWidth) / 2, vw - tipWidth), top: clampCoord(80, vh - tipHeight) });
      return;
    }
    let left = anchorRect.left - tipWidth - 8;
    if (left < 8) left = anchorRect.right + 8;
    if (left + tipWidth > vw - 8) {
      left = clampCoord(vw - tipWidth - 8, vw - tipWidth);
    }
    const top = clampCoord(anchorRect.top + Math.min(0, anchorRect.height / 2 - tipHeight / 4), vh - tipHeight);
    setPos({ left, top });
  }, [tipState.open, tipState.item, anchorRect]);

  useEffect(() => {
    if (!tipState.open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      onChangeState(handleEscapeTip(tipState));
    };
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (
        target &&
        (tipRef.current?.contains(target) || detailRef.current?.contains(target))
      ) {
        return;
      }
      const anchorEl = (target as HTMLElement | null)?.closest?.('[data-bd-tip-anchor]');
      if (anchorEl) return;
      onChangeState(createAffixTipState());
    };
    document.addEventListener('keydown', onKeyDown, true);
    document.addEventListener('pointerdown', onPointerDown, true);
    return () => {
      document.removeEventListener('keydown', onKeyDown, true);
      document.removeEventListener('pointerdown', onPointerDown, true);
    };
  }, [tipState, onChangeState]);

  const item = tipState.item;
  const blocks = useMemo(() => {
    if (!item) return [];
    return AFFIX_BLOCK_ORDER.map((field) => {
      if (field === 'granted_skills') {
        const lines = Array.isArray(item.granted_skills) ? item.granted_skills : [];
        return { field, lines, rows: [] as GroupedAffixRow[] };
      }
      const rawLines =
        item[field] ?? (field === 'explicits' ? item.mods : undefined) ?? [];
      const rows = groupAffixRows(
        rawLines,
        item.affix_details?.[field],
        field,
        item.ilvl,
        lang
      );
      return { field, lines: rawLines, rows };
    }).filter((b) => b.lines.length > 0 || b.rows.length > 0);
  }, [item, lang]);

  if (!tipState.open || !item) return null;

  const rarityTone = getRarityTone(item.rarity);
  const title = getDisplayItemName(item, lang);
  const baseType = getDisplayBaseType(item, lang);
  const panel = item.panel ?? {};
  const reqRow = formatRequirementRow(panel.requirements, lang);
  const colon = lang === 'en' ? ': ' : '：';

  const openDetail = (
    key: string,
    payload: DetailPayload,
    persist: boolean,
    event?: React.SyntheticEvent<HTMLElement>
  ) => {
    const rect = event?.currentTarget?.getBoundingClientRect?.();
    if (rect) {
      const vh = typeof window !== 'undefined' ? window.innerHeight : 720;
      setDetailTop(clampCoord(rect.top - 24, vh - 320));
    }
    setDetailPayload(payload);
    onChangeState(inspectDetailState(tipState, key, persist));
  };

  const handleJumpUnique = (slug: string) => {
    onChangeState(createAffixTipState());
    if (onOpenUnique) {
      onOpenUnique(slug);
      return;
    }
    setActiveTab('uniques');
    openHover({
      kind: 'unique',
      id: slug,
      label: title,
      pinned: true,
    });
  };

  const detailLeft = (() => {
    const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
    const width = 300;
    const preferLeft = pos.left - width - 8;
    if (preferLeft >= 8) return preferLeft;
    return clampCoord(pos.left + 340, vw - width);
  })();

  return (
    <>
      <section
        ref={tipRef}
        className="at-popover"
        data-rarity={rarityTone}
        role="dialog"
        aria-modal="false"
        aria-label={title}
        style={{ left: pos.left, top: pos.top }}
        onPointerEnter={onPointerEnter}
        onPointerLeave={onPointerLeave}
      >
        <header className="at-header">
          <div className="at-title">
            <strong>{title}</strong>
            {baseType && baseType !== title && <small>{baseType}</small>}
          </div>
          <div style={{ display: 'flex', gap: 4, flexShrink: 0 }}>
            <button
              type="button"
              className={`bd-btn bd-btn-sm${tipState.pinned ? ' bd-btn-active' : ''}`}
              aria-pressed={tipState.pinned}
              onClick={() => onChangeState(setTipPinned(tipState, !tipState.pinned))}
            >
              <IconPin size={12} />
              <span>
                {tipState.pinned
                  ? pickText(lang, '已固定', '已固定', 'Pinned')
                  : pickText(lang, '固定', '固定', 'Pin')}
              </span>
            </button>
            <button
              type="button"
              className="bd-btn bd-btn-sm bd-btn-ghost"
              aria-label={pickText(lang, '关闭装备详情', '關閉裝備詳情', 'Close equipment details')}
              onClick={() => onChangeState(createAffixTipState())}
            >
              <IconClose size={13} />
            </button>
          </div>
        </header>

        {(panel.category || (panel.stats?.length ?? 0) > 0 || item.ilvl) && (
          <div className="at-stats">
            {panel.category && <div>{panel.category}</div>}
            {(panel.stats ?? []).map((stat, idx) => {
              const originNote =
                stat.origin === 'base'
                  ? pickText(lang, '底材', '底材', 'Base')
                  : stat.origin === 'estimate'
                    ? pickText(lang, '推算', '推算', 'Estimated')
                    : '';
              return (
                <div key={`${stat.label}-${idx}`}>
                  {stat.label}
                  {colon}
                  <b>{stat.value}</b>
                  {originNote && <em>{originNote}</em>}
                </div>
              );
            })}
            {item.ilvl !== undefined && item.ilvl !== null && item.ilvl !== '' && (
              <div>
                {pickText(lang, '物品等级', '物品等級', 'Item level')}
                {colon}
                <b>{item.ilvl}</b>
              </div>
            )}
          </div>
        )}

        {reqRow && (
          <div className="at-req">
            {reqRow.heading}
            {colon}
            {reqRow.parts.map((part, idx) => (
              <span key={`${part.label}-${idx}`} style={{ marginRight: 10 }}>
                {part.levelFirst ? (
                  <>
                    {part.label} <b>{part.value}</b>
                  </>
                ) : (
                  <>
                    <b>{part.value}</b> {part.label}
                  </>
                )}
              </span>
            ))}
          </div>
        )}

        {blocks.map((block) => {
          if (block.field === 'granted_skills') {
            return (
              <div className={`at-block ${block.field}`} key={block.field}>
                {block.lines.map((line, idx) => {
                  const gem = item.skill_details?.[idx];
                  if (!gem) {
                    return (
                      <div key={`gs-${idx}`} style={{ fontSize: 12, color: 'var(--poe-gem-verdigris)' }}>
                        {line}
                      </div>
                    );
                  }
                  const key = `gem-${idx}`;
                  return (
                    <button
                      key={key}
                      type="button"
                      className="at-grant"
                      onPointerEnter={(e) =>
                        openDetail(
                          key,
                          {
                            kind: 'gem',
                            title: `${gem.name || pickText(lang, '未知技能', '未知技能', 'Unknown skill')} · Lv.${gem.level ?? '?'}`,
                            gem,
                          },
                          false,
                          e
                        )
                      }
                      onClick={(e) =>
                        openDetail(
                          key,
                          {
                            kind: 'gem',
                            title: `${gem.name || pickText(lang, '未知技能', '未知技能', 'Unknown skill')} · Lv.${gem.level ?? '?'}`,
                            gem,
                          },
                          true,
                          e
                        )
                      }
                    >
                      {isSafeLocalIcon(gem.icon) && <img src={transport.assetUrl(gem.icon!)} alt="" loading="lazy" />}
                      <span>{line}</span>
                    </button>
                  );
                })}
              </div>
            );
          }

          return (
            <div className={`at-block ${block.field}`} key={block.field}>
              {block.rows.map((row) => {
                if (row.isAffinity) {
                  return (
                    <div className="at-row" key={row.key} data-tier="A">
                      <span className="at-tier tone-affinity">A</span>
                      <div className="at-lines" style={{ gridColumn: '2 / -1' }}>
                        <div style={{ color: 'var(--poe-unique-copper)', fontWeight: 500 }}>
                          {row.affinityName}
                        </div>
                        <small>
                          {pickText(
                            lang,
                            '各档效果（未判定激活档位）',
                            '各檔效果（未判定啟動檔位）',
                            'Effects by stage (activation unknown)'
                          )}
                        </small>
                        {(row.affinityEffects ?? []).map((eff, i) => (
                          <div key={`aff-${i}`}>{eff}</div>
                        ))}
                      </div>
                    </div>
                  );
                }

                const modKey = `mod-${row.key}`;
                const modTitle =
                  [sourceTypeName(row.tier, lang), row.mod?.side, row.mod?.name]
                    .filter(Boolean)
                    .join(' · ') || pickText(lang, '词缀详情', '詞綴詳情', 'Modifier');
                return (
                  <div className="at-row" key={row.key} data-tier={row.tier}>
                    {row.mod ? (
                      <button
                        type="button"
                        className={`at-tier tone-${row.tierTone}${tipState.detailKey === modKey ? ' viewing' : ''}`}
                        onPointerEnter={(e) =>
                          openDetail(modKey, { kind: 'mod', title: modTitle, row }, false, e)
                        }
                        onClick={(e) =>
                          openDetail(modKey, { kind: 'mod', title: modTitle, row }, true, e)
                        }
                      >
                        <span>{row.tier}</span>
                        {row.rolls.map((r, rIdx) => (
                          <span className="at-roll-bar" key={`roll-${rIdx}`}>
                            <span
                              className={`at-roll-fill${r.isMax ? ' is-max' : ''}`}
                              style={{ display: 'block', width: '100%', transform: `scaleX(${r.pct / 100})` }}
                            />
                          </span>
                        ))}
                      </button>
                    ) : (
                      <span className={`at-tier tone-${row.tierTone}`}>{row.tier}</span>
                    )}

                    <div className="at-lines">
                      {row.lines.map((line, li) => (
                        <div key={`line-${li}`}>{line}</div>
                      ))}
                      {row.desecratedNote && <small>{row.desecratedNote}</small>}
                    </div>

                    <div className="at-icons">
                      {row.sources.map((src, sIdx) => {
                        const sKey = `src-${row.key}-${sIdx}`;
                        const name = sourceName(src, lang);
                        return (
                          <button
                            key={sKey}
                            type="button"
                            className={`at-icon-btn${tipState.detailKey === sKey ? ' viewing' : ''}`}
                            aria-label={`${pickText(lang, '查看来源', '檢視來源', 'View source')}${colon}${name}`}
                            onPointerEnter={(e) =>
                              openDetail(sKey, { kind: 'source', title: name, row, source: src }, false, e)
                            }
                            onClick={(e) =>
                              openDetail(sKey, { kind: 'source', title: name, row, source: src }, true, e)
                            }
                          >
                            {isSafeLocalIcon(src.icon) ? (
                              <img src={transport.assetUrl(src.icon!)} alt="" loading="lazy" />
                            ) : (
                              <span>{name.slice(0, 1)}</span>
                            )}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
            </div>
          );
        })}

        {item.corrupted && (
          <p className="at-corrupted">{pickText(lang, '已腐化', '已腐化', 'Corrupted')}</p>
        )}

        <footer className="at-footer">
          <span>
            {pickText(lang, '悬停查看详情 · 点击固定', '懸停檢視詳情 · 點擊固定', 'Hover for details · click to pin')}
          </span>
          {item.db_slug && (
            <button
              type="button"
              className="bd-btn bd-btn-sm bd-btn-ghost"
              onClick={() => handleJumpUnique(item.db_slug!)}
            >
              <span>{pickText(lang, '暗金图鉴', '暗金圖鑑', 'Unique details')}</span>
              <IconExternal size={11} />
            </button>
          )}
        </footer>
      </section>

      {tipState.detailOpen && detailPayload && (
        <aside
          ref={detailRef}
          className="at-detail"
          role="dialog"
          aria-modal="false"
          aria-label={detailPayload.title}
          style={{ left: detailLeft, top: detailTop }}
          onPointerEnter={onPointerEnter}
          onPointerLeave={onPointerLeave}
        >
          <header className="at-header">
            <div className="at-title">
              <strong>{detailPayload.title}</strong>
            </div>
            <button
              type="button"
              className="bd-btn bd-btn-sm bd-btn-ghost"
              aria-label={pickText(lang, '关闭来源详情', '關閉來源詳情', 'Close source details')}
              onClick={() => onChangeState(clearDetailState(tipState))}
            >
              <IconClose size={13} />
            </button>
          </header>

          <div className="at-detail-body">
            {detailPayload.kind === 'gem' && detailPayload.gem && (() => {
              const gem = detailPayload.gem;
              const hover = gem.hover ?? {};
              const stats = formatSkillStatLines(hover);
              const props = (hover.properties ?? []).filter(
                (line) => !/^\s*(等级|level)\s*[:：]/i.test(line)
              );
              return (
                <>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    {isSafeLocalIcon(gem.icon) && (
                      <img src={transport.assetUrl(gem.icon!)} alt="" style={{ width: 26, height: 26, objectFit: 'contain' }} />
                    )}
                    <span className="bd-badge bd-badge-verdigris">
                      {(hover.tags ?? []).join(' · ') ||
                        pickText(lang, '装备授予技能', '裝備授予技能', 'Item-granted skill')}
                    </span>
                  </div>
                  {props.length > 0 && <div style={{ fontSize: 11.5 }}>{props.join(' · ')}</div>}
                  <p style={{ margin: 0, color: 'var(--ink-primary)' }}>
                    {hover.description ||
                      pickText(lang, '技能图鉴未提供说明。', '技能圖鑑未提供說明。', 'No skill description is available.')}
                  </p>
                  {stats.length > 0 && (
                    <div className="at-effect">
                      {stats.map((st, idx) => (
                        <div key={`st-${idx}`}>
                          {st.before ? (
                            <>
                              {st.before} <b>{st.value}</b> {st.after}
                            </>
                          ) : (
                            <>
                              {st.label}
                              {colon}
                              <b>{st.value}</b>
                            </>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                  <small style={{ color: 'var(--ink-graphite)' }}>
                    {pickText(
                      lang,
                      '装备授予 · 技能图鉴数值，未计角色加成',
                      '裝備授予 · 技能圖鑑數值，未計角色加成',
                      'Item-granted · skill atlas values before character modifiers'
                    )}
                  </small>
                </>
              );
            })()}

            {detailPayload.kind === 'source' && detailPayload.source && (() => {
              const src = detailPayload.source;
              const desc = sourceDescriptionForLang(src, lang);
              return (
                <>
                  <small>
                    {src.confirmed
                      ? pickText(lang, '已镶嵌', '已鑲嵌', 'Socketed')
                      : pickText(lang, '可用来源 · 非制作记录', '可用來源 · 非製作記錄', 'Possible source · not craft history')}
                  </small>
                  {src.en && src.en !== src.name && (
                    <div style={{ color: 'var(--ink-graphite)', fontSize: 11 }}>{src.en}</div>
                  )}
                  <div>
                    {src.category || pickText(lang, '来源类别未提供', '來源類別未提供', 'Source category unavailable')}
                    {src.level !== undefined && src.level !== null && src.level !== ''
                      ? ` · ${pickText(lang, '词缀等级', '詞綴等級', 'Mod level')} ${src.level}`
                      : ''}
                  </div>
                  {(src.effects?.length ?? 0) > 0 && (
                    <div className="at-effect">
                      {src.effects!.map((eff, i) => (
                        <div key={`eff-${i}`}>{eff}</div>
                      ))}
                    </div>
                  )}
                  <p style={{ margin: 0, color: 'var(--ink-primary)' }}>{sourceGuideText(src, lang)}</p>
                  {desc && (
                    <details>
                      <summary style={{ cursor: 'pointer', color: 'var(--accent-bronze)' }}>
                        {pickText(lang, '查看工艺原文与适用范围', '檢視工藝原文與適用範圍', 'View crafting source and requirements')}
                      </summary>
                      <div style={{ marginTop: 6, lineHeight: 1.5 }}>{desc}</div>
                    </details>
                  )}
                </>
              );
            })()}

            {detailPayload.kind === 'mod' && detailPayload.row && (() => {
              const row = detailPayload.row;
              return (
                <>
                  <small>
                    {pickText(lang, '本地词缀库匹配', '本地詞綴庫匹配', 'Local database match')}
                    {row.mod?.level !== undefined && row.mod?.level !== null && row.mod?.level !== ''
                      ? ` · ${pickText(lang, '词缀等级', '詞綴等級', 'Mod level')} ${row.mod.level}`
                      : ''}
                  </small>
                  {row.mod?.pattern && <div className="at-effect">{row.mod.pattern}</div>}
                  {row.desecratedNote && <div className="bd-badge bd-badge-bronze">{row.desecratedNote}</div>}
                  {row.rolls.length > 0 ? (
                    row.rolls.map((roll, i) => (
                      <div key={`r-${i}`} className="mono-num" style={{ display: 'flex', justifyContent: 'space-between', gap: 8 }}>
                        <span>{roll.value}</span>
                        <span style={{ color: 'var(--ink-graphite)' }}>
                          {roll.low && roll.high ? `${roll.low} – ${roll.high}` : ''}
                        </span>
                        <b style={{ color: roll.isMax ? 'var(--accent-bronze)' : 'var(--poe-affix-blue)' }}>
                          {roll.pct}%
                        </b>
                      </div>
                    ))
                  ) : (
                    <div>{pickText(lang, '固定数值', '固定數值', 'Fixed value')}</div>
                  )}
                </>
              );
            })()}
          </div>
        </aside>
      )}
    </>
  );
}
