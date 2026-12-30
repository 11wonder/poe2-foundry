import { useCallback, useEffect, useMemo, useState } from 'react';
import type { StoredCard } from '@p2f/types';
import { useI18n } from '../../i18n/index.js';
import { usePlatform } from '../../platform/PlatformProvider.js';
import {
  useAppStore,
  useCardsStore,
  useChatStore,
  usePlannerStore,
} from '../../stores/index.js';
import { isSafeLocalIcon } from './affixTipModel.js';
import {
  MAX_NOTE_LENGTH,
  cardGemCount,
  cardSkillGroups,
  cardSkillOrigin,
  deriveCardSummary,
  formatPercentValue,
  formatStatValue,
  formatUnavailableFields,
  getDisplayTitle,
  getImportWarningInfo,
  getUnavailableFields,
  isGroupReadOnly,
  pickText,
  pobEffectLabel,
  sanitizeNote,
  snapshotToTreePlan,
  sourceBadgeLabel,
} from './cardState.js';
import {
  IconArrowLeft,
  IconCheck,
  IconEdit,
  IconLock,
  IconMessage,
  IconTree,
  IconWarning,
} from './CardIcons.js';
import { EquipmentPanel } from './EquipmentPanel.js';
import { PobCardEditor } from './PobCardEditor.js';
import type {
  CardSnapshot,
  DiagnosisBadge,
  DiagnosisReport,
  ExtendedCard,
  PobEditorState,
} from './types.js';

export interface BdCardDetailProps {
  card: ExtendedCard;
  onBack: () => void;
  onCardUpdated: (next: StoredCard) => Promise<void> | void;
}

function gemColorDot(colorStr: string | undefined): string {
  const c = String(colorStr ?? '').toLowerCase();
  if (c.includes('red') || c.includes('str') || c.includes('力')) return '#C95D63';
  if (c.includes('green') || c.includes('dex') || c.includes('敏')) return '#5AB3AC';
  if (c.includes('blue') || c.includes('int') || c.includes('智')) return '#8EA2D8';
  return '#8B92A0';
}

function hasFiniteNum(val: unknown): boolean {
  return val !== null && val !== undefined && val !== '' && Number.isFinite(Number(val));
}

function normalizeDiagnosisBadges(report: DiagnosisReport | null): DiagnosisBadge[] {
  if (!report) return [];
  if (Array.isArray(report.badges) && report.badges.length > 0) {
    return report.badges;
  }
  const issues = Array.isArray(report.issues) ? report.issues : [];
  return issues.slice(0, 8).map((issue, idx) => {
    const rawSev = String(issue.severity ?? 'info').toLowerCase();
    const severity: DiagnosisBadge['severity'] =
      rawSev === 'error' || rawSev === 'critical'
        ? 'error'
        : rawSev === 'warn' || rawSev === 'warning'
          ? 'warn'
          : rawSev === 'ok' || rawSev === 'pass'
            ? 'ok'
            : 'info';
    return {
      id: issue.code || `diag-${idx}`,
      severity,
      label: issue.title || issue.code || 'Check',
      detail: issue.message || issue.recommendation,
    };
  });
}

