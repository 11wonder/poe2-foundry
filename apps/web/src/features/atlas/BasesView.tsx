import { useCallback, useEffect, useRef, useState } from 'react';
import { useI18n } from '../../i18n/index.js';
import { usePlatform } from '../../platform/PlatformProvider.js';
import { useAppStore } from '../../stores/appStore.js';
import {
  EmptyState,
  ErrorBanner,
  extractItems,
  extractTotal,
  IconSearch,
  SkeletonRows,
  str,
  strArr,
  tx,
  useDebouncedValue,
} from './helpers.js';
import { buildBasesQuery, buildVaalQuery } from './queryBuilders.js';

interface BaseItemRecord {
  name?: string;
  name_en?: string;
  category?: string;
  group?: string;
  req_level?: number | string | null;
  phys_dps?: number | string | null;
  properties?: string[];
  implicits?: string[];
  explicits?: string[];
  descriptions?: string[];
  granted_skills?: Array<{ slug?: string; name?: string; icon_web_path?: string }>;
  image_web_path?: string;
  image_url?: string;
  [key: string]: unknown;
}

interface VaalEnchantRecord {
  category?: string;
  text?: string;
  level?: number | string;
  weight?: number | string;
  [key: string]: unknown;
}

export interface BasesViewProps {
  onOpenSkill?: (slug: string) => void;
}

