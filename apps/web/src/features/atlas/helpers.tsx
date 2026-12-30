import { useEffect, useState } from 'react';
import type { Lang } from '@p2f/types';

export type AtlasRecord = Record<string, unknown>;

export function tx(lang: Lang, zh: string, tw: string, en: string): string {
  if (lang === 'en') return en;
  if (lang === 'tw') return tw;
  return zh;
}

/**
 * Extracts row arrays from arbitrary backend payload shapes:
 * plain arrays, `{ items }`, `{ rows }`, `{ results }`, or `{ payload }`.
 */
export function extractItems<T = AtlasRecord>(raw: unknown): T[] {
  if (Array.isArray(raw)) return raw as T[];
  if (!raw || typeof raw !== 'object') return [];
  const obj = raw as Record<string, unknown>;
  for (const key of ['items', 'rows', 'results', 'payload', 'data']) {
    const candidate = obj[key];
    if (Array.isArray(candidate)) return candidate as T[];
    if (candidate && typeof candidate === 'object') {
      const nested = candidate as Record<string, unknown>;
      for (const nKey of ['items', 'rows', 'results']) {
        if (Array.isArray(nested[nKey])) return nested[nKey] as T[];
      }
    }
  }
  return [];
}

export function extractTotal(raw: unknown, fallback: number): number {
  if (!raw || typeof raw !== 'object') return fallback;
  const obj = raw as Record<string, unknown>;
  for (const key of ['total', 'matched_count', 'matched_raw_rows', 'count']) {
    const val = obj[key];
    if (typeof val === 'number' && Number.isFinite(val)) return val;
  }
  return fallback;
}

export function extractGrouped(raw: unknown, fallback: number): number {
  if (!raw || typeof raw !== 'object') return fallback;
  const obj = raw as Record<string, unknown>;
  for (const key of ['grouped', 'grouped_count']) {
    const val = obj[key];
    if (typeof val === 'number' && Number.isFinite(val)) return val;
  }
  return fallback;
}

export function extractArrayField<T = string>(raw: unknown, key: string): T[] {
  if (!raw || typeof raw !== 'object') return [];
  const val = (raw as Record<string, unknown>)[key];
  return Array.isArray(val) ? (val as T[]) : [];
}

export function str(val: unknown): string {
  if (val === null || val === undefined) return '';
  return String(val);
}

export function strArr(val: unknown): string[] {
  if (!Array.isArray(val)) return [];
  return val.map((v) => String(v ?? '')).filter(Boolean);
}

export function optNum(val: unknown): number | null {
  if (typeof val === 'number' && Number.isFinite(val)) return val;
  if (typeof val === 'string' && val.trim() !== '') {
    const parsed = Number(val);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

export function splitKeywords(input: string): string[] {
  return input
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);
}

export function matchesKeywords(haystack: string, keywords: string[]): boolean {
  if (!keywords.length) return true;
  const low = haystack.toLowerCase();
  return keywords.every((kw) => low.includes(kw));
}

export function useDebouncedValue<T>(value: T, delayMs: number): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const id = window.setTimeout(() => setDebounced(value), delayMs);
    return () => window.clearTimeout(id);
  }, [value, delayMs]);
  return debounced;
}

/* ==================== Minimal 1.5px-stroke SVG Icons ==================== */
interface IconProps {
  size?: number;
}

function Svg({ size = 14, children }: IconProps & { children: React.ReactNode }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {children}
    </svg>
  );
}

export function IconSearch(props: IconProps) {
  return (
    <Svg {...props}>
      <circle cx="11" cy="11" r="7" />
      <path d="m20 20-3.5-3.5" />
    </Svg>
  );
}

export function IconBack(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="m15 18-6-6 6-6" />
    </Svg>
  );
}

export function IconClose(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M18 6 6 18" />
      <path d="m6 6 12 12" />
    </Svg>
  );
}

export function IconExternal(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M14 4h6v6" />
      <path d="M10 14 20 4" />
      <path d="M20 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1h5" />
    </Svg>
  );
}

export function IconSave(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z" />
      <path d="M17 21v-8H7v8" />
      <path d="M7 3v5h8" />
    </Svg>
  );
}

export function IconReset(props: IconProps) {
  return (
    <Svg {...props}>
      <path d="M3 12a9 9 0 1 0 3-6.7L3 8" />
      <path d="M3 3v5h5" />
    </Svg>
  );
}

export function IconCalc(props: IconProps) {
  return (
    <Svg {...props}>
      <rect x="4" y="2" width="16" height="20" rx="2" />
      <path d="M8 6h8" />
      <path d="M8 10h2" />
      <path d="M14 10h2" />
      <path d="M8 14h2" />
      <path d="M14 14h2" />
      <path d="M8 18h8" />
    </Svg>
  );
}

/* ==================== Shared Skeletal / Empty / Error States ==================== */
export function SkeletonRows({ count = 6 }: { count?: number }) {
  const widths = ['68%', '82%', '54%', '74%', '62%', '79%'];
  return (
    <div className="p2f-atlas-skeleton-list" aria-busy="true">
      {Array.from({ length: count }).map((_, i) => (
        <div key={i} className="p2f-atlas-skel-row">
          <div
            className="p2f-atlas-skel-block"
            style={{ width: 38, height: 38, flexShrink: 0 }}
          />
          <div style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: 6 }}>
            <div
              className="p2f-atlas-skel-block"
              style={{ height: 12, width: widths[i % widths.length] }}
            />
            <div
              className="p2f-atlas-skel-block"
              style={{ height: 10, width: `${32 + ((i * 17) % 36)}%` }}
            />
          </div>
        </div>
      ))}
    </div>
  );
}

export function EmptyState({
  title,
  description,
  action,
}: {
  title: string;
  description?: string;
  action?: React.ReactNode;
}) {
  return (
    <div className="p2f-atlas-empty">
      <div className="p2f-atlas-empty-title">{title}</div>
      {description && <div className="p2f-atlas-empty-desc">{description}</div>}
      {action && <div style={{ marginTop: 6 }}>{action}</div>}
    </div>
  );
}

export function ErrorBanner({
  message,
  retryLabel,
  onRetry,
}: {
  message: string;
  retryLabel?: string;
  onRetry?: () => void;
}) {
  return (
    <div className="p2f-atlas-error" role="alert">
      <span style={{ minWidth: 0, overflowWrap: 'anywhere' }}>{message}</span>
      {onRetry && retryLabel && (
        <button type="button" className="p2f-atlas-btn p2f-atlas-btn-danger" onClick={onRetry}>
          {retryLabel}
        </button>
      )}
    </div>
  );
}