export function BdCardDetail({ card, onBack, onCardUpdated }: BdCardDetailProps) {
  const { lang } = useI18n();
  const { transport, storage } = usePlatform();
  const isEn = lang === 'en';

  const attachedBuildIds = useCardsStore((s) => s.attachedBuildIds);
  const toggleAttachedBuild = useCardsStore((s) => s.toggleAttachedBuild);
  const setActiveTab = useAppStore((s) => s.setActiveTab);
  const openHover = useAppStore((s) => s.openHover);
  const setPlans = usePlannerStore((s) => s.setPlans);
  const plans = usePlannerStore((s) => s.plans);
  const setActivePlanId = usePlannerStore((s) => s.setActivePlanId);
  const setAllocatedIds = usePlannerStore((s) => s.setAllocatedIds);
  const setDraft = useChatStore((s) => s.setDraft);

  const [editingNote, setEditingNote] = useState(false);
  const [noteDraft, setNoteDraft] = useState(card.note || '');
  const [noteSaving, setNoteSaving] = useState(false);

  const [editorState, setEditorState] = useState<PobEditorState | null>(null);
  const [gearModalSlot, setGearModalSlot] = useState<string | null>(null);
  const [skillModalGroup, setSkillModalGroup] = useState<number | null>(null);

  const [diagLoading, setDiagLoading] = useState(false);
  const [diagReport, setDiagReport] = useState<DiagnosisReport | null>(null);
  const [diagError, setDiagError] = useState<string | null>(null);

  const snapshot = useMemo(() => (card.snapshot ?? {}) as CardSnapshot, [card.snapshot]);
  const ch = snapshot.character ?? {};
  const st = snapshot.stats ?? {};
  const ps = snapshot.passives_summary ?? {};
  const unavailable = useMemo(() => getUnavailableFields(card, snapshot), [card, snapshot]);
  const unavailableText = useMemo(() => formatUnavailableFields(unavailable, lang), [unavailable, lang]);
  const warningInfo = useMemo(() => getImportWarningInfo(card, snapshot), [card, snapshot]);
  const skills = useMemo(() => cardSkillGroups(snapshot), [snapshot]);
  const effects = useMemo(
    () =>
      (Array.isArray(snapshot.skills) ? snapshot.skills : [])
        .map((g) => pobEffectLabel(g, lang))
        .filter(Boolean),
    [snapshot.skills, lang]
  );

  const isAttached = attachedBuildIds.includes(card.id);
  const canEditPob = Boolean(editorState && !editorState.readonly);
  const canLoadTree = Boolean(
    snapshot.tree_build?.class_start && (snapshot.tree_build.passives?.length ?? 0) > 0
  );

  const runDiagnosis = useCallback(async () => {
    setDiagLoading(true);
    setDiagError(null);
    try {
      const res = await transport.diagnoseBuild({
        lang,
        snapshot,
        pobCode: card.pobCurrent ?? card.pobOriginal,
      });
      setDiagReport(res as DiagnosisReport);
    } catch (err) {
      setDiagError(err instanceof Error ? err.message : String(err));
    } finally {
      setDiagLoading(false);
    }
  }, [transport, lang, snapshot, card.pobCurrent, card.pobOriginal]);

  useEffect(() => {
    setNoteDraft(card.note || '');
    setDiagReport(null);
    setDiagError(null);
  }, [card.id, card.note]);

  const handleSaveNote = async () => {
    const clean = sanitizeNote(noteDraft);
    setNoteSaving(true);
    try {
      const updated: StoredCard = {
        ...card,
        note: clean,
        updatedAt: Date.now(),
      };
      const summary = deriveCardSummary(updated);
      const saved: StoredCard = { ...updated, ...summary };
      await storage.saveBuild(saved);
      await onCardUpdated(saved);
      setEditingNote(false);
    } finally {
      setNoteSaving(false);
    }
  };

  const handleSaveSquireText = async (text: string) => {
    const nextSnapshot: CardSnapshot = { ...snapshot, squire_text: text };
    const updated: StoredCard = {
      ...card,
      squireText: text,
      snapshot: nextSnapshot as Record<string, unknown>,
      updatedAt: Date.now(),
    };
    const summary = deriveCardSummary(updated);
    const saved: StoredCard = { ...updated, ...summary };
    await storage.saveBuild(saved);
    await onCardUpdated(saved);
  };

  const handleLoadInTree = () => {
    const plan = snapshotToTreePlan(
      `card-${card.id}`,
      getDisplayTitle(card, lang),
      snapshot
    );
    if (!plan) return;
    const nextPlans = [...plans.filter((p) => p.id !== plan.id), plan];
    setPlans(nextPlans);
    setActivePlanId(plan.id);
    setAllocatedIds(plan.allocated);
    setActiveTab('tree');
  };

  const handleAskAi = () => {
    if (!isAttached) toggleAttachedBuild(card.id);
    setDraft(
      pickText(
        lang,
        `请诊断已附加的构筑「${getDisplayTitle(card, lang)}」，指出生存、抗性与技能连线短板。`,
        `請診斷已附加的構築「${getDisplayTitle(card, lang)}」，指出生存、抗性與技能連線短板。`,
        `Please diagnose the attached build "${getDisplayTitle(card, lang)}" for survivability, resistances, and skill links.`
      )
    );
  };

  const statText = (val: unknown, key: string) => formatStatValue(val, unavailable, key, lang);
  const pctText = (val: unknown, key: string) => formatPercentValue(val, unavailable, key, lang);
  const ascDisp =
    (isEn && ch.ascendancy_en) ||
    ch.ascendancy ||
    card.ascendancyName ||
    pickText(lang, '流放者', '流放者', 'Exile');
  const poolTotal =
    hasFiniteNum(st.life) && hasFiniteNum(st.energy_shield)
      ? Number(st.life) + Number(st.energy_shield)
      : null;
  const diagBadges = normalizeDiagnosisBadges(diagReport);

  const mainSkill = skills.length
    ? skills.find((sk) => sk.primary) ??
      [...skills].sort(
        (a, b) => b.socketedGems.length - a.socketedGems.length || (b.level ?? 0) - (a.level ?? 0)
      )[0]
    : null;
  const mainSkillName = mainSkill
    ? (isEn && mainSkill.hover?.en) || mainSkill.db_name || mainSkill.name || '—'
    : '—';

  const resChip = (label: string, val: unknown, cap: number, key: string) => {
    const text = statText(val, key);
    const cls = text === '—' ? 'missing' : Number(val) < cap ? 'bad' : 'ok';
    return (
      <span className={`bd-res-chip ${cls}`}>
        {label} {text}
        {text === '—' ? '' : '%'}
      </span>
    );
  };

  return (
    <div className="bd-view">
      {/* Detail Navigation Toolbar */}
      <div className="bd-toolbar">
        <div className="bd-toolbar-group">
          <button type="button" className="bd-btn" onClick={onBack}>
            <IconArrowLeft size={13} />
            <span>{pickText(lang, '返回列表', '返回列表', 'Back')}</span>
          </button>
          <span className="bd-badge bd-badge-bronze">
            {sourceBadgeLabel(card.source, lang)}
          </span>
        </div>

        <div className="bd-toolbar-group">
          <button
            type="button"
            className={`bd-btn${isAttached ? ' bd-btn-active' : ''}`}
            onClick={() => toggleAttachedBuild(card.id)}
          >
            {isAttached ? <IconCheck size={13} /> : <IconMessage size={13} />}
            <span>
              {isAttached
                ? pickText(lang, '已附加对话', '已附加對話', 'In Chat')
                : pickText(lang, '附加到对话', '附加到對話', 'Add to Chat')}
            </span>
          </button>
          <button type="button" className="bd-btn" onClick={handleAskAi}>
            <span>{pickText(lang, 'AI 诊断', 'AI 診斷', 'Ask AI')}</span>
          </button>
          {canLoadTree && (
            <button type="button" className="bd-btn" onClick={handleLoadInTree}>
              <IconTree size={13} />
              <span>{pickText(lang, '载入天赋树', '載入天賦樹', 'Load in Tree')}</span>
            </button>
          )}
        </div>
      </div>

      {/* Hero Header */}
      <section className="bd-hero">
        <div className="bd-hero-avatar">
          {isSafeLocalIcon(ch.avatar) ? (
            <img src={transport.assetUrl(ch.avatar!)} alt={ascDisp} />
          ) : (
            <span>{(ascDisp || card.name || '?').slice(0, 1)}</span>
          )}
        </div>

        <div className="bd-hero-body">
          <div style={{ minWidth: 0, display: 'flex', flexDirection: 'column', gap: 5 }}>
            <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
              <strong style={{ fontSize: 16, letterSpacing: '-0.015em' }}>
                {getDisplayTitle(card, lang)}
              </strong>
              <span className="bd-badge">
                {ascDisp} · Lv.{card.level > 0 ? card.level : '?'}
              </span>
              {editingNote ? (
                <span className="bd-note-editor">
                  <input
                    type="text"
                    className="bd-note-input"
                    maxLength={MAX_NOTE_LENGTH}
                    value={noteDraft}
                    autoFocus
                    onChange={(e) => setNoteDraft(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') void handleSaveNote();
                      if (e.key === 'Escape') {
                        setNoteDraft(card.note || '');
                        setEditingNote(false);
                      }
                    }}
                  />
                  <button
                    type="button"
                    className="bd-btn bd-btn-sm bd-btn-primary"
                    disabled={noteSaving}
                    onClick={() => void handleSaveNote()}
                  >
                    {pickText(lang, '保存', '儲存', 'Save')}
                  </button>
                </span>
              ) : (
                <button
                  type="button"
                  className="bd-btn bd-btn-sm bd-btn-ghost"
                  onClick={() => {
                    setNoteDraft(card.note || '');
                    setEditingNote(true);
                  }}
                >
                  <IconEdit size={12} />
                  <span>
                    {card.note
                      ? pickText(lang, '修改备注', '修改備註', 'Edit note')
                      : pickText(lang, '添加备注', '新增備註', 'Add note')}
                  </span>
                </button>
              )}
            </div>

            <div className="bd-hero-meta">
              {card.note && card.name && card.note !== card.name && (
                <span>
                  {pickText(lang, '原名：', '原名：', 'Name: ')}
                  {card.name}
                </span>
              )}
              <span>
                {pickText(lang, '天赋', '天賦', 'Passives')}{' '}
                <span className="mono-num">{statText(ps.total_allocated, 'total_allocated')}</span> +{' '}
                {pickText(lang, '升华', '升華', 'Asc')}{' '}
                <span className="mono-num">{statText(ps.ascendancy_allocated, 'ascendancy_allocated')}</span>
              </span>
              {ps.anoint && (
                <span>
                  {pickText(lang, '涂油：', '塗油：', 'Anoint: ')}
                  {ps.anoint}
                </span>
              )}
            </div>
          </div>

          <div className="bd-hero-attrs">
            <div className="bd-attr-pill">
              <span className="k">{isEn ? 'STR' : '力'}</span>
              <span className="v bd-attr-str">{statText(st.strength, 'strength')}</span>
            </div>
            <div className="bd-attr-pill">
              <span className="k">{isEn ? 'DEX' : '敏'}</span>
              <span className="v bd-attr-dex">{statText(st.dexterity, 'dexterity')}</span>
            </div>
            <div className="bd-attr-pill">
              <span className="k">{isEn ? 'INT' : '智'}</span>
              <span className="v bd-attr-int">{statText(st.intelligence, 'intelligence')}</span>
            </div>
          </div>
        </div>
      </section>

      {/* Unavailable Fields & Unmapped ID Warnings */}
      {unavailable.size > 0 && (
        <div className="bd-notice bd-notice-warn">
          {pickText(lang, '本次导入未提供：', '本次匯入未提供：', 'Not included in this import: ')}
          <strong>{unavailableText}</strong>.{' '}
          {pickText(
            lang,
            '缺失数值显示为 —，不会按 0 处理。',
            '缺失數值顯示為 —，不會按 0 處理。',
            'Unavailable values are shown as —, never as zero.'
          )}
        </div>
      )}

      {warningInfo.count > 0 && (
        <details className="bd-notice bd-notice-warn">
          <summary style={{ cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            <IconWarning size={14} />
            <span>
              {warningInfo.count}{' '}
              {pickText(lang, '条未映射 ID 提示', '條未對映 ID 提示', 'unmapped ID warnings')}
            </span>
          </summary>
          {warningInfo.ids.length > 0 ? (
            <div className="bd-warning-ids">
              {warningInfo.ids.map((id) => (
                <code key={id} className="bd-code-chip">
                  {id}
                </code>
              ))}
            </div>
          ) : (
            <div style={{ marginTop: 6, fontSize: 12, color: 'var(--ink-muted)' }}>
              {pickText(lang, '未附带原始 ID。', '未附帶原始 ID。', 'No raw IDs were provided.')}
            </div>
          )}
        </details>
      )}

      {/* Stateless PoB2 Editor Bar */}
      <PobCardEditor
        card={card}
        onCardUpdated={onCardUpdated}
        gearModalSlot={gearModalSlot}
        onClearGearModalSlot={() => setGearModalSlot(null)}
        skillModalGroup={skillModalGroup}
        onClearSkillModalGroup={() => setSkillModalGroup(null)}
        onEditorReady={setEditorState}
      />

      {/* Build Diagnosis Precheck Badges */}
      <section className="bd-panel" id="bd-sec-diagnosis">
        <div className="bd-panel-hd">
          <span className="bd-panel-title">
            {pickText(lang, '构筑预检诊断', '構築預檢診斷', 'Build diagnosis precheck')}
          </span>
          <button
            type="button"
            className="bd-btn bd-btn-sm"
            disabled={diagLoading}
            onClick={() => void runDiagnosis()}
          >
            {diagLoading
              ? pickText(lang, '正在预检…', '正在預檢…', 'Checking…')
              : pickText(lang, '运行预检', '執行預檢', 'Run precheck')}
          </button>
        </div>
        {diagError && (
          <div className="bd-notice bd-notice-err" role="alert">
            {diagError}
          </div>
        )}
        {diagLoading && (
          <div className="bd-skeleton-bar" style={{ width: '64%' }} />
        )}
        {!diagLoading && diagReport && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {diagReport.summary && (
              <div style={{ fontSize: 12.5, color: 'var(--ink-muted)' }}>{diagReport.summary}</div>
            )}
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
              {diagBadges.length === 0 ? (
                <span className="bd-badge bd-badge-verdigris">
                  {pickText(lang, '未发现明显异常', '未發現明顯異常', 'No major issues flagged')}
                </span>
              ) : (
                diagBadges.map((b) => (
                  <span
                    key={b.id}
                    className={`bd-badge${
                      b.severity === 'error'
                        ? ' bd-badge-crimson'
                        : b.severity === 'warn'
                          ? ' bd-badge-bronze'
                          : b.severity === 'ok'
                            ? ' bd-badge-verdigris'
                            : ' bd-badge-blue'
                    }`}
                    title={b.detail}
                  >
                    {b.label}
                  </span>
                ))
              )}
            </div>
          </div>
        )}
      </section>

      {/* Equipment Paperdoll + Squire Section */}
      <EquipmentPanel
        snapshot={snapshot}
        skills={skills}
        unavailable={unavailable}
        canEditPob={canEditPob}
        squireText={card.squireText ?? snapshot.squire_text ?? ''}
        onSaveSquireText={handleSaveSquireText}
        onEditSlot={(slotName) => setGearModalSlot(slotName)}
      />

      {/* Core Stats Panel */}
      <section className="bd-panel" id="bd-sec-stats">
        <div className="bd-panel-hd">
          <span className="bd-panel-title">
            {pickText(lang, '核心面板 · STATS', '核心面板 · STATS', 'Core Stats')}
          </span>
          <span className="bd-panel-hint">{ch.league || snapshot.source_label || ''}</span>
        </div>

        <div className="bd-stats-grid">
          <div className="bd-stat-box">
            <span className="k">{pickText(lang, '生命 / 护盾 / 魔力', '生命 / 護盾 / 魔力', 'Life / ES / Mana')}</span>
            <span className="v">
              {statText(st.life, 'life')} / {statText(st.energy_shield, 'energy_shield')} / {statText(st.mana, 'mana')}
            </span>
            <span className="sub">
              {pickText(lang, '精魂', '精魂', 'Spirit')} {statText(st.spirit, 'spirit')}
            </span>
          </div>

          <div className="bd-stat-box">
            <span className="k">
              {hasFiniteNum(st.ehp)
                ? pickText(lang, '有效血池 EHP', '有效血池 EHP', 'Effective HP (EHP)')
                : pickText(lang, '生命 + 护盾总池', '生命 + 護盾總池', 'Life + ES Pool')}
            </span>
            <span className="v">
              {hasFiniteNum(st.ehp)
                ? `${statText(st.ehp, 'ehp')} EHP`
                : statText(poolTotal, 'pool')}
            </span>
            <span className="sub">
              {hasFiniteNum(st.dps) ? `DPS ${statText(st.dps, 'dps')}` : '—'}
            </span>
          </div>

          <div className="bd-stat-box">
            <span className="k">{pickText(lang, '护甲 / 闪避 / 格挡', '護甲 / 閃避 / 格擋', 'Armour / Evasion / Block')}</span>
            <span className="v">
              {hasFiniteNum(st.armour)
                ? `${isEn ? 'AR' : '甲'} ${statText(st.armour, 'armour')}`
                : hasFiniteNum(st.evasion)
                  ? `${isEn ? 'EV' : pickText(lang, '闪', '閃', 'EV')} ${statText(st.evasion, 'evasion')}`
                  : '—'}
            </span>
            <span className="sub">
              PDR {pctText(st.phys_reduction, 'phys_reduction')} ·{' '}
              {pickText(lang, '闪避', '閃避', 'Evade')} {pctText(st.evasion_chance, 'evasion_chance')} ·{' '}
              {pickText(lang, '格挡', '格擋', 'Block')} {pctText(st.block_chance, 'block_chance')}
            </span>
          </div>

          <div className="bd-stat-box">
            <span className="k">{pickText(lang, '主要技能', '主要技能', 'Main Skill')}</span>
            <span className="v">{mainSkillName}</span>
            <span className="sub">
              {mainSkill
                ? `${mainSkill.level ? `Lv.${mainSkill.level} · ` : ''}${cardGemCount(mainSkill, lang)}`
                : '—'}
            </span>
          </div>

          <div className="bd-stat-box" style={{ gridColumn: '1 / -1' }}>
            <span className="k">{pickText(lang, '元素与混沌抗性', '元素與混沌抗性', 'Resistances')}</span>
            <div className="bd-res-row">
              {resChip(pickText(lang, '火', '火', 'Fire'), st.fire_res, 75, 'fire_res')}
              {resChip(pickText(lang, '冰', '冰', 'Cold'), st.cold_res, 75, 'cold_res')}
              {resChip(pickText(lang, '电', '電', 'Light'), st.lightning_res, 75, 'lightning_res')}
              {resChip(pickText(lang, '混', '混', 'Chaos'), st.chaos_res, 0, 'chaos_res')}
            </div>
          </div>
        </div>
      </section>

      {/* Skill Links */}
      <section className="bd-panel" id="bd-sec-skills">
        <div className="bd-panel-hd">
          <span className="bd-panel-title">
            {pickText(lang, '技能连线', '技能連線', 'Skill Links')} ({skills.length})
          </span>
          {canEditPob && (
            <button
              type="button"
              className="bd-btn bd-btn-sm"
              onClick={() => setSkillModalGroup(0)}
            >
              {pickText(lang, '管理技能组', '管理技能組', 'Manage groups')}
            </button>
          )}
        </div>

        {skills.length === 0 ? (
          <div className="bd-empty">
            {pickText(lang, '导入数据未包含技能连线。', '匯入資料未包含技能連線。', 'No skill links in imported data.')}
          </div>
        ) : (
          <div className="bd-skills-grid">
            {skills.map((sk, idx) => {
              const skName = (isEn && sk.hover?.en) || sk.db_name || sk.name || `Skill ${idx + 1}`;
              const origin = cardSkillOrigin(sk, lang);
              const readOnly = isGroupReadOnly(sk);
              const metaParts = [
                sk.primary ? pickText(lang, '主技能组', '主技能組', 'Primary') : '',
                sk.level ? `Lv.${sk.level}` : '',
                sk.quality ? (isEn ? `${sk.quality}% Q` : `${sk.quality}%品`) : '',
                origin,
                cardGemCount(sk, lang),
              ].filter(Boolean);

              return (
                <article className="bd-skill-card" key={`sk-${sk.group_index ?? idx}`}>
                  <div className="bd-skill-hd">
                    <div className="bd-skill-title">
                      <span>{skName}</span>
                      {readOnly && (
                        <span className="bd-badge bd-badge-copper">
                          <IconLock size={10} />
                          <span>
                            {sk.skill_source === 'companion'
                              ? pickText(lang, '侍从只读', '侍從唯讀', 'Squire')
                              : pickText(lang, '只读', '唯讀', 'Read-only')}
                          </span>
                        </span>
                      )}
                    </div>
                    <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                      <span className="bd-skill-meta">{metaParts.join(' · ')}</span>
                      {canEditPob && !readOnly && (
                        <button
                          type="button"
                          className="bd-btn bd-btn-sm bd-btn-ghost"
                          onClick={() => setSkillModalGroup(sk.index ?? sk.group_index ?? idx)}
                        >
                          {pickText(lang, '编辑', '編輯', 'Edit')}
                        </button>
                      )}
                    </div>
                  </div>

                  <div className="bd-gem-flow">
                    <button
                      type="button"
                      className="bd-gem-pill active-gem"
                      style={{ cursor: 'pointer' }}
                      onClick={() => {
                        if (sk.db_slug) {
                          openHover({ kind: 'skill', id: sk.db_slug, label: skName, pinned: true });
                        }
                      }}
                    >
                      <span className="bd-gem-dot" style={{ background: gemColorDot(sk.gem_color) }} />
                      {isSafeLocalIcon(sk.icon) && <img src={transport.assetUrl(sk.icon!)} alt="" loading="lazy" />}
                      <span>{skName}</span>
                      {sk.level && <span className="bd-gem-sub">Lv.{sk.level}</span>}
                    </button>

                    {sk.socketedGems.map((gem, gIdx) => {
                      const gName = (isEn && gem.hover?.en) || gem.db_name || gem.name || '';
                      return (
                        <span key={`sg-${idx}-${gIdx}`} style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                          <span className="bd-gem-plus">+</span>
                          <button
                            type="button"
                            className={`bd-gem-pill${gem.role === 'active' ? ' socketed-active' : ''}`}
                            style={{ cursor: 'pointer' }}
                            onClick={() => {
                              if (gem.db_slug) {
                                openHover({ kind: 'skill', id: gem.db_slug, label: gName, pinned: true });
                              }
                            }}
                          >
                            <span className="bd-gem-dot" style={{ background: gemColorDot(gem.gem_color) }} />
                            {isSafeLocalIcon(gem.icon) && <img src={transport.assetUrl(gem.icon!)} alt="" loading="lazy" />}
                            <span>{gName}</span>
                            {gem.level && <span className="bd-gem-sub">Lv.{gem.level}</span>}
                          </button>
                        </span>
                      );
                    })}
                  </div>
                </article>
              );
            })}
          </div>
        )}

        {effects.length > 0 && (
          <div className="bd-panel-hint">
            {pickText(lang, 'PoB 计算效果：', 'PoB 計算效果：', 'PoB calculation effects: ')}
            {effects.join(' · ')}
          </div>
        )}
      </section>
    </div>
  );
}
