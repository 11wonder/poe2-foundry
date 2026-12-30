export type Lang = 'zh' | 'tw' | 'en';

export type AgentMode = 'single' | 'multi';

export type AtlasTabId =
  | 'uniques'
  | 'mods'
  | 'bases'
  | 'craft'
  | 'skills'
  | 'tree'
  | 'asc'
  | 'timeless'
  | 'anoint'
  | 'monsters'
  | 'logic'
  | 'bdcards';

export type CatalogKind =
  | 'uniques'
  | 'mods'
  | 'bases'
  | 'vaal_enchants'
  | 'crafting'
  | 'skills'
  | 'ascendancies'
  | 'anoints'
  | 'emotions'
  | 'keywords'
  | 'monster_mods'
  | 'bosses'
  | 'socketables'
  | 'atlas_tree'
  | 'monster_stats'
  | 'spectres'
  | 'catalysts'
  | 'quest_rewards'
  | 'waystones'
  | 'game_constants';

export interface CatalogStats {
  total_records: number;
  category_count: number;
  base_count: number;
  base_categories: string[];
  vaal_enchant_count: number;
  crafting_count: number;
  unique_count: number;
  skill_count: number;
  passive_count: number;
  data_version?: string;
}

export interface SlugMap {
  uniques: Record<string, Partial<Record<Lang, string>>>;
  skills: Record<string, Partial<Record<Lang, string>>>;
  bases: Record<string, Partial<Record<Lang, string>>>;
  passives: Record<string, Partial<Record<Lang, string>>>;
  ascendancies: Record<string, Partial<Record<Lang, string>>>;
}

export interface SearchResult<T = Record<string, unknown>> {
  items: T[];
  total: number;
  truncated?: boolean;
  grouped?: number;
}

export interface RuntimeSettings {
  lang: Lang;
  agent_mode: AgentMode;
  concise: boolean;
  provider_id: string;
  model: string;
  fast_model: string;
  context_window: number;
  max_output_tokens: number;
  request_timeout_sec: number;
  temperature: number;
  require_tool_first: boolean;
  single_max_steps: number;
  expert_max_steps: number;
  search_limits: {
    uniques: number;
    mods: number;
    bases: number;
    skills: number;
    rank_skills: number;
    passives: number;
    anoints: number;
    keywords: number;
    mechanism_uniques: number;
    mechanism_mods: number;
    mechanism_skills: number;
  };
  vision: {
    model: string;
    base_url: string;
    protocol: 'openai-chat' | 'openai-responses' | 'anthropic-messages' | '';
    review_before_send: boolean;
  };
  trade_server: 'cn' | 'intl' | 'tw';
  trade_league: string;
}

export interface ProviderProfile {
  id: string;
  name: string;
  base_url: string;
  protocol: 'openai-chat' | 'openai-responses' | 'anthropic-messages';
  default_model: string;
  models: string[];
  is_custom?: boolean;
}

export interface ProviderSecrets {
  api_keys: Record<string, string>;
  vision_api_key?: string;
}

export interface TreePlan {
  id: string;
  name: string;
  updatedAt: number;
  className: string;
  ascendancyName: string;
  allocated: number[];
  weaponSet1: number[];
  weaponSet2: number[];
  weaponSet3: number[];
  attrChoices: Record<string, 'str' | 'dex' | 'int'>;
  jewels: Record<string, unknown>;
  anointedId?: number | null;
  note?: string;
}

export interface CardSummary {
  id: string;
  name: string;
  className: string;
  ascendancyName: string;
  level: number;
  source: 'pob' | 'pobbin' | 'wegame' | 'ninja' | 'xml' | 'manual';
  note: string;
  updatedAt: number;
  hasPob: boolean;
  revision: number;
}

export interface StoredCard extends CardSummary {
  pobOriginal?: string;
  pobCurrent?: string;
  squireText?: string;
  snapshot?: Record<string, unknown>;
  revisions?: Array<{
    revision: number;
    updatedAt: number;
    label: string;
    pobXml: string;
  }>;
}

