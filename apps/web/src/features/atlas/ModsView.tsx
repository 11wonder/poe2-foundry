import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useVirtualizer } from '@tanstack/react-virtual';
import { useI18n } from '../../i18n/index.js';
import { usePlatform } from '../../platform/PlatformProvider.js';
import {
  EmptyState,
  ErrorBanner,
  extractGrouped,
  extractItems,
  extractTotal,
  IconCalc,
  IconSearch,
  optNum,
  SkeletonRows,
  str,
  strArr,
  tx,
  useDebouncedValue,
} from './helpers.js';
import { buildModProbabilityPayload, buildModsQuery } from './queryBuilders.js';

interface ModRecord {
  source?: string;
  affix_type?: string;
  name?: string;
  tier?: string | number;
  level?: string | number;
  text?: string;
  weight?: string | number;
  categories?: string[];
  [key: string]: unknown;
}

const DEFAULT_CATEGORIES = [
  'Helmets',
  'Body Armours',
  'Gloves',
  'Boots',
  'Belts',
  'Rings',
  'Amulets',
  'Quivers',
  'Shields',
  'Foci',
  'Bows',
  'Crossbows',
  'Quarterstaves',
  'Staves',
  'Wands',
  'Sceptres',
  'One Hand Maces',
  'Two Hand Maces',
  'Spears',
  'Jewels',
];

