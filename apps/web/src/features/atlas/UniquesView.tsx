import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useI18n } from '../../i18n/index.js';
import { usePlatform } from '../../platform/PlatformProvider.js';
import { useAppStore } from '../../stores/appStore.js';
import {
  EmptyState,
  ErrorBanner,
  extractItems,
  extractTotal,
  IconBack,
  SkeletonRows,
  str,
  strArr,
  tx,
  useDebouncedValue,
} from './helpers.js';
import { buildUniquesQuery } from './queryBuilders.js';
import { UniqueGameCard, type UniqueItemRecord } from './UniqueGameCard.js';

export interface UniquesViewProps {
  initialSlug?: string | null;
  onOpenSkill?: (slug: string) => void;
  onClearInitialSlug?: () => void;
}

export function UniquesView({
  initialSlug,
  onOpenSkill,
  onClearInitialSlug,
}: UniquesViewProps) {
  const { lang, t } = useI18n();
  const { transport, storage } = usePlatform();
  const openHover = useAppStore((s) => s.openHover);

  const [keywords, setKeywords] = useState('');
  const [tabFilter, setTabFilter] = useState('');
  const [classFilter, setClassFilter] = useState('');
  const [tagFilter, setTagFilter] = useState('');
  const [onlyCultivated, setOnlyCultivated] = useState(false);

  const debouncedKw = useDebouncedValue(keywords, 240);

  const [items, setItems] = useState<UniqueItemRecord[]>([]);
  const [total, setTotal] = useState(0);
  const [truncated, setTruncated] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [customTagsMap, setCustomTagsMap] = useState<Record<string, string[]>>({});
  const [selectedSlug, setSelectedSlug] = useState<string | null>(null);
  const [detail, setDetail] = useState<UniqueItemRecord | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);

  const [allTabs, setAllTabs] = useState<string[]>([]);
  const [allClasses, setAllClasses] = useState<string[]>([]);

  const seqRef = useRef(0);
  const detailSeqRef = useRef(0);

  // Load persisted custom tags from storage adapter
  useEffect(() => {
    let active = true;
    void storage
      .getUniqueTags()
      .then((map) => {
        if (active && map && typeof map === 'object') {
          setCustomTagsMap(map);
        }
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [storage]);

  const allKnownTags = useMemo(() => {
    const set = new Set<string>();
    for (const tags of Object.values(customTagsMap)) {
      if (Array.isArray(tags)) {
        for (const tag of tags) if (tag) set.add(tag);
      }
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [customTagsMap]);

  const runSearch = useCallback(
    async (signal?: AbortSignal) => {
      const seq = ++seqRef.current;
      setLoading(true);
      setError(null);
      try {
        const res = await transport.searchCatalog<UniqueItemRecord>(
          'uniques',
          lang,
          buildUniquesQuery({
            lang,
            keywords: debouncedKw,
            tab: tabFilter,
            itemClass: classFilter,
            customTag: tagFilter,
            onlyCultivated,
          }),
          signal
        );
        if (seq !== seqRef.current) return;
        let list = extractItems<UniqueItemRecord>(res);

        // Apply client-side custom_tag filtering so local storage tags always work
        if (tagFilter) {
          list = list.filter((u) => {
            const uSlug = str(u.slug);
            const mergedTags = customTagsMap[uSlug] ?? strArr(u.custom_tags);
            return mergedTags.includes(tagFilter);
          });
        }

        setItems(list);
        setTotal(tagFilter ? list.length : extractTotal(res, list.length));
        setTruncated(Boolean((res as { truncated?: boolean })?.truncated));

        setAllTabs((prev) => {
          const next = new Set(prev);
          for (const u of list) {
            const tab = str(u.tab || u.category);
            if (tab) next.add(tab);
          }
          return Array.from(next).sort((a, b) => a.localeCompare(b));
        });
        setAllClasses((prev) => {
          const next = new Set(prev);
          for (const u of list) {
            const cls = str(u.item_class);
            if (cls) next.add(cls);
          }
          return Array.from(next).sort((a, b) => a.localeCompare(b));
        });
      } catch (err) {
        if ((err as { name?: string })?.name === 'AbortError') return;
        if (seq !== seqRef.current) return;
        setError(err instanceof Error ? err.message : String(err));
        setItems([]);
      } finally {
        if (seq === seqRef.current) setLoading(false);
      }
    },
    [transport, lang, debouncedKw, tabFilter, classFilter, tagFilter, onlyCultivated, customTagsMap]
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
      try {
        const res = await transport.getUniqueDetail(slug, lang);
        if (seq !== detailSeqRef.current) return;
        setDetail(res as UniqueItemRecord);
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

  async function handleSaveTags(slug: string, nextTags: string[]) {
    const nextMap: Record<string, string[]> = { ...customTagsMap };
    if (nextTags.length) {
      nextMap[slug] = nextTags;
    } else {
      delete nextMap[slug];
    }
    setCustomTagsMap(nextMap);
    try {
      await storage.saveUniqueTags(nextMap);
    } catch {
      // Revert only if storage write explicitly throws
    }
  }

  function handleCardHover(e: React.MouseEvent<HTMLElement>, u: UniqueItemRecord) {
    const slug = str(u.slug);
    if (!slug) return;
    const rect = e.currentTarget.getBoundingClientRect();
    openHover({
      kind: 'unique',
      id: slug,
      label: str(u.name),
      payload: u,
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

  if (selectedSlug) {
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
            <span>{t('backUniquesBtn')}</span>
          </button>
          <span style={{ fontSize: 11.5, color: 'var(--ink-graphite)' }}>
            {t('uniqueHoverHint')}
          </span>
        </div>

        {detailLoading ? (
          <SkeletonRows count={5} />
        ) : detailError ? (
          <ErrorBanner
            message={detailError}
            retryLabel={tx(lang, '重试', '重試', 'Retry')}
            onRetry={() => void openDetail(selectedSlug)}
          />
        ) : detail ? (
          <div className="p2f-unique-detail">
            <UniqueGameCard
              item={detail}
              tags={customTagsMap[str(detail.slug)] ?? strArr(detail.custom_tags)}
              allKnownTags={allKnownTags}
              onSaveTags={(slug, nextTags) => void handleSaveTags(slug, nextTags)}
              onOpenSkill={onOpenSkill}
            />
          </div>
        ) : (
          <EmptyState title={tx(lang, '未找到传奇详情', '未找到傳奇詳情', 'Unique item not found')} />
        )}
      </div>
    );
  }

  const metaSuffix = truncated ? t('uMetaSuffixTrunc') : t('uMetaSuffixFull');

  return (
    <div className="p2f-atlas-view">
      <div className="p2f-atlas-toolbar p2f-uniques-toolbar">
        <div className="p2f-atlas-filter-row p2f-uniques-filter-grid">
          <div className="p2f-atlas-field grow">
            <label className="p2f-atlas-label" htmlFor="p2f-u-kw">
              {t('uKwLabel')}
            </label>
            <input
              id="p2f-u-kw"
              type="text"
              className="p2f-atlas-input"
              placeholder={t('uKwPh')}
              value={keywords}
              onChange={(e) => setKeywords(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void runSearch();
              }}
            />
          </div>

          <div className="p2f-atlas-field md">
            <label className="p2f-atlas-label" htmlFor="p2f-u-tab">
              {t('uTabLabel')}
            </label>
            <select
              id="p2f-u-tab"
              className="p2f-atlas-select"
              value={tabFilter}
              onChange={(e) => setTabFilter(e.target.value)}
            >
              <option value="">{t('allOpt')}</option>
              {allTabs.map((tab) => (
                <option key={tab} value={tab}>
                  {tab}
                </option>
              ))}
            </select>
          </div>

          <div className="p2f-atlas-field md">
            <label className="p2f-atlas-label" htmlFor="p2f-u-cls">
              {t('uClsLabel')}
            </label>
            <select
              id="p2f-u-cls"
              className="p2f-atlas-select"
              value={classFilter}
              onChange={(e) => setClassFilter(e.target.value)}
            >
              <option value="">{t('allOpt')}</option>
              {allClasses.map((cls) => (
                <option key={cls} value={cls}>
                  {cls}
                </option>
              ))}
            </select>
          </div>

          <div className="p2f-atlas-field sm">
            <label className="p2f-atlas-label" htmlFor="p2f-u-tag">
              {t('uTagLabel')}
            </label>
            <select
              id="p2f-u-tag"
              className="p2f-atlas-select"
              value={tagFilter}
              onChange={(e) => setTagFilter(e.target.value)}
            >
              <option value="">{t('allOpt')}</option>
              {allKnownTags.map((tag) => (
                <option key={tag} value={tag}>
                  {tag}
                </option>
              ))}
            </select>
          </div>

          <button
            type="button"
            className="p2f-atlas-btn p2f-atlas-btn-primary p2f-uniques-search-btn"
            onClick={() => void runSearch()}
          >
            <span>{t('searchBtn')}</span>
          </button>
        </div>
      </div>

      <div className="p2f-atlas-meta-bar p2f-uniques-meta-bar">
        <span className="mono-num">
          {t('uMetaFmt', { n: total, suffix: metaSuffix })}
        </span>
        <label className="p2f-atlas-check">
          <input
            type="checkbox"
            checked={onlyCultivated}
            onChange={(e) => setOnlyCultivated(e.target.checked)}
          />
          <span>{t('uCultLabel')}</span>
        </label>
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
          title={tx(lang, '未找到匹配的传奇装备', '未找到匹配的傳奇裝備', 'No matching unique items')}
          description={tx(
            lang,
            '尝试减少关键词、切换大类或清空自定义标签筛选。',
            '嘗試減少關鍵詞、切換大類或清空自定義標籤篩選。',
            'Try broadening your search, clearing category filters, or removing the custom tag filter.'
          )}
        />
      ) : (
        <div className="p2f-atlas-scroll">
          <div className="p2f-atlas-card-grid p2f-uniques-list">
            {items.map((u, idx) => {
              const uSlug = str(u.slug) || `u-${idx}`;
              const explicitMods = strArr(u.explicit_mods);
              const extraCount = Math.max(0, explicitMods.length - 3);
              const tags = customTagsMap[uSlug] ?? strArr(u.custom_tags);
              const imgSrc = u.image_web_path ? transport.assetUrl(str(u.image_web_path)) : '';
              return (
                <button
                  key={uSlug}
                  type="button"
                  className="p2f-u-list-card"
                  onClick={() => void openDetail(uSlug)}
                  onMouseEnter={(e) => handleCardHover(e, u)}
                >
                  {imgSrc && (
                    <img className="p2f-u-list-img" src={imgSrc} alt="" loading="lazy" />
                  )}
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <div className="p2f-u-list-name">{str(u.name)}</div>
                    <div className="p2f-u-list-sub">
                      {str(u.base_type || u.item_class)}
                      {u.item_class && u.base_type && u.item_class !== u.base_type
                        ? ` · ${str(u.item_class)}`
                        : ''}
                    </div>
                    {explicitMods.length > 0 && (
                      <div className="p2f-u-list-preview">
                        {explicitMods.slice(0, 3).map((m, mi) => (
                          <div key={mi}>{m}</div>
                        ))}
                      </div>
                    )}
                    {extraCount > 0 && (
                      <div className="p2f-u-more mono-num">
                        {tx(
                          lang,
                          `还有 ${extraCount} 条词缀（点击看全部）`,
                          `還有 ${extraCount} 條詞綴（點擊看全部）`,
                          `+${extraCount} more mods (click for all)`
                        )}
                      </div>
                    )}
                    {tags.length > 0 && (
                      <div style={{ marginTop: 5 }}>
                        {tags.map((tag) => (
                          <span key={tag} className="p2f-atlas-pill bronze">
                            {tag}
                          </span>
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
