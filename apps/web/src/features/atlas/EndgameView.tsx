import { Fragment, useEffect, useMemo, useState } from 'react';
import type { CatalogKind } from '@p2f/types';
import { useI18n } from '../../i18n/index.js';
import { usePlatform } from '../../platform/PlatformProvider.js';
import {
  EmptyState,
  ErrorBanner,
  extractItems,
  IconSearch,
  matchesKeywords,
  SkeletonRows,
  splitKeywords,
  str,
  strArr,
  tx,
} from './helpers.js';
import { buildMechanismPayload } from './queryBuilders.js';

export type EndgameSubTab =
  | 'monster_mods'
  | 'bosses'
  | 'socketables'
  | 'atlas_tree'
  | 'monster_stats'
  | 'spectres'
  | 'catalysts'
  | 'quest_rewards'
  | 'waystones'
  | 'game_constants';

interface EndgameViewProps {
  onOpenUnique?: (slugOrName: string) => void;
}

const SUB_TABS: EndgameSubTab[] = [
  'monster_mods',
  'bosses',
  'socketables',
  'atlas_tree',
  'monster_stats',
  'spectres',
  'catalysts',
  'quest_rewards',
  'waystones',
  'game_constants',
];

function formatResists(resArr: unknown) {
  if (!Array.isArray(resArr) || !resArr.length) {
    return <span style={{ color: 'var(--ink-graphite)' }}>—</span>;
  }
  const colors = ['#D08064', '#7BAED8', '#D8BC68', '#B18AD0'];
  return (
    <span className="mono-num" style={{ fontSize: 11, whiteSpace: 'nowrap' }}>
      {resArr.slice(0, 4).map((val, idx) => {
        const s = str(val);
        return (
          <Fragment key={idx}>
            {idx > 0 && <span style={{ color: 'var(--ink-graphite)', margin: '0 2px' }}>/</span>}
            <span style={{ color: s === '0%' ? 'var(--ink-graphite)' : colors[idx] }}>{s}</span>
          </Fragment>
        );
      })}
    </span>
  );
}