export interface ChatImageAttachment {
  id: string;
  name: string;
  mimeType: string;
  dataUrl: string;
  parsedText?: string;
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant' | 'system';
  content: string;
  createdAt: number;
  mode?: AgentMode;
  specialist?: string;
  steps?: Array<{
    id: string;
    tool: string;
    label: string;
    status: 'running' | 'done' | 'error';
    summary?: string;
  }>;
  attachments?: ChatImageAttachment[];
}

export interface ConvMeta {
  id: string;
  title: string;
  updatedAt: number;
  createdAt: number;
  messageCount: number;
  approxBytes: number;
  compressed: boolean;
  pinned?: boolean;
}

export interface Conversation {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  messages: ChatMessage[];
  attachedBuildIds?: string[];
  pinned?: boolean;
}

export interface ChatStreamEvent {
  type:
    | 'meta'
    | 'delta'
    | 'step_start'
    | 'step_end'
    | 'proposal'
    | 'status'
    | 'route'
    | 'tool_call'
    | 'tool_result'
    | 'specialist_start'
    | 'specialist_done'
    | 'token'
    | 'tree_proposal'
    | 'done'
    | 'error'
    | 'cancelled';
  requestId?: string;
  text?: string;
  delta?: string;
  message?: string;
  specialist?: string;
  expert?: string;
  tool?: string;
  name?: string;
  args?: Record<string, unknown>;
  summary?: string;
  elapsed_ms?: number;
  ok?: boolean;
  diff?: Record<string, unknown>;
  updated_tree?: Record<string, unknown>;
  specialists?: string[];
  reason?: string;
  step?: {
    id: string;
    tool: string;
    label: string;
    summary?: string;
  };
  proposal?: {
    kind: 'tree_edit' | 'build_edit';
    payload: Record<string, unknown>;
  };
  error?: string;
}

export interface ServerConfigResponse {
  data_version?: string;
  auth_required?: boolean;
  metadata?: CatalogStats & Record<string, unknown>;
  [key: string]: unknown;
}

export interface StorageQuotaBreakdown {
  totalBytes: number;
  conversationsBytes: number;
  buildsBytes: number;
  treesBytes: number;
  otherBytes: number;
  limitBytes: number;
}

export interface QuotaWarning {
  reason: 'high_watermark' | 'quota_exceeded';
  ratio: number;
  breakdown: StorageQuotaBreakdown;
  message: string;
}

export interface ConflictPolicy {
  builds: 'skip' | 'overwrite' | 'keep_both';
  trees: 'skip' | 'overwrite' | 'keep_both';
  conversations: 'skip' | 'overwrite' | 'keep_both';
  settings: 'skip' | 'overwrite';
  uniqueTags: 'merge_union' | 'overwrite' | 'skip';
  customLogic: 'skip' | 'overwrite' | 'keep_both';
}

export interface BackupManifest {
  format: 'poe2-foundry-bundle';
  schema_version: 1;
  created_at: string;
  source_app: 'web' | 'desktop' | 'cli' | 'migrate-v0';
  app_version: string;
  data_version?: string;
  encrypted: boolean;
  counts: {
    builds: number;
    trees: number;
    conversations: number;
    unique_tags: number;
    has_custom_logic: boolean;
    has_settings: boolean;
  };
  checksums?: Record<string, string>;
}

export interface BackupBundle {
  manifest: BackupManifest;
  settings?: Partial<RuntimeSettings>;
  providers?: ProviderProfile[];
  customLogic?: Partial<Record<Lang, string>>;
  uniqueTags?: Record<string, string[]>;
  trees?: TreePlan[];
  builds?: StoredCard[];
  conversations?: Conversation[];
}

export interface ChatRequestPayload {
  requestId: string;
  lang: Lang;
  mode: AgentMode;
  concise: boolean;
  messages: Array<{ role: 'user' | 'assistant' | 'system'; content: string }>;
  settings: RuntimeSettings;
  provider?: ProviderProfile;
  apiKey?: string;
  customLogic?: string;
  uniqueTags?: Record<string, string[]>;
  liveTree?: TreePlan | null;
  attachedBuilds?: StoredCard[];
}

