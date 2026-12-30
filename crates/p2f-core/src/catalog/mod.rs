//! Game catalog queries (hybrid CJK substring + FTS5 trigram), entity resolution, slang,
//! skill links, and DataPack health verification.
//!
//! Pure submodules (`slang`, `skill_links`) always compile including for
//! `wasm32-unknown-unknown` (`--no-default-features`). SQLite-backed submodules
//! (`query`, `resolver`, `health`) are gated behind `#[cfg(feature = "datapack")]`.

pub mod skill_links;
pub mod slang;

#[cfg(feature = "datapack")]
pub mod health;
#[cfg(feature = "datapack")]
pub mod query;
#[cfg(feature = "datapack")]
pub mod resolver;

pub use skill_links::{
    clean_skill_links, normalize_skill_tag, skill_tags_of, SKILL_TAG_ORDER, SUPPORT_CATEGORIES,
};
pub use slang::{
    format_slang_prompt_block, normalize_keywords, normalize_query_text, SLANG_EXACT_MAP,
    SLANG_SUBSTR_MAP,
};

#[cfg(feature = "datapack")]
pub use health::{
    check_datapack_health, HealthIssue, HealthLevel, HealthReport, LangHealthReport,
};
#[cfg(feature = "datapack")]
pub use query::{
    get_ascendancy, get_hover_data, get_monster_stats, get_skill_detail, get_slug_map,
    get_unique_detail, list_ascendancies_full, list_emotions, list_metadata,
    list_skill_tag_facets, normalize_catalog_query_json, query_catalog, rank_skills_by_level, search_anoints, search_atlas_passives, search_bases,
    search_bosses, search_catalysts, search_constants, search_crafting, search_keywords,
    search_mechanism, search_mods, search_monster_mods, search_quest_rewards, search_skills,
    search_socketables, search_spectres, search_uniques, search_vaal_enchants, search_waystones,
    AnointQuery, AtlasQuery, BaseQuery, BossQuery, CatalystQuery, ConstantsQuery, CraftingQuery,
    MechanismQuery, ModQuery, MonsterModQuery, MonsterStatsQuery, QuestRewardQuery,
    RankSkillsQuery, SkillQuery, SocketableQuery, SpectreQuery, UniqueQuery, VaalEnchantQuery,
    WaystoneQuery,
};
#[cfg(feature = "datapack")]
pub use resolver::{
    aliases_for_slug, ascendancy_asset_web_path, base_icon_web_path, crafting_icon_web_path,
    emotion_icon_web_path, gem_hover, gem_role, granted_skill, lookup_pob_gem_by_slug,
    lookup_slugs, norm_key, norm_tags, pob_skill_slug_by_id, resolve_pob_gem, resolve_slug,
    search_pob_gems, skill_icon_web_path, unique_icon_web_path, GemRole, PobGemEntry,
    PobGemListItem, PobGemResolveResult, PobGemSearchResult,
};