export function EndgameView({ onOpenUnique }: EndgameViewProps) {
  const { lang, t } = useI18n();
  const { transport } = usePlatform();

  const [subTab, setSubTab] = useState<EndgameSubTab>('monster_mods');
  const [cache, setCache] = useState<Partial<Record<string, Record<string, unknown>[]>>>({});
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Per-tab filters
  const [keywords, setKeywords] = useState('');
  const [facetSelect, setFacetSelect] = useState('');
  const [onlyBonded, setOnlyBonded] = useState(false);
  const [spectreFilter, setSpectreFilter] = useState<'all' | 'spectre' | 'tame'>('all');
  const [spectreMaxSp, setSpectreMaxSp] = useState('');
  const [spectreSort, setSpectreSort] = useState<'spirit_asc' | 'spirit_desc' | 'dmg_desc' | 'life_desc' | 'name_asc'>('spirit_asc');
  const [expandedSpectres, setExpandedSpectres] = useState<Set<string>>(new Set());

  // Integrated Mechanism Search
  const [mechOpen, setMechOpen] = useState(false);
  const [mechQuery, setMechQuery] = useState('');
  const [mechBusy, setMechBusy] = useState(false);
  const [mechError, setMechError] = useState<string | null>(null);
  const [mechResult, setMechResult] = useState<Record<string, unknown> | null>(null);

  const cacheKey = `${lang}:${subTab}`;
  const rows = cache[cacheKey] ?? [];

  const loadSubTab = async (target: EndgameSubTab) => {
    const key = `${lang}:${target}`;
    setLoading(true);
    setError(null);
    try {
      const res = await transport.getCatalog<Record<string, unknown>>(target as CatalogKind, lang);
      const list = extractItems<Record<string, unknown>>(res);
      setCache((prev) => ({ ...prev, [key]: list }));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (!cache[cacheKey]) {
      void loadSubTab(subTab);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cacheKey]);

  function switchSub(next: EndgameSubTab) {
    setSubTab(next);
    setKeywords('');
    setFacetSelect('');
    setError(null);
  }

  function subTabLabel(sub: EndgameSubTab): string {
    switch (sub) {
      case 'monster_mods':
        return t('mSubMods');
      case 'bosses':
        return t('mSubBosses');
      case 'socketables':
        return t('mSubSock');
      case 'atlas_tree':
        return t('mSubAtlas');
      case 'monster_stats':
        return t('mSubMstats');
      case 'spectres':
        return t('mSubSpectres');
      case 'catalysts':
        return t('mSubCat');
      case 'quest_rewards':
        return t('mSubQuests');
      case 'waystones':
        return t('mSubWaystones');
      case 'game_constants':
        return t('mSubConstants');
    }
  }

  const facetOptions = useMemo(() => {
    const field =
      subTab === 'monster_mods'
        ? 'mod_type'
        : subTab === 'bosses' || subTab === 'quest_rewards' || subTab === 'game_constants' || subTab === 'spectres'
          ? 'category'
          : subTab === 'atlas_tree'
            ? 'node_type'
            : subTab === 'waystones'
              ? 'section'
              : '';
    if (!field) return [];
    const counts = new Map<string, number>();
    for (const r of rows) {
      const val = str(r[field]).trim();
      if (val) counts.set(val, (counts.get(val) ?? 0) + 1);
    }
    return Array.from(counts.entries()).sort((a, b) => b[1] - a[1]);
  }, [rows, subTab]);

  const filtered = useMemo(() => {
    const kws = splitKeywords(keywords);

    if (subTab === 'monster_stats') {
      const raw = keywords.trim();
      const rangeM = raw.match(/^(\d+)\s*[-–~]\s*(\d+)$/);
      if (rangeM) {
        const lo = Number(rangeM[1]);
        const hi = Number(rangeM[2]);
        return rows.filter((r) => {
          const lv = Number(r.level);
          return lv >= lo && lv <= hi;
        });
      }
      if (/^\d+$/.test(raw)) {
        const lv = Number(raw);
        return rows.filter((r) => Number(r.level) === lv);
      }
      return rows;
    }

    const baseFiltered = rows.filter((r) => {
      if (subTab === 'monster_mods' && facetSelect && str(r.mod_type) !== facetSelect) return false;
      if (
        (subTab === 'bosses' || subTab === 'quest_rewards' || subTab === 'game_constants' || subTab === 'spectres') &&
        facetSelect &&
        str(r.category) !== facetSelect
      ) {
        return false;
      }
      if (subTab === 'atlas_tree' && facetSelect && str(r.node_type) !== facetSelect) return false;
      if (subTab === 'waystones' && facetSelect && str(r.section) !== facetSelect) return false;
      if (subTab === 'socketables' && onlyBonded) {
        if (!Array.isArray(r.bonded_effects) || !r.bonded_effects.length) return false;
      }
      if (subTab === 'spectres') {
        if (spectreFilter === 'spectre' && !r.spectre_spirit) return false;
        if (spectreFilter === 'tame' && !r.tame_spirit) return false;
        if (spectreMaxSp.trim()) {
          const maxSp = Number(spectreMaxSp);
          if (Number.isFinite(maxSp)) {
            const minVal = typeof r.spectre_spirit_min === 'number' ? r.spectre_spirit_min : null;
            if (minVal == null || minVal > maxSp) return false;
          }
        }
      }

      if (!kws.length) return true;
      if (subTab === 'bosses') {
        const drops = Array.isArray(r.drops) ? (r.drops as Array<Record<string, unknown>>) : [];
        const hay = [
          r.name,
          r.english_name,
          r.category,
          ...drops.map((d) => `${str(d.name)} ${str(d.base_type)} ${str(d.item_class)}`),
        ]
          .filter(Boolean)
          .join(' ');
        return matchesKeywords(hay, kws);
      }
      if (subTab === 'socketables') {
        const effs = Array.isArray(r.effects) ? (r.effects as Array<Record<string, unknown>>) : [];
        const bonds = Array.isArray(r.bonded_effects)
          ? (r.bonded_effects as Array<Record<string, unknown>>)
          : [];
        const hay = [
          r.name,
          ...effs.map((e) => `${str(e.group)} ${strArr(e.categories).join(' ')} ${str(e.text)}`),
          ...bonds.map((e) => `${str(e.group)} ${strArr(e.categories).join(' ')} ${str(e.text)}`),
        ].join(' ');
        return matchesKeywords(hay, kws);
      }
      const hay = Object.values(r)
        .flatMap((v) => (Array.isArray(v) ? v.map((x) => (typeof x === 'object' ? JSON.stringify(x) : str(x))) : [str(v)]))
        .join(' ');
      return matchesKeywords(hay, kws);
    });

    if (subTab === 'spectres') {
      const parsePct = (v: unknown) => {
        const n = parseFloat(str(v));
        return Number.isFinite(n) ? n : -1;
      };
      return [...baseFiltered].sort((a, b) => {
        if (spectreSort === 'spirit_asc') {
          const sa = typeof a.spectre_spirit_min === 'number' ? a.spectre_spirit_min : 99999;
          const sb = typeof b.spectre_spirit_min === 'number' ? b.spectre_spirit_min : 99999;
          return sa !== sb ? sa - sb : (Number(a.tame_spirit_pct) || 99999) - (Number(b.tame_spirit_pct) || 99999);
        }
        if (spectreSort === 'spirit_desc') {
          const sa = typeof a.spectre_spirit_max === 'number' ? a.spectre_spirit_max : -1;
          const sb = typeof b.spectre_spirit_max === 'number' ? b.spectre_spirit_max : -1;
          return sa !== sb ? sb - sa : (Number(b.tame_spirit_pct) || -1) - (Number(a.tame_spirit_pct) || -1);
        }
        if (spectreSort === 'dmg_desc') return parsePct(b.damage_pct) - parsePct(a.damage_pct);
        if (spectreSort === 'life_desc') return parsePct(b.life_pct) - parsePct(a.life_pct);
        return str(a.name).localeCompare(str(b.name));
      });
    }
    return baseFiltered;
  }, [rows, subTab, keywords, facetSelect, onlyBonded, spectreFilter, spectreMaxSp, spectreSort]);

  function toggleSpectre(slug: string) {
    setExpandedSpectres((prev) => {
      const next = new Set(prev);
      if (next.has(slug)) next.delete(slug);
      else next.add(slug);
      return next;
    });
  }

  async function runMechanismSearch() {
    if (!mechQuery.trim()) return;
    setMechBusy(true);
    setMechError(null);
    setMechResult(null);
    try {
      const res = await transport.searchMechanism(
        buildMechanismPayload({
          lang,
          coreStat: mechQuery,
        })
      );
      setMechResult(res);
    } catch (err) {
      setMechError(err instanceof Error ? err.message : String(err));
    } finally {
      setMechBusy(false);
    }
  }

  const mechUniques = extractItems<Record<string, unknown>>(mechResult?.uniques);
  const mechMods = extractItems<Record<string, unknown>>(mechResult?.mods);
  const mechSkills = extractItems<Record<string, unknown>>(mechResult?.skills);
  const mechPassives = extractItems<Record<string, unknown>>(mechResult?.passives);

  return (
    <div className="p2f-atlas-view">
      <div className="p2f-atlas-subtabs" role="tablist">
        {SUB_TABS.map((sub) => (
          <button
            key={sub}
            type="button"
            role="tab"
            aria-selected={subTab === sub}
            className={`p2f-atlas-subtab${subTab === sub ? ' active' : ''}`}
            onClick={() => switchSub(sub)}
          >
            {subTabLabel(sub)}
          </button>
        ))}
        <button
          type="button"
          className={`p2f-atlas-subtab${mechOpen ? ' active' : ''}`}
          style={{ marginLeft: 'auto', borderColor: 'rgba(194, 155, 97, 0.5)' }}
          onClick={() => setMechOpen((v) => !v)}
        >
          {tx(lang, '机制跨库检索', '機制跨庫檢索', 'Mechanism Search')}
        </button>
      </div>

      {mechOpen && (
        <section className="p2f-calc-drawer">
          <div className="p2f-atlas-filter-row">
            <div className="p2f-atlas-field grow">
              <label className="p2f-atlas-label" htmlFor="p2f-mech-q">
                {tx(
                  lang,
                  '确定性机制检索（同时扫描传奇、词缀、技能、天赋）',
                  '確定性機制檢索（同時掃描傳奇、詞綴、技能、天賦）',
                  'Deterministic mechanism lookup (uniques, mods, skills, passives)'
                )}
              </label>
              <input
                id="p2f-mech-q"
                type="text"
                className="p2f-atlas-input"
                placeholder={tx(lang, '如：狂怒球 / 生命堆叠 / 感电', '如：狂怒球 / 生命堆疊 / 感電', 'e.g. frenzy charge / life stacking / shock')}
                value={mechQuery}
                onChange={(e) => setMechQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') void runMechanismSearch();
                }}
              />
            </div>
            <button
              type="button"
              className="p2f-atlas-btn p2f-atlas-btn-primary"
              disabled={mechBusy}
              onClick={() => void runMechanismSearch()}
            >
              <IconSearch size={13} />
              <span>{mechBusy ? tx(lang, '检索中…', '檢索中…', 'Searching…') : t('searchBtn')}</span>
            </button>
          </div>
          {mechError && <ErrorBanner message={mechError} />}
          {mechResult && (
            <div style={{ marginTop: 10, display: 'flex', flexDirection: 'column', gap: 8, maxHeight: 240, overflowY: 'auto' }}>
              {mechUniques.length > 0 && (
                <div>
                  <div style={{ fontSize: 11, color: 'var(--poe-unique-copper)', fontWeight: 600, marginBottom: 4 }}>
                    Uniques ({mechUniques.length})
                  </div>
                  {mechUniques.map((u, i) => (
                    <button
                      key={i}
                      type="button"
                      className="p2f-atlas-pill copper clickable"
                      onClick={() => onOpenUnique?.(str(u.slug || u.name))}
                    >
                      {str(u.name)}
                    </button>
                  ))}
                </div>
              )}
              {mechSkills.length > 0 && (
                <div>
                  <div style={{ fontSize: 11, color: 'var(--poe-gem-verdigris)', fontWeight: 600, marginBottom: 4 }}>
                    Skills ({mechSkills.length})
                  </div>
                  {mechSkills.map((sk, i) => (
                    <span key={i} className="p2f-atlas-pill verdigris">
                      {str(sk.name)}
                    </span>
                  ))}
                </div>
              )}
              {mechMods.length > 0 && (
                <div>
                  <div style={{ fontSize: 11, color: 'var(--poe-affix-blue)', fontWeight: 600, marginBottom: 4 }}>
                    Mods ({mechMods.length})
                  </div>
                  {mechMods.slice(0, 12).map((m, i) => (
                    <div key={i} style={{ fontSize: 12, color: 'var(--poe-affix-blue)', padding: '2px 0' }}>
                      {str(m.text || m.name)}
                    </div>
                  ))}
                </div>
              )}
              {mechPassives.length > 0 && (
                <div>
                  <div style={{ fontSize: 11, color: 'var(--accent-bronze)', fontWeight: 600, marginBottom: 4 }}>
                    Passives ({mechPassives.length})
                  </div>
                  {mechPassives.slice(0, 12).map((p, i) => (
                    <span key={i} className="p2f-atlas-pill bronze">
                      {str(p.name)}
                    </span>
                  ))}
                </div>
              )}
              {!mechUniques.length && !mechMods.length && !mechSkills.length && !mechPassives.length && (
                <div style={{ fontSize: 12, color: 'var(--ink-muted)' }}>
                  {tx(lang, '无直接命中条目，请尝试更短的关键词。', '無直接命中條目，請嘗試更短的關鍵詞。', 'No direct hits. Try a shorter keyword.')}
                </div>
              )}
            </div>
          )}
        </section>
      )}

      <div className="p2f-atlas-toolbar">
        <div className="p2f-atlas-filter-row">
          <div className="p2f-atlas-field grow">
            <label className="p2f-atlas-label" htmlFor="p2f-eg-kw">
              {subTab === 'monster_stats' ? t('mstKwLabel') : tx(lang, '关键词筛选（空格分隔多词）', '關鍵詞篩選（空格分隔多詞）', 'Keyword filter (space-separated)')}
            </label>
            <input
              id="p2f-eg-kw"
              type="text"
              className="p2f-atlas-input"
              placeholder={subTab === 'monster_stats' ? t('mstKwPh') : tx(lang, '输入关键词即时筛选…', '輸入關鍵詞即時篩選…', 'Filter rows…')}
              value={keywords}
              onChange={(e) => setKeywords(e.target.value)}
            />
          </div>

          {facetOptions.length > 0 && (
            <div className="p2f-atlas-field md">
              <label className="p2f-atlas-label" htmlFor="p2f-eg-facet">
                {t('thCategory')}
              </label>
              <select
                id="p2f-eg-facet"
                className="p2f-atlas-select"
                value={facetSelect}
                onChange={(e) => setFacetSelect(e.target.value)}
              >
                <option value="">{t('allOpt')}</option>
                {facetOptions.map(([val, count]) => (
                  <option key={val} value={val}>
                    {val} ({count})
                  </option>
                ))}
              </select>
            </div>
          )}

          {subTab === 'socketables' && (
            <label className="p2f-atlas-check">
              <input
                type="checkbox"
                checked={onlyBonded}
                onChange={(e) => setOnlyBonded(e.target.checked)}
              />
              <span>{t('msBondedOpt')}</span>
            </label>
          )}

          {subTab === 'spectres' && (
            <>
              <div className="p2f-atlas-field sm">
                <label className="p2f-atlas-label" htmlFor="p2f-sp-flt">
                  {t('msFilterLabel')}
                </label>
                <select
                  id="p2f-sp-flt"
                  className="p2f-atlas-select"
                  value={spectreFilter}
                  onChange={(e) => setSpectreFilter(e.target.value as 'all' | 'spectre' | 'tame')}
                >
                  <option value="all">{t('allOpt')}</option>
                  <option value="spectre">{t('mspOnlySp')}</option>
                  <option value="tame">{t('mspOnlyTame')}</option>
                </select>
              </div>
              <div className="p2f-atlas-field sm">
                <label className="p2f-atlas-label" htmlFor="p2f-sp-max">
                  {t('mspMaxSpLabel')}
                </label>
                <input
                  id="p2f-sp-max"
                  type="number"
                  className="p2f-atlas-input mono-num"
                  placeholder={t('mspMaxSpPh')}
                  value={spectreMaxSp}
                  onChange={(e) => setSpectreMaxSp(e.target.value)}
                />
              </div>
              <div className="p2f-atlas-field sm">
                <label className="p2f-atlas-label" htmlFor="p2f-sp-sort">
                  {t('mspSortLabel')}
                </label>
                <select
                  id="p2f-sp-sort"
                  className="p2f-atlas-select"
                  value={spectreSort}
                  onChange={(e) => setSpectreSort(e.target.value as typeof spectreSort)}
                >
                  <option value="spirit_asc">{t('mspSortSpAsc')}</option>
                  <option value="spirit_desc">{t('mspSortSpDesc')}</option>
                  <option value="dmg_desc">{t('mspSortDmgDesc')}</option>
                  <option value="life_desc">{t('mspSortLifeDesc')}</option>
                  <option value="name_asc">{t('mspSortNameAsc')}</option>
                </select>
              </div>
            </>
          )}
        </div>
      </div>

      <div className="p2f-atlas-meta-bar">
        <span className="mono-num">
          {subTab === 'spectres'
            ? t('mspMetaFmt', {
                f: filtered.length,
                tot: rows.length,
                spCnt: rows.filter((r) => Boolean(r.spectre_spirit)).length,
              })
            : tx(
                lang,
                `显示 ${filtered.length} / ${rows.length} 条记录`,
                `顯示 ${filtered.length} / ${rows.length} 條記錄`,
                `Showing ${filtered.length} / ${rows.length} records`
              )}
        </span>
      </div>

      {error && (
        <ErrorBanner
          message={error}
          retryLabel={tx(lang, '重试', '重試', 'Retry')}
          onRetry={() => void loadSubTab(subTab)}
        />
      )}

      {loading ? (
        <SkeletonRows count={8} />
      ) : !filtered.length ? (
        <EmptyState
          title={tx(lang, '当前分类暂无匹配数据', '當前分類暫無匹配數據', 'No matching records')}
        />
      ) : (
        <div className="p2f-atlas-table-wrap">
          {subTab === 'monster_mods' && (
            <table className="p2f-atlas-table">
              <thead>
                <tr>
                  <th>{t('thMmType')}</th>
                  <th className="mono-num">{t('thLevel')}</th>
                  <th>{t('thMmName')}</th>
                  <th>{t('thMmText')}</th>
                </tr>
              </thead>
              <tbody>
                {filtered.map((m, i) => (
                  <tr key={i}>
                    <td><span className="p2f-atlas-pill">{str(m.mod_type) || '—'}</span></td>
                    <td className="mono-num" style={{ color: 'var(--ink-muted)' }}>{str(m.level ?? '—')}</td>
                    <td style={{ fontWeight: 500, color: 'var(--accent-bronze)' }}>{str(m.name) || '—'}</td>
                    <td style={{ color: 'var(--poe-affix-blue)' }}>{str(m.text)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}

          {subTab === 'bosses' && (
            <table className="p2f-atlas-table">
              <thead>
                <tr>
                  <th>{t('thMbName')}</th>
                  <th>{t('thMbCat')}</th>
                  <th>{t('thMbDrops')}</th>
                </tr>
              </thead>
              <tbody>
                {filtered.map((b, i) => {
                  const drops = Array.isArray(b.drops) ? (b.drops as Array<Record<string, unknown>>) : [];
                  return (
                    <tr key={i}>
                      <td>
                        <div style={{ fontWeight: 600, color: 'var(--accent-bronze)' }}>{str(b.name)}</div>
                        <div style={{ fontSize: 11, color: 'var(--ink-graphite)' }}>{str(b.english_name)}</div>
                      </td>
                      <td><span className="p2f-atlas-pill">{str(b.category) || '—'}</span></td>
                      <td>
                        {drops.length ? (
                          drops.map((d, di) => (
                            <button
                              key={di}
                              type="button"
                              className="p2f-atlas-pill copper clickable"
                              onClick={() => onOpenUnique?.(str(d.slug || d.name))}
                            >
                              {str(d.name)}
                              {d.base_type ? ` (${str(d.base_type)})` : ''}
                            </button>
                          ))
                        ) : (
                          <span style={{ color: 'var(--ink-graphite)' }}>—</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}

          {subTab === 'socketables' && (
            <table className="p2f-atlas-table">
              <thead>
                <tr>
                  <th>{t('thMsName')}</th>
                  <th>{t('thMsEff')}</th>
                </tr>
              </thead>
              <tbody>
                {filtered.map((it, i) => {
                  const effs = Array.isArray(it.effects) ? (it.effects as Array<Record<string, unknown>>) : [];
                  const bonds = Array.isArray(it.bonded_effects) ? (it.bonded_effects as Array<Record<string, unknown>>) : [];
                  return (
                    <tr key={i}>
                      <td style={{ fontWeight: 600, color: 'var(--accent-bronze)', whiteSpace: 'nowrap' }}>
                        {str(it.name)}
                      </td>
                      <td>
                        {effs.map((e, ei) => (
                          <div key={`e-${ei}`} style={{ marginBottom: 3 }}>
                            <span className="p2f-atlas-pill">{str(e.group)}</span>
                            <span style={{ color: 'var(--poe-affix-blue)' }}>{str(e.text)}</span>
                          </div>
                        ))}
                        {bonds.map((e, bi) => (
                          <div key={`b-${bi}`} style={{ marginBottom: 3 }}>
                            <span className="p2f-atlas-pill bronze">
                              {t('bondedPrefix')} · {str(e.group)}
                            </span>
                            <span style={{ color: 'var(--accent-bronze)' }}>{str(e.text)}</span>
                          </div>
                        ))}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}

          {subTab === 'atlas_tree' && (
            <table className="p2f-atlas-table">
              <thead>
                <tr>
                  <th>{t('maTypeLabel')}</th>
                  <th>{t('thMmName')}</th>
                  <th>{t('thMaStats')}</th>
                </tr>
              </thead>
              <tbody>
                {filtered.map((n, i) => (
                  <tr key={i}>
                    <td><span className="p2f-atlas-pill">{str(n.node_type)}</span></td>
                    <td style={{ fontWeight: 600, color: 'var(--accent-bronze)' }}>{str(n.name)}</td>
                    <td style={{ color: 'var(--poe-affix-blue)' }}>
                      {strArr(n.stats).map((s, si) => (
                        <div key={si}>{s}</div>
                      ))}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}

          {subTab === 'monster_stats' && (
            <table className="p2f-atlas-table mono-num" style={{ fontSize: 12 }}>
              <thead>
                <tr>
                  <th>{t('thLevel')}</th>
                  <th>{t('thMstDmg')}</th>
                  <th>{t('thMstEva')}</th>
                  <th>{t('thMstAcc')}</th>
                  <th>{t('thMstLife')}</th>
                  <th>{t('thMstArm')}</th>
                  <th>{t('thMstMinLife')}</th>
                  <th>{t('thMstMinDmg')}</th>
                </tr>
              </thead>
              <tbody>
                {filtered.map((r, i) => (
                  <tr key={i}>
                    <td style={{ fontWeight: 600, color: 'var(--accent-bronze)' }}>{str(r.level)}</td>
                    <td>{str(r.damage)}</td>
                    <td>{str(r.evasion)}</td>
                    <td>{str(r.accuracy)}</td>
                    <td style={{ color: '#D87D7D' }}>{str(r.life)}</td>
                    <td style={{ color: '#D4A56A' }}>{str(r.armour)}</td>
                    <td style={{ color: 'var(--poe-gem-verdigris)' }}>{str(r.minion_life)}</td>
                    <td style={{ color: 'var(--poe-gem-verdigris)' }}>{str(r.minion_damage)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}

          {subTab === 'spectres' && (
            <table className="p2f-atlas-table">
              <thead>
                <tr>
                  <th>{t('thMmName')}</th>
                  <th>{t('thMspCat')}</th>
                  <th className="mono-num">{t('thMspSp')}</th>
                  <th className="mono-num">{t('thMspTame')}</th>
                  <th className="mono-num">{t('thMspDmg')}</th>
                  <th className="mono-num">{t('thMspLife')}</th>
                  <th>{t('thMspRes')}</th>
                  <th>{t('thMspArea')}</th>
                </tr>
              </thead>
              <tbody>
                {filtered.map((s, i) => {
                  const slug = str(s.slug || s.name || i);
                  const open = expandedSpectres.has(slug);
                  const areas = strArr(s.areas);
                  const skills = strArr(s.skills);
                  const variants = Array.isArray(s.variants)
                    ? (s.variants as Array<Record<string, unknown>>)
                    : [];
                  return (
                    <Fragment key={slug}>
                      <tr style={{ cursor: 'pointer' }} onClick={() => toggleSpectre(slug)}>
                        <td>
                          <div style={{ fontWeight: 600, color: 'var(--accent-bronze)' }}>{str(s.name)}</div>
                          {Boolean(s.name_en) && s.name_en !== s.name && (
                            <div style={{ fontSize: 11, color: 'var(--ink-graphite)' }}>{str(s.name_en)}</div>
                          )}
                        </td>
                        <td>{s.category ? <span className="p2f-atlas-pill">{str(s.category)}</span> : '—'}</td>
                        <td className="mono-num" style={{ color: 'var(--poe-gem-verdigris)', fontWeight: 600 }}>
                          {str(s.spectre_spirit) || '—'}
                        </td>
                        <td className="mono-num" style={{ color: 'var(--accent-bronze)' }}>
                          {str(s.tame_spirit) || '—'}
                        </td>
                        <td className="mono-num">{str(s.damage_pct) || '—'}</td>
                        <td className="mono-num">{str(s.life_pct) || '—'}</td>
                        <td>{formatResists(s.resists)}</td>
                        <td style={{ fontSize: 12, color: 'var(--ink-muted)' }}>
                          {areas.length ? (
                            <>
                              {areas.slice(0, 2).join('、')}
                              {areas.length > 2 && <span className="mono-num"> +{areas.length - 2}</span>}
                            </>
                          ) : (
                            '—'
                          )}
                        </td>
                      </tr>
                      {open && (
                        <tr style={{ background: 'rgba(22, 24, 28, 0.88)' }}>
                          <td colSpan={8} style={{ padding: '10px 14px' }}>
                            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 14, fontSize: 12, marginBottom: 6 }}>
                              {s.attack_time != null && (
                                <span>
                                  <span style={{ color: 'var(--ink-muted)' }}>{t('mspDetAtk')}: </span>
                                  <strong className="mono-num">{str(s.attack_time)}</strong>
                                </span>
                              )}
                              {areas.length > 0 && (
                                <span>
                                  <span style={{ color: 'var(--ink-muted)' }}>{t('mspDetAreas')}: </span>
                                  {areas.join('、')}
                                </span>
                              )}
                            </div>
                            {skills.length > 0 && (
                              <div style={{ marginBottom: variants.length ? 8 : 0 }}>
                                {skills.map((sk) => (
                                  <span key={sk} className="p2f-atlas-pill mono-num">
                                    {sk}
                                  </span>
                                ))}
                              </div>
                            )}
                            {variants.length > 0 && (
                              <table className="p2f-atlas-table mono-num" style={{ fontSize: 11 }}>
                                <thead>
                                  <tr>
                                    <th>{t('mspDetVarId')}</th>
                                    <th>{t('thMspSp')}</th>
                                    <th>{t('thMspDmg')}</th>
                                    <th>{t('thMspLife')}</th>
                                    <th>{t('thMspRes')}</th>
                                  </tr>
                                </thead>
                                <tbody>
                                  {variants.map((v, vi) => (
                                    <tr key={vi}>
                                      <td>{str(v.id) || '—'}</td>
                                      <td style={{ color: 'var(--poe-gem-verdigris)' }}>{str(v.spectre_spirit ?? '—')}</td>
                                      <td>{str(v.damage_pct) || '—'}</td>
                                      <td>{str(v.life_pct) || '—'}</td>
                                      <td>{formatResists(v.resists)}</td>
                                    </tr>
                                  ))}
                                </tbody>
                              </table>
                            )}
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          )}

          {subTab === 'catalysts' && (
            <table className="p2f-atlas-table">
              <thead>
                <tr>
                  <th>{t('thMmName')}</th>
                  <th>{t('thMcTag')}</th>
                  <th>{t('thEffect')}</th>
                </tr>
              </thead>
              <tbody>
                {filtered.map((c, i) => (
                  <tr key={i}>
                    <td style={{ fontWeight: 600, color: 'var(--accent-bronze)' }}>{str(c.name)}</td>
                    <td><span className="p2f-atlas-pill bronze">{str(c.target_tag) || '—'}</span></td>
                    <td style={{ color: 'var(--poe-affix-blue)' }}>{str(c.description)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}

          {subTab === 'quest_rewards' && (
            <table className="p2f-atlas-table">
              <thead>
                <tr>
                  <th>{t('thMqCat')}</th>
                  <th>{t('thMmName')}</th>
                  <th>{t('thMqRewards')}</th>
                  <th>{t('thMqLoc')}</th>
                </tr>
              </thead>
              <tbody>
                {filtered.map((q, i) => (
                  <tr key={i}>
                    <td>
                      <span className={`p2f-atlas-pill${q.act ? '' : ' bronze'}`}>
                        {q.act ? `${str(q.category)} · ${str(q.act)}` : str(q.category)}
                      </span>
                    </td>
                    <td style={{ fontWeight: 600, color: 'var(--accent-bronze)' }}>{str(q.name)}</td>
                    <td style={{ color: 'var(--poe-affix-blue)' }}>
                      {strArr(q.rewards).map((r, ri) => (
                        <div key={ri}>{r}</div>
                      ))}
                    </td>
                    <td style={{ fontSize: 12, color: 'var(--ink-muted)' }}>{str(q.location) || '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}

          {subTab === 'waystones' && (
            <table className="p2f-atlas-table">
              <thead>
                <tr>
                  <th>{t('thMwSec')}</th>
                  <th>{t('thMwMeta')}</th>
                  <th>{t('thEffect')}</th>
                </tr>
              </thead>
              <tbody>
                {filtered.map((w, i) => {
                  const meta = [w.affix_type, w.level ? `Lv ${str(w.level)}` : '', w.name]
                    .filter(Boolean)
                    .map(str)
                    .join(' · ');
                  return (
                    <tr key={i}>
                      <td><span className="p2f-atlas-pill">{str(w.section)}</span></td>
                      <td style={{ fontSize: 12, color: 'var(--accent-bronze)', whiteSpace: 'nowrap' }}>
                        {meta || '—'}
                      </td>
                      <td style={{ color: 'var(--poe-affix-blue)' }}>{str(w.text)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}

          {subTab === 'game_constants' && (
            <table className="p2f-atlas-table">
              <thead>
                <tr>
                  <th>{t('thMgcCat')}</th>
                  <th>{t('thMgcGroup')}</th>
                  <th>{t('thMgcCode')}</th>
                  <th className="mono-num" style={{ textAlign: 'right' }}>
                    {t('thMgcVal')}
                  </th>
                </tr>
              </thead>
              <tbody>
                {filtered.slice(0, 300).map((c, i) => (
                  <tr key={i}>
                    <td><span className="p2f-atlas-pill">{str(c.category)}</span></td>
                    <td style={{ fontSize: 12, color: 'var(--ink-muted)' }}>{str(c.group)}</td>
                    <td className="mono-num" style={{ fontSize: 12 }}>{str(c.code)}</td>
                    <td className="mono-num" style={{ textAlign: 'right', fontWeight: 600, color: 'var(--accent-bronze)' }}>
                      {str(c.value)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      )}
    </div>
  );
}
