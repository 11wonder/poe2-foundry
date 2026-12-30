import type { TimelessInspectPayload, TimelessTradeUrlPayload } from '@p2f/types';
import { optNumber, optString, splitQueryKeywords } from '../features/atlas/queryBuilders.js';

const ARRAY_STRING_FIELDS = new Set([
  'keywords',
  'exclude_keywords',
  'tags',
  'emotions',
]);

const OPTIONAL_STRING_FIELDS = new Set([
  'tab',
  'item_class',
  'custom_tag',
  'category',
  'category_group',
  'source',
  'affix_type',
  'tag',
  'mod_family',
  'group',
  'gem_color',
  'mod_type',
  'slot',
  'node_type',
  'area',
  'act',
  'section',
  'tag_filter',
  'goal',
]);

const OPTIONAL_NUMBER_FIELDS = new Set([
  'max_ilvl',
  'min_number',
  'min_req_level',
  'max_req_level',
  'min_level',
  'max_level',
  'level',
  'max_spirit',
  'min_spirit',
]);

/**
 * Transport-layer normalizer for catalog search queries so callers cannot send
 * raw strings for `Vec<String>` fields or `""` for optional filters/numbers.
 */
export function normalizeCatalogQuery(
  kind: string,
  query: Record<string, unknown>
): Record<string, unknown> {
  const isKeywordLookup = kind.trim().toLowerCase() === 'keywords';
  const out: Record<string, unknown> = {};

  for (const [key, value] of Object.entries(query)) {
    if (value === undefined) continue;

    if (!isKeywordLookup && ARRAY_STRING_FIELDS.has(key)) {
      if (Array.isArray(value)) {
        out[key] = value
          .map((item) => String(item ?? '').trim())
          .filter(Boolean);
      } else if (typeof value === 'string') {
        out[key] = splitQueryKeywords(value);
      } else if (value === null) {
        out[key] = [];
      } else {
        out[key] = value;
      }
      continue;
    }

    if (OPTIONAL_STRING_FIELDS.has(key)) {
      if (typeof value === 'string') {
        const cleaned = optString(value);
        if (cleaned !== undefined) out[key] = cleaned;
      } else if (value !== null) {
        out[key] = value;
      }
      continue;
    }

    if (OPTIONAL_NUMBER_FIELDS.has(key)) {
      if (typeof value === 'string' || typeof value === 'number') {
        const parsed = optNumber(value);
        if (parsed !== undefined) out[key] = parsed;
      } else if (value !== null) {
        out[key] = value;
      }
      continue;
    }

    out[key] = value;
  }

  return out;
}

/**
 * Maps timeless jewel key strings (e.g. `"undying_hate"`, `"heroic_tragedy"`)
 * or numeric values to the Rust `u32` jewel type id (`7` or `6`).
 */
export function parseJewelTypeId(raw: string | number | undefined): number {
  if (typeof raw === 'number' && Number.isFinite(raw)) return Math.trunc(raw);
  if (typeof raw === 'string') {
    const trimmed = raw.trim().toLowerCase();
    if (/^\d+$/.test(trimmed)) return Number(trimmed);
    if (/heroic|tragedy/.test(trimmed)) return 6;
    if (/undying|hate/.test(trimmed)) return 7;
  }
  return 7;
}

/**
 * Normalizes `TimelessInspectPayload` to canonical Rust `InspectRequest` fields
 * (without duplicate camelCase + snake_case alias keys).
 */
export function normalizeTimelessInspectPayload(
  payload: TimelessInspectPayload & {
    override1?: string;
    override2?: string;
  }
): Record<string, unknown> {
  const overrides = Array.isArray(payload.desecratedOverrides)
    ? payload.desecratedOverrides
    : [];
  const override1 =
    payload.override1 !== undefined
      ? String(payload.override1)
      : overrides[0] !== undefined
        ? String(overrides[0])
        : '';
  const override2 =
    payload.override2 !== undefined
      ? String(payload.override2)
      : overrides[1] !== undefined
        ? String(overrides[1])
        : '';

  return {
    jewel_type: parseJewelTypeId(payload.jewelType),
    seed: Number(payload.seed),
    socket_id: Number(payload.socketId),
    conqueror: payload.conqueror ?? '',
    override1,
    override2,
    lang: payload.lang,
  };
}

/**
 * Normalizes sweep payloads (including those emitted by `@p2f/ui-canvas`'s
 * `TimelessSweepClient`) to canonical Rust `SweepRequest` fields.
 */
