//! Full 28-tool registry and strictly read-only/in-memory dispatcher backed by `p2f-core`.
//!
//! Zero disk writes: `edit_planner_tree` operates purely in-memory against `AgentRunContext::live_tree`
//! (or an optional per-turn draft) and returns a diff proposal in `ToolOutcome::tree_proposal`.

use std::collections::{BTreeMap, HashSet};

use p2f_core::catalog::query::{
    get_ascendancy, get_monster_stats, get_skill_detail, list_metadata, rank_skills_by_level,
    search_anoints, search_atlas_passives, search_bases, search_bosses, search_catalysts,
    search_constants, search_crafting, search_keywords, search_mechanism, search_mods,
    search_monster_mods, search_quest_rewards, search_skills, search_socketables, search_spectres,
    search_uniques, search_vaal_enchants, search_waystones, AnointQuery, AtlasQuery, BaseQuery,
    BossQuery, ConstantsQuery, CraftingQuery, MechanismQuery, ModQuery, MonsterModQuery,
    MonsterStatsQuery, QuestRewardQuery, RankSkillsQuery, SkillQuery, SocketableQuery,
    SpectreQuery, UniqueQuery, VaalEnchantQuery, WaystoneQuery,
};
use p2f_core::catalog::slang::normalize_keywords;
use p2f_core::datapack::DataPack;
use p2f_core::model::{Lang, TreePlan};
use p2f_core::mods::probability::{calc_mod_probability, ModProbabilityInput};
use p2f_core::tree::graph::{load_passive_graph, PassiveGraph};
use p2f_core::tree::planner::{
    aggregate_passive_stats, apply_planner_edit_with_graph, PlannerEditCmd,
};
use serde_json::{json, Map, Value};

use crate::types::{AgentRunContext, AiError, SkillRef, ToolOutcome, ToolSpec};

/// All 28 canonical tool definitions (language-neutral default: English schema descriptions).
pub fn tool_definitions() -> Vec<ToolSpec> {
    tool_definitions_for_lang(Lang::En)
}

