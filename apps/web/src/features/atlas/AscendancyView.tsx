import { useEffect, useMemo, useState } from 'react';
import { useI18n } from '../../i18n/index.js';
import { usePlatform } from '../../platform/PlatformProvider.js';
import {
  EmptyState,
  ErrorBanner,
  extractItems,
  IconBack,
  IconExternal,
  SkeletonRows,
  str,
  strArr,
  tx,
} from './helpers.js';

interface AscChoice {
  effect?: string | number;
  alias?: string;
  skill?: string;
  english_name?: string;
  warband?: string;
  description?: string;
  stats?: string[];
  x?: number;
  y?: number;
  icon_index?: number;
}

interface AscNode {
  id: string;
  name?: string;
  alias?: string;
  english_name?: string;
  warband?: string;
  placeholder?: boolean;
  is_notable?: boolean;
  free?: boolean;
  prereqs?: string[];
  stats?: string[];
  choices?: AscChoice[];
  x?: number;
  y?: number;
  lx?: number;
  ly?: number;
  icon_index?: number;
  parent?: string;
}

interface AscendancyRecord {
  slug: string;
  name: string;
  english_name?: string;
  tree_name?: string;
  base_class?: string;
  art_web_path?: string;
  node_count?: number;
  url?: string;
  start?: AscNode;
  nodes?: AscNode[];
  edges?: Array<[string, string]>;
  origin?: [number, number];
  curves?: Record<string, [number, number]>;
}

function nodeLabel(n: AscNode, isEn: boolean): string {
  if (isEn) return str(n.english_name || n.name);
  return str(n.alias || str(n.name).replace(/^.*?\(([^()]+)\)$/, '$1'));
}

function nodeHaystack(n: AscNode): string {
  const parts: string[] = [
    str(n.name),
    str(n.alias),
    str(n.english_name),
    str(n.warband),
    ...strArr(n.stats),
  ];
  for (const c of n.choices ?? []) {
    parts.push(str(c.alias), str(c.skill), str(c.english_name), str(c.warband), str(c.description), ...strArr(c.stats));
  }
  return parts.join(' ').toLowerCase();
}