export function BasesView({ onOpenSkill }: BasesViewProps) {
  const { lang, t } = useI18n();
  const { transport } = usePlatform();
  const openHover = useAppStore((s) => s.openHover);

  const [keywords, setKeywords] = useState('');
  const [category, setCategory] = useState('');
  const [sortBy, setSortBy] = useState('req_desc');
  const [hasImplicit, setHasImplicit] = useState(false);

  const debouncedKw = useDebouncedValue(keywords, 240);

  const [items, setItems] = useState<BaseItemRecord[]>([]);
  const [total, setTotal] = useState(0);
  const [truncated, setTruncated] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [categories, setCategories] = useState<string[]>([]);

  // Quick-peek Vaal corrupted enchants drawer
  const [vaalOpen, setVaalOpen] = useState(false);
  const [vaalItems, setVaalItems] = useState<VaalEnchantRecord[]>([]);
  const [vaalLoading, setVaalLoading] = useState(false);

  const seqRef = useRef(0);

  useEffect(() => {
    let active = true;
    void transport
      .getStats(lang)
      .then((stats) => {
        if (!active) return;
        if (Array.isArray(stats.base_categories) && stats.base_categories.length) {
          setCategories(stats.base_categories);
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
        const res = await transport.searchCatalog<BaseItemRecord>(
          'bases',
          lang,
          buildBasesQuery({
            lang,
            keywords: debouncedKw,
            category,
            sortBy,
            hasImplicit,
          }),
          signal
        );
        if (seq !== seqRef.current) return;
        const list = extractItems<BaseItemRecord>(res);
        setItems(list);
        setTotal(extractTotal(res, list.length));
        setTruncated(Boolean((res as { truncated?: boolean })?.truncated));
        if (!categories.length) {
          const derived = Array.from(
            new Set(list.map((b) => str(b.category)).filter(Boolean))
          ).sort((a, b) => a.localeCompare(b));
          if (derived.length) setCategories(derived);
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
    [transport, lang, debouncedKw, category, sortBy, hasImplicit, categories.length]
  );

  useEffect(() => {
    const controller = new AbortController();
    void runSearch(controller.signal);
    return () => controller.abort();
  }, [runSearch]);

  useEffect(() => {
    if (!vaalOpen) return;
    let active = true;
    setVaalLoading(true);
    void transport
      .searchCatalog<VaalEnchantRecord>(
        'vaal',
        lang,
        buildVaalQuery({ lang, category })
      )
      .then((res) => {
        if (!active) return;
        setVaalItems(extractItems<VaalEnchantRecord>(res));
      })
      .catch(() => {
        if (!active) return;
        setVaalItems([]);
      })
      .finally(() => {
        if (active) setVaalLoading(false);
      });
    return () => {
      active = false;
    };
  }, [vaalOpen, category, lang, transport]);

  function handleSkillHover(
    e: React.MouseEvent<HTMLElement>,
    slug: string,
    name: string
  ) {
    const rect = e.currentTarget.getBoundingClientRect();
    openHover({
      kind: 'skill',
      id: slug,
      label: name,
      anchorRect: {
        top: rect.top,
        left: rect.left,
        width: rect.width,
        height: rect.height,
        right: rect.right,
        bottom: rect.bottom,
      },
    });
  }

  return (
    <div className="p2f-atlas-view">
      <div className="p2f-atlas-toolbar">
        <div className="p2f-atlas-filter-row">
          <div className="p2f-atlas-field grow">
            <label className="p2f-atlas-label" htmlFor="p2f-b-kw">
              {t('basesKwLabel')}
            </label>
            <input
              id="p2f-b-kw"
              type="text"
              className="p2f-atlas-input"
              placeholder={t('basesKwPh')}
              value={keywords}
              onChange={(e) => setKeywords(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void runSearch();
              }}
            />
          </div>

          <div className="p2f-atlas-field md">
            <label className="p2f-atlas-label" htmlFor="p2f-b-cat">
              {t('basesCatLabel')}
            </label>
            <select
              id="p2f-b-cat"
              className="p2f-atlas-select"
              value={category}
              onChange={(e) => setCategory(e.target.value)}
            >
              <option value="">{t('allOpt')}</option>
              {categories.map((cat) => (
                <option key={cat} value={cat}>
                  {cat}
                </option>
              ))}
            </select>
          </div>

          <div className="p2f-atlas-field md">
            <label className="p2f-atlas-label" htmlFor="p2f-b-sort">
              {t('basesSortLabel')}
            </label>
            <select
              id="p2f-b-sort"
              className="p2f-atlas-select"
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value)}
            >
              <option value="req_desc">{t('sortReqDesc')}</option>
              <option value="req_asc">{t('sortReqAsc')}</option>
              <option value="phys_dps">{t('sortDps')}</option>
              <option value="armour">{t('sortArmour')}</option>
              <option value="evasion">{t('sortEvasion')}</option>
              <option value="es">{t('sortEs')}</option>
              <option value="ward">{t('sortWard')}</option>
              <option value="crit">{t('sortCrit')}</option>
              <option value="aps">{t('sortAps')}</option>
              <option value="block">{t('sortBlock')}</option>
              <option value="spirit">{t('sortSpirit')}</option>
            </select>
          </div>

          <label className="p2f-atlas-check">
            <input
              type="checkbox"
              checked={hasImplicit}
              onChange={(e) => setHasImplicit(e.target.checked)}
            />
            <span>{t('basesImpOnly')}</span>
          </label>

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
            className={`p2f-atlas-btn${vaalOpen ? ' p2f-atlas-btn-primary' : ''}`}
            onClick={() => setVaalOpen((v) => !v)}
          >
            {vaalOpen ? t('vaadinToggleClose') : t('vaalToggle')}
          </button>
        </div>
      </div>

      {vaalOpen && (
        <div className="p2f-vaal-drawer">
          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              marginBottom: 8,
            }}
          >
            <strong style={{ fontSize: 12, color: 'var(--accent-bronze)' }}>
              {t('vaalTitlePrefix')} · {category || t('allOpt')} ({vaalItems.length})
            </strong>
            <button
              type="button"
              className="p2f-atlas-btn p2f-atlas-btn-ghost"
              style={{ height: 24, fontSize: 11 }}
              onClick={() => setVaalOpen(false)}
            >
              {t('collapseBtn')}
            </button>
          </div>
          {vaalLoading ? (
            <SkeletonRows count={3} />
          ) : !vaalItems.length ? (
            <div style={{ fontSize: 12, color: 'var(--ink-muted)' }}>{t('vaalEmpty')}</div>
          ) : (
            vaalItems.map((v, i) => (
              <div
                key={i}
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'baseline',
                  gap: 10,
                  padding: '4px 0',
                  borderBottom: '1px solid var(--border-soft)',
                  fontSize: 12,
                }}
              >
                <div>
                  {!category && v.category && (
                    <span className="p2f-atlas-pill">{str(v.category)}</span>
                  )}
                  <span style={{ color: 'var(--poe-affix-blue)' }}>{str(v.text)}</span>
                </div>
                <span
                  className="mono-num"
                  style={{ fontSize: 11, color: 'var(--ink-graphite)', flexShrink: 0 }}
                >
                  iLvl {str(v.level)} · W {str(v.weight)}
                </span>
              </div>
            ))
          )}
        </div>
      )}

      <div className="p2f-atlas-meta-bar">
        <span className="mono-num">
          {t('basesMetaFmt', {
            n: total,
            suffix: truncated ? t('basesMetaSuffixTrunc') : '',
          })}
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
          title={tx(lang, '未找到匹配底材', '未找到匹配底材', 'No matching base items')}
        />
      ) : (
        <div className="p2f-atlas-table-wrap">
          <table className="p2f-atlas-table">
            <thead>
              <tr>
                <th>{t('thBaseName')}</th>
                <th>{t('thSlot')}</th>
                <th className="mono-num">{t('thLevel')}</th>
                <th>{t('thBaseProps')}</th>
                <th>{t('thImplicit')}</th>
              </tr>
            </thead>
            <tbody>
              {items.map((b, idx) => {
                const props = strArr(b.properties);
                const impList = [
                  ...strArr(b.implicits),
                  ...strArr(b.explicits),
                  ...strArr(b.descriptions),
                ];
                const granted = Array.isArray(b.granted_skills) ? b.granted_skills : [];
                const rawImg = str(b.image_web_path || b.image_url);
                const imgSrc = rawImg
                  ? rawImg.startsWith('http')
                    ? rawImg
                    : transport.assetUrl(rawImg)
                  : '';

                return (
                  <tr key={`${str(b.name)}-${idx}`}>
                    <td>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                        {imgSrc && (
                          <img
                            className="p2f-item-thumb"
                            src={imgSrc}
                            alt=""
                            loading="lazy"
                          />
                        )}
                        <div style={{ minWidth: 0 }}>
                          <div style={{ fontWeight: 500, color: 'var(--ink-primary)' }}>
                            {str(b.name)}
                          </div>
                          {b.name_en && b.name_en !== b.name && (
                            <div
                              className="mono-num"
                              style={{ fontSize: 11, color: 'var(--ink-graphite)' }}
                            >
                              {str(b.name_en)}
                            </div>
                          )}
                        </div>
                      </div>
                    </td>
                    <td>
                      <span className="p2f-atlas-pill">{str(b.category)}</span>
                    </td>
                    <td className="mono-num" style={{ color: 'var(--ink-muted)' }}>
                      {b.req_level != null ? str(b.req_level) : '—'}
                    </td>
                    <td>
                      {b.phys_dps != null && str(b.phys_dps) !== '' && (
                        <div
                          className="mono-num"
                          style={{ fontSize: 11.5, color: 'var(--accent-bronze)' }}
                        >
                          {t('physDpsLabel')}: {str(b.phys_dps)}
                        </div>
                      )}
                      {props.length ? (
                        props.map((p, pi) => (
                          <div key={pi} style={{ fontSize: 12, color: 'var(--ink-muted)' }}>
                            {p}
                          </div>
                        ))
                      ) : !b.phys_dps ? (
                        <span style={{ color: 'var(--ink-graphite)' }}>—</span>
                      ) : null}
                    </td>
                    <td>
                      {granted.map((sk, si) => {
                        const skSlug = str(sk.slug);
                        const skName = str(sk.name);
                        return skSlug ? (
                          <button
                            key={`sk-${si}`}
                            type="button"
                            className="p2f-hover-chip"
                            style={{ marginRight: 6, marginBottom: 2 }}
                            onMouseEnter={(e) => handleSkillHover(e, skSlug, skName)}
                            onClick={() => onOpenSkill?.(skSlug)}
                          >
                            {skName}
                          </button>
                        ) : (
                          <span key={`sk-${si}`} className="p2f-atlas-pill verdigris">
                            {skName}
                          </span>
                        );
                      })}
                      {impList.length ? (
                        impList.map((ln, li) => (
                          <div key={li} style={{ color: 'var(--poe-affix-blue)', fontSize: 12 }}>
                            {ln}
                          </div>
                        ))
                      ) : !granted.length ? (
                        <span style={{ color: 'var(--ink-graphite)' }}>—</span>
                      ) : null}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