/// All 28 canonical tool definitions with localized descriptions (`zh` / `en` / `tw`).
pub fn tool_definitions_for_lang(lang: Lang) -> Vec<ToolSpec> {
    let is_en = lang == Lang::En;
    let d = |zh: &str, en: &str| {
        if is_en {
            en.to_string()
        } else {
            zh.to_string()
        }
    };

    vec![
        ToolSpec {
            name: "list_metadata".into(),
            description: d(
                "列出数据库中所有装备分组、装备分类名称和词缀来源名称。不确定精确分类名或来源名时调用。",
                "List all available PoE2 equipment groups, categories, modifier sources, unique tabs/classes, and dataset counts.",
            ),
            parameters: json!({"type": "object", "properties": {}}),
            read_only: true,
        },
        ToolSpec {
            name: "search_mods".into(),
            description: d(
                "在 PoE2 装备词缀库中按关键词、部位、来源、前后缀、物品等级、最小数值等条件精确检索词缀。",
                "Search PoE2 item modifiers by keywords, category, category_group, source, affix_type ('Prefix'/'Suffix'/etc.), tag, mod_family, max_ilvl, or min_number.",
            ),
            parameters: json!({
                "type": "object",
                "properties": {
                    "keywords": {"type": "array", "items": {"type": "string"}},
                    "exclude_keywords": {"type": "array", "items": {"type": "string"}},
                    "category": {"type": "string"},
                    "category_group": {"type": "string"},
                    "source": {"type": "string"},
                    "affix_type": {"type": "string"},
                    "tag": {"type": "string"},
                    "mod_family": {"type": "string"},
                    "max_ilvl": {"type": "integer"},
                    "min_number": {"type": "number"},
                    "limit": {"type": "integer"}
                }
            }),
            read_only: true,
        },
        ToolSpec {
            name: "calc_mod_probability".into(),
            description: d(
                "精确计算某件装备在指定物品等级下，某个词缀池中目标词缀的权重占比和出现概率（自动处理渎灵+异界合池与词缀族互斥）。",
                "Calculate exact roll probability for target modifiers on a given PoE2 item category, item_level, affix_type, and source, handling mutually exclusive mod families and shared Desecrated pools.",
            ),
            parameters: json!({
                "type": "object",
                "properties": {
                    "category": {"type": "string"},
                    "item_level": {"type": "integer"},
                    "affix_type": {"type": "string"},
                    "source": {"type": "string"},
                    "target_keywords": {"type": "array", "items": {"type": "string"}},
                    "existing_families": {"type": "array", "items": {"type": "string"}}
                },
                "required": ["category", "item_level", "affix_type"]
            }),
            read_only: true,
        },
        ToolSpec {
            name: "search_uniques".into(),
            description: d(
                "在 PoE2 传奇（暗金）装备库中检索暗金装备的名称、底子、部位、固有词缀、传奇词缀和 Cultivated 变异词缀。",
                "Search PoE2 Unique items by keywords, tab, item_class, custom_tag, or only_cultivated.",
            ),
            parameters: json!({
                "type": "object",
                "properties": {
                    "keywords": {"type": "array", "items": {"type": "string"}},
                    "exclude_keywords": {"type": "array", "items": {"type": "string"}},
                    "item_class": {"type": "string"},
                    "tab": {"type": "string"},
                    "custom_tag": {"type": "string"},
                    "only_cultivated": {"type": "boolean"},
                    "limit": {"type": "integer"}
                }
            }),
            read_only: true,
        },
        ToolSpec {
            name: "search_skills".into(),
            description: d(
                "在独立全量技能与宝石库中查询主动技能、辅助宝石、精神增益与装备自带技能。",
                "Search PoE2 Skill Gems, Support Gems, Spirit/Buff Gems, and Item Skills by keywords, category, gem_color, or tag.",
            ),
            parameters: json!({
                "type": "object",
                "properties": {
                    "keywords": {"type": "array", "items": {"type": "string"}},
                    "category": {"type": "string"},
                    "gem_color": {"type": "string"},
                    "limit": {"type": "integer"}
                }
            }),
            read_only: true,
        },
        ToolSpec {
            name: "get_skill_detail".into(),
            description: d(
                "获取单个技能/辅助宝石的完整详情，包含 1—40 级等级数值表、推荐辅助宝石与 Supported By / Supported Gems 列表。",
                "Get full detail for a single PoE2 skill/support gem by slug, including 1-40 Level Effect table, Recommended Supports, and Supported By / Supported Gems lists.",
            ),
            parameters: json!({
                "type": "object",
                "properties": {
                    "slug": {"type": "string"}
                },
                "required": ["slug"]
            }),
            read_only: true,
        },
        ToolSpec {
            name: "rank_skills_by_level".into(),
            description: d(
                "扫描全部技能宝石的 Level Effect 等级表，按指定等级精确排行（attack_multiplier / spell_damage / mana）。",
                "Scan all PoE2 skill gems at a specific level and rank by attack_multiplier, spell_damage, or mana cost.",
            ),
            parameters: json!({
                "type": "object",
                "properties": {
                    "level": {"type": "integer"},
                    "metric": {"type": "string", "enum": ["attack_multiplier", "spell_damage", "mana"]},
                    "tag_filter": {"type": "string"},
                    "top_n": {"type": "integer"}
                },
                "required": ["level", "metric"]
            }),
            read_only: true,
        },
        ToolSpec {
            name: "search_mechanism".into(),
            description: d(
                "确定性多路机制检索工具：同时扫描稀有词缀、暗金与技能/精神增益/辅助宝石中的缩放、转化与消耗机制。",
                "Deterministic multi-pattern mechanic search across Uniques, Modifiers, and Skills for stat stacking, conversion, gain-as-extra, or cost/sacrifice mechanics.",
            ),
            parameters: json!({
                "type": "object",
                "properties": {
                    "core_stat": {"type": "string"},
                    "goal": {"type": "string"},
                    "scope": {"type": "string", "enum": ["skills", "equipment", "all"]}
                },
                "required": ["core_stat"]
            }),
            read_only: true,
        },
        ToolSpec {
            name: "search_anoints".into(),
            description: d(
                "查询液化情感（Liquid Emotions）项链涂油配方与专属核心天赋。",
                "Search PoE2 Liquid Emotion Anoint recipes for Notable passives by keywords, emotion name, or anoint_only flag.",
            ),
            parameters: json!({
                "type": "object",
                "properties": {
                    "keywords": {"type": "array", "items": {"type": "string"}},
                    "emotions": {"type": "array", "items": {"type": "string"}},
                    "anoint_only": {"type": "boolean"},
                    "include_emotion_items": {"type": "boolean"},
                    "limit": {"type": "integer"}
                }
            }),
            read_only: true,
        },
        ToolSpec {
            name: "get_ascendancy".into(),
            description: d(
                "按职业或升华名查询升华树；不传 name 时列出全部升华职业。",
                "Look up Ascendancies by class, node or skill. Omit name to list all ascendancies.",
            ),
            parameters: json!({
                "type": "object",
                "properties": {
                    "name": {"type": "string"}
                }
            }),
            read_only: true,
        },
        ToolSpec {
            name: "search_passives".into(),
            description: d(
                "在 PoE2 天赋树中搜索基石天赋、核心天赋、升华天赋、小天赋或珠宝插槽。",
                "Search PoE2 Passive Skill Tree nodes (Keystones, Notables, Smalls, Ascendancy nodes, Jewel Sockets) by keywords, node_type, or ascendancy.",
            ),
            parameters: json!({
                "type": "object",
                "properties": {
                    "keywords": {"type": "array", "items": {"type": "string"}},
                    "node_type": {"type": "string"},
                    "ascendancy": {"type": "string"},
                    "limit": {"type": "integer"}
                }
            }),
            read_only: true,
        },
        ToolSpec {
            name: "shortest_passive_path".into(),
            description: d(
                "使用无向图 BFS 算法精确计算天赋树最短路径与所需天赋点数。",
                "Compute shortest BFS path and passive point cost from a class/ascendancy start or node to one or more target passive node names or IDs.",
            ),
            parameters: json!({
                "type": "object",
                "properties": {
                    "start": {"type": "string"},
                    "targets": {"type": "array", "items": {"type": "string"}}
                },
                "required": ["start", "targets"]
            }),
            read_only: true,
        },
        ToolSpec {
            name: "get_planner_tree".into(),
            description: d(
                "按需读取玩家右侧交互式天赋规划器中当前正在编辑的天赋树完整状态（内存只读）。",
                "Read on-demand the live state of the player's interactive Passive Tree Planner (class, ascendancy, trunk & weapon sets, notables/keystones, jewel radii, anoint, aggregated stats).",
            ),
            parameters: json!({"type": "object", "properties": {}}),
            read_only: true,
        },
        ToolSpec {
            name: "edit_planner_tree".into(),
            description: d(
                "基于内存草稿生成右侧交互式天赋规划器的修改提案（不直接写入磁盘，返回 diff 供用户确认）。",
                "Propose edits to the player's interactive Passive Tree Planner strictly in-memory (returns a diff proposal without writing to disk).",
            ),
            parameters: json!({
                "type": "object",
                "properties": {
                    "add_targets": {"type": "array", "items": {"type": "string"}},
                    "remove_targets": {"type": "array", "items": {"type": "string"}},
                    "pool": {"type": "string", "enum": ["main", "set1", "set2", "set3", "asc"]},
                    "trim_dead_ends": {"type": "boolean"},
                    "reconnect_detached": {"type": "boolean"},
                    "set_jewels": {
                        "type": "array",
                        "items": {
                            "type": "object",
                            "properties": {
                                "node": {"type": "string"},
                                "size": {"type": "string"},
                                "color": {"type": "string"}
                            },
                            "required": ["node", "size"]
                        }
                    },
                    "remove_jewels": {"type": "array", "items": {"type": "string"}},
                    "set_anoint": {"type": "string"},
                    "default_attr": {"type": "string", "enum": ["str", "dex", "int"]},
                    "plan_name": {"type": "string"}
                }
            }),
            read_only: false,
        },
        ToolSpec {
            name: "search_bases".into(),
            description: d(
                "检索 PoE2 装备底材并支持按 req_level / phys_dps / armour / evasion / es / ward / crit / aps / block / spirit 排序。",
                "Search PoE2 base item types with sorting by req_level, phys_dps, armour, evasion, es, ward, crit, aps, block, or spirit.",
            ),
            parameters: json!({
                "type": "object",
                "properties": {
                    "keywords": {"type": "array", "items": {"type": "string"}},
                    "group": {"type": "string"},
                    "category": {"type": "string"},
                    "min_req_level": {"type": "integer"},
                    "max_req_level": {"type": "integer"},
                    "has_implicit": {"type": "boolean"},
                    "sort_by": {"type": "string", "enum": ["req_level", "req_level_asc", "phys_dps", "armour", "evasion", "es", "ward", "crit", "aps", "block", "spirit"]},
                    "limit": {"type": "integer"}
                }
            }),
            read_only: true,
        },
        ToolSpec {
            name: "search_vaal_enchants".into(),
            description: d(
                "查询 PoE2 各装备/珠宝部位的瓦尔宝珠腐化附魔词条池。",
                "Search PoE2 Vaal Orb Corrupted Enchantment pools for any equipment or jewel category.",
            ),
            parameters: json!({
                "type": "object",
                "properties": {
                    "category": {"type": "string"},
                    "group": {"type": "string"},
                    "keywords": {"type": "array", "items": {"type": "string"}},
                    "limit": {"type": "integer"}
                }
            }),
            read_only: true,
        },
        ToolSpec {
            name: "search_monster_mods".into(),
            description: d(
                "查询 PoE2 怪物词缀（罪恶枷锁、传奇、精华、迷雾、猎魔等）。",
                "Search PoE2 Monster Modifiers by keywords, mod_type, min_level, or max_level.",
            ),
            parameters: json!({
                "type": "object",
                "properties": {
                    "keywords": {"type": "array", "items": {"type": "string"}},
                    "mod_type": {"type": "string"},
                    "min_level": {"type": "integer"},
                    "max_level": {"type": "integer"},
                    "limit": {"type": "integer"}
                }
            }),
            read_only: true,
        },
        ToolSpec {
            name: "search_bosses".into(),
            description: d(
                "查询 PoE2 终局 Boss 及其专属暗金/血统辅助掉落池，支持按物品反查 Boss。",
                "Search PoE2 Pinnacle Bosses and their exclusive Unique / Lineage Support drop pools, or reverse-lookup which boss drops an item.",
            ),
            parameters: json!({
                "type": "object",
                "properties": {
                    "keywords": {"type": "array", "items": {"type": "string"}},
                    "category": {"type": "string"},
                    "limit": {"type": "integer"}
                }
            }),
            read_only: true,
        },
        ToolSpec {
            name: "search_socketables".into(),
            description: d(
                "查询符文、灵魂核心、雕像等增幅器镶嵌在各部位的属性与命定（Bonded）词缀。",
                "Search the standalone PoE2 Socketables (Runes, Soul Cores, Idols) catalog across all item slots including Bonded effects.",
            ),
            parameters: json!({
                "type": "object",
                "properties": {
                    "keywords": {"type": "array", "items": {"type": "string"}},
                    "slot": {"type": "string"},
                    "only_bonded": {"type": "boolean"},
                    "limit": {"type": "integer"}
                }
            }),
            read_only: true,
        },
        ToolSpec {
            name: "search_atlas_passives".into(),
            description: d(
                "查询 PoE2 异界天赋树节点（裂隙、驱灵、迷雾、先祖秘藏、深渊、引路石、Boss）。",
                "Search PoE2 Atlas Passive Skill Tree nodes.",
            ),
            parameters: json!({
                "type": "object",
                "properties": {
                    "keywords": {"type": "array", "items": {"type": "string"}},
                    "node_type": {"type": "string"},
                    "limit": {"type": "integer"}
                }
            }),
            read_only: true,
        },
        ToolSpec {
            name: "get_monster_stats".into(),
            description: d(
                "查询 PoE2 1–100 级怪物基础面板表（伤害、闪避、命中、生命、护甲、经验值等）。",
                "Look up PoE2 1-100 base Monster Stats (damage, evasion, accuracy, life, armour, xp, minion life/damage).",
            ),
            parameters: json!({
                "type": "object",
                "properties": {
                    "level": {"type": "integer"},
                    "min_level": {"type": "integer"},
                    "max_level": {"type": "integer"}
                }
            }),
            read_only: true,
        },
        ToolSpec {
            name: "search_spectres".into(),
            description: d(
                "查询 PoE2 可束缚灵体与可驯服野兽怪物库。",
                "Search PoE2 Bind Spectre & Tame Beast catalog including Spirit cost, resistances, spawn areas, variants, and monster skills.",
            ),
            parameters: json!({
                "type": "object",
                "properties": {
                    "keywords": {"type": "array", "items": {"type": "string"}},
                    "only_spectre": {"type": "boolean"},
                    "only_tame": {"type": "boolean"},
                    "category": {"type": "string"},
                    "max_spirit": {"type": "integer"},
                    "min_spirit": {"type": "integer"},
                    "area": {"type": "string"},
                    "limit": {"type": "integer"}
                }
            }),
            read_only: true,
        },
        ToolSpec {
            name: "search_catalysts".into(),
            description: d(
                "查询 PoE2 催化剂及其对应的戒指/项链品质强化词缀标签。",
                "Search PoE2 Catalysts and the ring/amulet modifier tags they enhance.",
            ),
            parameters: json!({
                "type": "object",
                "properties": {
                    "keywords": {"type": "array", "items": {"type": "string"}},
                    "limit": {"type": "integer"}
                }
            }),
            read_only: true,
        },
        ToolSpec {
            name: "search_quest_rewards".into(),
            description: d(
                "查询 PoE2 剧情任务永久奖励与各章任务奖励汇总。",
                "Search PoE2 campaign permanent bonuses and act quest rewards.",
            ),
            parameters: json!({
                "type": "object",
                "properties": {
                    "keywords": {"type": "array", "items": {"type": "string"}},
                    "category": {"type": "string"},
                    "act": {"type": "string"},
                    "limit": {"type": "integer"}
                }
            }),
            read_only: true,
        },
        ToolSpec {
            name: "search_waystones".into(),
            description: d(
                "查询 PoE2 引路石终局地图词缀、渎灵词缀、区域抗性惩罚与地图装置配方。",
                "Search PoE2 Waystone endgame map modifiers, Desecrated waystone mods, resistance penalties, map device recipes, and tier progression.",
            ),
            parameters: json!({
                "type": "object",
                "properties": {
                    "keywords": {"type": "array", "items": {"type": "string"}},
                    "section": {"type": "string"},
                    "affix_type": {"type": "string"},
                    "limit": {"type": "integer"}
                }
            }),
            read_only: true,
        },
        ToolSpec {
            name: "search_game_constants".into(),
            description: d(
                "查询 PoE2 游戏基础公式常数、角色/怪物默认属性、升级经验表与宝石等级插槽表。",
                "Search PoE2 core Game Constants, character/monster defaults, XP table, and gem tier/socket progression.",
            ),
            parameters: json!({
                "type": "object",
                "properties": {
                    "keywords": {"type": "array", "items": {"type": "string"}},
                    "category": {"type": "string"},
                    "limit": {"type": "integer"}
                }
            }),
            read_only: true,
        },
        ToolSpec {
            name: "search_crafting".into(),
            description: d(
                "查询 PoE2 做装通货、工艺预兆与亵渎骨头。",
                "Search PoE2 Crafting currencies, Omens, and Desecration bones by keywords or category.",
            ),
            parameters: json!({
                "type": "object",
                "properties": {
                    "keywords": {"type": "array", "items": {"type": "string"}},
                    "category": {"type": "string"},
                    "limit": {"type": "integer"}
                }
            }),
            read_only: true,
        },
        ToolSpec {
            name: "search_keywords".into(),
            description: d(
                "查询 PoE2 官方游戏机制关键词词典（死亡凋零、曝露、在场、被包围、致盲、能量护盾等）。",
                "Look up official PoE2 game mechanic keyword definitions.",
            ),
            parameters: json!({
                "type": "object",
                "properties": {
                    "query": {"type": "string"}
                },
                "required": ["query"]
            }),
            read_only: true,
        },
    ]
}

