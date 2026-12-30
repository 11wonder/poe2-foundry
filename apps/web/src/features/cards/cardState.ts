import type { CardSummary, Lang, StoredCard, TreePlan } from '@p2f/types';
import type {
  CardGem,
  CardSkillGroup,
  CardSnapshot,
  CardTreeBuild,
  CardWarning,
  CompareMetricRow,
  ExtendedCard,
  ImportSourceHint,
  UndoStackState,
} from './types.js';

export const MAX_NOTE_LENGTH = 80;
export const MAX_SQUIRE_LENGTH = 16_000;
export const MAX_UNDO_STEPS = 20;
export const IMPORT_FILE_MAX_BYTES = 10 * 1024 * 1024;

export const BUILD_IMPORT_URL_RE =
  /(?:wegame\.com\.cn\/helper\/poe2\/?#?\/share\/[A-Za-z0-9_-]+|poe\.ninja\/(?:[a-z]{2}(?:-[a-z]{2})?\/)?poe2\/(?:builds|profile)\/[^\s]+|pobb\.in\/[A-Za-z0-9_-]+)/i;

export const UNAVAILABLE_FIELD_LABELS: Record<string, [en: string, zh: string, tw: string]> = {
  items: ['equipment', '装备', '裝備'],
  jewels: ['jewels', '天赋珠宝', '天賦珠寶'],
  stats: ['character stats', '角色面板', '角色面板'],
  active_weapon_set: ['weapon set selection', '武器组', '武器組'],
  passives: ['passives', '天赋', '天賦'],
  passives_summary: ['passive summary', '天赋汇总', '天賦彙總'],
  skills: ['skills', '技能', '技能'],
};

const DECIMAL_RE = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/;

export function pickText(lang: Lang, zh: string, tw: string, en: string): string {
  if (lang === 'en') return en;
  if (lang === 'tw') return tw;
  return zh;
}

export function sanitizeNote(raw: unknown): string {
  return String(raw ?? '')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_NOTE_LENGTH);
}