export interface VisionAnalyzePayload {
  lang: Lang;
  images: Array<{ name: string; mimeType: string; dataUrl: string }>;
  prompt?: string;
  settings: RuntimeSettings;
  provider?: ProviderProfile;
  apiKey?: string;
  visionApiKey?: string;
}

export interface VisionAnalyzeResult {
  text: string;
  affixes: Array<{
    text: string;
    section: string;
    label: string;
    color?: string;
  }>;
  candidates: string[];
}

export interface TimelessMeta {
  jewels: Array<{ id: string; name: string; minSeed: number; maxSeed: number }>;
  sockets: Array<{ id: number; name: string; x: number; y: number; radius: number }>;
  conqueredPassives: Array<{ id: number; name: string; stats: string[] }>;
  presets: Array<{ id: string; name: string; notableIds: number[] }>;
  tradeConfig: Record<string, unknown>;
}

export interface TimelessInspectPayload {
  lang: Lang;
  jewelType: string;
  seed: number;
  socketId: number;
  conqueror?: string;
  desecratedOverrides?: number[];
}

export interface TimelessTradeUrlPayload {
  server: 'cn' | 'intl' | 'tw';
  league: string;
  jewelType: string;
  conqueror?: string;
  seeds: number[];
}

export interface P2FTransport {
  readonly kind: 'http' | 'tauri';
  assetUrl(assetKey: string): string;

  // Config & Catalogs
  getConfig(lang: Lang): Promise<ServerConfigResponse>;
  getStats(lang: Lang): Promise<CatalogStats>;
  getSlugMap(): Promise<SlugMap>;
  getHoverKeywords(lang: Lang): Promise<Record<string, unknown>>;
  getCatalog<T = Record<string, unknown>>(kind: CatalogKind, lang: Lang): Promise<T[]>;
  searchCatalog<T = Record<string, unknown>>(
    kind: 'mods' | 'uniques' | 'skills' | 'bases' | 'vaal' | 'monster_mods' | string,
    lang: Lang,
    query: Record<string, unknown>,
    signal?: AbortSignal
  ): Promise<SearchResult<T>>;
  getUniqueDetail(slug: string, lang: Lang): Promise<Record<string, unknown>>;
  getSkillDetail(slug: string, lang: Lang): Promise<Record<string, unknown>>;

  // Core Computations
  calcModProbability(payload: Record<string, unknown>): Promise<Record<string, unknown>>;
  searchMechanism(payload: Record<string, unknown>): Promise<Record<string, unknown>>;
  rankSkills(payload: Record<string, unknown>): Promise<SearchResult>;
  shortestPassivePath(payload: Record<string, unknown>): Promise<Record<string, unknown>>;

  // Passive Tree & Planner
  getPassiveGraph(lang: Lang): Promise<Record<string, unknown>>;
  getPassiveAtlas(): Promise<Record<string, unknown>>;
  previewPlannerEdit(payload: {
    lang: Lang;
    currentTree: TreePlan;
    ops: Array<Record<string, unknown>>;
  }): Promise<{ updatedTree: TreePlan; diff: Record<string, unknown> }>;

  // Timeless Jewel
  getTimelessMeta(lang: Lang): Promise<TimelessMeta>;
  inspectTimeless(payload: TimelessInspectPayload): Promise<Record<string, unknown>>;
  sweepTimeless(
    payload: Record<string, unknown>,
    signal?: AbortSignal
  ): Promise<Record<string, unknown>>;
  buildTimelessTradeUrl(payload: TimelessTradeUrlPayload): Promise<{ url: string; urls?: string[]; batches?: Array<Record<string, unknown>> }>;

