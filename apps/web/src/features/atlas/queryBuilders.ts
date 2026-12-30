import type { Lang } from '@p2f/types';

/**
 * Splits a raw keyword input string into non-empty lowercase search tokens.
 * Returns `[]` for empty or whitespace-only inputs.
 */
export function splitQueryKeywords(input: string | null | undefined): string[] {
  if (typeof input !== 'string') return [];
  return input
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);
}

/**
 * Converts empty or whitespace-only filter strings to `undefined` so optional
 * backend DTO fields are omitted rather than sent as `""`.
 */
export function optString(value: string | null | undefined): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed ? trimmed : undefined;
}

/**
 * Parses an optional numeric filter input into a finite number, or `undefined`
 * when empty, whitespace-only, or non-finite.
 */
export function optNumber(
  value: string | number | null | undefined
): number | undefined {
  if (value === null || value === undefined) return undefined;
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : undefined;
  }
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function compactObject(
  input: Record<string, unknown>
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(input)) {
    if (value !== undefined) {
      out[key] = value;
    }
  }
  return out;
}

export function buildUniquesQuery(params: {
  lang: Lang;
  keywords: string;
  tab?: string;
  itemClass?: string;
  customTag?: string;
  onlyCultivated?: boolean;
}): Record<string, unknown> {
  return compactObject({
    lang: params.lang,
    keywords: splitQueryKeywords(params.keywords),
    tab: optString(params.tab),
    item_class: optString(params.itemClass),
    custom_tag: optString(params.customTag),
    only_cultivated: Boolean(params.onlyCultivated),
  });
}

export function buildModsQuery(params: {
  lang: Lang;
  keywords: string;
  category?: string;
  source?: string;
  affixType?: string;
  minNumber?: string | number;
}): Record<string, unknown> {
  return compactObject({
    lang: params.lang,
    keywords: splitQueryKeywords(params.keywords),
    category: optString(params.category),
    source: optString(params.source),
    affix_type: optString(params.affixType),
    min_number: optNumber(params.minNumber),
  });
}

export function buildBasesQuery(params: {
  lang: Lang;
  keywords: string;
  category?: string;
  sortBy?: string;
  hasImplicit?: boolean;
}): Record<string, unknown> {
  return compactObject({
    lang: params.lang,
    keywords: splitQueryKeywords(params.keywords),
    category: optString(params.category),
    sort_by: optString(params.sortBy),
    has_implicit: Boolean(params.hasImplicit),
  });
}

export function buildVaalQuery(params: {
  lang: Lang;
  category?: string;
  keywords?: string;
}): Record<string, unknown> {
  return compactObject({
    lang: params.lang,
    keywords:
      params.keywords !== undefined
        ? splitQueryKeywords(params.keywords)
        : undefined,
    category: optString(params.category),
  });
}

export function buildSkillsQuery(params: {
  lang: Lang;
  keywords: string;
  category?: string;
  gemColor?: string;
  tags?: string[];
}): Record<string, unknown> {
  const cleanTags = Array.isArray(params.tags)
    ? params.tags.map((tag) => tag.trim()).filter(Boolean)
    : [];
  return compactObject({
    lang: params.lang,
    keywords: splitQueryKeywords(params.keywords),
    category: optString(params.category),
    gem_color: optString(params.gemColor),
    tags: cleanTags,
  });
}

export function buildModProbabilityPayload(params: {
  lang: Lang;
  targetKeywords: string;
  category: string;
  itemLevel: string | number;
  affixType?: string;
  source?: string;
  existingFamilies?: string[];
}): Record<string, unknown> {
  const rawLevel = optNumber(params.itemLevel) ?? 82;
  const itemLevel = Math.max(1, Math.min(100, Math.round(rawLevel)));
  const families = Array.isArray(params.existingFamilies)
    ? params.existingFamilies.map((f) => f.trim()).filter(Boolean)
    : [];
  return compactObject({
    lang: params.lang,
    category: params.category.trim(),
    item_level: itemLevel,
    affix_type: optString(params.affixType),
    source: optString(params.source),
    target_keywords: splitQueryKeywords(params.targetKeywords),
    existing_families: families.length ? families : undefined,
  });
}

const RANK_METRIC_ALIASES: Record<string, string> = {
  damage_effectiveness: 'attack_multiplier',
  flat_damage: 'spell_damage',
  mana_cost: 'mana',
};

export function normalizeRankMetric(metric: string): string {
  const trimmed = metric.trim();
  return RANK_METRIC_ALIASES[trimmed] ?? (trimmed || 'attack_multiplier');
}

export function buildRankSkillsPayload(params: {
  lang: Lang;
  level: string | number;
  metric: string;
  topN: string | number;
  tagFilter?: string;
}): Record<string, unknown> {
  const level = Math.max(1, Math.min(40, Math.round(optNumber(params.level) ?? 20)));
  const topN = Math.max(1, Math.min(50, Math.round(optNumber(params.topN) ?? 20)));
  return compactObject({
    lang: params.lang,
    level,
    metric: normalizeRankMetric(params.metric),
    tag_filter: optString(params.tagFilter),
    top_n: topN,
  });
}

export function buildMechanismPayload(params: {
  lang: Lang;
  coreStat: string;
  goal?: string;
  scope?: string;
}): Record<string, unknown> {
  return compactObject({
    lang: params.lang,
    core_stat: params.coreStat.trim(),
    goal: optString(params.goal),
    scope: optString(params.scope),
  });
}
