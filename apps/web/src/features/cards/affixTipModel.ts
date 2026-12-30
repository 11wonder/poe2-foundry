import type { Lang } from '@p2f/types';
import { pickText } from './cardState.js';
import type {
  AffixDetailEntry,
  AffixRoll,
  AffixSource,
  CardItem,
  ItemRarityTone,
  PanelStatEntry,
  SkillHoverData,
} from './types.js';

export const AFFIX_BLOCK_ORDER = [
  'granted_skills',
  'rune_mods',
  'enchants',
  'implicits',
  'desecrated',
  'explicits',
] as const;

export type AffixBlockField = (typeof AFFIX_BLOCK_ORDER)[number];

export interface GroupedAffixRow {
  key: string;
  tier: string;
  tierTone: 't1' | 't2' | 'tier' | 'rune' | 'corrupted' | 'crafted' | 'desecrated' | 'affinity' | 'none';
  lines: string[];
  indices: number[];
  rolls: Array<{ value: string; low: string; high: string; pct: number; isMax: boolean }>;
  mod: AffixDetailEntry | null;
  sources: AffixSource[];
  isAffinity: boolean;
  affinityName?: string;
  affinityEffects?: string[];
  desecratedNote?: string;
}

export interface FormattedSkillStat {
  label: string;
  before: string;
  value: string;
  after: string;
}

export interface AffixTipState {
  open: boolean;
  pinned: boolean;
  item: CardItem | null;
  anchorId: string | null;
  detailOpen: boolean;
  detailHeld: boolean;
  detailKey: string | null;
}

export function getRarityTone(rarity?: string | null): ItemRarityTone {
  const low = String(rarity ?? '').toLowerCase();
  if (low.includes('unique') || low.includes('暗金') || low.includes('传奇') || low.includes('傳奇')) {
    return 'unique';
  }
  if (low.includes('rare') || low.includes('稀有')) return 'rare';
  if (low.includes('magic') || low.includes('魔法')) return 'magic';
  return 'normal';
}

export function isSafeLocalIcon(src: unknown): boolean {
  if (typeof src !== 'string' || !src) return false;
  if (/^(?:p2f-pack:\/\/|https?:\/\/p2f-pack\.localhost\/)/i.test(src)) {
    return !src.includes('..');
  }
  if (!/^\/(?:assets|crafting-images|emotion-images|liquid-emotions|ascendancy-images|passive-assets|skill-icons|unique-images|base-images|pack-assets)\/[\w./~-]+$/.test(src)) {
    return false;
  }
  return !src.split('/').includes('..');
}

export function formatTierBadge(rawTier: string | undefined, field: string): {
  badge: string;
  tone: GroupedAffixRow['tierTone'];
} {
  const normalized = String(rawTier ?? '').trim().toUpperCase();
  if (normalized === 'A') return { badge: 'A', tone: 'affinity' };
  if (normalized === 'R' || (!normalized && field === 'rune_mods')) return { badge: 'R', tone: 'rune' };
  if (normalized === 'D' || (!normalized && field === 'desecrated')) return { badge: 'D', tone: 'desecrated' };
  if (normalized === 'V') return { badge: 'V', tone: 'corrupted' };
  if (normalized === 'C') return { badge: 'C', tone: 'crafted' };
  if (/^T1$/i.test(normalized)) return { badge: 'T1', tone: 't1' };
  if (/^T2$/i.test(normalized)) return { badge: 'T2', tone: 't2' };
  if (/^T\d+$/i.test(normalized)) return { badge: normalized, tone: 'tier' };
  if (normalized) return { badge: normalized, tone: 'tier' };
  return { badge: '·', tone: 'none' };
}

