//! Pure skill link sanitizer and skill tag normalization.
//!
//! Direct port of upstream `skill_links.py` and the tag helpers from `agent_demo.py`.

use std::collections::{BTreeSet, HashMap, HashSet};
use std::sync::LazyLock;

use regex::Regex;
use serde_json::{Map, Value};

/// Category labels denoting support gems (for link graph partitioning).
pub const SUPPORT_CATEGORIES: &[&str] = &["辅助宝石", "Support Gem"];

/// Canonical tag display order mirroring poe2db's skill gem filter bar.
pub const SKILL_TAG_ORDER: &[&str] = &[
    "伙伴",
    "光环",
    "冰霜",
    "印记",
    "危害",
    "双足飞龙形态",
    "变形",
    "召唤生物",
    "可重复",
    "吟唱",
    "命令",
    "咒祈",
    "图腾",
    "增益",
    "层数",
    "巨熊形态",
    "引爆",
    "弹药",
    "战吼",
    "打击",
    "投射物",
    "持续性技能",
    "持续时间",
    "捷",
    "攻击",
    "效果区域",
    "新星",
    "旅行",
    "旗帜",
    "条件",
    "植物技能与蔓生",
    "榴弹",
    "残片",
    "永久性",
    "法术",
    "法球",
    "混沌",
    "清算",
    "火焰",
    "物理",
    "狼人形态",
    "猛击",
    "融合",
    "触发",
    "诅咒",
    "近战",
    "连锁",
    "闪电",
    "非凡",
    "风暴",
    "风系",
    "秘术",
    "弓",
    "锤",
    "元素",
    "战矛",
    "战弩",
    "节杖",
    "原始",
];

static TAG_CATEGORY_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^类别\s*[:：]\s*").expect("valid tag category regex"));
static TAG_NOISE_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"^(等级|Level|需求|Requires)\s*[:：]").expect("valid tag noise regex")
});

/// Normalize a single gem tag entry, stripping `类别:` prefixes and dropping `等级:`/`Requires:` noise.
pub fn normalize_skill_tag(raw: &str) -> String {
    let stripped = TAG_CATEGORY_RE.replace(raw.trim(), "");
    let tag = stripped.trim();
    if tag.is_empty() || TAG_NOISE_RE.is_match(tag) {
        return String::new();
    }
    tag.to_string()
}

/// Extract the normalized tag set from a skill record's `tags` field.
pub fn skill_tags_of(skill: &Value) -> BTreeSet<String> {
    let raw = skill
        .get("tags")
        .and_then(|v| v.as_str())
        .unwrap_or("");
    raw.split(',')
        .map(normalize_skill_tag)
        .filter(|t| !t.is_empty())
        .collect()
}

