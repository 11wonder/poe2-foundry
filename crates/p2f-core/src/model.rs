//! Canonical domain DTOs shared across CLI, Axum server, Tauri IPC, and TypeScript (`ts-rs`).

use std::collections::BTreeMap;
use std::fmt;
use std::str::FromStr;

use serde::{Deserialize, Serialize};
use ts_rs::TS;

/// Supported catalog and UI languages.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default, Serialize, Deserialize, TS)]
#[serde(rename_all = "lowercase")]
pub enum Lang {
    #[default]
    Zh,
    En,
    Tw,
}

impl Lang {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Zh => "zh",
            Self::En => "en",
            Self::Tw => "tw",
        }
    }
}

impl fmt::Display for Lang {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

impl FromStr for Lang {
    type Err = String;

    fn from_str(s: &str) -> Result<Self, Self::Err> {
        match s.trim().to_ascii_lowercase().as_str() {
            "zh" | "zh-cn" | "cn" | "sc" => Ok(Self::Zh),
            "en" | "en-us" | "us" => Ok(Self::En),
            "tw" | "zh-tw" | "tc" => Ok(Self::Tw),
            other => Err(format!("unsupported language: {other}")),
        }
    }
}

/// All offline catalog dataset identifiers.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, TS)]
#[serde(rename_all = "snake_case")]
pub enum CatalogKind {
    Mods,
    Uniques,
    Bases,
    Skills,
    VaalEnchants,
    MonsterMods,
    Anoints,
    Ascendancies,
    Bosses,
    Crafting,
    Constants,
    Keywords,
    Socketables,
    AtlasTree,
    MonsterStats,
    Spectres,
    Catalysts,
    QuestRewards,
    Waystones,
}

impl CatalogKind {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Mods => "mods",
            Self::Uniques => "uniques",
            Self::Bases => "bases",
            Self::Skills => "skills",
            Self::VaalEnchants => "vaal_enchants",
            Self::MonsterMods => "monster_mods",
            Self::Anoints => "anoints",
            Self::Ascendancies => "ascendancies",
            Self::Bosses => "bosses",
            Self::Crafting => "crafting",
            Self::Constants => "constants",
            Self::Keywords => "keywords",
            Self::Socketables => "socketables",
            Self::AtlasTree => "atlas_tree",
            Self::MonsterStats => "monster_stats",
            Self::Spectres => "spectres",
            Self::Catalysts => "catalysts",
            Self::QuestRewards => "quest_rewards",
            Self::Waystones => "waystones",
        }
    }
}

/// Structured severity level for build diagnosis checks.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "lowercase")]
pub enum CheckSeverity {
    Ok,
    Info,
    Warn,
    Error,
}

/// Structured build precheck finding.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
pub struct CheckResult {
    pub code: String,
    pub severity: CheckSeverity,
    pub title: String,
    pub detail: String,
    #[serde(default)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub category: Option<String>,
    #[serde(default)]
    #[serde(skip_serializing_if = "Option::is_none")]
    #[ts(type = "unknown | null")]
    pub data: Option<serde_json::Value>,
}

/// Jewel radius visualization entry on the passive tree planner.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct JewelRadiusConfig {
    pub size: String,
    #[serde(default)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub color: Option<String>,
    #[serde(default = "default_true")]
    pub enabled: bool,
}

fn default_true() -> bool {
    true
}

/// Canonical passive tree planner state (stateless DTO).
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize, TS)]
pub struct TreePlan {
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub class: String,
    #[serde(default)]
    pub class_key: String,
    #[serde(default)]
    pub class_start: String,
    #[serde(default)]
    pub ascendancy: String,
    #[serde(default)]
    pub ascendancy_start: String,
    #[serde(default)]
    pub passives: Vec<String>,
    #[serde(default)]
    pub ascendancy_passives: Vec<String>,
    #[serde(default)]
    pub weapon_set_1: Vec<String>,
    #[serde(default)]
    pub weapon_set_2: Vec<String>,
    #[serde(default)]
    pub weapon_set_3: Vec<String>,
    #[serde(default)]
    pub attr_choices: BTreeMap<String, String>,
    #[serde(default)]
    pub jewel_radii: BTreeMap<String, JewelRadiusConfig>,
    #[serde(default)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub anoint: Option<String>,
}

/// Canonical gem entry inside a skill group.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize, TS)]
pub struct Gem {
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub name_en: String,
    #[serde(default)]
    pub skill_id: String,
    #[serde(default)]
    pub gem_id: String,
    #[serde(default)]
    pub level: u32,
    #[serde(default)]
    pub quality: u32,
    #[serde(default = "default_true")]
    pub enabled: bool,
    #[serde(default)]
    pub is_support: bool,
    #[serde(default)]
    pub slug: String,
}

/// Canonical skill socket group inside a build.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize, TS)]
pub struct SkillGroup {
    #[serde(default)]
    pub label: String,
    #[serde(default)]
    pub slot: String,
    #[serde(default = "default_true")]
    pub enabled: bool,
    #[serde(default)]
    pub is_main: bool,
    #[serde(default)]
    pub read_only: bool,
    #[serde(default)]
    pub gems: Vec<Gem>,
}

/// Canonical equipped or spare item inside a build snapshot.
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize, TS)]
pub struct BuildItem {
    #[serde(default)]
    pub slot: String,
    #[serde(default)]
    pub item_id: String,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub base_type: String,
    #[serde(default)]
    pub rarity: String,
    #[serde(default)]
    pub raw_text: String,
    #[serde(default)]
    pub mods: Vec<String>,
    #[serde(default)]
    pub slug: String,
}

/// Canonical normalized build snapshot (independent of persistence/SQLite).
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize, TS)]
pub struct BuildSnapshot {
    #[serde(default)]
    pub source: String,
    #[serde(default)]
    pub source_label: String,
    #[serde(default)]
    pub character_name: String,
    #[serde(default)]
    pub class_name: String,
    #[serde(default)]
    pub ascendancy: String,
    #[serde(default)]
    pub level: u32,
    #[serde(default)]
    #[ts(type = "Record<string, unknown>")]
    pub stats: BTreeMap<String, serde_json::Value>,
    #[serde(default)]
    pub stats_stale: bool,
    #[serde(default)]
    pub items: Vec<BuildItem>,
    #[serde(default)]
    pub skills: Vec<SkillGroup>,
    #[serde(default)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tree_build: Option<TreePlan>,
    #[serde(default)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub squire_text: Option<String>,
    #[serde(default)]
    pub warnings: Vec<String>,
}

/// Structured diff entry returned by pure editor/planner operations.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, TS)]
pub struct DiffEntry {
    pub path: String,
    pub action: String,
    #[serde(default)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub before: Option<String>,
    #[serde(default)]
    #[serde(skip_serializing_if = "Option::is_none")]
    pub after: Option<String>,
}