export function sanitizeSquireText(raw: unknown): string {
  return String(raw ?? '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .trim()
    .slice(0, MAX_SQUIRE_LENGTH);
}

export function formatSquireSummaryLines(text: string | undefined | null, maxLines = 4): string[] {
  const clean = sanitizeSquireText(text);
  if (!clean) return [];
  return clean
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .slice(0, maxLines);
}

export function parseSquireSections(text: string | undefined | null): Array<{ heading: string; lines: string[] }> {
  const clean = sanitizeSquireText(text);
  if (!clean) return [];
  const blocks = clean
    .split(/\n{2,}/)
    .map((b) => b.split('\n').map((l) => l.trim()).filter(Boolean))
    .filter((lines) => lines.length > 0);
  return blocks.map((lines, idx) => ({
    heading: lines[0] ?? `Item ${idx + 1}`,
    lines: lines.slice(1),
  }));
}

export function detectImportSource(input: string): ImportSourceHint {
  const trimmed = input.trim();
  if (!trimmed) return 'auto';
  if (/wegame\.com\.cn\/helper\/poe2/i.test(trimmed)) return 'wegame';
  if (/pobb\.in\/[A-Za-z0-9_-]+/i.test(trimmed)) return 'pobbin';
  if (/poe\.ninja\//i.test(trimmed)) return 'ninja';
  if (/^\s*<\?xml/i.test(trimmed) || /<\s*PathOfBuilding2?\b/i.test(trimmed)) return 'xml';
  if (trimmed.length >= 100 && /^[A-Za-z0-9_\-+/=\s]+$/.test(trimmed) && trimmed.startsWith('eN')) {
    return 'pob';
  }
  return 'auto';
}

export function isBuildImportUrlOrCode(text: string): boolean {
  if (!text || text.length > 16_000) return false;
  const trimmed = text.trim();
  const isUrl =
    BUILD_IMPORT_URL_RE.test(trimmed) &&
    trimmed.replace(/https?:\/\/\S+/gi, '').trim().length <= 40;
  const isPob =
    trimmed.length >= 120 &&
    /^[A-Za-z0-9_\-+/=\s]+$/.test(trimmed) &&
    trimmed.startsWith('eN');
  return isUrl || isPob;
}

export function isNinjaSource(input: string, hint?: ImportSourceHint): boolean {
  if (hint === 'ninja') return true;
  return detectImportSource(input) === 'ninja';
}

export function validateImportFileMeta(name: string, size: number, lang: Lang): string | null {
  if (!/\.(build|xml|txt)$/i.test(name)) {
    return pickText(
      lang,
      '请选择 .build、.xml 或 .txt 文件。',
      '請選擇 .build、.xml 或 .txt 檔案。',
      'Choose a .build, .xml, or .txt file.'
    );
  }
  if (size <= 0) {
    return pickText(lang, '所选文件为空。', '所選檔案為空。', 'The selected file is empty.');
  }
  if (size > IMPORT_FILE_MAX_BYTES) {
    return pickText(
      lang,
      '文件超过 10 MiB 导入大小限制。',
      '檔案超過 10 MiB 匯入大小限制。',
      'The file exceeds the 10 MiB import limit.'
    );
  }
  return null;
}

export function deriveCardSummary(card: StoredCard): CardSummary {
  const snap = (card.snapshot ?? {}) as CardSnapshot;
  const ch = snap.character ?? {};
  const levelNum = Number(card.level || ch.level || 0);
  return {
    id: card.id,
    name: card.name || ch.name || card.id,
    className: card.className || ch.class_name || '',
    ascendancyName: card.ascendancyName || ch.ascendancy || '',
    level: Number.isFinite(levelNum) && levelNum > 0 ? levelNum : 0,
    source: card.source,
    note: sanitizeNote(card.note),
    updatedAt: card.updatedAt || Date.now(),
    hasPob: Boolean(card.hasPob || card.pobCurrent || card.pobOriginal),
    revision: Number.isFinite(card.revision) ? card.revision : 1,
  };
}

export function checkRevisionConflict(
  expectedRevision: string | number | null | undefined,
  actualRevision: string | number | null | undefined,
  readonly?: boolean
): 'ok' | 'conflict' | 'readonly' {
  if (readonly) return 'readonly';
  if (expectedRevision === undefined || expectedRevision === null) return 'ok';
  if (actualRevision === undefined || actualRevision === null) return 'ok';
  return String(expectedRevision) === String(actualRevision) ? 'ok' : 'conflict';
}

export function createUndoStack(original: string, maxSteps = MAX_UNDO_STEPS): UndoStackState {
  const cap = Math.max(1, Math.floor(maxSteps));
  return {
    original,
    history: [original],
    cursor: 0,
    maxSteps: cap,
  };
}

export function currentUndoValue(stack: UndoStackState): string {
  return stack.history[stack.cursor] ?? stack.original;
}

export function canUndoStack(stack: UndoStackState): boolean {
  return stack.cursor > 0;
}

export function canRedoStack(stack: UndoStackState): boolean {
  return stack.cursor < stack.history.length - 1;
}

export function isModifiedFromOriginal(stack: UndoStackState): boolean {
  return currentUndoValue(stack) !== stack.original;
}

export function pushUndoRevision(stack: UndoStackState, nextValue: string): UndoStackState {
  if (currentUndoValue(stack) === nextValue) return stack;
  const truncated = stack.history.slice(0, stack.cursor + 1);
  truncated.push(nextValue);
  // Keep at most maxSteps + 1 entries (initial/base + maxSteps edits)
  const maxEntries = stack.maxSteps + 1;
  const overflow = truncated.length - maxEntries;
  const history = overflow > 0 ? truncated.slice(overflow) : truncated;
  return {
    ...stack,
    history,
    cursor: history.length - 1,
  };
}

export function undoStackStep(stack: UndoStackState): UndoStackState {
  if (!canUndoStack(stack)) return stack;
  return {
    ...stack,
    cursor: stack.cursor - 1,
  };
}

export function redoStackStep(stack: UndoStackState): UndoStackState {
  if (!canRedoStack(stack)) return stack;
  return {
    ...stack,
    cursor: stack.cursor + 1,
  };
}

export function restoreOriginalStack(stack: UndoStackState): UndoStackState {
  if (currentUndoValue(stack) === stack.original) return stack;
  return pushUndoRevision(stack, stack.original);
}

export function createTicketManager() {
  let epoch = 0;
  return {
    currentEpoch: () => epoch,
    next(id: string | null, lang: Lang, revision: string | number | null | undefined) {
      epoch += 1;
      const capturedEpoch = epoch;
      return (
        activeId: string | null,
        activeLang: Lang,
        activeRevision: string | number | null | undefined
      ): boolean =>
        capturedEpoch === epoch &&
        activeId === id &&
        activeLang === lang &&
        String(activeRevision ?? '') === String(revision ?? '');
    },
    invalidate() {
      epoch += 1;
    },
  };
}

export function refreshAttachedBuildMeta(
  attached: Array<Record<string, unknown>>,
  items: Array<Record<string, unknown>>
): { updated: Array<Record<string, unknown>>; changed: boolean } {
  const keys = [
    'note',
    'name',
    'level',
    'avatar',
    'ascendancy',
    'ascendancyName',
    'ascendancy_en',
    'source_label',
    'revision',
    'edit_revision',
  ];
  let changed = false;
  const updated = attached.map((entry) => {
    const id = String(entry.id ?? '');
    const found = items.find((row) => String(row.id ?? '') === id);
    if (!found) return entry;
    const next = { ...entry };
    for (const key of keys) {
      if (found[key] !== undefined && next[key] !== found[key]) {
        next[key] = found[key];
        changed = true;
      }
    }
    return next;
  });
  return { updated, changed };
}

export function getUnavailableFields(
  rec?: Partial<ExtendedCard> | null,
  snapshot?: CardSnapshot | null
): Set<string> {
  const summary = (rec?.summary ?? {}) as CardSnapshot;
  const candidates = [
    snapshot?.unavailable_fields,
    (rec?.snapshot as CardSnapshot | undefined)?.unavailable_fields,
    summary.unavailable_fields,
    rec?.unavailable_fields,
    snapshot?.import_summary?.unavailable_fields,
    (rec?.snapshot as CardSnapshot | undefined)?.import_summary?.unavailable_fields,
    summary.import_summary?.unavailable_fields,
  ];
  const fields = new Set<string>();
  for (const list of candidates) {
    if (!Array.isArray(list)) continue;
    for (const field of list) {
      if (typeof field === 'string' && field.trim()) {
        fields.add(field.trim());
      }
    }
  }
  return fields;
}

export function formatUnavailableFields(fields: Set<string>, lang: Lang): string {
  const idx = lang === 'en' ? 0 : lang === 'tw' ? 2 : 1;
  const labels = Object.keys(UNAVAILABLE_FIELD_LABELS)
    .filter((key) => fields.has(key))
    .map((key) => UNAVAILABLE_FIELD_LABELS[key][idx]);
  if (Array.from(fields).some((key) => !UNAVAILABLE_FIELD_LABELS[key])) {
    labels.push(pickText(lang, '其他数据', '其他資料', 'other data'));
  }
  return labels.join(lang === 'en' ? ', ' : '、');
}

export function formatStatValue(
  value: unknown,
  unavailable: Set<string>,
  key: string,
  lang: Lang
): string {
  if (
    unavailable.has('stats') ||
    unavailable.has(key) ||
    value === null ||
    value === undefined ||
    value === ''
  ) {
    return '—';
  }
  const num = Number(value);
  if (!Number.isFinite(num)) return '—';
  return num.toLocaleString(lang === 'en' ? 'en-US' : 'zh-CN');
}

export function formatPercentValue(
  value: unknown,
  unavailable: Set<string>,
  key: string,
  lang: Lang
): string {
  const text = formatStatValue(value, unavailable, key, lang);
  return text === '—' ? '—' : `${text}%`;
}

export function getImportWarningInfo(
  rec?: Partial<ExtendedCard> | null,
  snapshot?: CardSnapshot | null
): { count: number; ids: string[]; warnings: CardWarning[] } {
  const summary = (rec?.summary ?? {}) as CardSnapshot;
  const lists = [
    snapshot?.import_warnings,
    (rec?.snapshot as CardSnapshot | undefined)?.import_warnings,
    rec?.import_warnings,
    summary.import_warnings,
    snapshot?.import_summary?.import_warnings,
    (rec?.snapshot as CardSnapshot | undefined)?.import_summary?.import_warnings,
    summary.import_summary?.import_warnings,
  ];
  const warnings = (lists.find((list) => Array.isArray(list) && list.length > 0) ?? []) as CardWarning[];
  const counts = [
    summary.import_summary?.warning_count,
    snapshot?.import_summary?.warning_count,
    rec?.import_summary?.warning_count,
  ]
    .filter((v): v is number => v !== null && v !== undefined && Number.isFinite(Number(v)) && Number(v) >= 0)
    .map(Number);

  const ids: string[] = [];
  const seen = new Set<string>();
  for (const warning of warnings) {
    const id = warning?.id ?? warning?.raw_id ?? warning?.original_id;
    if (typeof id !== 'string' || !id.trim() || seen.has(id)) continue;
    seen.add(id);
    ids.push(id);
  }
  return {
    count: Math.max(warnings.length, ...counts, 0),
    ids,
    warnings,
  };
}

export function pobEffectLabel(
  group: Partial<CardSkillGroup>,
  lang: Lang
): string {
  const hasGems = (group.socketed_gems?.length ?? 0) > 0 || (group.supports?.length ?? 0) > 0;
  if (
    group.skill_source !== 'generated' ||
    group.source_slot ||
    group.primary ||
    group.db_slug ||
    hasGems ||
    group.unnamed === false ||
    group.source_type === 'Default Attack'
  ) {
    return '';
  }
  const id = group.skill_id ?? group.name;
  if (id === 'EnemyExplode') return pickText(lang, '敌人爆炸', '敵人爆炸', 'Enemy explosion');
  if (id === 'ThornsPlayer') return pickText(lang, '荆棘', '荊棘', 'Thorns');
  return '';
}

export function cardSkillGroups(snapshot?: CardSnapshot | null): CardSkillGroup[] {
  const rawGroups = Array.isArray(snapshot?.skills) ? snapshot.skills : [];
  return rawGroups
    .filter((g) => !pobEffectLabel(g, 'en'))
    .map((group) => {
      const sourceGems = (group.socketed_gems ?? group.supports ?? []) as CardGem[];
      const socketedGems: CardGem[] = sourceGems.map((gem) => ({
        ...gem,
        role:
          gem.role ??
          (gem.is_support === false
            ? 'active'
            : gem.is_support === true
              ? 'support'
              : 'unknown'),
      }));
      return {
        ...group,
        socketedGems,
      };
    });
}

export function cardSkillOrigin(group: Partial<CardSkillGroup>, lang: Lang): string {
  const labelFor = (src?: string): string => {
    if (src === 'item') return pickText(lang, '装备自带', '裝備自帶', 'Item skill');
    if (src === 'passive') return pickText(lang, '天赋赋予', '天賦賦予', 'Passive skill');
    if (src === 'companion') return pickText(lang, '侍从', '侍從', 'Squire');
    if (src === 'generated') return pickText(lang, '系统生成', '系統生成', 'Generated');
    return '';
  };
  const slotMatch = /^(Weapon|Offhand)([23]?)$/.exec(group.source_slot ?? '');
  if (slotMatch) {
    const setRoman = ['', 'I', 'II', 'III'][Number(slotMatch[2] || 1)] ?? 'I';
    const slotText =
      slotMatch[1] === 'Weapon'
        ? pickText(lang, '主手', '主手', 'Main hand')
        : pickText(lang, '副手', '副手', 'Off hand');
    const source =
      group.source_type === 'Default Attack'
        ? pickText(lang, '默认技能', '預設技能', 'Default attack')
        : labelFor(group.skill_source);
    return [source, `${slotText} ${setRoman}`].filter(Boolean).join(' · ');
  }
  return labelFor(group.skill_source);
}

export function cardGemCount(group: Pick<CardSkillGroup, 'socketedGems'>, lang: Lang): string {
  const gems = group.socketedGems ?? [];
  if (!gems.length) return pickText(lang, '未镶嵌', '未鑲嵌', 'No socketed gems');
  const active = gems.filter((g) => g.role === 'active').length;
  const support = gems.filter((g) => g.role === 'support').length;
  const unknown = gems.length - active - support;
  return [
    active ? pickText(lang, `${active} 主动`, `${active} 主動`, `${active} Active`) : '',
    support ? pickText(lang, `${support} 辅助`, `${support} 輔助`, `${support} Support`) : '',
    unknown ? pickText(lang, `${unknown} 未分类`, `${unknown} 未分類`, `${unknown} Unclassified`) : '',
  ]
    .filter(Boolean)
    .join(' · ');
}

export function isGroupReadOnly(group: Partial<CardSkillGroup>): boolean {
  if (group.protected) return true;
  if (group.skill_source === 'generated' || group.skill_source === 'companion') return true;
  return false;
}

export function hasWeaponSet3Support(snapshot?: CardSnapshot | null): boolean {
  if (!snapshot) return false;
  const ps = snapshot.passives_summary ?? {};
  const ws3Count =
    Number(ps.weapon_set_3_count ?? 0) ||
    snapshot.tree_build?.weapon_set_3?.length ||
    snapshot.weapon_set_3_hashes?.length ||
    0;
  if (ws3Count > 0 || Number(snapshot.active_weapon_set) === 3) return true;
  if ((snapshot.items ?? []).some((it) => it.slot === 'Weapon3' || it.slot === 'Offhand3')) {
    return true;
  }
  const ch = snapshot.character ?? {};
  return [ch.ascendancy, ch.ascendancy_en, ch.ascendancy_raw, snapshot.tree_build?.ascendancy].some(
    (name) => /master[ _-]*at[ _-]*arms|万兵之主|萬兵之主|武器大师|武器大師/i.test(String(name ?? ''))
  );
}

export function isKnightWithSquire(
  snapshot: CardSnapshot | null | undefined,
  skills: CardSkillGroup[]
): { isKnight: boolean; squireGroup: CardSkillGroup | null } {
  const squireGroup =
    skills.find((sk) =>
      ['Summon Squire', '召唤侍从', '召喚侍從', 'SquireCompanionPlayer'].includes(
        String(sk.name ?? '')
      )
    ) ?? null;
  const ch = snapshot?.character ?? {};
  const isKnight =
    Boolean(squireGroup) ||
    Boolean(snapshot?.squire_items?.length) ||
    Boolean(snapshot?.squire_text) ||
    [ch.ascendancy_raw, ch.ascendancy_en, ch.ascendancy].some((n) =>
      /^(knight|骑士|騎士|断罪骁骑|斷罪驍騎)$/i.test(String(n ?? ''))
    );
  return { isKnight, squireGroup };
}

export function computeTreeNodeDiff(
  beforeTree: CardTreeBuild | null | undefined,
  afterPlan: TreePlan
): { beforeCount: number; afterCount: number; added: string[]; removed: string[] } {
  const toSet = (items: Array<number | string> | undefined) =>
    new Set((items ?? []).map((id) => String(id)).filter(Boolean));
  const before = new Set<string>();
  if (beforeTree) {
    for (const key of [
      'passives',
      'ascendancy_passives',
      'weapon_set_1',
      'weapon_set_2',
      'weapon_set_3',
    ] as const) {
      for (const id of toSet(beforeTree[key])) before.add(id);
    }
    if (beforeTree.class_start) before.add(String(beforeTree.class_start));
    if (beforeTree.ascendancy_start) before.add(String(beforeTree.ascendancy_start));
  }

  const after = new Set<string>();
  for (const id of afterPlan.allocated ?? []) after.add(String(id));
  for (const id of afterPlan.weaponSet1 ?? []) after.add(String(id));
  for (const id of afterPlan.weaponSet2 ?? []) after.add(String(id));
  for (const id of afterPlan.weaponSet3 ?? []) after.add(String(id));

  const added = Array.from(after).filter((id) => !before.has(id));
  const removed = Array.from(before).filter((id) => !after.has(id));
  return {
    beforeCount: before.size,
    afterCount: after.size,
    added,
    removed,
  };
}

export function isValidDecimalInput(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return false;
  return DECIMAL_RE.test(trimmed);
}

export function normalizeDecimalString(raw: string): string {
  const trimmed = raw.trim();
  if (!DECIMAL_RE.test(trimmed)) return trimmed;
  if (!trimmed.includes('.')) return trimmed;
  return trimmed.replace(/(\.\d*?[1-9])0+$/, '$1').replace(/\.0+$/, '').replace(/\.$/, '');
}

export function formatCompareRow(
  summary: CardSummary,
  snapshot: CardSnapshot | null | undefined,
  lang: Lang
): CompareMetricRow {
  const unavailable = getUnavailableFields(summary, snapshot);
  const st = snapshot?.stats ?? {};
  const ps = snapshot?.passives_summary ?? {};
  const skills = cardSkillGroups(snapshot);
  const main =
    skills.find((s) => s.primary) ??
    [...skills].sort(
      (a, b) => b.socketedGems.length - a.socketedGems.length || (b.level ?? 0) - (a.level ?? 0)
    )[0];

  const fire = formatStatValue(st.fire_res, unavailable, 'fire_res', lang);
  const cold = formatStatValue(st.cold_res, unavailable, 'cold_res', lang);
  const light = formatStatValue(st.lightning_res, unavailable, 'lightning_res', lang);
  const chaos = formatStatValue(st.chaos_res, unavailable, 'chaos_res', lang);
  const resText =
    unavailable.has('stats') || [fire, cold, light, chaos].every((x) => x === '—')
      ? '—'
      : `${fire}/${cold}/${light}/${chaos}%`;

  const mainSkillName = main
    ? (lang === 'en' && main.hover?.en ? main.hover.en : main.db_name || main.name || '—')
    : '—';

  return {
    card: summary,
    level: summary.level > 0 ? String(summary.level) : '—',
    life: formatStatValue(st.life, unavailable, 'life', lang),
    energyShield: formatStatValue(st.energy_shield, unavailable, 'energy_shield', lang),
    ehp: formatStatValue(st.ehp, unavailable, 'ehp', lang),
    resistances: resText,
    passives: `${formatStatValue(ps.total_allocated, unavailable, 'passives_summary', lang)} + ${formatStatValue(ps.ascendancy_allocated, unavailable, 'passives_summary', lang)}`,
    mainSkill: mainSkillName,
  };
}

export function sourceBadgeLabel(source: CardSummary['source'], lang: Lang): string {
  switch (source) {
    case 'pob':
      return 'PoB2';
    case 'pobbin':
      return 'pobb.in';
    case 'wegame':
      return 'WeGame';
    case 'ninja':
      return 'poe.ninja';
    case 'xml':
      return 'XML';
    default:
      return pickText(lang, '手动', '手動', 'Manual');
  }
}

export function getDisplayTitle(card: Pick<CardSummary, 'note' | 'name' | 'id'>, lang: Lang): string {
  const note = sanitizeNote(card.note);
  if (note) return note;
  if (card.name?.trim()) return card.name.trim();
  return pickText(lang, '未命名角色', '未命名角色', 'Unnamed');
}

export function snapshotToTreePlan(
  id: string,
  name: string,
  snapshot: CardSnapshot
): TreePlan | null {
  const tb = snapshot.tree_build;
  if (!tb) return null;
  const toNums = (arr: Array<number | string> | undefined): number[] =>
    (arr ?? []).map((v) => Number(v)).filter((n) => Number.isFinite(n));
  const allocated = toNums(tb.passives);
  const asc = toNums(tb.ascendancy_passives);
  const merged = Array.from(new Set([...allocated, ...asc]));
  return {
    id,
    name: name || tb.name || 'Imported Build',
    updatedAt: Date.now(),
    className: tb.class_name || tb.class || snapshot.character?.class_name || '',
    ascendancyName: tb.ascendancy || snapshot.character?.ascendancy || '',
    allocated: merged,
    weaponSet1: toNums(tb.weapon_set_1),
    weaponSet2: toNums(tb.weapon_set_2),
    weaponSet3: toNums(tb.weapon_set_3),
    attrChoices: tb.attr_choices ?? {},
    jewels: {},
    anointedId: tb.anointed_id ?? null,
  };
}