export function ModsView() {
  const { lang, t } = useI18n();
  const { transport } = usePlatform();

  const [keywords, setKeywords] = useState('');
  const [category, setCategory] = useState('');
  const [source, setSource] = useState('');
  const [affixType, setAffixType] = useState('');
  const [minNumber, setMinNumber] = useState('');

  const debouncedKw = useDebouncedValue(keywords, 260);
  const debouncedMin = useDebouncedValue(minNumber, 260);

  const [rows, setRows] = useState<ModRecord[]>([]);
  const [totalRaw, setTotalRaw] = useState(0);
  const [groupedCount, setGroupedCount] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [knownCats, setKnownCats] = useState<string[]>(DEFAULT_CATEGORIES);

  // Mod Probability Calculator drawer state
  const [calcOpen, setCalcOpen] = useState(false);
  const [calcTarget, setCalcTarget] = useState('');
  const [calcCategory, setCalcCategory] = useState('');
  const [calcIlvl, setCalcIlvl] = useState('82');
  const [calcAffixType, setCalcAffixType] = useState('');
  const [calcRolls, setCalcRolls] = useState('1');
  const [calcBusy, setCalcBusy] = useState(false);
  const [calcError, setCalcError] = useState<string | null>(null);
  const [calcResult, setCalcResult] = useState<Record<string, unknown> | null>(null);

  const seqRef = useRef(0);
  const scrollRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    let active = true;
    void transport
      .getStats(lang)
      .then((stats) => {
        if (!active) return;
        if (Array.isArray(stats.base_categories) && stats.base_categories.length) {
          setKnownCats(stats.base_categories);
        }
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [transport, lang]);

  const runSearch = useCallback(
    async (signal?: AbortSignal) => {
      const seq = ++seqRef.current;
      setLoading(true);
      setError(null);
      try {
        const res = await transport.searchCatalog<ModRecord>(
          'mods',
          lang,
          buildModsQuery({
            lang,
            keywords: debouncedKw,
            category,
            source,
            affixType,
            minNumber: debouncedMin,
          }),
          signal
        );
        if (seq !== seqRef.current) return;
        const list = extractItems<ModRecord>(res);
        setRows(list);
        setTotalRaw(extractTotal(res, list.length));
        setGroupedCount(extractGrouped(res, list.length));
      } catch (err) {
        if ((err as { name?: string })?.name === 'AbortError') return;
        if (seq !== seqRef.current) return;
        setError(err instanceof Error ? err.message : String(err));
        setRows([]);
      } finally {
        if (seq === seqRef.current) setLoading(false);
      }
    },
    [transport, lang, debouncedKw, category, source, affixType, debouncedMin]
  );

  useEffect(() => {
    const controller = new AbortController();
    void runSearch(controller.signal);
    return () => controller.abort();
  }, [runSearch]);

  const rowVirtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => 56,
    overscan: 12,
  });

  const virtualItems = rowVirtualizer.getVirtualItems();

  async function runProbabilityCalc() {
    setCalcBusy(true);
    setCalcError(null);
    setCalcResult(null);
    try {
      const res = await transport.calcModProbability(
        buildModProbabilityPayload({
          lang,
          targetKeywords: calcTarget || keywords,
          category: calcCategory || category,
          itemLevel: calcIlvl,
          affixType: calcAffixType || affixType,
        })
      );
      setCalcResult(res);
    } catch (err) {
      setCalcError(err instanceof Error ? err.message : String(err));
    } finally {
      setCalcBusy(false);
    }
  }

  const calcStats = useMemo(() => {
    if (!calcResult) return null;
    const prob = optNum(
      calcResult.probability ?? calcResult.chance ?? calcResult.single_roll_probability
    );
    const pct =
      calcResult.combined_probability_pct != null
        ? `${Number(calcResult.combined_probability_pct).toFixed(3)}%`
        : calcResult.probability_pct != null
          ? str(calcResult.probability_pct)
          : prob != null
            ? `${(prob <= 1 ? prob * 100 : prob).toFixed(3)}%`
            : null;
    const expected = optNum(calcResult.expected_rolls ?? calcResult.avg_rolls ?? calcResult.mean_rolls);
    const targetWeight = optNum(calcResult.target_weight ?? calcResult.matched_weight);
    const poolWeight = optNum(calcResult.total_weight ?? calcResult.pool_weight);
    return { pct, expected, targetWeight, poolWeight, raw: calcResult };
  }, [calcResult]);

  return (
    <div className="p2f-atlas-view">
      <div className="p2f-atlas-toolbar">
        <div className="p2f-atlas-filter-row">
          <div className="p2f-atlas-field grow">
            <label className="p2f-atlas-label" htmlFor="p2f-mod-kw">
              {t('modsKwLabel')}
            </label>
            <input
              id="p2f-mod-kw"
              type="text"
              className="p2f-atlas-input"
              placeholder={t('modsKwPh')}
              value={keywords}
              onChange={(e) => setKeywords(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void runSearch();
              }}
            />
          </div>

          <div className="p2f-atlas-field md">
            <label className="p2f-atlas-label" htmlFor="p2f-mod-cat">
              {t('modsCatLabel')}
            </label>
            <select
              id="p2f-mod-cat"
              className="p2f-atlas-select"
              value={category}
              onChange={(e) => setCategory(e.target.value)}
            >
              <option value="">{t('allOpt')}</option>
              {knownCats.map((cat) => (
                <option key={cat} value={cat}>
                  {cat}
                </option>
              ))}
            </select>
          </div>

          <div className="p2f-atlas-field sm">
            <label className="p2f-atlas-label" htmlFor="p2f-mod-src">
              {t('modsSrcLabel')}
            </label>
            <select
              id="p2f-mod-src"
              className="p2f-atlas-select"
              value={source}
              onChange={(e) => setSource(e.target.value)}
            >
              <option value="">{t('allOpt')}</option>
              <option value="Base">Base</option>
              <option value="Desecrated">Desecrated</option>
              <option value="Essence">Essence</option>
              <option value="Corrupted">{t('affixCorrupted')}</option>
              <option value="Augment">{t('affixAugment')}</option>
            </select>
          </div>

          <div className="p2f-atlas-field sm">
            <label className="p2f-atlas-label" htmlFor="p2f-mod-type">
              {t('modsTypeLabel')}
            </label>
            <select
              id="p2f-mod-type"
              className="p2f-atlas-select"
              value={affixType}
              onChange={(e) => setAffixType(e.target.value)}
            >
              <option value="">{t('allOpt')}</option>
              <option value="Prefix">{t('affixPrefix')}</option>
              <option value="Suffix">{t('affixSuffix')}</option>
              <option value="Corrupted">{t('affixCorrupted')}</option>
              <option value="Bonded">{t('affixBonded')}</option>
            </select>
          </div>

          <div className="p2f-atlas-field sm">
            <label className="p2f-atlas-label" htmlFor="p2f-mod-min">
              {t('modsMinLabel')}
            </label>
            <input
              id="p2f-mod-min"
              type="number"
              className="p2f-atlas-input mono-num"
              placeholder="0"
              value={minNumber}
              onChange={(e) => setMinNumber(e.target.value)}
            />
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
            className={`p2f-atlas-btn${calcOpen ? ' p2f-atlas-btn-primary' : ''}`}
            onClick={() => setCalcOpen((v) => !v)}
          >
            <IconCalc size={13} />
            <span>{tx(lang, '概率计算器', '機率計算器', 'Odds Calc')}</span>
          </button>
        </div>
      </div>

      {calcOpen && (
        <section className="p2f-calc-drawer">
          <div className="p2f-atlas-filter-row">
            <div className="p2f-atlas-field grow">
              <label className="p2f-atlas-label" htmlFor="p2f-calc-target">
                {tx(lang, '目标词缀关键词', '目標詞綴關鍵詞', 'Target mod keywords')}
              </label>
              <input
                id="p2f-calc-target"
                type="text"
                className="p2f-atlas-input"
                placeholder={tx(lang, '如：最大生命 / 攻击速度', '如：最大生命 / 攻擊速度', 'e.g. maximum life / attack speed')}
                value={calcTarget}
                onChange={(e) => setCalcTarget(e.target.value)}
              />
            </div>

            <div className="p2f-atlas-field md">
              <label className="p2f-atlas-label" htmlFor="p2f-calc-cat">
                {t('modsCatLabel')}
              </label>
              <select
                id="p2f-calc-cat"
                className="p2f-atlas-select"
                value={calcCategory}
                onChange={(e) => setCalcCategory(e.target.value)}
              >
                <option value="">{t('allOpt')}</option>
                {knownCats.map((cat) => (
                  <option key={cat} value={cat}>
                    {cat}
                  </option>
                ))}
              </select>
            </div>

            <div className="p2f-atlas-field sm">
              <label className="p2f-atlas-label" htmlFor="p2f-calc-ilvl">
                iLvl
              </label>
              <input
                id="p2f-calc-ilvl"
                type="number"
                className="p2f-atlas-input mono-num"
                value={calcIlvl}
                min={1}
                max={100}
                onChange={(e) => setCalcIlvl(e.target.value)}
              />
            </div>

            <div className="p2f-atlas-field sm">
              <label className="p2f-atlas-label" htmlFor="p2f-calc-affix">
                {t('modsTypeLabel')}
              </label>
              <select
                id="p2f-calc-affix"
                className="p2f-atlas-select"
                value={calcAffixType}
                onChange={(e) => setCalcAffixType(e.target.value)}
              >
                <option value="">{t('allOpt')}</option>
                <option value="Prefix">{t('affixPrefix')}</option>
                <option value="Suffix">{t('affixSuffix')}</option>
              </select>
            </div>

            <div className="p2f-atlas-field sm">
              <label className="p2f-atlas-label" htmlFor="p2f-calc-rolls">
                {tx(lang, '尝试次数', '嘗試次數', 'Rolls')}
              </label>
              <input
                id="p2f-calc-rolls"
                type="number"
                className="p2f-atlas-input mono-num"
                value={calcRolls}
                min={1}
                onChange={(e) => setCalcRolls(e.target.value)}
              />
            </div>

            <button
              type="button"
              className="p2f-atlas-btn p2f-atlas-btn-primary"
              disabled={calcBusy}
              onClick={() => void runProbabilityCalc()}
            >
              {calcBusy
                ? tx(lang, '计算中…', '計算中…', 'Computing…')
                : tx(lang, '计算命中率', '計算命中率', 'Calculate')}
            </button>
          </div>

          {calcError && (
            <ErrorBanner message={calcError} />
          )}

          {calcStats && (
            <div className="p2f-calc-result">
              {calcStats.pct && (
                <div className="p2f-calc-stat">
                  <span className="p2f-calc-stat-label">
                    {tx(lang, '命中概率', '命中機率', 'Probability')}
                  </span>
                  <span className="p2f-calc-stat-value">{calcStats.pct}</span>
                </div>
              )}
              {calcStats.expected != null && (
                <div className="p2f-calc-stat">
                  <span className="p2f-calc-stat-label">
                    {tx(lang, '期望次数', '期望次數', 'Expected Rolls')}
                  </span>
                  <span className="p2f-calc-stat-value">{calcStats.expected.toFixed(1)}</span>
                </div>
              )}
              {calcStats.targetWeight != null && (
                <div className="p2f-calc-stat">
                  <span className="p2f-calc-stat-label">
                    {tx(lang, '目标权重', '目標權重', 'Target Weight')}
                  </span>
                  <span className="p2f-calc-stat-value">{calcStats.targetWeight.toLocaleString()}</span>
                </div>
              )}
              {calcStats.poolWeight != null && (
                <div className="p2f-calc-stat">
                  <span className="p2f-calc-stat-label">
                    {tx(lang, '词缀池总权重', '詞綴池總權重', 'Pool Weight')}
                  </span>
                  <span className="p2f-calc-stat-value">{calcStats.poolWeight.toLocaleString()}</span>
                </div>
              )}
              {calcStats.raw.summary != null && (
                <div style={{ flex: '1 1 240px', color: 'var(--ink-muted)', fontSize: 12 }}>
                  {str(calcStats.raw.summary)}
                </div>
              )}
            </div>
          )}
        </section>
      )}

      <div className="p2f-atlas-meta-bar">
        <span className="mono-num">
          {rows.length > 0
            ? t('modsMetaFmt', { r: totalRaw, g: groupedCount })
            : t('modsMetaInit')}
        </span>
        <span className="mono-num" style={{ color: 'var(--ink-graphite)' }}>
          {tx(lang, `虚拟滚动 ${rows.length} 行`, `虛擬滾動 ${rows.length} 列`, `Virtualized: ${rows.length}`)}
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
        <SkeletonRows count={10} />
      ) : !rows.length ? (
        <EmptyState
          title={tx(lang, '暂无匹配词缀', '暫無匹配詞綴', 'No matching modifiers')}
          description={tx(
            lang,
            '支持多关键词空格组合查询，例如 "暴击率 提高" 或 "life regeneration"。',
            '支援多關鍵詞空格組合查詢，例如 "暴擊率 提高" 或 "life regeneration"。',
            'Combine multiple space-separated keywords, e.g. "critical chance increased".'
          )}
        />
      ) : (
        <div className="p2f-vmod-wrap" ref={scrollRef}>
          <div className="p2f-vmod-header">
            <span>{t('thSource')}</span>
            <span>{t('thType')}</span>
            <span>{t('thModName')}</span>
            <span className="mono-num">{t('thIlvl')}</span>
            <span>{t('thEffect')}</span>
            <span className="mono-num" style={{ textAlign: 'right' }}>
              {t('thWeight')}
            </span>
            <span>{t('thItems')}</span>
          </div>

          <div
            style={{
              height: `${rowVirtualizer.getTotalSize()}px`,
              width: '100%',
              position: 'relative',
            }}
          >
            {virtualItems.map((vRow) => {
              const it = rows[vRow.index];
              const cats = strArr(it.categories);
              const affixLabel = str(it.affix_type);
              const isPrefix = /prefix|前/i.test(affixLabel);
              const isSuffix = /suffix|後|后/i.test(affixLabel);
              return (
                <div
                  key={vRow.key}
                  data-index={vRow.index}
                  ref={rowVirtualizer.measureElement}
                  className="p2f-vmod-row"
                  style={{
                    transform: `translateY(${vRow.start}px)`,
                  }}
                >
                  <div>
                    <span className="p2f-atlas-pill">{str(it.source) || '—'}</span>
                  </div>
                  <div>
                    <span
                      className={`p2f-atlas-pill ${
                        isPrefix ? 'blue' : isSuffix ? 'verdigris' : 'bronze'
                      }`}
                    >
                      {affixLabel || '—'}
                    </span>
                  </div>
                  <div style={{ fontWeight: 500, color: 'var(--ink-primary)', overflowWrap: 'anywhere' }}>
                    {str(it.name) || '—'}
                    {it.tier != null && str(it.tier) !== '' && (
                      <span
                        className="mono-num"
                        style={{ marginLeft: 5, fontSize: 10.5, color: 'var(--accent-bronze)' }}
                      >
                        {str(it.tier)}
                      </span>
                    )}
                  </div>
                  <div className="mono-num" style={{ color: 'var(--ink-muted)' }}>
                    {it.level != null ? str(it.level) : '—'}
                  </div>
                  <div style={{ color: 'var(--poe-affix-blue)', overflowWrap: 'anywhere' }}>
                    {str(it.text)}
                  </div>
                  <div
                    className="mono-num"
                    style={{ textAlign: 'right', color: 'var(--ink-primary)' }}
                  >
                    {it.weight != null && str(it.weight) !== '' ? str(it.weight) : '—'}
                  </div>
                  <div>
                    {cats.slice(0, 4).map((c) => (
                      <span key={c} className="p2f-atlas-pill">
                        {c}
                      </span>
                    ))}
                    {cats.length > 4 && (
                      <span className="p2f-atlas-pill mono-num">+{cats.length - 4}</span>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
