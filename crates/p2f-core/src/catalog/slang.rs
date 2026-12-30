//! Deterministic player slang, nickname, and Simplified/Traditional synonym normalization.
//!
//! Direct port of upstream `agent_demo.py`'s `SLANG_EXACT_MAP` and `SLANG_SUBSTR_MAP` using
//! `aho_corasick::AhoCorasick` with `MatchKind::LeftmostLongest` (linear time, deterministic,
//! zero ReDoS, no nested replacement).

use std::sync::LazyLock;

use aho_corasick::{AhoCorasick, AhoCorasickBuilder, MatchKind};

use crate::model::Lang;

/// Exact full-token matches for short abbreviations / slang (lowercased keys).
pub const SLANG_EXACT_MAP: &[(&str, &str)] = &[
    ("切", "消减预兆"),
    ("瓦", "腐化"),
    ("mom", "心灵升华"),
    ("eb", "异能魔力"),
    ("es", "能量护盾"),
];

/// Substring matches for PoE2 nicknames, crafting slang, and TW terms.
pub const SLANG_SUBSTR_MAP: &[(&str, &str)] = &[
    // 工艺 / 预兆
    ("削切预兆", "消减预兆"),
    ("削切", "消减预兆"),
    // 暗金外号
    ("尿布头", "靛蓝之冠"),
    ("大血甲", "冈姆的壮志"),
    ("球杖", "阿多尼娅的自我"),
    ("银叉", "符文猎手的呼唤"),
    ("寡妇弓", "遗孀之雹"),
    ("小鸟弓", "骤雨之弦"),
    ("帝王杖", "暗影的重负"),
    ("女王杖", "阿兹里的统治"),
    ("狼杖", "森林灵像"),
    ("黑鸡爪", "幻梦者之掌"),
    ("鸡爪", "神圣之火"),
    ("大脸手", "毁面者"),
    ("中毒手", "毒疫之指"),
    ("女王手", "阿兹里的捷思"),
    ("智手", "智行之手"),
    ("偷盾手", "精华收割器"),
    ("雷弹项链", "暴风之语"),
    ("百属", "均衡之符"),
    ("卡戒", "卡兰德之触"),
    ("火花项链", "烈火繁花"),
    ("冰花项链", "黄昏花瓣"),
    ("狼头", "极地之眼"),
    ("极地之嗥", "极地之眼"),
    ("極地之嗥", "极地之眼"),
    ("盛怒手", "死神铰链"),
    ("扑杀手", "恐惧之翼"),
    ("药水衣", "幻梦曲"),
    ("华服", "无生之辱"),
    ("女王衣", "阿兹里的威权"),
    ("精魂法器", "明光丝缕"),
    ("打宝箭袋", "卡迪罗的赌局"),
    ("独创", "奇思妙想"),
    ("分叉矛", "纠缠之舌"),
    ("神巅矛", "天选之人"),
    ("女王矛", "阿兹里的蔑视"),
    // 机制 / 台服常用词
    ("撲殺", "终结"),
    ("扑杀", "终结"),
    ("爆伤", "暴击伤害"),
];

static SLANG_AC: LazyLock<AhoCorasick> = LazyLock::new(|| {
    let patterns: Vec<&str> = SLANG_SUBSTR_MAP.iter().map(|(k, _)| *k).collect();
    AhoCorasickBuilder::new()
        .match_kind(MatchKind::LeftmostLongest)
        .ascii_case_insensitive(true)
        .build(patterns)
        .expect("static SLANG_SUBSTR_MAP must compile into AhoCorasick")
});

/// Normalize a single query string using exact and leftmost-longest slang rules (zh only).
pub fn normalize_query_text(text: &str, lang: Lang) -> String {
    let s = text.trim();
    if s.is_empty() {
        return String::new();
    }
    if lang != Lang::Zh {
        return s.to_string();
    }
    let low = s.to_lowercase();
    for (k, v) in SLANG_EXACT_MAP {
        if low == *k {
            return (*v).to_string();
        }
    }
    let mut out = String::with_capacity(s.len());
    let mut last = 0;
    for mat in SLANG_AC.find_iter(s) {
        out.push_str(&s[last..mat.start()]);
        out.push_str(SLANG_SUBSTR_MAP[mat.pattern().as_usize()].1);
        last = mat.end();
    }
    out.push_str(&s[last..]);
    out
}

/// Normalize a slice of keywords, dropping empty results (zh only).
pub fn normalize_keywords<S: AsRef<str>>(keywords: &[S], lang: Lang) -> Vec<String> {
    let mut out = Vec::with_capacity(keywords.len());
    for kw in keywords {
        let norm = normalize_query_text(kw.as_ref(), lang);
        if !norm.is_empty() {
            out.push(norm);
        }
    }
    out
}

/// Generate the authoritative slang mapping block injected into the Chinese system prompt.
pub fn format_slang_prompt_block(lang: Lang) -> String {
    if lang != Lang::Zh {
        return String::new();
    }
    let mut pairs = Vec::with_capacity(SLANG_EXACT_MAP.len() + SLANG_SUBSTR_MAP.len());
    for (k, v) in SLANG_EXACT_MAP {
        pairs.push(format!("{k}→{v}"));
    }
    for (k, v) in SLANG_SUBSTR_MAP {
        pairs.push(format!("{k}→{v}"));
    }
    format!(
        "\n\n## PoE2 玩家外号与黑话权威映射（严禁自行脑补或联想 1 代外号！必须严格按此表并用标准名查库）\n{}\n",
        pairs.join("；")
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn exact_map_applies_only_to_full_word_in_zh() {
        assert_eq!(normalize_query_text("切", Lang::Zh), "消减预兆");
        assert_eq!(normalize_query_text("MoM", Lang::Zh), "心灵升华");
        assert_eq!(normalize_query_text("es", Lang::Zh), "能量护盾");
        assert_eq!(normalize_query_text("EB", Lang::Zh), "异能魔力");
        assert_eq!(normalize_query_text("瓦", Lang::Zh), "腐化");
        // Non-zh passes through trimmed unchanged.
        assert_eq!(normalize_query_text("  es  ", Lang::En), "es");
        assert_eq!(normalize_query_text("大血甲", Lang::Tw), "大血甲");
        // Exact keys do not rewrite substrings.
        assert_eq!(normalize_query_text("切换", Lang::Zh), "切换");
    }

    #[test]
    fn leftmost_longest_prevents_nested_or_short_override() {
        assert_eq!(normalize_query_text("削切预兆", Lang::Zh), "消减预兆");
        assert_eq!(normalize_query_text("黑鸡爪", Lang::Zh), "幻梦者之掌");
        assert_eq!(normalize_query_text("鸡爪", Lang::Zh), "神圣之火");
        assert_eq!(normalize_query_text("大血甲+爆伤", Lang::Zh), "冈姆的壮志+暴击伤害");
        assert_eq!(normalize_query_text("撲殺", Lang::Zh), "终结");
        assert_eq!(normalize_query_text("扑杀手", Lang::Zh), "恐惧之翼");
    }

    #[test]
    fn normalize_keywords_filters_empty() {
        let out = normalize_keywords(&["  ", "智手", "es", "火球"], Lang::Zh);
        assert_eq!(out, vec!["智行之手", "能量护盾", "火球"]);
    }

    #[test]
    fn prompt_block_zh_only() {
        assert!(format_slang_prompt_block(Lang::Zh).contains("尿布头→靛蓝之冠"));
        assert!(format_slang_prompt_block(Lang::En).is_empty());
        assert!(format_slang_prompt_block(Lang::Tw).is_empty());
    }
}
