import {
  Fragment,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { FloatingPortal } from '@floating-ui/react';
import type { Lang } from '@p2f/types';
import { useI18n } from '../../i18n/index.js';
import { usePlatform } from '../../platform/PlatformProvider.js';
import { useAppStore, type HoverEntityState } from '../../stores/appStore.js';
import {
  UniqueCardMarkup,
  type GrantedSkillRef,
  type UniqueItemRecord,
} from '../atlas/UniqueGameCard.js';
import '../atlas/unique-card.css';
import './shell.css';

type PreviewMode = 'hover' | 'held' | 'pinned';

interface KeywordEntry {
  name: string;
  description: string;
}

interface SkillDetailRecord {
  slug?: string;
  name?: string;
  type_line?: string;
  category?: string;
  icon_web_path?: string;
  tags?: string | string[];
  properties?: string[];
  requirements?: string;
  description?: string;
  explicit_mods?: string[];
  quality_mods?: string[];
  [key: string]: unknown;
}

type RootEntry =
  | { kind: 'unique'; key: string; data: UniqueItemRecord }
  | { kind: 'skill'; key: string; data: SkillDetailRecord }
  | { kind: 'keyword'; key: string; data: KeywordEntry }
  | { kind: 'generic'; key: string; entity: HoverEntityState; detail: Record<string, unknown> | null; loading: boolean; error: string | null };

interface ChildPanelState {
  id: number;
  depth: number;
  kind: 'skill' | 'keyword';
  loading?: boolean;
  error?: string;
  label: string;
  skill?: SkillDetailRecord;
  keyword?: KeywordEntry;
  parentDepth: number;
  triggerEl: HTMLElement | null;
}

interface PointerPos {
  clientX: number;
  clientY: number;
}

function readStringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === 'string' && item.trim().length > 0);
}

function normalizeKeywordMap(raw: Record<string, unknown>): Record<string, KeywordEntry> {
  const source =
    raw.keywords && typeof raw.keywords === 'object' && !Array.isArray(raw.keywords)
      ? (raw.keywords as Record<string, unknown>)
      : raw;
  const out: Record<string, KeywordEntry> = {};
  for (const [k, v] of Object.entries(source)) {
    if (!v) continue;
    if (typeof v === 'string') {
      out[k] = { name: k, description: v };
    } else if (typeof v === 'object') {
      const obj = v as Record<string, unknown>;
      const name = typeof obj.name === 'string' && obj.name.trim() ? obj.name : k;
      const desc =
        typeof obj.description === 'string'
          ? obj.description
          : typeof obj.desc === 'string'
            ? obj.desc
            : typeof obj.text === 'string'
              ? obj.text
              : '';
      out[k] = { name, description: desc };
    }
  }
  return out;
}