export function sourceTypeName(kind: string | undefined, lang: Lang): string {
  const key = String(kind ?? '').toLowerCase().replace(/[ _-]/g, '');
  switch (key) {
    case 'r':
      return pickText(lang, '镶嵌物', '鑲嵌物', 'Socketable');
    case 'c':
      return pickText(lang, '工艺词缀', '工藝詞綴', 'Crafted');
    case 'd':
      return pickText(lang, '亵渎', '褻瀆', 'Desecrated');
    case 'v':
      return pickText(lang, '腐化', '腐化', 'Corruption');
    case 'a':
      return pickText(lang, '亲和', '親和', 'Affinity');
    case 'rune':
      return pickText(lang, '符文', '符文', 'Rune');
    case 'uniquerune':
      return pickText(lang, '独特符文', '獨特符文', 'Unique rune');
    case 'soulcore':
      return pickText(lang, '灵魂核心', '靈魂核心', 'Soul core');
    case 'idol':
      return pickText(lang, '神像', '神像', 'Idol');
    case 'abyssaleye':
      return pickText(lang, '深渊之眼', '深淵之眼', 'Abyssal eye');
    case 'congealedmist':
      return pickText(lang, '凝结之雾', '凝結之霧', 'Congealed mist');
    case 'essence':
      return pickText(lang, '精华', '精華', 'Essence');
    case 'perfectessence':
      return pickText(lang, '完美精华', '完美精華', 'Perfect essence');
    default:
      return String(kind ?? '');
  }
}

export function sourceName(source: AffixSource | null | undefined, lang: Lang): string {
  if (lang === 'en') {
    return source?.en || source?.name || 'Unknown source';
  }
  return source?.name || source?.en || pickText(lang, '未知来源', '未知來源', 'Unknown source');
}

export function sourceGuideText(source: AffixSource | null | undefined, lang: Lang): string {
  const kind = source?.type;
  if (kind === 'essence') {
    return pickText(
      lang,
      '将魔法物品升级为稀有物品，保证获得对应类型的词缀。',
      '將魔法物品升級為稀有物品，保證獲得對應類型的詞綴。',
      'Upgrade a magic item to rare with a guaranteed modifier.'
    );
  }
  if (kind === 'perfect_essence') {
    const removesRandom = String(source?.description ?? '').startsWith('Removes a random modifier');
    if (removesRandom) {
      return pickText(
        lang,
        '从稀有物品上移除一条随机词缀，再添加一条指定类型的词缀。',
        '從稀有物品上移除一條隨機詞綴，再新增一條指定類型的詞綴。',
        'Removes a random modifier from a rare item and adds a deterministic modifier.'
      );
    }
    return pickText(
      lang,
      '特殊工艺词缀，按物品类别显示可获得的效果。',
      '特殊工藝詞綴，按物品類別顯示可獲得的效果。',
      'Special crafting modifier for this item class.'
    );
  }
  if (kind === 'desecrated') {
    return pickText(
      lang,
      '用于亵渎此装备类别；揭示结果不保证出现这条词缀。',
      '用於褻瀆此裝備類別；揭示結果不保證出現這條詞綴。',
      'Desecrates this class; this outcome is not guaranteed.'
    );
  }
  return pickText(
    lang,
    '镶入对应类别的装备插槽后生效。',
    '鑲入對應類別的裝備插槽後生效。',
    'Socket into a compatible equipment slot.'
  );
}

export function sourceDescriptionForLang(source: AffixSource | null | undefined, lang: Lang): string {
  if (!source) return '';
  // Never leak Chinese craft text into English mode.
  return lang === 'en' ? source.description_en ?? '' : source.description ?? '';
}

export function clampRollPct(raw: number | string | undefined | null): number {
  const n = Number(raw);
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(100, n));
}

function normalizeRolls(rolls: AffixRoll[] | undefined): GroupedAffixRow['rolls'] {
  if (!Array.isArray(rolls)) return [];
  return rolls.map((roll) => {
    const pct = clampRollPct(roll.pct);
    return {
      value: roll.value === undefined || roll.value === null ? '' : String(roll.value),
      low: roll.low === undefined || roll.low === null ? '' : String(roll.low),
      high: roll.high === undefined || roll.high === null ? '' : String(roll.high),
      pct,
      isMax: pct === 100,
    };
  });
}

export function isDesecratedAffix(
  mod: AffixDetailEntry | null | undefined,
  field: string
): boolean {
  if (field === 'desecrated') return true;
  if (mod?.desecrated) return true;
  return String(mod?.tier ?? '').toUpperCase() === 'D';
}

