import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useI18n } from '../../i18n/index.js';
import { usePlatform } from '../../platform/PlatformProvider.js';
import {
  EmptyState,
  ErrorBanner,
  extractArrayField,
  extractItems,
  extractTotal,
  IconBack,
  IconCalc,
  IconExternal,
  IconSearch,
  SkeletonRows,
  str,
  strArr,
  tx,
  useDebouncedValue,
} from './helpers.js';
import { buildRankSkillsPayload, buildSkillsQuery } from './queryBuilders.js';

interface SkillFacet {
  tag: string;
  count: number;
}

interface SkillSummary {
  slug?: string;
  name?: string;
  english_name?: string;
  category?: string;
  gem_color?: string;
  type_line?: string;
  tags?: string;
  icon_web_path?: string;
  explicit_mods?: string[];
  [key: string]: unknown;
}

interface SkillDetail extends SkillSummary {
  url?: string;
  active_types?: string;
  properties?: string[];
  requirements?: string;
  from_sources?: string[];
  description?: string;
  quality_mods?: string[];
  secondary_quality_mods?: string[];
  drop_source?: string;
  alternate_qualities?: Array<{ quality?: string; effects?: string[] }>;
  recommended_supports?: Array<{
    tier?: string | number;
    gems?: Array<{ slug?: string; name?: string }>;
  }>;
  level_effect?: { headers?: string[]; rows?: Array<Array<string | number>> };
  supported_by_items?: SkillSummary[];
  supported_gems_items?: SkillSummary[];
}

export interface SkillsViewProps {
  initialSlug?: string | null;
  onClearInitialSlug?: () => void;
}

const DEFAULT_TAG_LIMIT = 36;