/// Convert the tool registry into OpenAI `/chat/completions` function tool objects.
pub fn tools_for_openai(lang: Lang, allow: Option<&[&str]>) -> Vec<Value> {
    tool_definitions_for_lang(lang)
        .into_iter()
        .filter(|t| allow.is_none_or(|a| a.contains(&t.name.as_str())))
        .map(|t| {
            json!({
                "type": "function",
                "function": {
                    "name": t.name,
                    "description": t.description,
                    "parameters": t.parameters
                }
            })
        })
        .collect()
}

/// Convert the tool registry into OpenAI `/responses` tool objects.
pub fn tools_for_responses(lang: Lang, allow: Option<&[&str]>) -> Vec<Value> {
    tool_definitions_for_lang(lang)
        .into_iter()
        .filter(|t| allow.is_none_or(|a| a.contains(&t.name.as_str())))
        .map(|t| {
            json!({
                "type": "function",
                "name": t.name,
                "description": t.description,
                "parameters": t.parameters
            })
        })
        .collect()
}

/// Convert the tool registry into Anthropic `/v1/messages` tool objects.
pub fn tools_for_anthropic(lang: Lang, allow: Option<&[&str]>) -> Vec<Value> {
    tool_definitions_for_lang(lang)
        .into_iter()
        .filter(|t| allow.is_none_or(|a| a.contains(&t.name.as_str())))
        .map(|t| {
            json!({
                "name": t.name,
                "description": t.description,
                "input_schema": t.parameters
            })
        })
        .collect()
}