export function formatDesecratedNote(
  mod: AffixDetailEntry | null | undefined,
  itemIlvl: number | string | null | undefined,
  lang: Lang
): string {
  const effectiveLevel = mod?.ilvl ?? mod?.level ?? itemIlvl;
  if (effectiveLevel === undefined || effectiveLevel === null || effectiveLevel === '') {
    return pickText(lang, '亵渎词缀（骨骸揭示）', '褻瀆詞綴（骨骸揭示）', 'Desecrated bone modifier');
  }
  return pickText(
    lang,
    `亵渎词缀 · 骨骸物等 ${effectiveLevel}`,
    `褻瀆詞綴 · 骨骸物等 ${effectiveLevel}`,
    `Desecrated bone · iLvl ${effectiveLevel}`
  );
}

export function groupAffixRows(
  lines: string[] | undefined | null,
  meta: Array<AffixDetailEntry | null | undefined> | undefined | null,
  field: string,
  itemIlvl?: number | string | null,
  lang: Lang = 'zh'
): GroupedAffixRow[] {
  if (!Array.isArray(lines) || lines.length === 0) return [];
  const safeMeta = Array.isArray(meta) ? meta : [];
  const rows: GroupedAffixRow[] = [];

  for (let index = 0; index < lines.length; index += 1) {
    const mod = safeMeta[index] ?? null;
    if (mod?.group != null && mod.group !== index) {
      continue;
    }

    const indices =
      mod?.group == null
        ? [index]
        : safeMeta.reduce<number[]>((acc, row, otherIdx) => {
            if (row?.group === index) acc.push(otherIdx);
            return acc;
          }, []);
    if (!indices.includes(index)) {
      indices.unshift(index);
    }

    const groupedLines = indices.map((i) => String(lines[i] ?? '')).filter(Boolean);
    const mergedRolls = normalizeRolls(
      indices.flatMap((i) => (Array.isArray(safeMeta[i]?.rolls) ? (safeMeta[i]!.rolls as AffixRoll[]) : []))
    );

    if (mod?.affinity) {
      const effects = String(mod.pattern ?? '')
        .split(' ｜ ')
        .map((s) => s.trim())
        .filter(Boolean);
      rows.push({
        key: `${field}-${index}`,
        tier: 'A',
        tierTone: 'affinity',
        lines: groupedLines,
        indices,
        rolls: [],
        mod,
        sources: Array.isArray(mod.sources) ? mod.sources : [],
        isAffinity: true,
        affinityName: mod.name || groupedLines[0] || '',
        affinityEffects: effects,
      });
      continue;
    }

    const { badge, tone } = formatTierBadge(mod?.tier, field);
    rows.push({
      key: `${field}-${index}`,
      tier: badge,
      tierTone: tone,
      lines: groupedLines,
      indices,
      rolls: mergedRolls,
      mod,
      sources: Array.isArray(mod?.sources) ? mod.sources : [],
      isAffinity: false,
      desecratedNote: isDesecratedAffix(mod, field)
        ? formatDesecratedNote(mod, itemIlvl, lang)
        : undefined,
    });
  }

  return rows;
}

export function formatSkillStatLines(hover: SkillHoverData | null | undefined): FormattedSkillStat[] {
  const headers = Array.isArray(hover?.lv_headers) ? hover.lv_headers : [];
  const row = Array.isArray(hover?.lv_row) ? hover.lv_row : [];
  const out: FormattedSkillStat[] = [];

  for (let i = 1; i < headers.length; i += 1) {
    const label = String(headers[i] ?? '');
    const rawVal = row[i];
    if (
      !label ||
      rawVal === null ||
      rawVal === undefined ||
      rawVal === '' ||
      /require|需求|力量|智慧|敏捷|^(str|dex|int)(ength|terity|elligence)?$/i.test(label)
    ) {
      continue;
    }
    const pattern = /\d+(?:\.\d+)?(?:\s*[-—–]\s*\d+(?:\.\d+)?)?/;
    const isRange = /\d\s*[-—–]\s*\d/.test(label);
    const rawStr = String(rawVal);
    const value = isRange
      ? rawStr.replace(/^(\d+(?:\.\d+)?),\s+(\d+(?:\.\d+)?)$/, '$1 – $2')
      : rawStr;
    const match = label.match(pattern);
    if (!match || match.index === undefined || pattern.test(label.slice(match.index + match[0].length))) {
      out.push({ label, before: '', value, after: '' });
    } else {
      out.push({
        label,
        before: label.slice(0, match.index),
        value,
        after: label.slice(match.index + match[0].length),
      });
    }
  }
  return out;
}