export function SkillsView({ initialSlug, onClearInitialSlug }: SkillsViewProps) {
  const { lang, t } = useI18n();
  const { transport } = usePlatform();

  const [keywords, setKeywords] = useState('');
  const [category, setCategory] = useState('');
  const [gemColor, setGemColor] = useState('');
  const [selectedTags, setSelectedTags] = useState<string[]>([]);
  const [tagsExpanded, setTagsExpanded] = useState(false);

  const debouncedKw = useDebouncedValue(keywords, 260);

  const [items, setItems] = useState<SkillSummary[]>([]);
  const [total, setTotal] = useState(0);
  const [matched, setMatched] = useState(0);
  const [facets, setFacets] = useState<SkillFacet[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Detail state
  const [selectedSlug, setSelectedSlug] = useState<string | null>(null);
  const [detail, setDetail] = useState<SkillDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [supFilter, setSupFilter] = useState('');

  // Skill Rank Calculator state
  const [rankOpen, setRankOpen] = useState(false);
  const [rankLevel, setRankLevel] = useState('40');
  const [rankMetric, setRankMetric] = useState('attack_multiplier');
  const [rankTopN, setRankTopN] = useState('15');
  const [rankBusy, setRankBusy] = useState(false);
  const [rankError, setRankError] = useState<string | null>(null);
  const [rankItems, setRankItems] = useState<Record<string, unknown>[]>([]);

  const seqRef = useRef(0);
  const detailSeqRef = useRef(0);

  const runSearch = useCallback(
    async (signal?: AbortSignal) => {
      const seq = ++seqRef.current;
      setLoading(true);
      setError(null);
      try {
        const res = await transport.searchCatalog<SkillSummary>(
          'skills',
          lang,
          buildSkillsQuery({
            lang,
            keywords: debouncedKw,
            category,
            gemColor,
            tags: selectedTags,
          }),
          signal
        );
        if (seq !== seqRef.current) return;
        const list = extractItems<SkillSummary>(res);
        setItems(list);
        setMatched(extractTotal(res, list.length));
        const resTotal = (res as { total?: number })?.total;
        setTotal(typeof resTotal === 'number' ? resTotal : list.length);
        const resFacets = extractArrayField<SkillFacet>(res, 'facets');
        if (resFacets.length) {
          setFacets(resFacets);
        }
      } catch (err) {
        if ((err as { name?: string })?.name === 'AbortError') return;
        if (seq !== seqRef.current) return;
        setError(err instanceof Error ? err.message : String(err));
        setItems([]);
      } finally {
        if (seq === seqRef.current) setLoading(false);
      }
    },
    [transport, lang, debouncedKw, category, gemColor, selectedTags]
  );

  useEffect(() => {
    const controller = new AbortController();
    void runSearch(controller.signal);
    return () => controller.abort();
  }, [runSearch]);

  const openDetail = useCallback(
    async (slug: string) => {
      if (!slug) return;
      const seq = ++detailSeqRef.current;
      setSelectedSlug(slug);
      setDetailLoading(true);
      setDetailError(null);
      setSupFilter('');
      try {
        const res = await transport.getSkillDetail(slug, lang);
        if (seq !== detailSeqRef.current) return;
        setDetail(res as SkillDetail);
      } catch (err) {
        if (seq !== detailSeqRef.current) return;
        setDetailError(err instanceof Error ? err.message : String(err));
      } finally {
        if (seq === detailSeqRef.current) setDetailLoading(false);
      }
    },
    [transport, lang]
  );

  useEffect(() => {
    if (initialSlug) {
      void openDetail(initialSlug);
      onClearInitialSlug?.();
    }
  }, [initialSlug, openDetail, onClearInitialSlug]);

  function toggleTag(tag: string) {
    setSelectedTags((prev) =>
      prev.includes(tag) ? prev.filter((x) => x !== tag) : [...prev, tag]
    );
  }

  function resetFilters() {
    setKeywords('');
    setCategory('');
    setGemColor('');
    setSelectedTags([]);
    setTagsExpanded(false);
  }

  async function runSkillRank() {
    setRankBusy(true);
    setRankError(null);
    setRankItems([]);
    try {
      const res = await transport.rankSkills(
        buildRankSkillsPayload({
          lang,
          level: rankLevel,
          metric: rankMetric,
          topN: rankTopN,
          tagFilter: selectedTags[0],
        })
      );
      const topItems = extractArrayField<Record<string, unknown>>(res, 'top_items');
      setRankItems(
        topItems.length ? topItems : extractItems<Record<string, unknown>>(res)
      );
    } catch (err) {
      setRankError(err instanceof Error ? err.message : String(err));
    } finally {
      setRankBusy(false);
    }
  }

  const visibleFacets = useMemo(() => {
    if (tagsExpanded) return facets;
    const primary = facets.slice(0, DEFAULT_TAG_LIMIT);
    const hiddenSelected = facets
      .slice(DEFAULT_TAG_LIMIT)
      .filter((f) => selectedTags.includes(f.tag));
    return primary.concat(hiddenSelected);
  }, [facets, tagsExpanded, selectedTags]);

  const hiddenFacetCount = Math.max(0, facets.length - DEFAULT_TAG_LIMIT);

  if (selectedSlug) {
    const lvHeaders = detail?.level_effect?.headers ?? [];
    const lvRows = detail?.level_effect?.rows ?? [];
    const recSupports = Array.isArray(detail?.recommended_supports)
      ? detail.recommended_supports
      : [];
    const supBy = Array.isArray(detail?.supported_by_items) ? detail.supported_by_items : [];
    const supGems = Array.isArray(detail?.supported_gems_items) ? detail.supported_gems_items : [];
    const rawSupList = supBy.length ? supBy : supGems;
    const supTitle = supBy.length
      ? t('supByTitle', { n: supBy.length })
      : supGems.length
        ? t('supGemTitle', { n: supGems.length })
        : '';
    const filteredSupList = supFilter.trim()
      ? rawSupList.filter((x) => {
          const q = supFilter.trim().toLowerCase();
          return (
            str(x.name).toLowerCase().includes(q) ||
            str(x.category).toLowerCase().includes(q)
          );
        })
      : rawSupList;

    return (
      <div className="p2f-atlas-view">
        <div className="p2f-atlas-meta-bar">
          <button
            type="button"
            className="p2f-atlas-btn"
            style={{ height: 28 }}
            onClick={() => {
              detailSeqRef.current++;
              setSelectedSlug(null);
              setDetail(null);
              setDetailError(null);
            }}
          >
            <IconBack size={13} />
            <span>{t('backSkillsBtn')}</span>
          </button>
          <span style={{ fontSize: 11.5, color: 'var(--ink-graphite)' }}>
            {t('skillDetailHint')}
          </span>
        </div>

        {detailLoading ? (
          <SkeletonRows count={6} />
        ) : detailError ? (
          <ErrorBanner
            message={detailError}
            retryLabel={tx(lang, '重试', '重試', 'Retry')}
            onRetry={() => void openDetail(selectedSlug)}
          />
        ) : detail ? (
          <div className="p2f-unique-detail">
            <section className="p2f-skill-detail-card">
              <div className="p2f-skill-detail-hdr">
                {detail.icon_web_path && (
                  <img
                    src={transport.assetUrl(str(detail.icon_web_path))}
                    alt=""
                    style={{ width: 48, height: 48, objectFit: 'contain', flexShrink: 0 }}
                  />
                )}
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontSize: 17, fontWeight: 600, color: 'var(--poe-gem-verdigris)' }}>
                    {str(detail.name)}{' '}
                    {detail.english_name && detail.english_name !== detail.name && (
                      <span style={{ fontSize: 12, fontWeight: 400, color: 'var(--ink-muted)' }}>
                        {str(detail.english_name)}
                      </span>
                    )}
                  </div>
                  <div style={{ fontSize: 12, color: 'var(--ink-muted)', marginTop: 2 }}>
                    {[detail.category, detail.gem_color, detail.type_line]
                      .filter(Boolean)
                      .map(str)
                      .join(' · ')}
                  </div>
                </div>
                {detail.url && (
                  <a
                    href={str(detail.url)}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="p2f-atlas-pill clickable"
                    style={{ textDecoration: 'none', color: 'var(--poe-affix-blue)' }}
                  >
                    <span>{t('poe2dbLink')}</span>
                    <IconExternal size={11} />
                  </a>
                )}
              </div>

              <div className="p2f-skill-detail-body">
                {detail.tags && (
                  <div style={{ color: 'var(--ink-muted)' }}>
                    <strong style={{ color: 'var(--ink-primary)' }}>{t('tagsLabel')}</strong>
                    {str(detail.tags)}
                  </div>
                )}
                {detail.active_types && (
                  <div style={{ fontSize: 12, color: 'var(--ink-muted)' }}>
                    <strong style={{ color: 'var(--ink-primary)' }}>Active Type: </strong>
                    {str(detail.active_types)}
                  </div>
                )}
                {strArr(detail.properties).length > 0 && (
                  <div style={{ color: 'var(--ink-primary)' }}>
                    {strArr(detail.properties).join(' | ')}
                  </div>
                )}
                {detail.requirements && (
                  <div style={{ color: 'var(--ink-muted)', fontSize: 12 }}>
                    {str(detail.requirements)}
                  </div>
                )}
                {strArr(detail.from_sources).length > 0 && (
                  <div style={{ color: 'var(--accent-bronze)', fontSize: 12 }}>
                    {strArr(detail.from_sources).join(' ; ')}
                  </div>
                )}
                {detail.description && (
                  <div
                    style={{
                      color: '#9BC8A6',
                      fontStyle: 'italic',
                      paddingTop: 8,
                      borderTop: '1px solid var(--border-soft)',
                      whiteSpace: 'pre-line',
                    }}
                  >
                    {str(detail.description)}
                  </div>
                )}
                {strArr(detail.explicit_mods).length > 0 && (
                  <div
                    style={{
                      color: 'var(--poe-affix-blue)',
                      paddingTop: 8,
                      borderTop: '1px solid var(--border-soft)',
                    }}
                  >
                    {strArr(detail.explicit_mods).map((m, i) => (
                      <div key={i}>{m}</div>
                    ))}
                  </div>
                )}
                {strArr(detail.quality_mods).length > 0 && (
                  <div
                    style={{
                      color: 'var(--accent-bronze)',
                      paddingTop: 8,
                      borderTop: '1px solid var(--border-soft)',
                    }}
                  >
                    <strong>{t('qualityLabel')}</strong>
                    {strArr(detail.quality_mods).join(' / ')}
                  </div>
                )}
                {strArr(detail.secondary_quality_mods).length > 0 && (
                  <div
                    style={{
                      color: 'var(--poe-gem-verdigris)',
                      paddingTop: 8,
                      borderTop: '1px solid var(--border-soft)',
                    }}
                  >
                    <strong>{t('secQualityLabel')}</strong>
                    {strArr(detail.secondary_quality_mods).join(' / ')}
                  </div>
                )}
                {detail.drop_source && (
                  <div
                    style={{
                      color: 'var(--poe-unique-copper)',
                      paddingTop: 8,
                      borderTop: '1px solid var(--border-soft)',
                    }}
                  >
                    <strong>{t('dropSourceLabel')}</strong>
                    {str(detail.drop_source)}
                  </div>
                )}
                {Array.isArray(detail.alternate_qualities) &&
                  detail.alternate_qualities.map((aq, ai) => (
                    <div
                      key={ai}
                      style={{
                        color: 'var(--poe-affix-blue)',
                        paddingTop: 8,
                        borderTop: '1px solid var(--border-soft)',
                      }}
                    >
                      <strong>{str(aq.quality)}: </strong>
                      {strArr(aq.effects).join(' / ')}
                    </div>
                  ))}
              </div>
            </section>

            {recSupports.length > 0 && (
              <section className="p2f-skill-section">
                <div className="p2f-skill-sec-hdr">{t('recSupTitle')}</div>
                <div style={{ padding: '8px 12px', display: 'flex', flexDirection: 'column', gap: 6 }}>
                  {recSupports.map((rec, ri) => (
                    <div key={ri} style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                      <span className="p2f-atlas-pill bronze mono-num">T{str(rec.tier)}</span>
                      {(rec.gems ?? []).map((g, gi) => (
                        <button
                          key={gi}
                          type="button"
                          className="p2f-atlas-pill verdigris clickable"
                          onClick={() => g.slug && void openDetail(g.slug)}
                        >
                          {str(g.name)}
                        </button>
                      ))}
                    </div>
                  ))}
                </div>
              </section>
            )}

            {lvRows.length > 0 && (
              <section className="p2f-skill-section">
                <div className="p2f-skill-sec-hdr">
                  {t('levelTableTitle', { n: lvRows.length })}
                </div>
                <div style={{ overflowX: 'auto', maxHeight: 340 }}>
                  <table className="p2f-atlas-table mono-num" style={{ fontSize: 11.5 }}>
                    <thead>
                      <tr>
                        {lvHeaders.map((h, hi) => (
                          <th key={hi}>{str(h)}</th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {lvRows.map((row, ri) => (
                        <tr key={ri}>
                          {row.map((cell, ci) => (
                            <td key={ci}>{str(cell)}</td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </section>
            )}

            {rawSupList.length > 0 && (
              <section className="p2f-skill-section">
                <div className="p2f-skill-sec-hdr">
                  <span>{supTitle}</span>
                  <input
                    type="text"
                    className="p2f-atlas-input"
                    style={{ width: 170, height: 26, fontSize: 11.5 }}
                    placeholder={t('filterGemPh')}
                    value={supFilter}
                    onChange={(e) => setSupFilter(e.target.value)}
                  />
                </div>
                <div className="p2f-sup-grid">
                  {filteredSupList.map((sk, idx) => (
                    <button
                      key={`${str(sk.slug)}-${idx}`}
                      type="button"
                      className="p2f-sup-item"
                      onClick={() => sk.slug && void openDetail(str(sk.slug))}
                    >
                      {sk.icon_web_path && (
                        <img
                          src={transport.assetUrl(str(sk.icon_web_path))}
                          alt=""
                          style={{ width: 26, height: 26, objectFit: 'contain', flexShrink: 0 }}
                          loading="lazy"
                        />
                      )}
                      <div style={{ minWidth: 0 }}>
                        <div
                          style={{
                            fontSize: 12,
                            fontWeight: 500,
                            color: 'var(--poe-gem-verdigris)',
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          {str(sk.name)}
                        </div>
                        <div style={{ fontSize: 10.5, color: 'var(--ink-graphite)' }}>
                          {str(sk.gem_color || sk.category)}
                        </div>
                      </div>
                    </button>
                  ))}
                </div>
              </section>
            )}
          </div>
        ) : null}
      </div>
    );
  }

  return (
    <div className="p2f-atlas-view">
      <div className="p2f-atlas-toolbar">
        <div className="p2f-atlas-filter-row">
          <div className="p2f-atlas-field grow">
            <label className="p2f-atlas-label" htmlFor="p2f-sk-kw">
              {t('skillsKwLabel')}
            </label>
            <input
              id="p2f-sk-kw"
              type="text"
              className="p2f-atlas-input"
              placeholder={t('skillsKwPh')}
              value={keywords}
              onChange={(e) => setKeywords(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void runSearch();
              }}
            />
          </div>

          <div className="p2f-atlas-field sm">
            <label className="p2f-atlas-label" htmlFor="p2f-sk-cat">
              {t('skillsCatLabel')}
            </label>
            <select
              id="p2f-sk-cat"
              className="p2f-atlas-select"
              value={category}
              onChange={(e) => setCategory(e.target.value)}
            >
              <option value="">{t('allOpt')}</option>
              <option value="Skill Gems">{t('skCatSkill')}</option>
              <option value="Support Gems">{t('skCatSup')}</option>
              <option value="Spirit Gems">{t('skCatSpirit')}</option>
            </select>
          </div>

          <div className="p2f-atlas-field sm">
            <label className="p2f-atlas-label" htmlFor="p2f-sk-col">
              {t('skillsColLabel')}
            </label>
            <select
              id="p2f-sk-col"
              className="p2f-atlas-select"
              value={gemColor}
              onChange={(e) => setGemColor(e.target.value)}
            >
              <option value="">{t('allOpt')}</option>
              <option value="Strength">{t('skColStr')}</option>
              <option value="Dexterity">{t('skColDex')}</option>
              <option value="Intelligence">{t('skColInt')}</option>
            </select>
          </div>

          <button
            type="button"
            className="p2f-atlas-btn p2f-atlas-btn-primary"
            onClick={() => void runSearch()}
          >
            <IconSearch size={13} />
            <span>{t('queryBtn')}</span>
          </button>

          <button
            type="button"
            className={`p2f-atlas-btn${rankOpen ? ' p2f-atlas-btn-primary' : ''}`}
            onClick={() => setRankOpen((v) => !v)}
          >
            <IconCalc size={13} />
            <span>{tx(lang, '等级排行', '等級排行', 'Skill Rank')}</span>
          </button>

          {(selectedTags.length > 0 || keywords || category || gemColor) && (
            <button type="button" className="p2f-atlas-btn p2f-atlas-btn-ghost" onClick={resetFilters}>
              {t('resetFilterBtn')}
            </button>
          )}
        </div>
      </div>

      {rankOpen && (
        <section className="p2f-calc-drawer">
          <div className="p2f-atlas-filter-row">
            <div className="p2f-atlas-field sm">
              <label className="p2f-atlas-label" htmlFor="p2f-rank-lv">
                {tx(lang, '宝石等级', '寶石等級', 'Gem Level')}
              </label>
              <input
                id="p2f-rank-lv"
                type="number"
                className="p2f-atlas-input mono-num"
                min={1}
                max={40}
                value={rankLevel}
                onChange={(e) => setRankLevel(e.target.value)}
              />
            </div>

            <div className="p2f-atlas-field md">
              <label className="p2f-atlas-label" htmlFor="p2f-rank-metric">
                {tx(lang, '排行指标', '排行指標', 'Metric')}
              </label>
              <select
                id="p2f-rank-metric"
                className="p2f-atlas-select"
                value={rankMetric}
                onChange={(e) => setRankMetric(e.target.value)}
              >
                <option value="attack_multiplier">
                  {tx(lang, '伤害倍率 / 效用', '傷害倍率 / 效用', 'Attack Multiplier')}
                </option>
                <option value="spell_damage">
                  {tx(lang, '法术基础伤害', '法術基礎傷害', 'Spell Damage')}
                </option>
                <option value="mana">
                  {tx(lang, '魔力消耗', '魔力消耗', 'Mana Cost')}
                </option>
              </select>
            </div>

            <div className="p2f-atlas-field sm">
              <label className="p2f-atlas-label" htmlFor="p2f-rank-n">
                Top N
              </label>
              <input
                id="p2f-rank-n"
                type="number"
                className="p2f-atlas-input mono-num"
                min={1}
                max={50}
                value={rankTopN}
                onChange={(e) => setRankTopN(e.target.value)}
              />
            </div>

            <button
              type="button"
              className="p2f-atlas-btn p2f-atlas-btn-primary"
              disabled={rankBusy}
              onClick={() => void runSkillRank()}
            >
              {rankBusy
                ? tx(lang, '计算中…', '計算中…', 'Ranking…')
                : tx(lang, '执行排行', '執行排行', 'Run Rank')}
            </button>
          </div>

          {rankError && <ErrorBanner message={rankError} />}

          {rankItems.length > 0 && (
            <div style={{ marginTop: 10, maxHeight: 200, overflowY: 'auto' }}>
              <table className="p2f-atlas-table" style={{ fontSize: 12 }}>
                <thead>
                  <tr>
                    <th className="mono-num">#</th>
                    <th>{tx(lang, '技能', '技能', 'Skill')}</th>
                    <th className="mono-num" style={{ textAlign: 'right' }}>
                      {tx(lang, '数值', '數值', 'Value')}
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {rankItems.map((rk, ri) => (
                    <tr
                      key={ri}
                      style={{ cursor: rk.slug ? 'pointer' : 'default' }}
                      onClick={() => rk.slug && void openDetail(str(rk.slug))}
                    >
                      <td className="mono-num" style={{ color: 'var(--ink-graphite)' }}>
                        {ri + 1}
                      </td>
                      <td style={{ color: 'var(--poe-gem-verdigris)', fontWeight: 500 }}>
                        {str(rk.name || rk.skill_name)}
                      </td>
                      <td className="mono-num" style={{ textAlign: 'right', color: 'var(--accent-bronze)' }}>
                        {str(rk.value ?? rk.score ?? rk.metric_value ?? '—')}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}

      {facets.length > 0 && (
        <div className="p2f-skill-tagbar">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
            <span style={{ fontSize: 11, color: 'var(--ink-muted)' }}>
              {selectedTags.length
                ? tx(
                    lang,
                    `已选：${selectedTags.join(' + ')}（AND 同时命中）`,
                    `已選：${selectedTags.join(' + ')}（AND 同時命中）`,
                    `Selected: ${selectedTags.join(' + ')} (AND match)`
                  )
                : t('tagbarNone')}
            </span>
            {hiddenFacetCount > 0 && (
              <button
                type="button"
                className="p2f-atlas-btn p2f-atlas-btn-ghost"
                style={{ height: 22, fontSize: 11, padding: '0 6px' }}
                onClick={() => setTagsExpanded((v) => !v)}
              >
                {tagsExpanded
                  ? tx(lang, '收起标签', '收起標籤', 'Collapse tags')
                  : tx(lang, `展开其余 ${hiddenFacetCount} 个`, `展開其餘 ${hiddenFacetCount} 個`, `+${hiddenFacetCount} more tags`)}
              </button>
            )}
          </div>
          <div className="p2f-skill-tagcloud">
            {visibleFacets.map((f) => {
              const active = selectedTags.includes(f.tag);
              return (
                <button
                  key={f.tag}
                  type="button"
                  className={`p2f-facet-chip${active ? ' active' : ''}`}
                  onClick={() => toggleTag(f.tag)}
                >
                  <span>{f.tag}</span>
                  <span className="p2f-facet-num">{f.count}</span>
                </button>
              );
            })}
          </div>
        </div>
      )}

      <div className="p2f-atlas-meta-bar">
        <span className="mono-num">
          {items.length > 0
            ? t('skillsMetaFmt', { m: matched, tot: total })
            : t('skillsMetaInit')}
        </span>
      </div>

      {error && (
        <ErrorBanner
          message={error}
          retryLabel={tx(lang, '重试', '重試', 'Retry')}
          onRetry={() => void runSearch()}
        />
      )}

      {loading ? (
        <SkeletonRows count={8} />
      ) : !items.length ? (
        <EmptyState
          title={tx(lang, '未找到匹配技能或宝石', '未找到匹配技能或寶石', 'No matching skills or gems')}
          description={tx(
            lang,
            '取消一两个多选标签或清空关键词后再试。',
            '取消一兩個多選標籤或清空關鍵詞後再試。',
            'Try removing one or more facet tags or clearing your keywords.'
          )}
        />
      ) : (
        <div className="p2f-atlas-scroll">
          <div className="p2f-atlas-card-grid">
            {items.map((sk, idx) => {
              const skSlug = str(sk.slug) || `sk-${idx}`;
              const iconSrc = sk.icon_web_path
                ? transport.assetUrl(str(sk.icon_web_path))
                : '';
              return (
                <button
                  key={skSlug}
                  type="button"
                  className="p2f-u-list-card"
                  onClick={() => void openDetail(skSlug)}
                >
                  {iconSrc && (
                    <img className="p2f-u-list-img" src={iconSrc} alt="" loading="lazy" />
                  )}
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <div className="p2f-skill-card-name">
                      {str(sk.name)}{' '}
                      <span style={{ fontSize: 11, fontWeight: 400, color: 'var(--ink-graphite)' }}>
                        {str(sk.type_line || sk.category)}
                      </span>
                    </div>
                    <div className="p2f-u-list-sub">
                      {str(sk.gem_color)}
                      {sk.tags ? ` · ${str(sk.tags)}` : ''}
                    </div>
                    {strArr(sk.explicit_mods).length > 0 && (
                      <div className="p2f-u-list-preview">
                        {strArr(sk.explicit_mods)
                          .slice(0, 3)
                          .map((m, mi) => (
                            <div key={mi}>{m}</div>
                          ))}
                      </div>
                    )}
                  </div>
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