/// Dispatch any of the 28 tools against `&DataPack` and `&AgentRunContext` (zero disk writes).
pub fn dispatch_tool(
    name: &str,
    args: &Value,
    pack: &DataPack,
    ctx: &AgentRunContext,
) -> Result<ToolOutcome, AiError> {
    dispatch_tool_with_draft(name, args, pack, ctx, None)
}

/// Dispatch a tool, optionally overlaying an in-memory `TreePlan` draft for chained edits.
pub fn dispatch_tool_with_draft(
    name: &str,
    args: &Value,
    pack: &DataPack,
    ctx: &AgentRunContext,
    draft: Option<&TreePlan>,
) -> Result<ToolOutcome, AiError> {
    let lang = ctx.lang;
    let rs = &ctx.settings;
    let obj = args.as_object();
    let mut skill_refs = Vec::new();
    let mut tree_proposal = None;
    let mut passive_path = None;

    let result = match name {
        "list_metadata" => list_metadata(pack, lang, &ctx.user_tags)?,
        "search_mods" => {
            let mut q: ModQuery = deserialize_or_default(args);
            if obj.and_then(|m| m.get("limit")).is_none() {
                q.limit = rs.limit_mods;
            }
            search_mods(pack, lang, &q)?
        }
        "calc_mod_probability" => {
            let input: ModProbabilityInput = serde_json::from_value(args.clone())
                .map_err(|e| AiError::InvalidInput(format!("calc_mod_probability args: {e}")))?;
            let res = calc_mod_probability(pack, lang, &input)?;
            serde_json::to_value(res)?
        }
        "search_uniques" => {
            let mut q: UniqueQuery = deserialize_or_default(args);
            if obj.and_then(|m| m.get("limit")).is_none() {
                q.limit = rs.limit_uniques;
            }
            compact_uniques(search_uniques(pack, lang, &q, &ctx.user_tags)?)
        }
        "search_bases" => {
            let mut q: BaseQuery = deserialize_or_default(args);
            if obj.and_then(|m| m.get("limit")).is_none() {
                q.limit = rs.limit_bases;
            }
            compact_bases(search_bases(pack, lang, &q)?)
        }
        "search_skills" => {
            let mut q: SkillQuery = deserialize_or_default(args);
            if obj.and_then(|m| m.get("limit")).is_none() {
                q.limit = rs.limit_skills;
            }
            let raw = search_skills(pack, lang, &q)?;
            extract_skill_refs(&raw, "items", &mut skill_refs);
            compact_skills(raw)
        }
        "get_skill_detail" => {
            let slug = obj
                .and_then(|m| m.get("slug"))
                .and_then(|v| v.as_str())
                .unwrap_or("");
            match get_skill_detail(pack, lang, slug)? {
                None => json!({"error": format!("skill not found: {slug}")}),
                Some(det) => {
                    if let (Some(s), Some(n)) = (
                        det.get("slug").and_then(|v| v.as_str()),
                        det.get("name").and_then(|v| v.as_str()),
                    ) {
                        skill_refs.push(SkillRef {
                            slug: s.to_string(),
                            name: n.to_string(),
                            category: det
                                .get("category")
                                .and_then(|v| v.as_str())
                                .unwrap_or("")
                                .to_string(),
                        });
                    }
                    compact_skill_detail(&det)
                }
            }
        }
        "rank_skills_by_level" => {
            let mut q: RankSkillsQuery = deserialize_or_default(args);
            if obj.and_then(|m| m.get("top_n")).is_none() {
                q.top_n = rs.limit_rank_top_n;
            }
            let raw = rank_skills_by_level(pack, lang, &q)?;
            extract_skill_refs(&raw, "top_items", &mut skill_refs);
            raw
        }
        "search_mechanism" => {
            let mut q: MechanismQuery = serde_json::from_value(args.clone())
                .map_err(|e| AiError::InvalidInput(format!("search_mechanism args: {e}")))?;
            if obj.and_then(|m| m.get("limit_uniques")).is_none() {
                q.limit_uniques = rs.limit_mech_uniques;
            }
            if obj.and_then(|m| m.get("limit_mods")).is_none() {
                q.limit_mods = rs.limit_mech_mods;
            }
            if obj.and_then(|m| m.get("limit_skills")).is_none() {
                q.limit_skills = rs.limit_mech_skills;
            }
            let raw = search_mechanism(pack, lang, &q, &ctx.user_tags)?;
            extract_skill_refs(&raw, "skills", &mut skill_refs);
            raw
        }
        "search_anoints" => {
            let mut q: AnointQuery = deserialize_or_default(args);
            if obj.and_then(|m| m.get("limit")).is_none() {
                q.limit = rs.limit_anoints;
            }
            search_anoints(pack, lang, &q)?
        }
        "get_ascendancy" => {
            let asc_name = obj
                .and_then(|m| m.get("name"))
                .and_then(|v| v.as_str())
                .filter(|s| !s.trim().is_empty());
            compact_ascendancy(get_ascendancy(pack, lang, asc_name)?, asc_name.is_some())
        }
        "search_passives" => {
            let graph = load_passive_graph(pack, lang)?;
            search_passives_in_graph(&graph, args, lang, rs.limit_passives)
        }
        "shortest_passive_path" => {
            let graph = load_passive_graph(pack, lang)?;
            let start = obj
                .and_then(|m| m.get("start"))
                .and_then(|v| v.as_str())
                .unwrap_or("");
            let target_strs: Vec<String> = obj
                .and_then(|m| m.get("targets"))
                .and_then(|v| v.as_array())
                .map(|arr| {
                    arr.iter()
                        .filter_map(|v| v.as_str().map(str::to_string))
                        .collect()
                })
                .unwrap_or_default();
            let refs: Vec<&str> = target_strs.iter().map(String::as_str).collect();
            let val = serde_json::to_value(graph.shortest_passive_path(start, &refs))?;
            if val.get("error").is_none() {
                passive_path = Some(val.clone());
            }
            val
        }
        "get_planner_tree" => {
            let active_tree = draft.or(ctx.live_tree.as_ref());
            match active_tree {
                None => json!({
                    "has_tree": false,
                    "message": if lang == Lang::En {
                        "No live planner tree is currently attached."
                    } else {
                        "当前未挂载右侧天赋规划器。"
                    }
                }),
                Some(plan) => {
                    let graph = load_passive_graph(pack, lang)?;
                    summarize_planner_tree(plan, &graph, lang)
                }
            }
        }
        "edit_planner_tree" => {
            let active_tree = draft.or(ctx.live_tree.as_ref());
            match active_tree {
                None => json!({
                    "ok": false,
                    "error": if lang == Lang::En {
                        "No live planner tree is attached; cannot generate an edit proposal."
                    } else {
                        "当前未挂载右侧天赋规划器，无法生成修改提案。"
                    }
                }),
                Some(plan) => {
                    let cmd: PlannerEditCmd = deserialize_or_default(args);
                    let graph = load_passive_graph(pack, lang)?;
                    let outcome = apply_planner_edit_with_graph(plan, &cmd, &graph, lang);
                    let mut summary = serde_json::to_value(&outcome)?;
                    if let Some(map) = summary.as_object_mut() {
                        map.remove("updated_tree");
                        if outcome.ok {
                            map.insert(
                                "message".to_string(),
                                json!("Preview only (in-memory proposal). Awaiting user confirmation. / 仅生成内存预览提案，等待用户确认。"),
                            );
                        }
                    }
                    if outcome.ok {
                        tree_proposal = Some(outcome);
                    }
                    summary
                }
            }
        }
        "search_vaal_enchants" => {
            let q: VaalEnchantQuery = deserialize_or_default(args);
            search_vaal_enchants(pack, lang, &q)?
        }
        "search_monster_mods" => {
            let q: MonsterModQuery = deserialize_or_default(args);
            search_monster_mods(pack, lang, &q)?
        }
        "search_bosses" => {
            let q: BossQuery = deserialize_or_default(args);
            search_bosses(pack, lang, &q)?
        }
        "search_socketables" => {
            let q: SocketableQuery = deserialize_or_default(args);
            search_socketables(pack, lang, &q)?
        }
        "search_atlas_passives" => {
            let q: AtlasQuery = deserialize_or_default(args);
            search_atlas_passives(pack, lang, &q)?
        }
        "get_monster_stats" => {
            let q: MonsterStatsQuery = deserialize_or_default(args);
            get_monster_stats(pack, lang, &q)?
        }
        "search_spectres" => {
            let q: SpectreQuery = deserialize_or_default(args);
            compact_spectres(search_spectres(pack, lang, &q)?)
        }
        "search_catalysts" => {
            let keywords: Vec<String> = obj
                .and_then(|m| m.get("keywords"))
                .and_then(|v| v.as_array())
                .map(|arr| {
                    arr.iter()
                        .filter_map(|v| v.as_str().map(str::to_string))
                        .collect()
                })
                .unwrap_or_default();
            let limit = obj
                .and_then(|m| m.get("limit"))
                .and_then(|v| v.as_u64())
                .map(|v| v as usize)
                .unwrap_or(40);
            search_catalysts(pack, lang, &keywords, limit)?
        }
        "search_quest_rewards" => {
            let q: QuestRewardQuery = deserialize_or_default(args);
            search_quest_rewards(pack, lang, &q)?
        }
        "search_waystones" => {
            let q: WaystoneQuery = deserialize_or_default(args);
            search_waystones(pack, lang, &q)?
        }
        "search_game_constants" => {
            let q: ConstantsQuery = deserialize_or_default(args);
            search_constants(pack, lang, &q)?
        }
        "search_crafting" => {
            let q: CraftingQuery = deserialize_or_default(args);
            compact_crafting(search_crafting(pack, lang, &q)?)
        }
        "search_keywords" => {
            let query = obj
                .and_then(|m| m.get("query"))
                .and_then(|v| v.as_str())
                .unwrap_or("");
            let limit = obj
                .and_then(|m| m.get("limit"))
                .and_then(|v| v.as_u64())
                .map(|v| v as usize)
                .unwrap_or(rs.limit_keywords);
            search_keywords(pack, lang, query, limit)?
        }
        other => json!({ "error": format!("unknown tool: {other}") }),
    };

    Ok(ToolOutcome {
        result,
        tree_proposal,
        skill_refs,
        passive_path,
    })
}

