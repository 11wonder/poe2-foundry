import type { CardSummary, Lang, StoredCard, TreePlan } from '@p2f/types';

export type ImportSourceHint = 'auto' | 'pob' | 'pobbin' | 'wegame' | 'ninja' | 'xml';

export type ItemRarityTone = 'unique' | 'rare' | 'magic' | 'normal';

export interface PanelStatEntry {
  label: string;
  value: string | number;
  origin?: 'base' | 'item' | 'estimate' | string;
}

export interface AffixRoll {
  value?: number | string;
  low?: number | string | null;
  high?: number | string | null;
  pct?: number | string;
}

export interface AffixSource {
  name?: string;
  en?: string;
  type?: string;
  category?: string;
  level?: number | string | null;
  effects?: string[];
  confirmed?: boolean;
  icon?: string;
  description?: string;
  description_en?: string;
}

export interface AffixDetailEntry {
  tier?: string;
  side?: string;
  name?: string;
  group?: number | null;
  level?: number | string | null;
  pattern?: string;
  affinity?: boolean;
  desecrated?: boolean;
  ilvl?: number | string | null;
  rolls?: AffixRoll[];
  sources?: AffixSource[];
}

export interface SkillHoverData {
  en?: string;
  tags?: string[];
  description?: string;
  lv_headers?: string[];
  lv_row?: Array<string | number | null | undefined>;
  properties?: string[];
  explicit_mods?: string[];
}

export interface GrantedSkillDetail {
  name?: string;
  level?: number | string | null;
  icon?: string;
  db_slug?: string;
  hover?: SkillHoverData;
}

export interface CardItem {
  slot?: string;
  subkind?: string;
  rarity?: string;
  name?: string;
  name_en?: string;
  db_name?: string;
  db_slug?: string;
  base_type?: string;
  base_type_en?: string;
  ilvl?: number | string | null;
  corrupted?: boolean;
  icon?: string;
  panel?: {
    category?: string;
    requirements?: PanelStatEntry[];
    stats?: PanelStatEntry[];
  };
  granted_skills?: string[];
  skill_details?: Array<GrantedSkillDetail | null | undefined>;
  rune_mods?: string[];
  enchants?: string[];
  implicits?: string[];
  desecrated?: string[];
  explicits?: string[];
  mods?: string[];
  affix_details?: {
    rune_mods?: Array<AffixDetailEntry | null | undefined>;
    enchants?: Array<AffixDetailEntry | null | undefined>;
    implicits?: Array<AffixDetailEntry | null | undefined>;
    desecrated?: Array<AffixDetailEntry | null | undefined>;
    explicits?: Array<AffixDetailEntry | null | undefined>;
    [key: string]: Array<AffixDetailEntry | null | undefined> | undefined;
  };
}

export type GemRole = 'active' | 'support' | 'unknown';

export interface CardGem {
  index?: number;
  name?: string;
  db_name?: string;
  db_slug?: string;
  english_name?: string;
  skill_id?: string;
  level?: number | null;
  quality?: number | null;
  enabled?: boolean;
  is_support?: boolean;
  role?: GemRole;
  gem_color?: string;
  icon?: string;
  hover?: SkillHoverData;
}

export interface CardSkillGroup {
  index?: number;
  group_index?: number;
  name?: string;
  db_name?: string;
  db_slug?: string;
  skill_id?: string;
  label?: string;
  label_en?: string;
  level?: number | null;
  quality?: number | null;
  enabled?: boolean;
  primary?: boolean;
  protected?: boolean;
  unnamed?: boolean;
  gem_color?: string;
  icon?: string;
  skill_source?: string;
  source_slot?: string;
  source_type?: string;
  role?: GemRole;
  hover?: SkillHoverData;
  socketed_gems?: CardGem[];
  supports?: CardGem[];
  socketedGems: CardGem[];
  display?: number[] | { zh?: string; en?: string; name?: string; cn?: string; english_name?: string };
  gems?: CardGem[];
}

export interface CardWarning {
  id?: string;
  raw_id?: string;
  original_id?: string;
  message?: string;
  kind?: string;
}

export interface CardTreeBuild {
  name?: string;
  class?: string;
  class_name?: string;
  ascendancy?: string;
  class_start?: number | string | null;
  ascendancy_start?: number | string | null;
  passives?: Array<number | string>;
  ascendancy_passives?: Array<number | string>;
  weapon_set_1?: Array<number | string>;
  weapon_set_2?: Array<number | string>;
  weapon_set_3?: Array<number | string>;
  attr_choices?: Record<string, 'str' | 'dex' | 'int'>;
  anointed_id?: number | null;
}

