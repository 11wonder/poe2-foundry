import { useEffect, useMemo, useRef, useState } from 'react';
import {
  FloatingPortal,
  autoUpdate,
  flip,
  offset,
  shift,
  useFloating,
} from '@floating-ui/react';
import type { Lang } from '@p2f/types';
import { useI18n } from '../../i18n/index.js';
import { usePlatform } from '../../platform/PlatformProvider.js';
import { useAppStore, type HoverEntityKind } from '../../stores/appStore.js';
import './shell.css';

type ResolvedDetail = Record<string, unknown>;

const KIND_LABELS: Record<Lang, Record<HoverEntityKind, string>> = {
  zh: {
    unique: '传奇暗金',
    skill: '技能宝石',
    keyword: '机制关键词',
    passive: '天赋节点',
    base: '装备底材',
    custom: '详情预览',
  },
  tw: {
    unique: '傳奇暗金',
    skill: '技能寶石',
    keyword: '機制關鍵詞',
    passive: '天賦節點',
    base: '裝備底材',
    custom: '詳情預覽',
  },
  en: {
    unique: 'Unique Item',
    skill: 'Skill Gem',
    keyword: 'Keyword',
    passive: 'Passive Node',
    base: 'Base Item',
    custom: 'Detail',
  },
};

const PIN_LABELS: Record<Lang, { pin: string; unpin: string; loading: string; empty: string }> = {
  zh: { pin: '固定', unpin: '已固定', loading: '正在加载详情...', empty: '暂无更多详情。' },
  tw: { pin: '固定', unpin: '已固定', loading: '正在載入詳情...', empty: '暫無更多詳情。' },
  en: { pin: 'Pin', unpin: 'Pinned', loading: 'Loading details...', empty: 'No additional details.' },
};

function readStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === 'string' && item.trim().length > 0);
}

function lookupKeywordEntry(
  dict: Record<string, unknown>,
  id: string,
  label?: string
): Record<string, unknown> | null {
  const candidates = [id, id.toLowerCase(), label ?? '', (label ?? '').toLowerCase()].filter(Boolean);
  for (const key of candidates) {
    const direct = dict[key];
    if (direct && typeof direct === 'object') {
      return direct as Record<string, unknown>;
    }
    if (typeof direct === 'string') {
      return { name: label ?? id, description: direct };
    }
  }
  const nested = dict.keywords;
  if (nested && typeof nested === 'object') {
    const map = nested as Record<string, unknown>;
    for (const key of candidates) {
      const hit = map[key];
      if (hit && typeof hit === 'object') return hit as Record<string, unknown>;
      if (typeof hit === 'string') return { name: label ?? id, description: hit };
    }
  }
  return null;
}