export function AscendancyView() {
  const { lang, t } = useI18n();
  const { transport } = usePlatform();
  const isEn = lang === 'en';

  const [list, setList] = useState<AscendancyRecord[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [keywords, setKeywords] = useState('');

  const [selectedSlug, setSelectedSlug] = useState<string | null>(null);
  const [detailFilter, setDetailFilter] = useState('');
  const [activeBand, setActiveBand] = useState('');
  const [markedNodeId, setMarkedNodeId] = useState<string | null>(null);
  const [zoom, setZoom] = useState(1);

  const loadList = async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await transport.getCatalog<AscendancyRecord>('ascendancies', lang);
      setList(extractItems<AscendancyRecord>(res));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      setList([]);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadList();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lang, transport]);

  const filteredList = useMemo(() => {
    const q = keywords.trim().toLowerCase();
    if (!q) return list;
    return list.filter((a) => {
      const base = [a.name, a.english_name, a.tree_name, a.base_class, a.slug]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      if (base.includes(q)) return true;
      return (a.nodes ?? []).some((n) => nodeHaystack(n).includes(q));
    });
  }, [list, keywords]);

  const currentAsc = useMemo(
    () => (selectedSlug ? list.find((a) => a.slug === selectedSlug) ?? null : null),
    [list, selectedSlug]
  );

  const warbands = useMemo(() => {
    if (!currentAsc) return [];
    const set = new Set<string>();
    for (const n of currentAsc.nodes ?? []) {
      if (n.warband) set.add(n.warband);
      for (const c of n.choices ?? []) {
        if (c.warband) set.add(c.warband);
      }
    }
    return Array.from(set);
  }, [currentAsc]);

  function openAsc(a: AscendancyRecord) {
    setSelectedSlug(a.slug);
    setDetailFilter('');
    setMarkedNodeId(null);
    setZoom(1);
    const firstBand = Array.from(
      new Set(
        (a.nodes ?? []).flatMap((n) => (n.choices ?? []).map((c) => c.warband).filter(Boolean) as string[])
      )
    )[0];
    setActiveBand(firstBand || '');
  }

  if (currentAsc) {
    const allNodes = (currentAsc.nodes ?? []).filter((n) => !n.placeholder);
    const q = detailFilter.trim().toLowerCase();
    const visibleRows = allNodes
      .filter((n) => (!n.warband || q || !activeBand || n.warband === activeBand))
      .filter((n) => !q || nodeHaystack(n).includes(q))
      .sort(
        (a, b) =>
          Number(Boolean(b.choices?.length)) - Number(Boolean(a.choices?.length)) ||
          Number(Boolean(b.is_notable)) - Number(Boolean(a.is_notable))
      );

    const matchedIds = new Set(visibleRows.map((n) => n.id));
    const origin = currentAsc.origin ?? [0, 0];
    const curves = currentAsc.curves ?? {};

    const svgNodes: AscNode[] = [
      ...(currentAsc.start ? [currentAsc.start] : []),
      ...allNodes.filter((n) => !n.warband || !activeBand || n.warband === activeBand),
    ];
    const svgEdges: Array<[string, string]> = [...(currentAsc.edges ?? [])];
    for (const parent of allNodes) {
      for (const ch of parent.choices ?? []) {
        if (ch.x == null || ch.y == null) continue;
        const cid = str(ch.effect);
        svgNodes.push({
          id: cid,
          name: ch.alias || ch.english_name,
          alias: ch.alias,
          english_name: ch.english_name,
          x: ch.x,
          y: ch.y,
          parent: parent.id,
        });
        svgEdges.push([parent.id, cid]);
      }
    }

    const points = new Map<string, [number, number]>();
    for (const n of svgNodes) {
      const pt: [number, number] = currentAsc.origin
        ? [(n.x ?? 0) - origin[0], (n.y ?? 0) - origin[1]]
        : [(n.lx ?? 0) * 30, (n.ly ?? 0) * 30];
      points.set(n.id, pt);
    }

    const artUrl = currentAsc.art_web_path
      ? transport.assetUrl(currentAsc.art_web_path)
      : '';

    return (
      <div className="p2f-atlas-view">
        <div className="p2f-atlas-meta-bar">
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
            <button
              type="button"
              className="p2f-atlas-btn"
              style={{ height: 28 }}
              onClick={() => setSelectedSlug(null)}
            >
              <IconBack size={13} />
              <span>{t('backAscBtn')}</span>
            </button>
            <select
              className="p2f-atlas-select"
              style={{ height: 28, fontSize: 12 }}
              value={currentAsc.slug}
              onChange={(e) => {
                const target = list.find((x) => x.slug === e.target.value);
                if (target) openAsc(target);
              }}
            >
              {list.map((a) => (
                <option key={a.slug} value={a.slug}>
                  {a.name} · {str(a.base_class)}
                </option>
              ))}
            </select>
          </div>
          {currentAsc.url && (
            <a
              href={currentAsc.url}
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

        <div className="p2f-asc-detail-split">
          <div className="p2f-asc-map-box">
            <div className="p2f-atlas-meta-bar">
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
                {warbands.length > 0 && (
                  <>
                    <span style={{ fontSize: 11, color: 'var(--ink-graphite)' }}>
                      {tx(lang, '战团', '戰團', 'Warband')}
                    </span>
                    {warbands.map((wb) => (
                      <button
                        key={wb}
                        type="button"
                        className={`p2f-atlas-subtab${activeBand === wb ? ' active' : ''}`}
                        style={{ height: 24, fontSize: 11, padding: '0 8px' }}
                        onClick={() => {
                          setActiveBand(wb);
                          setMarkedNodeId(null);
                        }}
                      >
                        {wb}
                      </button>
                    ))}
                  </>
                )}
              </div>
              <div style={{ display: 'flex', gap: 4 }}>
                <button
                  type="button"
                  className="p2f-atlas-btn"
                  style={{ height: 24, padding: '0 7px' }}
                  onClick={() => setZoom((z) => Math.max(0.75, z - 0.25))}
                >
                  -
                </button>
                <button
                  type="button"
                  className="p2f-atlas-btn mono-num"
                  style={{ height: 24, padding: '0 7px', fontSize: 11 }}
                  onClick={() => setZoom(1)}
                >
                  {Math.round(zoom * 100)}%
                </button>
                <button
                  type="button"
                  className="p2f-atlas-btn"
                  style={{ height: 24, padding: '0 7px' }}
                  onClick={() => setZoom((z) => Math.min(2.5, z + 0.25))}
                >
                  +
                </button>
              </div>
            </div>

            <div className="p2f-asc-svg-wrap">
              <svg
                viewBox="0 0 3000 3000"
                style={{
                  width: `${Math.round(100 * zoom)}%`,
                  maxWidth: 'none',
                  height: 'auto',
                  backgroundImage: artUrl ? `url("${artUrl}")` : undefined,
                  backgroundSize: 'cover',
                  backgroundPosition: 'center',
                  borderRadius: 8,
                }}
              >
                {svgEdges.map(([uRaw, vRaw], ei) => {
                  let u = uRaw;
                  let v = vRaw;
                  const pU = points.get(u);
                  const pV = points.get(v);
                  if (!pU || !pV) return null;
                  if (curves[`${v}-${u}`]) [u, v] = [v, u];
                  const from = points.get(u)!;
                  const to = points.get(v)!;
                  const arc = curves[`${u}-${v}`];
                  const d = arc
                    ? `M ${from[0]} ${from[1]} A ${arc[0]} ${arc[0]} 0 0 ${arc[1]} ${to[0]} ${to[1]}`
                    : `M ${from[0]} ${from[1]} L ${to[0]} ${to[1]}`;
                  const isMarked = markedNodeId === u || markedNodeId === v;
                  return (
                    <path
                      key={ei}
                      d={d}
                      className={`p2f-asc-line${isMarked ? ' marked' : ''}`}
                    />
                  );
                })}
                {svgNodes.map((n) => {
                  const pt = points.get(n.id);
                  if (!pt) return null;
                  const isStart = currentAsc.start?.id === n.id;
                  const r = isStart ? 82 : n.is_notable ? 68 : 46;
                  const dimmed = Boolean(q && !isStart && !matchedIds.has(n.id) && !matchedIds.has(n.parent ?? ''));
                  const marked = markedNodeId === n.id || (Boolean(n.parent) && markedNodeId === n.parent);
                  return (
                    <g
                      key={n.id}
                      transform={`translate(${pt[0]} ${pt[1]})`}
                      className={`p2f-asc-node${dimmed ? ' dim' : ''}${marked ? ' marked' : ''}`}
                      onMouseEnter={() => setMarkedNodeId(n.parent ?? n.id)}
                      onClick={() => setMarkedNodeId(n.parent ?? n.id)}
                    >
                      <circle className="rim" r={r} />
                      <circle r={r - 12} fill={isStart ? 'rgba(194, 155, 97, 0.35)' : n.is_notable ? 'rgba(201, 126, 70, 0.25)' : 'rgba(142, 162, 216, 0.16)'} />
                      {(n.is_notable || isStart) && <circle className="ring" r={r + 10} />}
                    </g>
                  );
                })}
              </svg>
            </div>
          </div>

          <aside className="p2f-asc-index">
            <div className="p2f-atlas-toolbar" style={{ padding: '9px 10px' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <input
                  type="search"
                  className="p2f-atlas-input"
                  style={{ flex: 1, height: 30, fontSize: 12.5 }}
                  placeholder={tx(lang, '搜索升华天赋、技能或效果', '搜尋昇華天賦、技能或效果', 'Search passives and effects')}
                  value={detailFilter}
                  onChange={(e) => setDetailFilter(e.target.value)}
                />
                <span className="mono-num" style={{ fontSize: 11, color: 'var(--ink-muted)' }}>
                  {visibleRows.length}/{allNodes.length}
                </span>
              </div>
            </div>

            <div className="p2f-asc-rows">
              {visibleRows.length === 0 ? (
                <EmptyState
                  title={tx(lang, '未找到匹配升华节点', '未找到匹配昇華節點', 'No matching ascendancy passives')}
                />
              ) : (
                visibleRows.map((n) => {
                  const prereqs = (n.prereqs ?? []).map((pName) => {
                    const ref = allNodes.find(
                      (v) => v.name === pName || v.english_name === pName.split('(')[0]
                    );
                    return ref ? nodeLabel(ref, isEn) : pName;
                  });
                  const metaParts = [
                    n.warband,
                    n.free ? tx(lang, '免费', '免費', 'Free') : '',
                    n.choices?.length ? tx(lang, '任选其一', '任選其一', 'Choose one') : '',
                    prereqs.length ? prereqs.join(' -> ') : t('ascDirectStart'),
                  ].filter(Boolean);

                  return (
                    <div
                      key={n.id}
                      className={`p2f-asc-row${markedNodeId === n.id ? ' marked' : ''}`}
                      onMouseEnter={() => setMarkedNodeId(n.id)}
                      onClick={() => {
                        setMarkedNodeId(n.id);
                        if (n.warband && n.warband !== activeBand) setActiveBand(n.warband);
                      }}
                    >
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 6 }}>
                        <strong
                          style={{
                            color: n.is_notable ? 'var(--accent-bronze)' : 'var(--ink-primary)',
                            fontSize: 13,
                          }}
                        >
                          {nodeLabel(n, isEn)}
                        </strong>
                        {n.is_notable && (
                          <span className="p2f-atlas-pill bronze">Notable</span>
                        )}
                      </div>
                      <div style={{ fontSize: 11, color: 'var(--ink-graphite)', marginTop: 2 }}>
                        {metaParts.join(' · ')}
                      </div>
                      {strArr(n.stats).length > 0 && (
                        <div style={{ marginTop: 5, fontSize: 12, color: 'var(--poe-affix-blue)' }}>
                          {strArr(n.stats).map((s, si) => (
                            <div key={si}>{s}</div>
                          ))}
                        </div>
                      )}
                      {(n.choices ?? []).map((ch, ci) => {
                        const title =
                          ch.skill ||
                          (ch.alias && (isEn ? ch.english_name : ch.alias)) ||
                          tx(lang, `选项 ${ci + 1}`, `選項 ${ci + 1}`, `Option ${ci + 1}`);
                        return (
                          <div key={ci} className="p2f-asc-choice">
                            <div style={{ fontWeight: 600, color: 'var(--poe-unique-copper)' }}>
                              {[ch.warband, title].filter(Boolean).join(' · ')}
                            </div>
                            {strArr(ch.stats).map((s, si) => (
                              <div key={si} style={{ color: 'var(--poe-affix-blue)', marginTop: 2 }}>
                                {s}
                              </div>
                            ))}
                            {ch.description && (
                              <div style={{ color: 'var(--ink-muted)', marginTop: 3, fontSize: 11.5 }}>
                                {ch.description}
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  );
                })
              )}
            </div>
          </aside>
        </div>
      </div>
    );
  }

  return (
    <div className="p2f-atlas-view">
      <div className="p2f-atlas-toolbar">
        <div className="p2f-atlas-field grow">
          <label className="p2f-atlas-label" htmlFor="p2f-asc-kw">
            {t('ascKwLabel')}
          </label>
          <input
            id="p2f-asc-kw"
            type="text"
            className="p2f-atlas-input"
            placeholder={t('ascKwPh')}
            value={keywords}
            onChange={(e) => setKeywords(e.target.value)}
          />
        </div>
      </div>

      <div className="p2f-atlas-meta-bar">
        <span className="mono-num">
          {t('ascMetaFmt', { f: filteredList.length, tot: list.length })}
        </span>
      </div>

      {error && (
        <ErrorBanner
          message={error}
          retryLabel={tx(lang, '重试', '重試', 'Retry')}
          onRetry={() => void loadList()}
        />
      )}

      {loading ? (
        <SkeletonRows count={6} />
      ) : !filteredList.length ? (
        <EmptyState
          title={tx(lang, '未找到匹配升华职业', '未找到匹配昇華職業', 'No matching ascendancies')}
        />
      ) : (
        <div className="p2f-atlas-scroll">
          <div className="p2f-asc-grid">
            {filteredList.map((a) => {
              const artUrl = a.art_web_path ? transport.assetUrl(a.art_web_path) : '';
              const nonPlaceholderCount = (a.nodes ?? []).filter((n) => !n.placeholder).length;
              const nodeCount = nonPlaceholderCount || a.node_count || 0;
              return (
                <button
                  key={a.slug}
                  type="button"
                  className="p2f-asc-cover"
                  style={artUrl ? { backgroundImage: `url("${artUrl}")` } : undefined}
                  onClick={() => openAsc(a)}
                >
                  <div className="p2f-asc-cover-inner">
                    <span
                      className="p2f-asc-portrait"
                      style={artUrl ? { backgroundImage: `url("${artUrl}")` } : undefined}
                    />
                    <div style={{ minWidth: 0 }}>
                      <div style={{ fontSize: 13.5, fontWeight: 600, color: 'var(--ink-primary)' }}>
                        {a.name}
                      </div>
                      <div className="mono-num" style={{ fontSize: 11, color: 'var(--ink-muted)' }}>
                        {str(a.base_class)} · {nodeCount} {t('nodesUnit')}
                      </div>
                    </div>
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
