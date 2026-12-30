import { useEffect, useMemo, useState } from 'react';
import { useI18n } from '../../i18n/index.js';
import { usePlatform } from '../../platform/PlatformProvider.js';
import {
  EmptyState,
  ErrorBanner,
  extractArrayField,
  extractItems,
  SkeletonRows,
  splitKeywords,
  str,
  strArr,
  tx,
} from './helpers.js';

interface AnointRecord {
  name?: string;
  english_name?: string;
  anoint_only?: boolean;
  emotions_full?: string[];
  stats?: string[];
  [key: string]: unknown;
}

interface EmotionRecord {
  name?: string;
  icon_web_path?: string;
  effects?: string[];
  [key: string]: unknown;
}

export function AnointView() {
  const { lang, t } = useI18n();
  const { transport } = usePlatform();

  const [anoints, setAnoints] = useState<AnointRecord[]>([]);
  const [emotions, setEmotions] = useState<EmotionRecord[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [keywords, setKeywords] = useState('');
  const [emotionFilter, setEmotionFilter] = useState('');
  const [onlyAnointOnly, setOnlyAnointOnly] = useState(false);
  const [showEmotions, setShowEmotions] = useState(false);

  const loadData = async () => {
    setLoading(true);
    setError(null);
    try {
      const [anRaw, emRaw] = await Promise.all([
        transport.getCatalog<AnointRecord>('anoints', lang),
        transport.getCatalog<EmotionRecord>('emotions', lang).catch(() => []),
      ]);
      const parsedAnoints = extractItems<AnointRecord>(anRaw);
      const embeddedEmotions = extractArrayField<EmotionRecord>(anRaw, 'emotions');
      const separateEmotions = extractItems<EmotionRecord>(emRaw);
      setAnoints(parsedAnoints);
      setEmotions(separateEmotions.length ? separateEmotions : embeddedEmotions);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setAnoints([]);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadData();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lang, transport]);

  const filtered = useMemo(() => {
    const kws = splitKeywords(keywords);
    const emos = splitKeywords(emotionFilter);

    return anoints.filter((a) => {
      if (onlyAnointOnly && !a.anoint_only) return false;
      if (kws.length) {
        const hay = `${str(a.name)} ${str(a.english_name)} ${strArr(a.stats).join(' ')}`.toLowerCase();
        if (!kws.every((k) => hay.includes(k))) return false;
      }
      if (emos.length) {
        const full = strArr(a.emotions_full).map((x) => x.toLowerCase());
        const used = full.map(() => false);
        for (const want of emos) {
          const idx = full.findIndex((f, i) => !used[i] && f.includes(want));
          if (idx < 0) return false;
          used[idx] = true;
        }
      }
      return true;
    });
  }, [anoints, keywords, emotionFilter, onlyAnointOnly]);

  const truncated = filtered.length > 120;
  const shown = filtered.slice(0, 120);

  return (
    <div className="p2f-atlas-view">
      <div className="p2f-atlas-toolbar">
        <div className="p2f-atlas-filter-row">
          <div className="p2f-atlas-field grow">
            <label className="p2f-atlas-label" htmlFor="p2f-an-kw">
              {t('anKwLabel')}
            </label>
            <input
              id="p2f-an-kw"
              type="text"
              className="p2f-atlas-input"
              placeholder={t('anKwPh')}
              value={keywords}
              onChange={(e) => setKeywords(e.target.value)}
            />
          </div>

          <div className="p2f-atlas-field md">
            <label className="p2f-atlas-label" htmlFor="p2f-an-emo">
              {t('anEmoLabel')}
            </label>
            <input
              id="p2f-an-emo"
              type="text"
              className="p2f-atlas-input"
              placeholder={t('anEmoPh')}
              value={emotionFilter}
              onChange={(e) => setEmotionFilter(e.target.value)}
            />
          </div>

          <label className="p2f-atlas-check">
            <input
              type="checkbox"
              checked={onlyAnointOnly}
              onChange={(e) => setOnlyAnointOnly(e.target.checked)}
            />
            <span>{t('anOnlyLabel')}</span>
          </label>

          <button
            type="button"
            className={`p2f-atlas-btn${showEmotions ? ' p2f-atlas-btn-primary' : ''}`}
            onClick={() => setShowEmotions((v) => !v)}
          >
            {t('anEmosBtn')} ({emotions.length || 27})
          </button>
        </div>
      </div>

      {showEmotions && (
        <div className="p2f-emo-grid">
          {emotions.length === 0 ? (
            <div style={{ fontSize: 12, color: 'var(--ink-muted)' }}>
              {tx(lang, '暂无情感数据', '暫無情感數據', 'No liquid emotion data available')}
            </div>
          ) : (
            emotions.map((em, i) => (
              <div key={i} className="p2f-emo-card">
                {em.icon_web_path && (
                  <img
                    src={transport.assetUrl(str(em.icon_web_path))}
                    alt=""
                    style={{ width: 28, height: 28, objectFit: 'contain', flexShrink: 0 }}
                    loading="lazy"
                  />
                )}
                <div style={{ minWidth: 0 }}>
                  <div style={{ fontWeight: 600, color: 'var(--accent-bronze)' }}>
                    {str(em.name)}
                  </div>
                  <div style={{ color: 'var(--ink-muted)', marginTop: 2, fontSize: 11 }}>
                    {strArr(em.effects)
                      .slice(0, 2)
                      .map((eff, ei) => (
                        <div key={ei}>{eff}</div>
                      ))}
                  </div>
                </div>
              </div>
            ))
          )}
        </div>
      )}

      <div className="p2f-atlas-meta-bar">
        <span className="mono-num">
          {t('anMetaFmt', {
            m: filtered.length,
            tot: anoints.length,
            suffix: truncated ? t('anMetaSuffixTrunc') : '',
          })}
        </span>
      </div>

      {error && (
        <ErrorBanner
          message={error}
          retryLabel={tx(lang, '重试', '重試', 'Retry')}
          onRetry={() => void loadData()}
        />
      )}

      {loading ? (
        <SkeletonRows count={8} />
      ) : !shown.length ? (
        <EmptyState
          title={tx(lang, '未找到匹配涂油配方', '未找到匹配塗油配方', 'No matching anoint recipes')}
        />
      ) : (
        <div className="p2f-atlas-table-wrap">
          <table className="p2f-atlas-table">
            <thead>
              <tr>
                <th>{t('thNotable')}</th>
                <th>{t('thRecipe')}</th>
                <th>{t('thPassiveEffect')}</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((a, idx) => (
                <tr key={`${str(a.name)}-${idx}`}>
                  <td>
                    <div
                      style={{
                        fontWeight: 600,
                        color: a.anoint_only ? 'var(--poe-unique-copper)' : 'var(--accent-bronze)',
                      }}
                    >
                      {str(a.name)}
                    </div>
                    {a.anoint_only && (
                      <span className="p2f-atlas-pill copper" style={{ marginTop: 3 }}>
                        {t('anOnlyBadge')}
                      </span>
                    )}
                  </td>
                  <td>
                    {strArr(a.emotions_full).map((em, ei) => (
                      <span key={ei} className="p2f-atlas-pill verdigris">
                        {em}
                      </span>
                    ))}
                  </td>
                  <td style={{ color: 'var(--poe-affix-blue)' }}>
                    {strArr(a.stats).map((s, si) => (
                      <div key={si}>{s}</div>
                    ))}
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