/// Produce a compact tool-call summary matching upstream `multi_agent.py::_summarize_tool`.
pub fn summarize_tool_result(name: &str, result: &Value) -> Value {
    match name {
        "search_mods" => json!({
            "matched_raw_rows": result.get("matched_raw_rows").and_then(Value::as_u64).unwrap_or(0),
            "grouped_count": result.get("grouped_count").and_then(Value::as_u64).unwrap_or(0),
        }),
        "calc_mod_probability" => json!({
            "pool_mod_count": result.get("pool_mod_count").and_then(Value::as_u64).unwrap_or(0),
            "total_weight": result.get("total_weight").and_then(Value::as_u64).unwrap_or(0),
            "combined_probability_pct": result.get("combined_probability_pct"),
        }),
        "get_skill_detail" => json!({
            "name": result.get("name"),
            "level_rows": result.get("level_effect").and_then(|l| l.get("rows")).and_then(Value::as_array).map_or(0, Vec::len),
            "supported_by": result.get("supported_by_names").and_then(Value::as_array).map_or(0, Vec::len),
        }),
        "rank_skills_by_level" => {
            let top = result.get("top_items").and_then(Value::as_array);
            let top1 = top
                .and_then(|a| a.first())
                .map(|t| {
                    format!(
                        "{} ({})",
                        t.get("name").and_then(Value::as_str).unwrap_or(""),
                        t.get("metric_value").map(|v| v.to_string()).unwrap_or_default()
                    )
                })
                .unwrap_or_else(|| "-".into());
            json!({
                "scanned_gems": result.get("scanned_gems").and_then(Value::as_u64).unwrap_or(0),
                "top1": top1,
            })
        }
        "search_mechanism" => {
            let mut m = Map::new();
            if let Some(v) = result.get("unique_matched_count") {
                m.insert("uniques".into(), v.clone());
            }
            if let Some(v) = result.get("mod_matched_count") {
                m.insert("mods".into(), v.clone());
            }
            if let Some(v) = result.get("skill_matched_count") {
                m.insert("skills".into(), v.clone());
            }
            Value::Object(m)
        }
        "shortest_passive_path" => json!({
            "total_points": result.get("total_points_required"),
            "targets": result.get("targets"),
        }),
        "get_planner_tree" => json!({
            "has_tree": result.get("has_tree"),
            "class": result.get("class"),
            "ascendancy": result.get("ascendancy"),
            "points_spent": result.get("points_spent"),
            "active_jewel_radii": result.get("active_jewel_radii"),
        }),
        "edit_planner_tree" => json!({
            "ok": result.get("ok"),
            "points_before": result.get("points_before"),
            "points_after": result.get("points_after"),
            "points_delta": result.get("points_delta"),
        }),
        _ => json!({
            "matched_count": result.get("matched_count").and_then(Value::as_u64).unwrap_or(0),
        }),
    }
}