function lookupKeyword(
  map: Record<string, KeywordEntry> | undefined,
  id: string,
  label?: string
): KeywordEntry | null {
  if (!map) return null;
  const candidates = [id, label ?? ''].filter(Boolean);
  for (const c of candidates) {
    if (map[c]) return map[c];
  }
  const lowerCandidates = new Set(candidates.map((c) => c.toLowerCase()));
  for (const [k, v] of Object.entries(map)) {
    if (lowerCandidates.has(k.toLowerCase()) || lowerCandidates.has(v.name.toLowerCase())) {
      return v;
    }
  }
  return null;
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function buildTermPattern(names: string[]): RegExp | null {
  const words = Array.from(new Set(names))
    .filter(Boolean)
    .sort((a, b) => b.length - a.length)
    .map(escapeRegExp);
  return words.length
    ? new RegExp(`(?<![A-Za-z])(?:${words.join('|')})(?![A-Za-z])`, 'g')
    : null;
}

function renderPreviewTerms(
  text: string | string[] | undefined,
  skills: GrantedSkillRef[] | undefined,
  keywordMap: Record<string, KeywordEntry> | undefined,
  excludeName = '',
  interactive = true
): ReactNode {
  const line = Array.isArray(text) ? text.join(', ') : String(text ?? '');
  if (!line) return null;
  if (!interactive) return line;

  const skillList = Array.isArray(skills) ? skills.filter((s) => s.slug && s.name) : [];
  const grantMatch = line.match(
    /^(\s*(?:Grants? Skill|获得技能|獲得技能)\s*[:：]\s*(?:(?:Level|等级|等級)\s*\d+\s*)?)(.+?)(\s*)$/i
  );
  if (grantMatch) {
    const [, prefix, name, suffix] = grantMatch;
    const refs = skillList.filter((s) => s.name === name);
    if (refs.length === 1 || (refs.length > 1 && refs.every((r) => r.slug === refs[0].slug))) {
      return (
        <>
          {prefix}
          <span className="skill-hover" data-preview-skill={refs[0].slug}>
            {name}
          </span>
          {suffix}
        </>
      );
    }
    return line;
  }

  const kwKeys = keywordMap ? Object.keys(keywordMap).filter((k) => k.length >= 2) : [];
  const kwPattern = buildTermPattern(kwKeys);

  const renderKeywords = (part: string, keyPrefix: string): ReactNode => {
    if (!part || !kwPattern || !keywordMap) return part;
    const nodes: ReactNode[] = [];
    let start = 0;
    for (const match of part.matchAll(kwPattern)) {
      const idx = match.index ?? 0;
      const word = match[0];
      const entry = keywordMap[word];
      if (!entry || entry.name === excludeName) continue;
      if (idx > start) nodes.push(part.slice(start, idx));
      nodes.push(
        <span key={`${keyPrefix}-${idx}`} className="kw-hover" data-kw={word}>
          {word}
        </span>
      );
      start = idx + word.length;
    }
    if (!nodes.length) return part;
    if (start < part.length) nodes.push(part.slice(start));
    return nodes;
  };

  const activeSkills = skillList.filter((s) => s.name && line.includes(s.name));
  if (!activeSkills.length) return renderKeywords(line, 'kw');

  const skPattern = buildTermPattern(activeSkills.map((s) => String(s.name)));
  if (!skPattern) return renderKeywords(line, 'kw');

  const out: ReactNode[] = [];
  let cursor = 0;
  for (const match of line.matchAll(skPattern)) {
    const idx = match.index ?? 0;
    const word = match[0];
    const sk = activeSkills.find((s) => s.name === word);
    if (!sk) continue;
    if (idx > cursor) out.push(<Fragment key={`t-${cursor}`}>{renderKeywords(line.slice(cursor, idx), `kw-${cursor}`)}</Fragment>);
    out.push(
      <span key={`sk-${idx}`} className="skill-hover" data-preview-skill={sk.slug}>
        {word}
      </span>
    );
    cursor = idx + word.length;
  }
  if (cursor < line.length) out.push(<Fragment key={`end-${cursor}`}>{renderKeywords(line.slice(cursor), `kw-${cursor}`)}</Fragment>);
  return out;
}

function fitPreview(panel: HTMLElement, x: number, y: number) {
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const w = panel.offsetWidth || 340;
  const h = panel.offsetHeight || 180;
  panel.style.left = `${Math.max(8, Math.min(x, vw - w - 8))}px`;
  panel.style.top = `${Math.max(8, Math.min(y, vh - h - 8))}px`;
}

function moveTooltipToPointer(panel: HTMLElement, evt: PointerPos) {
  const pad = 14;
  const w = panel.offsetWidth || 340;
  const h = panel.offsetHeight || 180;
  let x = evt.clientX + pad;
  let y = evt.clientY + pad;
  if (x + w > window.innerWidth - 8) x = Math.max(8, evt.clientX - w - pad);
  if (y + h > window.innerHeight - 8) y = Math.max(8, window.innerHeight - h - 8);
  panel.style.left = `${x}px`;
  panel.style.top = `${y}px`;
}

export function FloatingTooltipPortal() {
  const { lang, t } = useI18n();
  const { transport } = usePlatform();
  const hoverEntity = useAppStore((s) => s.hoverEntity);
  const closeHover = useAppStore((s) => s.closeHover);

  const rootPanelRef = useRef<HTMLDivElement | null>(null);
  const childPanelRefs = useRef<Map<number, HTMLDivElement>>(new Map());

  const [mode, setMode] = useState<PreviewMode>('hover');
  const [rootEntry, setRootEntry] = useState<RootEntry | null>(null);
  const [children, setChildren] = useState<ChildPanelState[]>([]);

  const modeRef = useRef<PreviewMode>('hover');
  const activeKeyRef = useRef('');
  const openedByStoreRef = useRef(false);
  const langRef = useRef<Lang>(lang);
  const lastPointerRef = useRef<PointerPos | null>(null);
  const lastAnchorRectRef = useRef<HoverEntityState['anchorRect'] | null>(null);
  const dismissedCardRef = useRef<Element | null>(null);
  const pendingHoverRef = useRef<{
    kind: 'unique' | 'skill' | 'keyword';
    cacheKey: string;
    event: { clientX: number; clientY: number; altKey: boolean };
    lang: Lang;
  } | null>(null);
  const childTimerRef = useRef<number | null>(null);
  const childIdSeqRef = useRef(1);
  const childrenRef = useRef<ChildPanelState[]>([]);

  const uniqueCacheRef = useRef<Map<string, UniqueItemRecord>>(new Map());
  const uniquePendingRef = useRef<Set<string>>(new Set());
  const skillCacheRef = useRef<Map<string, SkillDetailRecord>>(new Map());
  const skillPendingRef = useRef<Set<string>>(new Set());
  const keywordCacheRef = useRef<Partial<Record<Lang, Record<string, KeywordEntry>>>>({});
  const keywordPendingRef = useRef<Set<Lang>>(new Set());

  const dragRef = useRef<{
    panel: HTMLElement;
    id: number;
    x: number;
    y: number;
    left: number;
    top: number;
  } | null>(null);
  const draggedPreviewRef = useRef(false);

  modeRef.current = mode;
  langRef.current = lang;
  childrenRef.current = children;

  const isMac =
    typeof navigator !== 'undefined' && /Mac/i.test(navigator.platform || '');
  const holdHintText = isMac ? t('previewHold').replace('Alt', '⌥ Option') : t('previewHold');

  const clearChildTimer = useCallback(() => {
    if (childTimerRef.current !== null) {
      window.clearTimeout(childTimerRef.current);
      childTimerRef.current = null;
    }
  }, []);

  const clearPreviewActive = useCallback((panelEl: HTMLElement | null) => {
    panelEl?.querySelectorAll('.preview-active').forEach((el) => {
      el.classList.remove('preview-active');
    });
  }, []);

  const trimChildren = useCallback(
    (keepCount: number) => {
      clearChildTimer();
      setChildren((prev) => {
        if (prev.length <= keepCount) return prev;
        for (const removed of prev.slice(keepCount)) {
          removed.triggerEl?.classList.remove('preview-active');
        }
        return prev.slice(0, keepCount);
      });
      if (keepCount === 0) {
        clearPreviewActive(rootPanelRef.current);
      } else {
        const parentChild = childrenRef.current[keepCount - 1];
        if (parentChild) {
          clearPreviewActive(childPanelRefs.current.get(parentChild.id) ?? null);
        }
      }
    },
    [clearChildTimer, clearPreviewActive]
  );

  const endPreviewDrag = useCallback(() => {
    const drag = dragRef.current;
    if (!drag) return;
    dragRef.current = null;
    drag.panel.classList.remove('dragging');
    try {
      if (drag.panel.hasPointerCapture(drag.id)) {
        drag.panel.releasePointerCapture(drag.id);
      }
    } catch {
      // Ignore release errors in synthetic environments
    }
  }, []);

  const hideTooltip = useCallback(
    (syncStore = false) => {
      pendingHoverRef.current = null;
      const wasStore = openedByStoreRef.current;
      openedByStoreRef.current = false;
      if (modeRef.current !== 'hover') {
        endPreviewDrag();
        trimChildren(0);
        modeRef.current = 'hover';
        setMode('hover');
        const el = rootPanelRef.current;
        if (el) {
          el.classList.remove('interactive', 'pinned', 'repositioned');
          el.style.zIndex = '';
        }
      }
      const el = rootPanelRef.current;
      if (el) {
        el.style.display = 'none';
      }
      activeKeyRef.current = '';
      setRootEntry(null);
      if (syncStore && wasStore) {
        closeHover();
      }
    },
    [closeHover, endPreviewDrag, trimChildren]
  );

  const dismissPreview = useCallback(() => {
    const shouldCloseStore = openedByStoreRef.current;
    hideTooltip(false);
    if (shouldCloseStore) closeHover();
    if (lastPointerRef.current && typeof document.elementFromPoint === 'function') {
      dismissedCardRef.current =
        document
          .elementFromPoint(lastPointerRef.current.clientX, lastPointerRef.current.clientY)
          ?.closest('[data-unique-slug]') ?? null;
    }
  }, [closeHover, hideTooltip]);

  const holdPreview = useCallback(() => {
    if (modeRef.current !== 'hover' || !activeKeyRef.current.startsWith('u:')) return;
    modeRef.current = 'held';
    setMode('held');
    const el = rootPanelRef.current;
    if (el) {
      el.classList.add('interactive');
      fitPreview(el, el.offsetLeft, el.offsetTop);
    }
  }, []);

  const showUniqueEntry = useCallback(
    (u: UniqueItemRecord, evt: { clientX: number; clientY: number; altKey: boolean }, key: string) => {
      const el = rootPanelRef.current;
      lastPointerRef.current = { clientX: evt.clientX, clientY: evt.clientY };
      lastAnchorRectRef.current = null;
      openedByStoreRef.current = false;
      if (activeKeyRef.current === key && el && el.style.display !== 'none') {
        moveTooltipToPointer(el, evt);
      } else {
        activeKeyRef.current = key;
        setRootEntry({ kind: 'unique', key, data: u });
      }
      pendingHoverRef.current = null;
      if (evt.altKey) {
        if (activeKeyRef.current === key && el && el.style.display !== 'none') {
          holdPreview();
        } else {
          modeRef.current = 'held';
          setMode('held');
        }
      }
    },
    [holdPreview]
  );

  const showSkillEntry = useCallback(
    (sk: SkillDetailRecord, evt: PointerPos, key: string) => {
      const el = rootPanelRef.current;
      lastPointerRef.current = { clientX: evt.clientX, clientY: evt.clientY };
      lastAnchorRectRef.current = null;
      openedByStoreRef.current = false;
      if (activeKeyRef.current === key && el && el.style.display !== 'none') {
        moveTooltipToPointer(el, evt);
      } else {
        activeKeyRef.current = key;
        setRootEntry({ kind: 'skill', key, data: sk });
      }
      pendingHoverRef.current = null;
    },
    []
  );

  const showKeywordEntry = useCallback(
    (kw: KeywordEntry, evt: PointerPos, key: string) => {
      const el = rootPanelRef.current;
      lastPointerRef.current = { clientX: evt.clientX, clientY: evt.clientY };
      lastAnchorRectRef.current = null;
      openedByStoreRef.current = false;
      if (activeKeyRef.current === key && el && el.style.display !== 'none') {
        moveTooltipToPointer(el, evt);
      } else {
        activeKeyRef.current = key;
        setRootEntry({ kind: 'keyword', key, data: kw });
      }
      pendingHoverRef.current = null;
    },
    []
  );

  const ensureKeywordsLoaded = useCallback(
    (reqLang: Lang, onLoaded?: (map: Record<string, KeywordEntry>) => void) => {
      const cached = keywordCacheRef.current[reqLang];
      if (cached) {
        onLoaded?.(cached);
        return;
      }
      if (keywordPendingRef.current.has(reqLang)) return;
      keywordPendingRef.current.add(reqLang);
      transport
        .getHoverKeywords(reqLang)
        .then((raw) => {
          const normalized = normalizeKeywordMap(raw ?? {});
          keywordCacheRef.current[reqLang] = normalized;
          onLoaded?.(normalized);
        })
        .catch(() => {})
        .finally(() => {
          keywordPendingRef.current.delete(reqLang);
        });
    },
    [transport]
  );

  const handlePreviewMove = useCallback(
    (e: { target: EventTarget | null; clientX: number; clientY: number; altKey: boolean }) => {
      lastPointerRef.current = { clientX: e.clientX, clientY: e.clientY };
      if (modeRef.current !== 'hover') return;
      const targetEl = e.target instanceof Element ? e.target : null;
      if (!targetEl) {
        hideTooltip(false);
        return;
      }

      const closestUnique = targetEl.closest('[data-unique-slug]');
      if (dismissedCardRef.current && dismissedCardRef.current === closestUnique && !e.altKey) {
        return;
      }
      dismissedCardRef.current = null;
      pendingHoverRef.current = null;

      // 1. Mechanism keyword hover
      const kwEl = targetEl.closest<HTMLElement>('[data-kw]');
      if (kwEl) {
        const kwText = kwEl.dataset.kw ?? '';
        const reqLang = langRef.current;
        const kwMap = keywordCacheRef.current[reqLang];
        if (kwMap) {
          const hit = lookupKeyword(kwMap, kwText);
          if (hit) {
            showKeywordEntry(hit, e, `kw:${reqLang}:${kwText}`);
            return;
          }
        } else if (kwText) {
          const cacheKey = `${reqLang}:${kwText}`;
          hideTooltip(false);
          pendingHoverRef.current = {
            kind: 'keyword',
            cacheKey,
            event: { clientX: e.clientX, clientY: e.clientY, altKey: e.altKey },
            lang: reqLang,
          };
          ensureKeywordsLoaded(reqLang, (loaded) => {
            const pend = pendingHoverRef.current;
            if (
              modeRef.current === 'hover' &&
              pend?.kind === 'keyword' &&
              pend.cacheKey === cacheKey &&
              langRef.current === reqLang
            ) {
              const hit = lookupKeyword(loaded, kwText);
              if (hit) showKeywordEntry(hit, pend.event, `kw:${cacheKey}`);
            }
          });
          return;
        }
      }

      // 2. Unique item card / inline unique link
      const uEl = targetEl.closest<HTMLElement>('[data-unique-slug]');
      if (uEl) {
        const slug = uEl.dataset.uniqueSlug ?? '';
        const reqLang = langRef.current;
        const cacheKey = `${reqLang}:${slug}`;
        const cached = uniqueCacheRef.current.get(cacheKey);
        if (cached) {
          showUniqueEntry(cached, e, `u:${cacheKey}`);
          return;
        }
        hideTooltip(false);
        pendingHoverRef.current = {
          kind: 'unique',
          cacheKey,
          event: { clientX: e.clientX, clientY: e.clientY, altKey: e.altKey },
          lang: reqLang,
        };
        if (slug && !uniquePendingRef.current.has(cacheKey)) {
          uniquePendingRef.current.add(cacheKey);
          transport
            .getUniqueDetail(slug, reqLang)
            .then((u) => {
              if (u && !(u as { error?: unknown }).error) {
                uniqueCacheRef.current.set(cacheKey, u as UniqueItemRecord);
                const pend = pendingHoverRef.current;
                if (
                  modeRef.current === 'hover' &&
                  pend?.kind === 'unique' &&
                  pend.cacheKey === cacheKey &&
                  langRef.current === reqLang
                ) {
                  showUniqueEntry(u as UniqueItemRecord, pend.event, `u:${cacheKey}`);
                }
              }
            })
            .catch(() => {})
            .finally(() => {
              uniquePendingRef.current.delete(cacheKey);
            });
        }
        return;
      }

      // 3. Skill link hover
      const skEl = targetEl.closest<HTMLElement>('[data-skill-slug],[data-preview-skill]');
      if (skEl) {
        const slug = skEl.dataset.skillSlug || skEl.dataset.previewSkill || '';
        const reqLang = langRef.current;
        const cacheKey = `${reqLang}:${slug}`;
        const cached = skillCacheRef.current.get(cacheKey);
        if (cached) {
          showSkillEntry(cached, e, `sk:${cacheKey}`);
          return;
        }
        hideTooltip(false);
        pendingHoverRef.current = {
          kind: 'skill',
          cacheKey,
          event: { clientX: e.clientX, clientY: e.clientY, altKey: e.altKey },
          lang: reqLang,
        };
        if (slug && !skillPendingRef.current.has(cacheKey)) {
          skillPendingRef.current.add(cacheKey);
          transport
            .getSkillDetail(slug, reqLang)
            .then((sk) => {
              if (sk && !(sk as { error?: unknown }).error) {
                skillCacheRef.current.set(cacheKey, sk as SkillDetailRecord);
                const pend = pendingHoverRef.current;
                if (
                  modeRef.current === 'hover' &&
                  pend?.kind === 'skill' &&
                  pend.cacheKey === cacheKey &&
                  langRef.current === reqLang
                ) {
                  showSkillEntry(sk as SkillDetailRecord, pend.event, `sk:${cacheKey}`);
                }
              }
            })
            .catch(() => {})
            .finally(() => {
              skillPendingRef.current.delete(cacheKey);
            });
        }
        return;
      }

      hideTooltip(false);
    },
    [ensureKeywordsLoaded, hideTooltip, showKeywordEntry, showSkillEntry, showUniqueEntry, transport]
  );

  // Sync root panel DOM visibility & positioning whenever rootEntry commits
  useLayoutEffect(() => {
    const el = rootPanelRef.current;
    if (!el) return;
    if (!rootEntry) {
      el.style.display = 'none';
      return;
    }
    el.style.display = 'block';
    el.scrollTop = 0;

    if (openedByStoreRef.current) {
      const rect = lastAnchorRectRef.current;
      if (rect) {
        fitPreview(el, rect.right + 12, rect.top);
      } else {
        const w = el.offsetWidth || 360;
        fitPreview(el, Math.max(24, (window.innerWidth - w) / 2), 96);
      }
      return;
    }

    if (modeRef.current === 'hover' && lastPointerRef.current) {
      moveTooltipToPointer(el, lastPointerRef.current);
    } else {
      fitPreview(el, el.offsetLeft || 16, el.offsetTop || 16);
    }
  }, [rootEntry]);

  // Pre-warm hover keywords for current language
  useEffect(() => {
    ensureKeywordsLoaded(lang);
  }, [lang, ensureKeywordsLoaded]);

  // Bridge explicit useAppStore.hoverEntity calls into the upstream panel
  useEffect(() => {
    if (!hoverEntity) {
      if (openedByStoreRef.current) {
        hideTooltip(false);
      }
      return;
    }

    let cancelled = false;
    openedByStoreRef.current = true;
    lastAnchorRectRef.current = hoverEntity.anchorRect ?? null;
    pendingHoverRef.current = null;
    trimChildren(0);

    const nextMode: PreviewMode = hoverEntity.pinned === false ? 'hover' : 'pinned';
    modeRef.current = nextMode;
    setMode(nextMode);

    if (hoverEntity.kind === 'unique') {
      const cacheKey = `${lang}:${hoverEntity.id}`;
      activeKeyRef.current = `u:${cacheKey}`;
      const cached = uniqueCacheRef.current.get(cacheKey);
      if (cached) {
        setRootEntry({ kind: 'unique', key: `u:${cacheKey}`, data: cached });
        return;
      }
      if (hoverEntity.payload && Object.keys(hoverEntity.payload).length > 0) {
        setRootEntry({
          kind: 'unique',
          key: `u:${cacheKey}`,
          data: hoverEntity.payload as UniqueItemRecord,
        });
      }
      transport
        .getUniqueDetail(hoverEntity.id, lang)
        .then((data) => {
          if (cancelled || !data) return;
          uniqueCacheRef.current.set(cacheKey, data as UniqueItemRecord);
          setRootEntry({
            kind: 'unique',
            key: `u:${cacheKey}`,
            data: data as UniqueItemRecord,
          });
        })
        .catch((err) => {
          if (cancelled) return;
          setRootEntry({
            kind: 'generic',
            key: `err:${cacheKey}`,
            entity: hoverEntity,
            detail: null,
            loading: false,
            error: err instanceof Error ? err.message : t('previewError'),
          });
        });
      return () => {
        cancelled = true;
      };
    }

    if (hoverEntity.kind === 'skill') {
      const cacheKey = `${lang}:${hoverEntity.id}`;
      activeKeyRef.current = `sk:${cacheKey}`;
      const cached = skillCacheRef.current.get(cacheKey);
      if (cached) {
        setRootEntry({ kind: 'skill', key: `sk:${cacheKey}`, data: cached });
        return;
      }
      transport
        .getSkillDetail(hoverEntity.id, lang)
        .then((data) => {
          if (cancelled || !data) return;
          skillCacheRef.current.set(cacheKey, data as SkillDetailRecord);
          setRootEntry({
            kind: 'skill',
            key: `sk:${cacheKey}`,
            data: data as SkillDetailRecord,
          });
        })
        .catch((err) => {
          if (cancelled) return;
          setRootEntry({
            kind: 'generic',
            key: `err:${cacheKey}`,
            entity: hoverEntity,
            detail: null,
            loading: false,
            error: err instanceof Error ? err.message : t('previewError'),
          });
        });
      return () => {
        cancelled = true;
      };
    }

    if (hoverEntity.kind === 'keyword') {
      const cacheKey = `${lang}:${hoverEntity.id}`;
      activeKeyRef.current = `kw:${cacheKey}`;
      ensureKeywordsLoaded(lang, (map) => {
        if (cancelled) return;
        const found = lookupKeyword(map, hoverEntity.id, hoverEntity.label);
        if (found) {
          setRootEntry({ kind: 'keyword', key: `kw:${cacheKey}`, data: found });
        } else {
          setRootEntry({
            kind: 'generic',
            key: `g:${cacheKey}`,
            entity: hoverEntity,
            detail: hoverEntity.payload ?? null,
            loading: false,
            error: null,
          });
        }
      });
      return () => {
        cancelled = true;
      };
    }

    activeKeyRef.current = `g:${hoverEntity.kind}:${hoverEntity.id}`;
    setRootEntry({
      kind: 'generic',
      key: activeKeyRef.current,
      entity: hoverEntity,
      detail: hoverEntity.payload ?? null,
      loading: false,
      error: null,
    });

    return () => {
      cancelled = true;
    };
  }, [hoverEntity, lang, transport, t, ensureKeywordsLoaded, hideTooltip, trimChildren]);

  const placeChildPanel = useCallback((panel: HTMLElement, parent: HTMLElement, target: HTMLElement) => {
    if (panel.classList.contains('repositioned')) {
      fitPreview(panel, panel.offsetLeft, panel.offsetTop);
      return;
    }
    const allPanels: HTMLElement[] = [];
    if (rootPanelRef.current) allPanels.push(rootPanelRef.current);
    for (const c of childrenRef.current) {
      const el = childPanelRefs.current.get(c.id);
      if (el && el !== panel) allPanels.push(el);
    }
    const rect = parent.getBoundingClientRect();
    const width = panel.offsetWidth || 340;
    const positions = [rect.right + 8, rect.left - width - 8];
    const free = positions.find(
      (x) =>
        x >= 8 &&
        x + width <= window.innerWidth - 8 &&
        allPanels.every((p) => {
          const r = p.getBoundingClientRect();
          return x >= r.right || x + width <= r.left;
        })
    );
    const anchor = target.getBoundingClientRect();
    if (free !== undefined) {
      fitPreview(panel, free, anchor.top - 36);
      return;
    }
    if (anchor.right + width + 16 <= window.innerWidth) {
      fitPreview(panel, anchor.right + 8, anchor.top - 36);
      return;
    }
    if (anchor.left >= width + 16) {
      fitPreview(panel, anchor.left - width - 8, anchor.top - 36);
      return;
    }
    const above = anchor.top > window.innerHeight - anchor.bottom;
    const room = (above ? anchor.top : window.innerHeight - anchor.bottom) - 16;
    panel.style.maxHeight = `${Math.max(100, room)}px`;
    fitPreview(panel, rect.left, above ? anchor.top - (panel.offsetHeight || 160) - 8 : anchor.bottom + 8);
  }, []);

  // Position newly added/updated child panels
  useLayoutEffect(() => {
    for (const child of children) {
      const panel = childPanelRefs.current.get(child.id);
      const parent =
        child.parentDepth === 0
          ? rootPanelRef.current
          : (() => {
              const p = children.find((c) => c.depth === child.parentDepth);
              return p ? childPanelRefs.current.get(p.id) ?? null : null;
            })();
      if (panel && parent && child.triggerEl) {
        panel.style.display = 'block';
        placeChildPanel(panel, parent, child.triggerEl);
      }
    }
  }, [children, placeChildPanel]);

  const openChildPreview = useCallback(
    (target: HTMLElement, parentDepth: number) => {
      if (!target.isConnected || modeRef.current === 'hover') return;
      const depth = parentDepth + 1;
      trimChildren(parentDepth);
      target.classList.add('preview-active');
      const id = ++childIdSeqRef.current;

      const skillSlug = target.dataset.previewSkill;
      if (!skillSlug) {
        const kwKey = target.dataset.kw ?? '';
        const kw = lookupKeyword(keywordCacheRef.current[langRef.current], kwKey);
        if (!kw) return;
        setChildren((prev) => [
          ...prev.slice(0, parentDepth),
          {
            id,
            depth,
            parentDepth,
            kind: 'keyword',
            label: kw.name,
            keyword: kw,
            triggerEl: target,
          },
        ]);
        return;
      }

      const reqLang = langRef.current;
      const key = `${reqLang}:${skillSlug}`;
      const cached = skillCacheRef.current.get(key);
      if (cached) {
        setChildren((prev) => [
          ...prev.slice(0, parentDepth),
          {
            id,
            depth,
            parentDepth,
            kind: 'skill',
            label: String(cached.name ?? target.textContent ?? skillSlug),
            skill: cached,
            triggerEl: target,
          },
        ]);
        return;
      }

      setChildren((prev) => [
        ...prev.slice(0, parentDepth),
        {
          id,
          depth,
          parentDepth,
          kind: 'skill',
          loading: true,
          label: target.textContent ?? skillSlug,
          triggerEl: target,
        },
      ]);

      transport
        .getSkillDetail(skillSlug, reqLang)
        .then((sk) => {
          if (!sk || (sk as { error?: unknown }).error) throw new Error('missing');
          const detail = sk as SkillDetailRecord;
          skillCacheRef.current.set(key, detail);
          setChildren((prev) =>
            prev.map((c) =>
              c.id === id ? { ...c, loading: false, skill: detail, label: String(detail.name ?? c.label) } : c
            )
          );
        })
        .catch(() => {
          target.classList.remove('preview-active');
          setChildren((prev) =>
            prev.map((c) => (c.id === id ? { ...c, loading: false, error: t('previewError') } : c))
          );
        });
    },
    [t, transport, trimChildren]
  );

  // Global upstream event delegation
  useEffect(() => {
    const onScroll = (e: Event) => {
      if (modeRef.current !== 'hover') return;
      const el = rootPanelRef.current;
      if (e.target === el || (e.target instanceof Node && el?.contains(e.target))) return;
      hideTooltip(false);
    };

    const onDocMouseLeave = () => {
      lastPointerRef.current = null;
      dismissedCardRef.current = null;
      if (modeRef.current === 'hover') hideTooltip(false);
    };

    const onMouseMove = (e: MouseEvent) => {
      handlePreviewMove(e);
    };

    const onMouseOver = (e: MouseEvent) => {
      if (modeRef.current === 'hover' || dragRef.current) return;
      clearChildTimer();
      const targetEl = e.target instanceof Element ? e.target : null;
      if (!targetEl) return;
      const parentPanel = targetEl.closest<HTMLElement>('.item-preview');
      if (!parentPanel) return;
      const parentDepth = Number(parentPanel.dataset.previewDepth ?? -1);
      if (parentDepth < 0 || parentDepth >= 2) return;
      const trigger = targetEl.closest<HTMLElement>('[data-kw],[data-preview-skill]');
      if (!trigger || trigger.classList.contains('preview-active')) return;
      childTimerRef.current = window.setTimeout(() => {
        openChildPreview(trigger, parentDepth);
      }, 110);
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && modeRef.current !== 'hover') {
        e.preventDefault();
        e.stopImmediatePropagation();
        dismissPreview();
        return;
      }
      if (e.key === 'Alt' && !e.repeat && modeRef.current === 'hover' && lastPointerRef.current) {
        const { clientX, clientY } = lastPointerRef.current;
        const target =
          typeof document.elementFromPoint === 'function'
            ? document.elementFromPoint(clientX, clientY)
            : null;
        if (!target?.closest('[data-unique-slug]')) return;
        e.preventDefault();
        dismissedCardRef.current = null;
        if (activeKeyRef.current.startsWith('u:') && rootPanelRef.current?.style.display !== 'none') {
          holdPreview();
        } else {
          handlePreviewMove({ target, clientX, clientY, altKey: true });
        }
      }
    };

    const onKeyUp = (e: KeyboardEvent) => {
      if (e.key !== 'Alt') return;
      if (
        modeRef.current === 'held' ||
        (pendingHoverRef.current?.kind === 'unique' && pendingHoverRef.current.event.altKey)
      ) {
        dismissPreview();
      }
    };

    const onWindowBlur = () => {
      endPreviewDrag();
      lastPointerRef.current = null;
      if (modeRef.current !== 'pinned') hideTooltip(false);
    };

    const onClick = (e: MouseEvent) => {
      const targetEl = e.target instanceof Element ? e.target : null;
      if (!targetEl) return;
      const closeBtn = targetEl.closest<HTMLElement>('.preview-close');
      if (closeBtn) {
        const panel = closeBtn.closest<HTMLElement>('.item-preview');
        const depth = Number(panel?.dataset.previewDepth ?? 0);
        if (depth > 0) {
          trimChildren(depth - 1);
        } else {
          dismissPreview();
        }
        return;
      }
      if (
        !draggedPreviewRef.current &&
        modeRef.current === 'held' &&
        e.altKey &&
        targetEl.closest('.item-preview')
      ) {
        modeRef.current = 'pinned';
        setMode('pinned');
        rootPanelRef.current?.classList.add('pinned');
      }
    };

    const onPointerDown = (e: PointerEvent) => {
      if (!e.isPrimary || e.button !== 0) return;
      draggedPreviewRef.current = false;
      const targetEl = e.target instanceof Element ? e.target : null;
      if (!targetEl || targetEl.closest('.preview-close')) return;
      const panel = targetEl.closest<HTMLElement>('.item-preview.interactive');
      if (!panel || !targetEl.closest('.tt-u-hdr,.tt-kw-hdr,.tt-skill-hdr')) return;
      e.preventDefault();
      clearChildTimer();
      const rect = panel.getBoundingClientRect();
      dragRef.current = {
        panel,
        id: e.pointerId,
        x: e.clientX,
        y: e.clientY,
        left: rect.left,
        top: rect.top,
      };
      try {
        panel.setPointerCapture(e.pointerId);
      } catch {
        // Ignore capture failures in synthetic environments
      }
      panel.classList.add('dragging');
    };

    const onPointerMove = (e: PointerEvent) => {
      const drag = dragRef.current;
      if (!drag || e.pointerId !== drag.id) return;
      const dx = e.clientX - drag.x;
      const dy = e.clientY - drag.y;
      if (!draggedPreviewRef.current) {
        if (Math.hypot(dx, dy) < 4) return;
        draggedPreviewRef.current = true;
        drag.panel.classList.add('repositioned');
        if (rootPanelRef.current) {
          rootPanelRef.current.style.zIndex = rootPanelRef.current === drag.panel ? '10000' : '';
        }
        childPanelRefs.current.forEach((p) => {
          p.style.zIndex = p === drag.panel ? '10000' : '';
        });
      }
      fitPreview(drag.panel, drag.left + dx, drag.top + dy);
    };

    const onPointerEnd = (e: PointerEvent) => {
      if (dragRef.current?.id === e.pointerId) endPreviewDrag();
    };

    const onResize = () => {
      if (modeRef.current === 'hover') {
        hideTooltip(false);
        return;
      }
      const rootEl = rootPanelRef.current;
      if (rootEl) fitPreview(rootEl, rootEl.offsetLeft, rootEl.offsetTop);
      for (const child of childrenRef.current) {
        const panel = childPanelRefs.current.get(child.id);
        const parent =
          child.parentDepth === 0
            ? rootEl
            : (() => {
                const p = childrenRef.current.find((c) => c.depth === child.parentDepth);
                return p ? childPanelRefs.current.get(p.id) ?? null : null;
              })();
        if (panel && parent && child.triggerEl) {
          panel.style.maxHeight = '';
          placeChildPanel(panel, parent, child.triggerEl);
        }
      }
    };

    document.addEventListener('scroll', onScroll, true);
    document.addEventListener('mouseleave', onDocMouseLeave);
    document.addEventListener('mousemove', onMouseMove);
    document.addEventListener('mouseover', onMouseOver);
    document.addEventListener('keydown', onKeyDown, true);
    document.addEventListener('keyup', onKeyUp, true);
    document.addEventListener('click', onClick);
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('pointermove', onPointerMove);
    document.addEventListener('pointerup', onPointerEnd);
    document.addEventListener('pointercancel', onPointerEnd);
    document.addEventListener('lostpointercapture', onPointerEnd);
    window.addEventListener('blur', onWindowBlur);
    window.addEventListener('resize', onResize);

    return () => {
      clearChildTimer();
      document.removeEventListener('scroll', onScroll, true);
      document.removeEventListener('mouseleave', onDocMouseLeave);
      document.removeEventListener('mousemove', onMouseMove);
      document.removeEventListener('mouseover', onMouseOver);
      document.removeEventListener('keydown', onKeyDown, true);
      document.removeEventListener('keyup', onKeyUp, true);
      document.removeEventListener('click', onClick);
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('pointermove', onPointerMove);
      document.removeEventListener('pointerup', onPointerEnd);
      document.removeEventListener('pointercancel', onPointerEnd);
      document.removeEventListener('lostpointercapture', onPointerEnd);
      window.removeEventListener('blur', onWindowBlur);
      window.removeEventListener('resize', onResize);
    };
  }, [
    clearChildTimer,
    dismissPreview,
    endPreviewDrag,
    handlePreviewMove,
    hideTooltip,
    holdPreview,
    openChildPreview,
    placeChildPanel,
    trimChildren,
  ]);

  const kwMap = keywordCacheRef.current[lang];

  const renderSkillContent = (sk: SkillDetailRecord, interactive: boolean) => {
    const iconSrc = sk.icon_web_path ? transport.assetUrl(String(sk.icon_web_path)) : '';
    const sections: ReactNode[] = [];
    const tagsNode = renderPreviewTerms(sk.tags, undefined, kwMap, '', interactive);
    if (tagsNode) sections.push(<div key="tags">{tagsNode}</div>);
    const props = readStringArray(sk.properties);
    if (props.length) {
      sections.push(
        <div key="props">
          {props.map((line, i) => (
            <Fragment key={i}>
              {i > 0 && <br />}
              {renderPreviewTerms(line, undefined, kwMap, '', interactive)}
            </Fragment>
          ))}
        </div>
      );
    }
    if (sk.requirements) {
      sections.push(<div key="req">{String(sk.requirements)}</div>);
    }
    if (sk.description) {
      sections.push(
        <div key="desc">
          {renderPreviewTerms(sk.description, undefined, kwMap, '', interactive)}
        </div>
      );
    }
    const mods = readStringArray(sk.explicit_mods);
    if (mods.length) {
      sections.push(
        <div key="mods" className="tt-u-mod">
          {mods.map((line, i) => (
            <Fragment key={i}>
              {i > 0 && <br />}
              {renderPreviewTerms(line, undefined, kwMap, '', interactive)}
            </Fragment>
          ))}
        </div>
      );
    }
    const qMods = readStringArray(sk.quality_mods);
    if (qMods.length) {
      sections.push(
        <div key="qual">
          {t('qualityLabel')}
          {qMods.map((line, i) => (
            <Fragment key={i}>
              {i > 0 && <br />}
              {renderPreviewTerms(line, undefined, kwMap, '', interactive)}
            </Fragment>
          ))}
        </div>
      );
    }

    return (
      <>
        <div className="tt-skill-hdr">
          {iconSrc && <img src={iconSrc} alt="" />}
          <div>
            <div className="tt-skill-name">{String(sk.name ?? '')}</div>
            <div className="tt-skill-type">{String(sk.type_line || sk.category || '')}</div>
          </div>
        </div>
        <div className="tt-skill-body">
          {sections.map((section, i) => (
            <Fragment key={i}>
              {i > 0 && <div className="tt-u-sep" />}
              {section}
            </Fragment>
          ))}
        </div>
      </>
    );
  };

  const renderUniqueContent = (u: UniqueItemRecord) => {
    const cultMods = readStringArray(u.cultivated_mods);
    const affCount = readStringArray(u.affinity_mods).length;
    const excCount = readStringArray(u.exclusive_mods).length;
    const tags = readStringArray(u.custom_tags);
    const extraParts: string[] = [];
    if (affCount) extraParts.push(`Affinities Mods (${affCount})`);
    if (excCount) extraParts.push(`Exclusive Mods (${excCount})`);
    const hintText =
      mode === 'pinned' ? t('previewPinned') : mode === 'held' ? t('previewHeld') : holdHintText;

    return (
      <>
        <UniqueCardMarkup item={u} detail={false} />
        <div className="tt-u-body">
          {cultMods.length > 0 && (
            <div className="tt-u-cult">
              <div className="tt-u-cult-title">Cultivated</div>
              {cultMods.map((m, i) => (
                <div key={i} className="tt-u-cult-mod">
                  {renderPreviewTerms(m, u.granted_skills, kwMap, '')}
                </div>
              ))}
            </div>
          )}
          {extraParts.length > 0 && <div className="tt-u-extra">+ {extraParts.join(' · ')}</div>}
          {tags.length > 0 && (
            <div style={{ marginTop: 6 }}>
              {tags.map((tag) => (
                <span
                  key={tag}
                  className="tag-pill"
                  style={{
                    color: 'var(--gold, var(--accent-bronze))',
                    borderColor: 'var(--gold, var(--accent-bronze))',
                  }}
                >
                  {tag}
                </span>
              ))}
            </div>
          )}
          <div className="tt-u-foot">
            <span className="preview-hint">{hintText}</span>
          </div>
        </div>
      </>
    );
  };

  const rootClassName = [
    'item-preview',
    mode !== 'hover' ? 'interactive' : '',
    mode === 'pinned' ? 'pinned' : '',
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <FloatingPortal>
      <div
        ref={rootPanelRef}
        className={rootClassName}
        data-preview-depth="0"
        style={{ display: 'none' }}
        role={mode === 'pinned' ? 'dialog' : 'tooltip'}
      >
        {mode === 'pinned' && rootEntry && (
          <button
            type="button"
            className="preview-close"
            aria-label={t('previewClose')}
          >
            ×
          </button>
        )}

        {rootEntry?.kind === 'unique' && renderUniqueContent(rootEntry.data)}

        {rootEntry?.kind === 'skill' && renderSkillContent(rootEntry.data, true)}

        {rootEntry?.kind === 'keyword' && (
          <>
            <div className="tt-kw-hdr">{rootEntry.data.name}</div>
            <div className="tt-kw-body">
              {mode === 'hover'
                ? rootEntry.data.description
                : renderPreviewTerms(rootEntry.data.description, undefined, kwMap, rootEntry.data.name)}
            </div>
          </>
        )}

        {rootEntry?.kind === 'generic' && (
          <>
            <div className="tt-kw-hdr">
              {String(
                rootEntry.detail?.name ??
                  rootEntry.detail?.title ??
                  rootEntry.entity.label ??
                  rootEntry.entity.id
              )}
            </div>
            <div className="tt-kw-body">
              {rootEntry.error
                ? rootEntry.error
                : String(
                    rootEntry.detail?.description ??
                      rootEntry.detail?.desc ??
                      rootEntry.detail?.text ??
                      rootEntry.entity.id
                  )}
            </div>
          </>
        )}
      </div>

      {children.map((child) => {
        const allowNested = child.depth < 2;
        return (
          <div
            key={child.id}
            ref={(el) => {
              if (el) childPanelRefs.current.set(child.id, el);
              else childPanelRefs.current.delete(child.id);
            }}
            className="item-preview interactive"
            data-preview-depth={String(child.depth)}
            style={{ display: 'block' }}
          >
            <button
              type="button"
              className="preview-close"
              aria-label={t('previewClose')}
            >
              ×
            </button>

            {child.error ? (
              <div className="tt-kw-hdr">{child.error}</div>
            ) : child.loading ? (
              <div className="tt-skill-hdr">{child.label} …</div>
            ) : child.kind === 'keyword' && child.keyword ? (
              <>
                <div className="tt-kw-hdr">{child.keyword.name}</div>
                <div className="tt-kw-body">
                  {renderPreviewTerms(
                    child.keyword.description,
                    undefined,
                    kwMap,
                    child.keyword.name,
                    allowNested
                  )}
                </div>
              </>
            ) : child.kind === 'skill' && child.skill ? (
              renderSkillContent(child.skill, allowNested)
            ) : null}
          </div>
        );
      })}
    </FloatingPortal>
  );
}
