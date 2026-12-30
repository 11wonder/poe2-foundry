import { useEffect, useMemo, useState } from 'react';
import { useI18n } from '../../i18n/index.js';
import { usePlatform } from '../../platform/PlatformProvider.js';
import {
  EmptyState,
  ErrorBanner,
  extractItems,
  matchesKeywords,
  SkeletonRows,
  splitKeywords,
  str,
  strArr,
  tx,
} from './helpers.js';

interface CraftingRecord {
  name?: string;
  name_en?: string;
  category?: string;
  restriction?: string;
  summary_effect?: string;
  explicit_mods?: string[];
  description?: string;
  icon_web_path?: string;
  [key: string]: unknown;
}

interface VaalRecord {
  category?: string;
  group?: string;
  level?: number | string;
  weight?: number | string;
  text?: string;
  [key: string]: unknown;
}

type CraftSubTab = 'methods' | 'vaal';

export function CraftingView() {
  const { lang, t } = useI18n();
  const { transport } = usePlatform();

  const [subTab, setSubTab] = useState<CraftSubTab>('methods');
  const [keywords, setKeywords] = useState('');
  const [category, setCategory] = useState('');

  const [methods, setMethods] = useState<CraftingRecord[]>([]);
  const [methodsLoading, setMethodsLoading] = useState(false);
  const [methodsError, setMethodsError] = useState<string | null>(null);

  const [vaals, setVaals] = useState<VaalRecord[]>([]);
  const [vaalsLoading, setVaalsLoading] = useState(false);
  const [vaalsError, setVaalsError] = useState<string | null>(null);

  const loadMethods = async () => {
    setMethodsLoading(true);
    setMethodsError(null);
    try {
      const res = await transport.getCatalog<CraftingRecord>('crafting', lang);
      setMethods(extractItems<CraftingRecord>(res));
    } catch (err) {
      setMethodsError(err instanceof Error ? err.message : String(err));
      setMethods([]);
    } finally {
      setMethodsLoading(false);
    }
  };

  const loadVaals = async () => {
    setVaalsLoading(true);
    setVaalsError(null);
    try {
      const res = await transport.getCatalog<VaalRecord>('vaal_enchants', lang);
      setVaals(extractItems<VaalRecord>(res));
    } catch (err) {
      setVaalsError(err instanceof Error ? err.message : String(err));
      setVaals([]);
    } finally {
      setVaalsLoading(false);
    }
  };

  useEffect(() => {
    if (subTab === 'methods') void loadMethods();
    else void loadVaals();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lang, subTab, transport]);

  const categories = useMemo(() => {
    const src = subTab === 'methods' ? methods : vaals;
    return Array.from(new Set(src.map((x) => str(x.category)).filter(Boolean))).sort((a, b) =>
      a.localeCompare(b)
    );
  }, [subTab, methods, vaals]);

  const kws = useMemo(() => splitKeywords(keywords), [keywords]);

  const filteredMethods = useMemo(() => {
    return methods.filter((c) => {
      if (category && str(c.category) !== category) return false;
      const hay = [
        c.name,
        c.name_en,
        c.category,
        c.restriction,
        c.summary_effect,
        ...strArr(c.explicit_mods),
        c.description,
      ]
        .filter(Boolean)
        .join(' ');
      return matchesKeywords(hay, kws);
    });
  }, [methods, category, kws]);

  const filteredVaals = useMemo(() => {
    return vaals.filter((v) => {
      if (category && str(v.category) !== category) return false;
      const hay = [v.category, v.group, v.text, str(v.level)].filter(Boolean).join(' ');
      return matchesKeywords(hay, kws);
    });
  }, [vaals, category, kws]);

  return (
    <div className="p2f-atlas-view">
      <div className="p2f-atlas-subtabs" role="tablist">
        <button
          type="button"
          role="tab"
          aria-selected={subTab === 'methods'}
          className={`p2f-atlas-subtab${subTab === 'methods' ? ' active' : ''}`}
          onClick={() => {
            setSubTab('methods');
            setCategory('');
          }}
        >
          {tx(
            lang,
            `常规工艺 (${methods.length || 56})`,
            `常規工藝 (${methods.length || 56})`,
            `Crafting (${methods.length || 56})`
          )}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={subTab === 'vaal'}
          className={`p2f-atlas-subtab${subTab === 'vaal' ? ' active' : ''}`}
          onClick={() => {
            setSubTab('vaal');
            setCategory('');
          }}
        >
          {tx(
            lang,
            `瓦尔腐化附魔 (${vaals.length || 346})`,
            `瓦爾腐化附魔 (${vaals.length || 346})`,
            `Vaal Enchants (${vaals.length || 346})`
          )}
        </button>
      </div>

      <div className="p2f-atlas-toolbar">
        <div className="p2f-atlas-filter-row">
          <div className="p2f-atlas-field grow">
            <label className="p2f-atlas-label" htmlFor="p2f-cr-kw">
              {subTab === 'methods'
                ? t('craftKwLabel')
                : tx(lang, '关键词（附魔效果 / 部位）', '關鍵詞（附魔效果 / 部位）', 'Keywords (enchant text / slot)')}
            </label>
            <input
              id="p2f-cr-kw"
              type="text"
              className="p2f-atlas-input"
              placeholder={t('craftKwPh')}
              value={keywords}
              onChange={(e) => setKeywords(e.target.value)}
            />
          </div>

          <div className="p2f-atlas-field md">
            <label className="p2f-atlas-label" htmlFor="p2f-cr-cat">
              {subTab === 'methods' ? t('craftCatLabel') : t('thSlot')}
            </label>
            <select
              id="p2f-cr-cat"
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
        </div>
      </div>

      <div className="p2f-atlas-meta-bar">
        <span className="mono-num">
          {subTab === 'methods'
            ? t('craftMetaFmt', { f: filteredMethods.length, tot: methods.length })
            : tx(
                lang,
                `显示 ${filteredVaals.length} / ${vaals.length} 条瓦尔腐化附魔`,
                `顯示 ${filteredVaals.length} / ${vaals.length} 條瓦爾腐化附魔`,
                `Showing ${filteredVaals.length} / ${vaals.length} Vaal enchants`
              )}
        </span>
      </div>

      {subTab === 'methods' ? (
        methodsError ? (
          <ErrorBanner
            message={methodsError}
            retryLabel={tx(lang, '重试', '重試', 'Retry')}
            onRetry={() => void loadMethods()}
          />
        ) : methodsLoading ? (
          <SkeletonRows count={7} />
        ) : !filteredMethods.length ? (
          <EmptyState
            title={tx(lang, '未找到匹配工艺', '未找到匹配工藝', 'No matching crafting methods')}
          />
        ) : (
          <div className="p2f-atlas-table-wrap">
            <table className="p2f-atlas-table">
              <thead>
                <tr>
                  <th>{t('thCraftItem')}</th>
                  <th>{t('thCategory')}</th>
                  <th>{t('thRestrict')}</th>
                  <th>{t('thOfficialDesc')}</th>
                </tr>
              </thead>
              <tbody>
                {filteredMethods.map((c, idx) => {
                  const explicitMods = strArr(c.explicit_mods);
                  const lines = [...explicitMods];
                  if (c.description && !lines.includes(str(c.description))) {
                    lines.push(str(c.description));
                  }
                  const summary = str(c.summary_effect);
                  const showSummary = summary && !lines.join(' ').includes(summary);
                  const iconSrc = c.icon_web_path
                    ? transport.assetUrl(str(c.icon_web_path))
                    : '';

                  return (
                    <tr key={`${str(c.name)}-${idx}`}>
                      <td>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 9 }}>
                          {iconSrc && (
                            <img
                              className="p2f-item-thumb"
                              src={iconSrc}
                              alt=""
                              loading="lazy"
                            />
                          )}
                          <div style={{ minWidth: 0 }}>
                            <div style={{ fontWeight: 500, color: 'var(--accent-bronze)' }}>
                              {str(c.name)}
                            </div>
                            {c.name_en && c.name_en !== c.name && (
                              <div
                                className="mono-num"
                                style={{ fontSize: 11, color: 'var(--ink-graphite)' }}
                              >
                                {str(c.name_en)}
                              </div>
                            )}
                          </div>
                        </div>
                      </td>
                      <td>
                        <span className="p2f-atlas-pill">{str(c.category)}</span>
                      </td>
                      <td style={{ fontSize: 12, color: 'var(--ink-muted)' }}>
                        {str(c.restriction) || '—'}
                      </td>
                      <td>
                        {showSummary && (
                          <div style={{ fontSize: 11.5, color: 'var(--ink-muted)', marginBottom: 3 }}>
                            {summary}
                          </div>
                        )}
                        {lines.length ? (
                          lines.map((ln, li) => (
                            <div key={li} style={{ color: 'var(--poe-affix-blue)', fontSize: 12 }}>
                              {ln}
                            </div>
                          ))
                        ) : (
                          <span style={{ color: 'var(--ink-graphite)' }}>
                            {summary || '—'}
                          </span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )
      ) : vaalsError ? (
        <ErrorBanner
          message={vaalsError}
          retryLabel={tx(lang, '重试', '重試', 'Retry')}
          onRetry={() => void loadVaals()}
        />
      ) : vaalsLoading ? (
        <SkeletonRows count={8} />
      ) : !filteredVaals.length ? (
        <EmptyState
          title={tx(lang, '未找到瓦尔腐化附魔', '未找到瓦爾腐化附魔', 'No matching Vaal enchants')}
        />
      ) : (
        <div className="p2f-atlas-table-wrap">
          <table className="p2f-atlas-table">
            <thead>
              <tr>
                <th>{t('thSlot')}</th>
                <th className="mono-num">{t('thIlvl')}</th>
                <th>{t('thEffect')}</th>
                <th className="mono-num" style={{ textAlign: 'right' }}>
                  {t('thWeight')}
                </th>
              </tr>
            </thead>
            <tbody>
              {filteredVaals.map((v, idx) => (
                <tr key={`${str(v.category)}-${idx}`}>
                  <td>
                    <span className="p2f-atlas-pill copper">{str(v.category) || '—'}</span>
                  </td>
                  <td className="mono-num" style={{ color: 'var(--ink-muted)' }}>
                    {v.level != null ? str(v.level) : '—'}
                  </td>
                  <td style={{ color: 'var(--poe-affix-blue)' }}>{str(v.text)}</td>
                  <td className="mono-num" style={{ textAlign: 'right', color: 'var(--ink-primary)' }}>
                    {v.weight != null ? str(v.weight) : '—'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