fn deserialize_or_default<T: serde::de::DeserializeOwned + Default>(value: &Value) -> T {
    if value.is_null() {
        T::default()
    } else {
        serde_json::from_value(value.clone()).unwrap_or_default()
    }
}

fn extract_skill_refs(raw: &Value, array_key: &str, out: &mut Vec<SkillRef>) {
    let Some(items) = raw.get(array_key).and_then(Value::as_array) else {
        return;
    };
    for it in items {
        let (Some(slug), Some(name)) = (
            it.get("slug").and_then(Value::as_str),
            it.get("name").and_then(Value::as_str),
        ) else {
            continue;
        };
        if !slug.is_empty() && !name.is_empty() && !out.iter().any(|r| r.slug == slug) {
            out.push(SkillRef {
                slug: slug.to_string(),
                name: name.to_string(),
                category: it
                    .get("category")
                    .and_then(Value::as_str)
                    .unwrap_or("")
                    .to_string(),
            });
        }
    }
}

fn compact_bases(res: Value) -> Value {
    let items: Vec<Value> = res
        .get("items")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .map(|it| {
                    let mut row = json!({
                        "name": it.get("name"),
                        "name_en": it.get("name_en"),
                        "category": it.get("category"),
                        "req_level": it.get("req_level"),
                        "requirements": it.get("requirements").cloned().unwrap_or(json!("")),
                        "properties": it.get("properties").cloned().unwrap_or(json!([])),
                        "implicits": it.get("implicits").cloned().unwrap_or(json!([])),
                    });
                    if let Some(dps) = it.get("phys_dps").filter(|v| !v.is_null()) {
                        row["phys_dps"] = dps.clone();
                    }
                    if let Some(gs) = it.get("granted_skills").filter(|v| !v.is_null()) {
                        row["granted_skills"] = gs.clone();
                    }
                    row
                })
                .collect()
        })
        .unwrap_or_default();
    json!({
        "matched_count": res.get("matched_count").cloned().unwrap_or(json!(0)),
        "truncated": res.get("truncated").cloned().unwrap_or(json!(false)),
        "items": items,
    })
}

fn compact_uniques(res: Value) -> Value {
    let items: Vec<Value> = res
        .get("items")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .map(|it| {
                    let mut row = json!({
                        "name": it.get("name"),
                        "base_type": it.get("base_type"),
                        "item_class": it.get("item_class"),
                        "requirements": it.get("requirements"),
                        "implicit_mods": it.get("implicit_mods"),
                        "explicit_mods": it.get("explicit_mods"),
                        "image_web_path": it.get("image_web_path"),
                    });
                    for extra in ["cultivated_mods", "affinity_mods", "exclusive_mods", "custom_tags"] {
                        if let Some(v) = it.get(extra).filter(|v| {
                            v.as_array().is_some_and(|a| !a.is_empty())
                        }) {
                            row[extra] = v.clone();
                        }
                    }
                    row
                })
                .collect()
        })
        .unwrap_or_default();
    json!({
        "matched_count": res.get("matched_count").cloned().unwrap_or(json!(0)),
        "same_line_matched_count": res.get("same_line_matched_count").cloned().unwrap_or(json!(0)),
        "truncated": res.get("truncated").cloned().unwrap_or(json!(false)),
        "items": items,
    })
}

fn compact_skills(res: Value) -> Value {
    let items: Vec<Value> = res
        .get("items")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .map(|it| {
                    json!({
                        "slug": it.get("slug"),
                        "name": it.get("name"),
                        "category": it.get("category"),
                        "gem_color": it.get("gem_color"),
                        "type_line": it.get("type_line"),
                        "tags": it.get("tags"),
                        "properties": it.get("properties"),
                        "requirements": it.get("requirements"),
                        "description": it.get("description"),
                        "explicit_mods": it.get("explicit_mods"),
                        "quality_mods": it.get("quality_mods"),
                        "secondary_quality_mods": it.get("secondary_quality_mods").cloned().unwrap_or(json!([])),
                        "drop_source": it.get("drop_source").cloned().unwrap_or(json!("")),
                        "supported_by_count": it.get("supported_by").and_then(Value::as_array).map_or(0, Vec::len),
                        "supported_gems_count": it.get("supported_gems").and_then(Value::as_array).map_or(0, Vec::len),
                    })
                })
                .collect()
        })
        .unwrap_or_default();
    json!({
        "matched_count": res.get("matched_count").cloned().unwrap_or(json!(0)),
        "truncated": res.get("truncated").cloned().unwrap_or(json!(false)),
        "items": items,
    })
}

fn compact_skill_detail(det: &Value) -> Value {
    let names_of = |key: &str| -> Vec<String> {
        det.get(key)
            .and_then(Value::as_array)
            .map(|a| {
                a.iter()
                    .filter_map(|x| x.get("name").and_then(Value::as_str).map(str::to_string))
                    .collect()
            })
            .unwrap_or_default()
    };
    json!({
        "slug": det.get("slug"),
        "name": det.get("name"),
        "category": det.get("category"),
        "type_line": det.get("type_line"),
        "tags": det.get("tags"),
        "active_types": det.get("active_types"),
        "properties": det.get("properties"),
        "requirements": det.get("requirements"),
        "description": det.get("description"),
        "explicit_mods": det.get("explicit_mods"),
        "quality_mods": det.get("quality_mods"),
        "secondary_quality_mods": det.get("secondary_quality_mods").cloned().unwrap_or(json!([])),
        "drop_source": det.get("drop_source").cloned().unwrap_or(json!("")),
        "from_sources": det.get("from_sources"),
        "recommended_supports": det.get("recommended_supports"),
        "level_effect": det.get("level_effect"),
        "supported_by_names": names_of("supported_by_items"),
        "supported_gems_names": names_of("supported_gems_items"),
    })
}

fn compact_spectres(res: Value) -> Value {
    let items: Vec<Value> = res
        .get("items")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .map(|it| {
                    let mut row = json!({
                        "slug": it.get("slug").cloned().unwrap_or(json!("")),
                        "name": it.get("name").cloned().unwrap_or(json!("")),
                        "category": it.get("category").cloned().unwrap_or(json!("")),
                        "damage_pct": it.get("damage_pct").cloned().unwrap_or(json!("")),
                        "life_pct": it.get("life_pct").cloned().unwrap_or(json!("")),
                        "spectre_spirit": it.get("spectre_spirit").cloned().unwrap_or(json!("")),
                        "tame_spirit": it.get("tame_spirit").cloned().unwrap_or(json!("")),
                        "resists": it.get("resists").cloned().unwrap_or(json!([])),
                        "attack_time": it.get("attack_time").cloned().unwrap_or(json!("")),
                        "areas": it.get("areas").and_then(Value::as_array).map(|a| a.iter().take(6).cloned().collect::<Vec<_>>()).unwrap_or_default(),
                        "skills": it.get("skills").and_then(Value::as_array).map(|a| a.iter().take(6).cloned().collect::<Vec<_>>()).unwrap_or_default(),
                    });
                    for k in ["name_en", "name_zh"] {
                        if let Some(v) = it.get(k).filter(|v| v.as_str().is_some_and(|s| !s.is_empty())) {
                            row[k] = v.clone();
                        }
                    }
                    if let Some(variants) = it.get("variants").and_then(Value::as_array) {
                        let compact_v: Vec<Value> = variants
                            .iter()
                            .take(5)
                            .map(|vr| {
                                let mut m = Map::new();
                                for k in ["id", "spectre_spirit", "life_pct", "damage_pct", "resists", "skills"] {
                                    if let Some(v) = vr.get(k) {
                                        m.insert(k.into(), v.clone());
                                    }
                                }
                                Value::Object(m)
                            })
                            .collect();
                        row["variants"] = Value::Array(compact_v);
                    }
                    row
                })
                .collect()
        })
        .unwrap_or_default();
    json!({
        "matched_count": res.get("matched_count").cloned().unwrap_or(json!(0)),
        "truncated": res.get("truncated").cloned().unwrap_or(json!(false)),
        "items": items,
    })
}