export function normalizeTimelessSweepPayload(
  payload: Record<string, unknown>
): Record<string, unknown> {
  const rawTargets =
    payload.targets && typeof payload.targets === 'object' && !Array.isArray(payload.targets)
      ? (payload.targets as Record<string, unknown>)
      : undefined;

  const targetIds = Array.isArray(payload.target_ids ?? payload.targetIds)
    ? ((payload.target_ids ?? payload.targetIds) as unknown[])
        .map((v) => String(v ?? '').trim())
        .filter(Boolean)
    : rawTargets
      ? Object.keys(rawTargets)
      : [];

  const rawPerIdMin =
    payload.per_id_min ?? payload.perIdMin ?? rawTargets ?? undefined;
  const perIdMin: Record<string, number> = {};
  if (rawPerIdMin && typeof rawPerIdMin === 'object' && !Array.isArray(rawPerIdMin)) {
    for (const [key, value] of Object.entries(rawPerIdMin as Record<string, unknown>)) {
      const n = Number(value);
      if (Number.isFinite(n) && n >= 0) perIdMin[key] = Math.trunc(n);
    }
  }

  const socketIds = Array.isArray(payload.socketIds ?? payload.socket_ids)
    ? ((payload.socketIds ?? payload.socket_ids) as unknown[])
    : [];
  const socketId = Number(
    payload.socket_id ?? payload.socketId ?? socketIds[0] ?? 0
  );

  const seedStart = optNumber(
    (payload.seed_start ?? payload.seedStart ?? payload.seedMin) as
      | string
      | number
      | undefined
  );
  const seedEnd = optNumber(
    (payload.seed_end ?? payload.seedEnd ?? payload.seedMax) as
      | string
      | number
      | undefined
  );
  const maxResults = optNumber(
    (payload.max_results ?? payload.maxResults) as string | number | undefined
  );

  const out: Record<string, unknown> = {
    jewel_type: parseJewelTypeId(
      (payload.jewel_type ?? payload.jewelType) as string | number | undefined
    ),
    socket_id: Number.isFinite(socketId) ? Math.trunc(socketId) : 0,
    conqueror: typeof payload.conqueror === 'string' ? payload.conqueror : '',
    override1: typeof payload.override1 === 'string' ? payload.override1 : '',
    override2: typeof payload.override2 === 'string' ? payload.override2 : '',
    target_ids: targetIds,
    min_total: Math.max(
      1,
      Math.trunc(
        optNumber((payload.min_total ?? payload.minTotal) as string | number | undefined) ?? 1
      )
    ),
    per_id_min: perIdMin,
  };

  if (seedStart !== undefined) out.seed_start = Math.trunc(seedStart);
  if (seedEnd !== undefined) out.seed_end = Math.trunc(seedEnd);
  if (maxResults !== undefined) out.max_results = Math.max(1, Math.trunc(maxResults));

  return out;
}

/**
 * Normalizes `TimelessTradeUrlPayload` to canonical Rust `TradeUrlRequest` fields.
 */
export function normalizeTimelessTradeUrlPayload(
  payload: TimelessTradeUrlPayload & { buyoutOnly?: boolean; batchSize?: number }
): Record<string, unknown> {
  const out: Record<string, unknown> = {
    jewel_type: parseJewelTypeId(payload.jewelType),
    seeds: Array.isArray(payload.seeds)
      ? payload.seeds.map((s) => Math.trunc(Number(s))).filter(Number.isFinite)
      : [],
    conqueror: payload.conqueror ?? '',
    league: payload.league ?? '',
    buyout_only: payload.buyoutOnly ?? true,
    server: payload.server,
  };
  if (typeof payload.batchSize === 'number' && Number.isFinite(payload.batchSize)) {
    out.batch_size = Math.max(1, Math.trunc(payload.batchSize));
  }
  return out;
}

const LEGACY_ASSET_PREFIXES: Array<[string, string]> = [
  ['unique-images/', 'unique/'],
  ['skill-icons/', 'skill/'],
  ['base-images/', 'base/'],
  ['crafting-images/', 'crafting/'],
  ['emotion-images/', 'emotion/'],
  ['liquid-emotions/', 'emotion/'],
  ['ascendancy-images/', 'ascendancy/'],
  ['passive-assets/', 'passive/'],
];

/**
 * Returns true if `raw` is already a full external/inline/protocol URL
 * that should pass through `assetUrl()` without rewriting.
 */
export function isDirectAssetUrl(raw: string): boolean {
  return /^(?:https?:\/\/|data:|blob:|p2f-pack:)/i.test(raw);
}

/**
 * Normalizes legacy web asset paths (e.g. `/unique-images/foo.webp`,
 * `/pack-assets/skill/bar.webp`, `/passive-assets/skills.webp`, `/assets/*.woff`)
 * into canonical DataPack `media/<prefix>/<file>` keys.
 */
export function normalizeAssetKey(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (isDirectAssetUrl(trimmed)) return trimmed;

  let key = trimmed.replace(/^\/+/, '');
  if (key.startsWith('pack-assets/')) {
    key = key.slice('pack-assets/'.length);
  }
  for (const [legacy, canonical] of LEGACY_ASSET_PREFIXES) {
    if (key.startsWith(legacy)) {
      return `${canonical}${key.slice(legacy.length)}`;
    }
  }
  if (key === 'assets/fontin-smallcaps-webfont.woff') {
    return 'font/fontin-smallcaps-webfont.woff';
  }
  if (key.startsWith('assets/')) {
    return `ui/${key.slice('assets/'.length)}`;
  }
  return key;
}