  // Build Import & Lossless PoB2 Editor
  importBuild(payload: {
    lang: Lang;
    input: string;
    sourceHint?: 'auto' | 'pob' | 'pobbin' | 'wegame' | 'ninja' | 'xml';
  }): Promise<{ card: StoredCard; warnings: string[] }>;
  parseDecorateBuild(payload: {
    lang: Lang;
    pobXml?: string;
    pobCode?: string;
  }): Promise<Record<string, unknown>>;
  diagnoseBuild(payload: Record<string, unknown>): Promise<Record<string, unknown>>;
  pobEditorAction(
    action: 'inspect' | 'preview' | 'edit' | 'export' | 'apply-tree' | 'gear' | 'gear-search' | 'gear-mods' | 'gem-search',
    payload: Record<string, unknown>
  ): Promise<Record<string, unknown>>;

  // AI Chat (SSE / Channel streaming) & Vision
  streamChat(
    payload: ChatRequestPayload,
    onEvent: (event: ChatStreamEvent) => void,
    signal?: AbortSignal
  ): Promise<void>;
  cancelChat(requestId: string): Promise<void>;
  analyzeVision(
    payload: VisionAnalyzePayload,
    signal?: AbortSignal
  ): Promise<VisionAnalyzeResult>;
  fetchModels(payload: {
    baseUrl: string;
    protocol: ProviderProfile['protocol'];
    apiKey?: string;
  }): Promise<string[]>;
}

export interface StorageAdapter {
  readonly kind: 'localStorage' | 'sqlite';

  // Builds (BD Cards)
  listBuilds(): Promise<CardSummary[]>;
  getBuild(id: string): Promise<StoredCard | null>;
  saveBuild(card: StoredCard): Promise<void>;
  deleteBuild(id: string): Promise<void>;

  // Passive Tree Plans
  listTrees(): Promise<TreePlan[]>;
  getTree(id: string): Promise<TreePlan | null>;
  saveTree(plan: TreePlan): Promise<void>;
  deleteTree(id: string): Promise<void>;

  // Conversations
  listConversations(): Promise<ConvMeta[]>;
  getConversation(id: string): Promise<Conversation | null>;
  saveConversation(conv: Conversation): Promise<void>;
  deleteConversation(id: string): Promise<void>;
  pruneConversations?(ids: string[]): Promise<number>;
  clearConversations(): Promise<void>;

  // Preferences, Logic, Tags & Secrets
  getPrefs<T = Partial<RuntimeSettings>>(): Promise<T>;
  savePrefs<T = Partial<RuntimeSettings>>(prefs: T): Promise<void>;
  getCustomLogic(lang: Lang): Promise<string>;
  saveCustomLogic(lang: Lang, content: string): Promise<void>;
  getUniqueTags(): Promise<Record<string, string[]>>;
  saveUniqueTags(tags: Record<string, string[]>): Promise<void>;
  getProviders(): Promise<ProviderProfile[]>;
  saveProviders(providers: ProviderProfile[]): Promise<void>;
  getSecrets(): Promise<ProviderSecrets>;
  saveSecrets(secrets: ProviderSecrets): Promise<void>;

  // Storage Quota & Diagnostics
  getQuotaBreakdown(): Promise<StorageQuotaBreakdown>;
  onQuotaWarning?(listener: (warning: QuotaWarning) => void): () => void;
}

export interface DesktopCapabilities {
  readonly isDesktop: boolean;
  getDataDir?(): Promise<string>;
  packs?: {
    getActiveVersion(): Promise<string | null>;
    checkUpdate(): Promise<{ available: boolean; version?: string; notes?: string }>;
    installUpdate(version: string): Promise<void>;
  };
  updater?: {
    checkUpdate(): Promise<{ available: boolean; version?: string; notes?: string }>;
    installAndRestart(): Promise<void>;
  };
  native?: {
    openSaveDialog(opts: { defaultName: string; extensions: string[] }): Promise<string | null>;
    openFileDialog(opts: { extensions: string[]; multiple?: boolean }): Promise<string[]>;
    readClipboardText(): Promise<string>;
    toggleTrayVisibility?(): Promise<void>;
    setGlobalHotkey?(accelerator: string): Promise<void>;
  };
}