export function formatRequirementRow(
  requirements: PanelStatEntry[] | undefined | null,
  lang: Lang
): { heading: string; parts: Array<{ label: string; value: string; levelFirst: boolean }> } | null {
  if (!Array.isArray(requirements) || requirements.length === 0) return null;
  const allBase = requirements.every((req) => req.origin === 'base');
  const heading = allBase
    ? pickText(lang, '底材需求', '底材需求', 'Base requirements')
    : pickText(lang, '需求', '需求', 'Requires');
  const parts = requirements.map((req) => {
    const label = String(req.label ?? '');
    const levelFirst = /^(等级|level|等級)$/i.test(label);
    return {
      label: levelFirst ? pickText(lang, '等级', '等級', 'Level') : label,
      value: String(req.value ?? ''),
      levelFirst,
    };
  });
  return { heading, parts };
}

export function getDisplayItemName(item: CardItem, lang: Lang): string {
  const tone = getRarityTone(item.rarity);
  if (tone === 'unique' && lang === 'en' && item.name_en) return item.name_en;
  return item.name || item.db_name || item.base_type || pickText(lang, '未命名装备', '未命名裝備', 'Unnamed equipment');
}

export function getDisplayBaseType(item: CardItem, lang: Lang): string {
  if (lang === 'en' && item.base_type_en) return item.base_type_en;
  return item.base_type || '';
}

export function createAffixTipState(): AffixTipState {
  return {
    open: false,
    pinned: false,
    item: null,
    anchorId: null,
    detailOpen: false,
    detailHeld: false,
    detailKey: null,
  };
}

export function showHoverTip(
  state: AffixTipState,
  item: CardItem,
  anchorId: string
): AffixTipState {
  if (state.pinned) return state;
  if (state.open && state.anchorId === anchorId) return state;
  return {
    open: true,
    pinned: false,
    item,
    anchorId,
    detailOpen: false,
    detailHeld: false,
    detailKey: null,
  };
}

export function togglePinTip(
  state: AffixTipState,
  item: CardItem,
  anchorId: string
): AffixTipState {
  if (state.open && state.anchorId === anchorId) {
    return createAffixTipState();
  }
  return {
    open: true,
    pinned: true,
    item,
    anchorId,
    detailOpen: false,
    detailHeld: false,
    detailKey: null,
  };
}

export function setTipPinned(state: AffixTipState, pinned: boolean): AffixTipState {
  if (!state.open) return state;
  return {
    ...state,
    pinned,
    detailOpen: pinned ? state.detailOpen : false,
    detailHeld: pinned ? state.detailHeld : false,
    detailKey: pinned ? state.detailKey : null,
  };
}

export function inspectDetailState(
  state: AffixTipState,
  detailKey: string,
  persist: boolean
): AffixTipState {
  if (!state.open) return state;
  if (state.detailHeld && !persist) return state;
  if (persist && state.detailHeld && state.detailKey === detailKey) {
    return {
      ...state,
      detailOpen: false,
      detailHeld: false,
      detailKey: null,
    };
  }
  return {
    ...state,
    pinned: persist ? true : state.pinned,
    detailOpen: true,
    detailHeld: persist,
    detailKey,
  };
}

export function clearDetailState(state: AffixTipState): AffixTipState {
  return {
    ...state,
    detailOpen: false,
    detailHeld: false,
    detailKey: null,
  };
}

export function handleEscapeTip(state: AffixTipState): AffixTipState {
  if (!state.open) return state;
  if (state.detailOpen) return clearDetailState(state);
  return createAffixTipState();
}

export function closeTipIfUnpinned(state: AffixTipState): AffixTipState {
  if (state.pinned) return state;
  return createAffixTipState();
}