/// Drop unavailable targets in `supported_by`, `supported_gems`, and `recommended_supports`,
/// preserving source order, `page_slug` aliases, deduplication, and distinct recommendation tiers.
pub fn clean_skill_links(skills: &mut [Value]) {
    let mut names_by_slug: HashMap<String, String> = HashMap::with_capacity(skills.len());
    let mut supports: HashSet<String> = HashSet::new();
    let mut all_slugs: HashSet<String> = HashSet::with_capacity(skills.len());
    let mut aliases: HashMap<String, String> = HashMap::new();

    for skill in skills.iter() {
        let Some(obj) = skill.as_object() else {
            continue;
        };
        let Some(slug) = obj
            .get("slug")
            .and_then(|v| v.as_str())
            .filter(|s| !s.is_empty())
        else {
            continue;
        };
        let name = obj
            .get("name")
            .and_then(|v| v.as_str())
            .unwrap_or(slug)
            .to_string();
        all_slugs.insert(slug.to_string());
        names_by_slug.insert(slug.to_string(), name);

        let category = obj.get("category").and_then(|v| v.as_str()).unwrap_or("");
        if SUPPORT_CATEGORIES.contains(&category) {
            supports.insert(slug.to_string());
            if let Some(page_slug) = obj
                .get("page_slug")
                .and_then(|v| v.as_str())
                .filter(|s| !s.is_empty())
            {
                aliases.insert(page_slug.to_string(), slug.to_string());
            }
        }
    }

    let active: HashSet<String> = all_slugs.difference(&supports).cloned().collect();

    for skill in skills.iter_mut() {
        let Some(obj) = skill.as_object_mut() else {
            continue;
        };

        for (field, valid, use_aliases) in [
            ("supported_by", &supports, true),
            ("supported_gems", &active, false),
        ] {
            if let Some(raw_val) = obj.get(field) {
                let mut seen: HashSet<String> = HashSet::new();
                let mut cleaned: Vec<Value> = Vec::new();
                if let Some(arr) = raw_val.as_array() {
                    for entry in arr {
                        let Some(k) = entry.as_str() else {
                            continue;
                        };
                        let mapped = if use_aliases {
                            aliases.get(k).map(String::as_str).unwrap_or(k)
                        } else {
                            k
                        };
                        if valid.contains(mapped) && seen.insert(mapped.to_string()) {
                            cleaned.push(Value::String(mapped.to_string()));
                        }
                    }
                }
                obj.insert(field.to_string(), Value::Array(cleaned));
            }
        }

        if let Some(raw_tiers) = obj.get("recommended_supports") {
            let mut tiers: Vec<Value> = Vec::new();
            if let Some(tier_arr) = raw_tiers.as_array() {
                for tier in tier_arr {
                    let Some(tier_obj) = tier.as_object() else {
                        continue;
                    };
                    let mut gems: Vec<Value> = Vec::new();
                    let mut seen: HashSet<String> = HashSet::new();
                    if let Some(gem_arr) = tier_obj.get("gems").and_then(|v| v.as_array()) {
                        for ref_gem in gem_arr {
                            let Some(ref_obj) = ref_gem.as_object() else {
                                continue;
                            };
                            let Some(raw_slug) = ref_obj.get("slug").and_then(|v| v.as_str())
                            else {
                                continue;
                            };
                            let slug = aliases.get(raw_slug).map(String::as_str).unwrap_or(raw_slug);
                            if supports.contains(slug) && seen.insert(slug.to_string()) {
                                let mut gem_out: Map<String, Value> = ref_obj.clone();
                                gem_out.insert("slug".to_string(), Value::String(slug.to_string()));
                                if let Some(name) = names_by_slug.get(slug) {
                                    gem_out.insert("name".to_string(), Value::String(name.clone()));
                                }
                                gems.push(Value::Object(gem_out));
                            }
                        }
                    }
                    if !gems.is_empty() {
                        let mut tier_out: Map<String, Value> = tier_obj.clone();
                        tier_out.insert("gems".to_string(), Value::Array(gems));
                        tiers.push(Value::Object(tier_out));
                    }
                }
            }
            obj.insert("recommended_supports".to_string(), Value::Array(tiers));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn clean_skill_links_sanitizes_aliases_dupes_and_tiers() {
        let mut skills = vec![
            json!({
                "slug": "Fireball",
                "name": "火球",
                "category": "技能宝石",
                "supported_by": ["Support_Alias", "Arcane_Tempo", "Missing_Gem", "Fireball", "Brutality"],
                "recommended_supports": [
                    {
                        "tier": "core",
                        "gems": [
                            {"slug": "Support_Alias", "name": "旧名"},
                            {"slug": "Arcane_Tempo", "name": "秘能节奏"},
                            {"slug": "Missing_Gem", "name": "不存在"}
                        ]
                    },
                    {
                        "tier": "empty",
                        "gems": [{"slug": "Fireball", "name": "非辅助"}]
                    }
                ]
            }),
            json!({
                "slug": "Arcane_Tempo",
                "page_slug": "Support_Alias",
                "name": "奥术节奏",
                "category": "辅助宝石",
                "supported_gems": ["Fireball", "Fireball", "Arcane_Tempo", "Nope"]
            }),
            json!({
                "slug": "Brutality",
                "name": "残暴",
                "category": "Support Gem",
                "supported_gems": ["Fireball"]
            }),
        ];

        clean_skill_links(&mut skills);

        assert_eq!(
            skills[0]["supported_by"],
            json!(["Arcane_Tempo", "Brutality"])
        );
        assert_eq!(
            skills[0]["recommended_supports"],
            json!([
                {
                    "tier": "core",
                    "gems": [{"slug": "Arcane_Tempo", "name": "奥术节奏"}]
                }
            ])
        );
        assert_eq!(skills[1]["supported_gems"], json!(["Fireball"]));
    }

    #[test]
    fn normalize_skill_tag_strips_category_and_drops_noise() {
        assert_eq!(normalize_skill_tag("类别: 晕眩"), "晕眩");
        assert_eq!(normalize_skill_tag("类别：火焰"), "火焰");
        assert_eq!(normalize_skill_tag("等级: (1—20)"), "");
        assert_eq!(normalize_skill_tag("Requires: Level 10"), "");
        assert_eq!(normalize_skill_tag("投射物"), "投射物");
    }
}