fn compact_crafting(res: Value) -> Value {
    let items: Vec<Value> = res
        .get("items")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .map(|it| {
                    json!({
                        "name": it.get("name"),
                        "category": it.get("category"),
                        "restriction": it.get("restriction").cloned().unwrap_or(json!("")),
                        "summary_effect": it.get("summary_effect").cloned().unwrap_or(json!("")),
                        "explicit_mods": it.get("explicit_mods").cloned().unwrap_or(json!([])),
                        "description": it.get("description").cloned().unwrap_or(json!("")),
                    })
                })
                .collect()
        })
        .unwrap_or_default();
    json!({
        "matched_count": res.get("matched_count").cloned().unwrap_or(json!(0)),
        "truncated": res.get("truncated").cloned().unwrap_or(json!(false)),
        "items": items,
    })
}

fn compact_ascendancy(mut res: Value, has_name: bool) -> Value {
    if !has_name {
        return res;
    }
    if let Some(items) = res.get("items").and_then(Value::as_array).cloned() {
        let compact: Vec<Value> = items
            .into_iter()
            .map(|asc| {
                let mut item = Map::new();
                for k in ["name", "english_name", "base_class", "node_count", "url"] {
                    if let Some(v) = asc.get(k) {
                        item.insert(k.into(), v.clone());
                    }
                }
                if let Some(nodes) = asc.get("nodes").and_then(Value::as_array) {
                    let cnodes: Vec<Value> = nodes
                        .iter()
                        .map(|n| {
                            let mut nm = Map::new();
                            if let Some(obj) = n.as_object() {
                                for (k, v) in obj {
                                    if !matches!(
                                        k.as_str(),
                                        "icon" | "icon_index" | "x" | "y" | "lx" | "ly" | "node_type"
                                    ) {
                                        nm.insert(k.clone(), v.clone());
                                    }
                                }
                            }
                            Value::Object(nm)
                        })
                        .collect();
                    item.insert("nodes".into(), Value::Array(cnodes));
                }
                Value::Object(item)
            })
            .collect();
        res["items"] = Value::Array(compact);
    }
    res
}

fn search_passives_in_graph(
    graph: &PassiveGraph,
    args: &Value,
    lang: Lang,
    default_limit: usize,
) -> Value {
    let obj = args.as_object();
    let raw_kws: Vec<String> = obj
        .and_then(|m| m.get("keywords"))
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .filter_map(|v| v.as_str().map(str::to_string))
                .collect()
        })
        .unwrap_or_default();
    let kws: Vec<String> = normalize_keywords(&raw_kws, lang)
        .into_iter()
        .map(|k| k.to_lowercase())
        .collect();
    let node_type = obj
        .and_then(|m| m.get("node_type"))
        .and_then(Value::as_str)
        .map(|s| s.trim().to_lowercase())
        .filter(|s| !s.is_empty());
    let ascendancy = obj
        .and_then(|m| m.get("ascendancy"))
        .and_then(Value::as_str)
        .map(|s| s.trim().to_lowercase())
        .filter(|s| !s.is_empty());
    let limit = obj
        .and_then(|m| m.get("limit"))
        .and_then(Value::as_u64)
        .map(|v| v as usize)
        .unwrap_or(default_limit)
        .max(1);

    let mut matched = Vec::new();
    for nid in &graph.valid_ids {
        let Some(nd) = graph.nodes.get(nid) else {
            continue;
        };
        if nd.is_dnt {
            continue;
        }
        if let Some(nt) = &node_type {
            if !nd.node_type.to_lowercase().contains(nt) {
                continue;
            }
        }
        if let Some(asc) = &ascendancy {
            if !nd.ascendancy.to_lowercase().contains(asc) {
                continue;
            }
        }
        if !kws.is_empty() {
            let haystack = format!(
                "{} {} {} {} {}",
                nd.name,
                nd.node_type,
                nd.ascendancy,
                nd.stats.join(" "),
                nd.flavour_text.join(" ")
            )
            .to_lowercase();
            if !kws.iter().all(|kw| haystack.contains(kw)) {
                continue;
            }
        }
        matched.push(json!({
            "id": nd.id,
            "name": nd.name,
            "node_type": nd.node_type,
            "ascendancy": nd.ascendancy,
            "stats": nd.stats,
            "neighbors_count": nd.neighbors.len(),
        }));
    }

    let matched_count = matched.len();
    let truncated = matched_count > limit;
    matched.truncate(limit);
    json!({
        "matched_count": matched_count,
        "truncated": truncated,
        "items": matched,
    })
}