export interface CardSnapshot {
  source?: string;
  source_label?: string;
  character?: {
    name?: string;
    class_name?: string;
    class_raw?: string;
    ascendancy?: string;
    ascendancy_en?: string;
    ascendancy_raw?: string;
    level?: number | string | null;
    league?: string;
    avatar?: string;
  };
  stats?: {
    life?: number | string | null;
    energy_shield?: number | string | null;
    mana?: number | string | null;
    spirit?: number | string | null;
    ehp?: number | string | null;
    dps?: number | string | null;
    armour?: number | string | null;
    evasion?: number | string | null;
    phys_reduction?: number | string | null;
    evasion_chance?: number | string | null;
    block_chance?: number | string | null;
    movement_speed?: number | string | null;
    fire_res?: number | string | null;
    cold_res?: number | string | null;
    lightning_res?: number | string | null;
    chaos_res?: number | string | null;
    strength?: number | string | null;
    dexterity?: number | string | null;
    intelligence?: number | string | null;
    [key: string]: unknown;
  };
  passives_summary?: {
    total_allocated?: number | null;
    ascendancy_allocated?: number | null;
    weapon_set_1_count?: number | null;
    weapon_set_2_count?: number | null;
    weapon_set_3_count?: number | null;
    anoint?: string;
  };
  active_weapon_set?: number;
  weapon_set_3_hashes?: Array<number | string>;
  items?: CardItem[];
  jewels?: CardItem[];
  skills?: Array<Omit<CardSkillGroup, 'socketedGems'>>;
  squire_items?: CardItem[];
  squire_text?: string;
  tree_build?: CardTreeBuild;
  unavailable_fields?: string[];
  import_warnings?: CardWarning[];
  import_summary?: {
    unavailable_fields?: string[];
    import_warnings?: CardWarning[];
    warning_count?: number;
  };
  [key: string]: unknown;
}

export interface DiagnosisBadge {
  id: string;
  severity: 'ok' | 'warn' | 'error' | 'info';
  label: string;
  detail?: string;
}

export interface DiagnosisReport {
  status?: 'ok' | 'warn' | 'error' | string;
  score?: number | null;
  summary?: string;
  badges?: DiagnosisBadge[];
  issues?: Array<{
    code?: string;
    severity?: 'ok' | 'warn' | 'error' | 'info' | string;
    title?: string;
    message?: string;
    recommendation?: string;
  }>;
  [key: string]: unknown;
}

export interface PobEditorSlotSummary {
  name: string;
  filled: boolean;
}

export interface PobEditorState {
  readonly?: boolean;
  revision?: string | number | null;
  edited?: boolean;
  level?: number;
  undo?: boolean;
  redo?: boolean;
  slots?: PobEditorSlotSummary[];
  groups?: CardSkillGroup[];
}

export interface PobPreviewChange {
  field: string;
  before?: string;
  after?: string;
}

export interface PobPreviewResult {
  changed?: boolean;
  changes?: PobPreviewChange[];
  diff?: Record<string, unknown>;
}

export interface PobModField {
  value: string | number;
  min?: string | number;
  max?: string | number;
  step?: string | number;
}

export interface PobEditableMod {
  id: string;
  field: string;
  text: string;
  fields: PobModField[];
}

export interface PobGearItem {
  id?: string;
  name?: string;
  base?: string;
  rarity: string;
  icon?: string;
  ilvl?: number | string;
  sockets_total?: number;
  corrupted?: boolean;
  socketed_runes?: string[];
  quality?: number | string;
  requirements?: string;
  description?: string[];
  mods?: PobEditableMod[];
}

export interface PobCatalogModifier {
  id: string;
  side: 'prefix' | 'suffix' | string;
  level: number;
  text: string;
}

export interface PobGemSearchItem {
  id: string;
  name?: string;
  english_name?: string;
  description?: string;
  icon?: string;
  role?: GemRole;
}

export interface ExtendedCard extends StoredCard {
  edit_revision?: string | number | null;
  summary?: Record<string, unknown>;
  unavailable_fields?: string[];
  import_warnings?: CardWarning[];
  import_summary?: CardSnapshot['import_summary'];
}

export interface CompareMetricRow {
  card: CardSummary;
  level: string;
  life: string;
  energyShield: string;
  ehp: string;
  resistances: string;
  passives: string;
  mainSkill: string;
}

export interface UndoStackState {
  original: string;
  history: string[];
  cursor: number;
  maxSteps: number;
}

export interface EditorOperation {
  kind: string;
  [key: string]: unknown;
}

export interface BuildImportNotice {
  kind: 'info' | 'warn' | 'err';
  text: string;
  warnings?: string[];
  unmappedIds?: string[];
}

export interface CardLocalizationHelpers {
  lang: Lang;
  isEn: boolean;
  isTw: boolean;
}

export type TreeLikePlan = TreePlan | CardTreeBuild;