export function FloatingTooltipPortal() {
  const { lang, t } = useI18n();
  const { transport } = usePlatform();
  const hoverEntity = useAppStore((s) => s.hoverEntity);
  const openHover = useAppStore((s) => s.openHover);
  const closeHover = useAppStore((s) => s.closeHover);

  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [detail, setDetail] = useState<ResolvedDetail | null>(null);
  const [dragOffset, setDragOffset] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const dragStartRef = useRef<{ mx: number; my: number; ox: number; oy: number } | null>(null);
  const keywordCacheRef = useRef<Partial<Record<Lang, Record<string, unknown>>>>({});

  const { refs, floatingStyles } = useFloating({
    open: Boolean(hoverEntity),
    placement: 'right-start',
    whileElementsMounted: autoUpdate,
    middleware: [offset(12), flip({ padding: 12 }), shift({ padding: 12 })],
  });

  // Update virtual reference rectangle from hoverEntity.anchorRect
  useEffect(() => {
    if (!hoverEntity) return;
    const rect = hoverEntity.anchorRect ?? {
      top: 120,
      left: typeof window !== 'undefined' ? Math.max(24, window.innerWidth / 2 - 180) : 120,
      width: 0,
      height: 0,
      right: typeof window !== 'undefined' ? Math.max(24, window.innerWidth / 2 - 180) : 120,
      bottom: 120,
    };

    refs.setPositionReference({
      getBoundingClientRect: () => ({
        x: rect.left,
        y: rect.top,
        top: rect.top,
        left: rect.left,
        right: rect.right,
        bottom: rect.bottom,
        width: rect.width,
        height: rect.height,
        toJSON: () => rect,
      }),
    });
  }, [hoverEntity, refs]);

  // Reset drag offset whenever entity changes
  useEffect(() => {
    setDragOffset({ x: 0, y: 0 });
  }, [hoverEntity?.kind, hoverEntity?.id]);

  // Escape key dismissal
  useEffect(() => {
    if (!hoverEntity) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        closeHover();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [hoverEntity, closeHover]);

  // Lazy fetch entity details via transport
  useEffect(() => {
    if (!hoverEntity) {
      setDetail(null);
      setError(null);
      setLoading(false);
      return;
    }

    if (hoverEntity.payload && Object.keys(hoverEntity.payload).length > 0) {
      setDetail(hoverEntity.payload);
      setError(null);
      setLoading(false);
      if (
        hoverEntity.kind !== 'unique' &&
        hoverEntity.kind !== 'skill' &&
        hoverEntity.kind !== 'keyword'
      ) {
        return;
      }
    }

    if (
      hoverEntity.kind !== 'unique' &&
      hoverEntity.kind !== 'skill' &&
      hoverEntity.kind !== 'keyword'
    ) {
      setDetail(hoverEntity.payload ?? null);
      setError(null);
      setLoading(false);
      return;
    }

    let cancelled = false;
    setLoading(true);
    setError(null);

    const run = async () => {
      try {
        if (hoverEntity.kind === 'unique') {
          const data = await transport.getUniqueDetail(hoverEntity.id, lang);
          if (!cancelled) setDetail(data);
        } else if (hoverEntity.kind === 'skill') {
          const data = await transport.getSkillDetail(hoverEntity.id, lang);
          if (!cancelled) setDetail(data);
        } else {
          let cached = keywordCacheRef.current[lang];
          if (!cached) {
            cached = await transport.getHoverKeywords(lang);
            keywordCacheRef.current[lang] = cached;
          }
          const found = lookupKeywordEntry(cached, hoverEntity.id, hoverEntity.label);
          if (!cancelled) setDetail(found ?? hoverEntity.payload ?? null);
        }
      } catch (err) {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : t('previewError'));
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    };

    void run();
    return () => {
      cancelled = true;
    };
  }, [hoverEntity?.kind, hoverEntity?.id, hoverEntity?.label, hoverEntity?.payload, lang, transport, t]);

  const title = useMemo(() => {
    if (!hoverEntity) return '';
    const d = detail ?? hoverEntity.payload;
    if (d) {
      const candidate = d.name ?? d.title ?? d.label;
      if (typeof candidate === 'string' && candidate.trim()) return candidate;
    }
    return hoverEntity.label ?? hoverEntity.id;
  }, [hoverEntity, detail]);

  if (!hoverEntity) return null;

  const isPinned = Boolean(hoverEntity.pinned);
  const labels = PIN_LABELS[lang];
  const kindLabel = KIND_LABELS[lang][hoverEntity.kind];

  const subtitle =
    typeof detail?.base_name === 'string'
      ? detail.base_name
      : typeof detail?.base === 'string'
        ? detail.base
        : typeof detail?.item_class === 'string'
          ? detail.item_class
          : typeof detail?.category === 'string'
            ? detail.category
            : undefined;

  const description =
    typeof detail?.description === 'string'
      ? detail.description
      : typeof detail?.desc === 'string'
        ? detail.desc
        : typeof detail?.text === 'string'
          ? detail.text
          : typeof detail?.summary === 'string'
            ? detail.summary
            : undefined;

  const tags = readStringArray(detail?.tags);
  const implicitLines = [
    ...readStringArray(detail?.implicit_mods),
    ...readStringArray(detail?.implicits),
  ];
  const modLines = [
    ...readStringArray(detail?.explicit_mods),
    ...readStringArray(detail?.mods),
    ...readStringArray(detail?.stats),
  ];
  const grantedSkill =
    typeof detail?.granted_skill === 'string' ? detail.granted_skill : undefined;
  const reqLevel =
    typeof detail?.required_level === 'number'
      ? detail.required_level
      : typeof detail?.req_level === 'number'
        ? detail.req_level
        : undefined;

  const handleTogglePin = () => {
    openHover({ ...hoverEntity, pinned: !isPinned });
  };

  const handleHeaderPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!isPinned) return;
    if ((e.target as HTMLElement).closest('button')) return;
    dragStartRef.current = {
      mx: e.clientX,
      my: e.clientY,
      ox: dragOffset.x,
      oy: dragOffset.y,
    };
    const onMove = (ev: PointerEvent) => {
      if (!dragStartRef.current) return;
      setDragOffset({
        x: dragStartRef.current.ox + (ev.clientX - dragStartRef.current.mx),
        y: dragStartRef.current.oy + (ev.clientY - dragStartRef.current.my),
      });
    };
    const onUp = () => {
      dragStartRef.current = null;
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  const combinedTransform =
    dragOffset.x !== 0 || dragOffset.y !== 0
      ? `${floatingStyles.transform ?? ''} translate3d(${dragOffset.x}px, ${dragOffset.y}px, 0)`.trim()
      : floatingStyles.transform;

  return (
    <FloatingPortal>
      <div
        ref={refs.setFloating}
        className={`p2f-tooltip-portal${isPinned ? ' pinned' : ''}`}
        style={{
          ...floatingStyles,
          transform: combinedTransform,
        }}
        role={isPinned ? 'dialog' : 'tooltip'}
        aria-label={title}
      >
        <div className="p2f-tooltip-header" onPointerDown={handleHeaderPointerDown}>
          <div className="p2f-tooltip-heading">
            <span className="p2f-tooltip-kind" data-kind={hoverEntity.kind}>
              {kindLabel}
            </span>
            <h3 className="p2f-tooltip-title">{title}</h3>
          </div>
          <div className="p2f-tooltip-actions">
            <button
              type="button"
              className={`p2f-tooltip-btn${isPinned ? ' active' : ''}`}
              onClick={handleTogglePin}
              aria-pressed={isPinned}
            >
              {isPinned ? labels.unpin : labels.pin}
            </button>
            <button
              type="button"
              className="p2f-tooltip-btn"
              onClick={closeHover}
              aria-label={t('previewClose')}
            >
              Esc
            </button>
          </div>
        </div>

        <div className="p2f-tooltip-body">
          {subtitle && <div style={{ color: 'var(--ink-primary)', fontWeight: 500 }}>{subtitle}</div>}

          {(reqLevel !== undefined || tags.length > 0) && (
            <div className="p2f-tooltip-meta">
              {reqLevel !== undefined && (
                <span className="p2f-tooltip-pill mono-num">Lv {reqLevel}</span>
              )}
              {tags.slice(0, 8).map((tag) => (
                <span key={tag} className="p2f-tooltip-pill">
                  {tag}
                </span>
              ))}
            </div>
          )}

          {loading && !detail && (
            <div aria-busy="true" aria-label={labels.loading}>
              <div className="p2f-skeleton" style={{ width: '88%', marginTop: 4 }} />
              <div className="p2f-skeleton" style={{ width: '72%' }} />
              <div className="p2f-skeleton" style={{ width: '60%' }} />
            </div>
          )}

          {error && <div className="p2f-tooltip-error">{error}</div>}

          {!loading && !error && !detail && (
            <div style={{ color: 'var(--ink-graphite)', fontSize: 12 }}>{labels.empty}</div>
          )}

          {description && <div className="p2f-tooltip-line muted">{description}</div>}

          {grantedSkill && (
            <div className="p2f-tooltip-lines">
              <div className="p2f-tooltip-line" style={{ color: 'var(--poe-gem-verdigris)' }}>
                {grantedSkill}
              </div>
            </div>
          )}

          {implicitLines.length > 0 && (
            <div className="p2f-tooltip-lines">
              {implicitLines.map((line, i) => (
                <div key={`imp-${i}`} className="p2f-tooltip-line affix">
                  {line}
                </div>
              ))}
            </div>
          )}

          {modLines.length > 0 && (
            <div className="p2f-tooltip-lines">
              {modLines.slice(0, 14).map((line, i) => (
                <div
                  key={`mod-${i}`}
                  className={`p2f-tooltip-line ${hoverEntity.kind === 'unique' ? 'unique' : 'affix'}`}
                >
                  {line}
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="p2f-tooltip-footer">
          <span>{isPinned ? t('previewPinned') : t('previewHeld')}</span>
          <span className="mono-num">{hoverEntity.id}</span>
        </div>
      </div>
    </FloatingPortal>
  );
}