fn summarize_planner_tree(plan: &TreePlan, graph: &PassiveGraph, _lang: Lang) -> Value {
    let mut seen = HashSet::new();
    let mut all_main = Vec::new();
    for id in plan
        .passives
        .iter()
        .chain(plan.weapon_set_1.iter())
        .chain(plan.weapon_set_2.iter())
        .chain(plan.weapon_set_3.iter())
    {
        if seen.insert(id.clone()) {
            all_main.push(id.clone());
        }
    }

    let mut notables = Vec::new();
    let mut keystones = Vec::new();
    for id in &all_main {
        if let Some(nd) = graph.nodes.get(id) {
            if nd.is_keystone {
                keystones.push(nd.name.clone());
            } else if nd.is_notable {
                notables.push(nd.name.clone());
            }
        }
    }
    let asc_nodes: Vec<String> = plan
        .ascendancy_passives
        .iter()
        .filter_map(|id| graph.nodes.get(id).map(|n| n.name.clone()))
        .collect();

    let mut combined = all_main.clone();
    combined.extend(plan.ascendancy_passives.iter().cloned());
    let aggregated_stats = aggregate_passive_stats(&combined, &graph.nodes);

    let active_jewel_radii: BTreeMap<String, Value> = plan
        .jewel_radii
        .iter()
        .filter(|(_, cfg)| cfg.enabled)
        .map(|(k, cfg)| {
            (
                k.clone(),
                json!({
                    "size": cfg.size,
                    "color": cfg.color,
                    "enabled": cfg.enabled,
                }),
            )
        })
        .collect();

    json!({
        "has_tree": true,
        "name": plan.name,
        "class": plan.class,
        "ascendancy": plan.ascendancy,
        "points_spent": all_main.len(),
        "trunk_count": plan.passives.len(),
        "weapon_set_1_count": plan.weapon_set_1.len(),
        "weapon_set_2_count": plan.weapon_set_2.len(),
        "weapon_set_3_count": plan.weapon_set_3.len(),
        "ascendancy_points_spent": plan.ascendancy_passives.len(),
        "anoint": plan.anoint,
        "notables": notables,
        "keystones": keystones,
        "ascendancy_nodes": asc_nodes,
        "active_jewel_radii": active_jewel_radii,
        "aggregated_stats": aggregated_stats,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::types::ProviderConfig;
    use std::path::PathBuf;

    fn test_pack() -> DataPack {
        let dir = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../dist/packs/1.0.1");
        DataPack::open(dir).expect("open compiled datapack 1.0.1")
    }

    fn test_ctx(lang: Lang) -> AgentRunContext {
        let mut ctx = AgentRunContext::new(ProviderConfig {
            protocol: crate::types::LlmProtocol::OpenAiChat,
            base_url: "https://example.invalid/v1".into(),
            api_key: "sk-test".into(),
            model: "test-model".into(),
            fast_model: String::new(),
            extra_headers: BTreeMap::new(),
        });
        ctx.lang = lang;
        ctx
    }

    #[test]
    fn exposes_all_28_tools_with_accurate_read_only_flags() {
        let defs = tool_definitions();
        assert_eq!(defs.len(), 28, "expected exactly 28 tools");
        let names: HashSet<&str> = defs.iter().map(|t| t.name.as_str()).collect();
        assert_eq!(names.len(), 28, "tool names must be unique");

        for expected in [
            "list_metadata",
            "search_mods",
            "calc_mod_probability",
            "search_uniques",
            "search_skills",
            "get_skill_detail",
            "rank_skills_by_level",
            "search_mechanism",
            "search_anoints",
            "get_ascendancy",
            "search_passives",
            "shortest_passive_path",
            "get_planner_tree",
            "edit_planner_tree",
            "search_bases",
            "search_vaal_enchants",
            "search_monster_mods",
            "search_bosses",
            "search_socketables",
            "search_atlas_passives",
            "get_monster_stats",
            "search_spectres",
            "search_catalysts",
            "search_quest_rewards",
            "search_waystones",
            "search_game_constants",
            "search_crafting",
            "search_keywords",
        ] {
            assert!(names.contains(expected), "missing tool: {expected}");
        }

        let writable: Vec<&str> = defs
            .iter()
            .filter(|t| !t.read_only)
            .map(|t| t.name.as_str())
            .collect();
        assert_eq!(writable, vec!["edit_planner_tree"]);
    }

    #[test]
    fn live_dispatch_against_compiled_datapack() {
        let pack = test_pack();
        let ctx = test_ctx(Lang::En);

        let meta = dispatch_tool("list_metadata", &json!({}), &pack, &ctx).unwrap();
        assert!(meta.result.is_object());

        let mods = dispatch_tool(
            "search_mods",
            &json!({"keywords": ["Life"], "limit": 5}),
            &pack,
            &ctx,
        )
        .unwrap();
        assert!(mods.result["grouped_count"].as_u64().unwrap_or(0) > 0);

        let uniques = dispatch_tool(
            "search_uniques",
            &json!({"keywords": ["Life"], "limit": 5}),
            &pack,
            &ctx,
        )
        .unwrap();
        assert!(uniques.result["matched_count"].as_u64().unwrap_or(0) > 0);

        let skills = dispatch_tool(
            "search_skills",
            &json!({"keywords": ["Spark"], "limit": 5}),
            &pack,
            &ctx,
        )
        .unwrap();
        assert!(skills.result["matched_count"].as_u64().unwrap_or(0) > 0);
        assert!(!skills.skill_refs.is_empty());

        let passives = dispatch_tool(
            "search_passives",
            &json!({"keywords": ["Chaos"], "limit": 5}),
            &pack,
            &ctx,
        )
        .unwrap();
        assert!(passives.result["matched_count"].as_u64().unwrap_or(0) > 0);

        let bases = dispatch_tool(
            "search_bases",
            &json!({"sort_by": "req_level", "limit": 5}),
            &pack,
            &ctx,
        )
        .unwrap();
        assert!(bases.result["matched_count"].as_u64().unwrap_or(0) > 0);

        let kws = dispatch_tool("search_keywords", &json!({"query": "Exposure"}), &pack, &ctx)
            .unwrap();
        assert!(kws.result["matched_count"].as_u64().unwrap_or(0) > 0);

        let stats = dispatch_tool("get_monster_stats", &json!({"level": 82}), &pack, &ctx).unwrap();
        assert!(stats.result["matched_count"].as_u64().unwrap_or(0) > 0);

        let crafting = dispatch_tool("search_crafting", &json!({"limit": 5}), &pack, &ctx).unwrap();
        assert!(crafting.result["matched_count"].as_u64().unwrap_or(0) > 0);

        let bosses = dispatch_tool("search_bosses", &json!({"limit": 5}), &pack, &ctx).unwrap();
        assert!(bosses.result["matched_count"].as_u64().unwrap_or(0) > 0);

        let asc = dispatch_tool("get_ascendancy", &json!({}), &pack, &ctx).unwrap();
        assert!(asc.result.is_object());
    }

    #[test]
    fn edit_planner_tree_is_strictly_in_memory_and_returns_proposal() {
        let pack = test_pack();
        let mut ctx = test_ctx(Lang::En);
        let graph = load_passive_graph(&pack, Lang::En).unwrap();
        let (class_name, class_start) = graph
            .class_starts
            .iter()
            .next()
            .map(|(k, v)| (k.clone(), v.clone()))
            .expect("class start exists");
        let start_node = graph.nodes.get(&class_start).expect("start node");
        let neighbor_id = start_node.neighbors.first().expect("neighbor").clone();

        let original = TreePlan {
            name: "Test Tree".into(),
            class: class_name,
            class_start: class_start.clone(),
            passives: vec![class_start],
            ..TreePlan::default()
        };
        ctx.live_tree = Some(original.clone());

        let outcome = dispatch_tool(
            "edit_planner_tree",
            &json!({ "add_targets": [neighbor_id], "plan_name": "Proposed Tree" }),
            &pack,
            &ctx,
        )
        .unwrap();

        assert_eq!(outcome.result["ok"], true);
        // `updated_tree` must be stripped from the LLM-facing summary JSON.
        assert!(outcome.result.get("updated_tree").is_none());
        // Full proposal returned via `tree_proposal`.
        let prop = outcome.tree_proposal.expect("tree_proposal must be present");
        assert!(prop.ok);
        assert_eq!(prop.updated_tree.name, "Proposed Tree");
        assert!(prop.points_after >= prop.points_before);
        // Caller's live_tree remains completely untouched.
        assert_eq!(ctx.live_tree.as_ref().unwrap(), &original);
    }
}
