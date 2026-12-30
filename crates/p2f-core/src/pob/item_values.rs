//! Exact `rust_decimal` (`MidpointNearestEven`) `{range:ratio}` projector & editor
//! for PoB2 item text, preserving exact per-line endings byte-for-byte.
//!
//! Mirrors upstream `pob_item_values.py`.

use std::collections::{HashMap, HashSet};
use std::str::FromStr;
use std::sync::OnceLock;

use regex::Regex;
use rust_decimal::{Decimal, RoundingStrategy};
use serde::{Deserialize, Serialize};
use ts_rs::TS;

use crate::model::Lang;
use crate::pob::parser::normalize_rarity;
use crate::{CoreError, Result};

const MAX_RAW_LENGTH: usize = 65_536;
const MAX_LINES: usize = 512;
const MAX_CHANGES: usize = 256;
const MAX_DECIMAL_PLACES: u32 = 6;

const METADATA_PREFIXES: &[&str] = &[
    "Item Level:",
    "Quality:",
    "Sockets:",
    "LevelReq:",
    "Implicits:",
    "Unique ID:",
    "Variant:",
    "Selected Variant:",
    "Prefix:",
    "Suffix:",
    "Crafted:",
    "Rune:",
    "Note:",
    "Requires ",
    "Has ",
    "Can be ",
];

fn rarity_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"(?i)^Rarity:\s*(Normal|Magic|Rare|Unique|Relic)\s*$").unwrap())
}

fn metadata_label_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(
            r"(?i)^(?:Item Level|Quality|Sockets|LevelReq|Implicits|Unique ID|Variant|Selected Variant|Prefix|Suffix|Crafted|Rune|Note)\s*:",
        )
        .unwrap()
    })
}

fn range_token_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"\(\s*([+-]?\d+(?:\.\d+)?)\s*[-—–]\s*([+-]?\d+(?:\.\d+)?)\s*\)").unwrap()
    })
}

fn number_token_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"[+-]?\d+(?:\.\d+)?").unwrap())
}

fn range_tag_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"\{range:([0-9.,]+)\}").unwrap())
}

fn any_tag_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"\{[^{}]*\}").unwrap())
}

fn socket_letter_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"[SRGBW]").unwrap())
}

fn quality_num_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"([+-]?\d+(?:\.\d+)?)\s*%?").unwrap())
}

fn simple_numeric_property_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(
            r"(?i)^(?:[+-]?\d+(?:\.\d+)?(?:%|\s+to\s+|%?\s+(?:increased|reduced|chance)\b)|Adds\s+[+-]?\d+(?:\.\d+)?\s+to\s+[+-]?\d+(?:\.\d+)?\s+)",
        )
        .unwrap()
    })
}

fn norm_paren_range_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| {
        Regex::new(r"\(\s*-?\d+(?:\.\d+)?\s*[—–-]\s*-?\d+(?:\.\d+)?\s*\)").unwrap()
    })
}

fn norm_num_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"-?\d+(?:\.\d+)?").unwrap())
}

fn whitespace_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"\s+").unwrap())
}

fn allocates_en_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"(?i)^Allocates\s+(.+)$").unwrap())
}

fn grants_skill_en_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"(?i)^Grants Skill:\s*Level\s+(\d+)\s+(.+)$").unwrap())
}

fn cjk_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"[\u{4e00}-\u{9fff}]").unwrap())
}

/// Exact line ending preserved per line across item edits.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LineEnding {
    Lf,
    CrLf,
    Cr,
    None,
}

impl LineEnding {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Lf => "\n",
            Self::CrLf => "\r\n",
            Self::Cr => "\r",
            Self::None => "",
        }
    }
}

#[derive(Debug, Clone)]
struct Line {
    body: String,
    ending: LineEnding,
}

fn split_lines_lossless(raw: &str) -> Vec<Line> {
    let mut result = Vec::new();
    let bytes = raw.as_bytes();
    let mut start = 0usize;
    let mut i = 0usize;
    while i < bytes.len() {
        if bytes[i] == b'\r' {
            let body = raw[start..i].to_string();
            if i + 1 < bytes.len() && bytes[i + 1] == b'\n' {
                result.push(Line {
                    body,
                    ending: LineEnding::CrLf,
                });
                i += 2;
            } else {
                result.push(Line {
                    body,
                    ending: LineEnding::Cr,
                });
                i += 1;
            }
            start = i;
        } else if bytes[i] == b'\n' {
            result.push(Line {
                body: raw[start..i].to_string(),
                ending: LineEnding::Lf,
            });
            i += 1;
            start = i;
        } else {
            i += 1;
        }
    }
    if start < bytes.len() {
        result.push(Line {
            body: raw[start..].to_string(),
            ending: LineEnding::None,
        });
    }
    result
}

/// Pure, immutable EN<->local translator & template registry for `project_item` / `edit_item`.
#[derive(Debug, Clone, Default)]
pub struct ItemTranslator {
    pub mod_en_to_local: HashMap<String, String>,
    pub mod_local_to_en: HashMap<String, String>,
    pub known_templates: HashSet<String>,
    pub anoints: HashMap<String, String>,
    pub skills: HashMap<String, String>,
    pub bases: HashMap<String, String>,
    pub uniques: HashMap<String, String>,
    pub legacy_aliases: HashMap<String, String>,
}

impl ItemTranslator {
    pub fn resolve_name(&self, kind: &str, raw: &str) -> String {
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            return String::new();
        }
        let map = match kind {
            "uniques" => &self.uniques,
            "bases" => &self.bases,
            _ => return safe_label(trimmed),
        };
        let found = map
            .get(&trimmed.to_lowercase())
            .map(String::as_str)
            .unwrap_or(trimmed);
        safe_label(found)
    }

    fn translate_mod_to_zh(&self, line: &str) -> String {
        let mut s = line.trim();
        if let Some(alias) = self.legacy_aliases.get(s) {
            s = alias.as_str();
        }
        if s.is_empty() || cjk_re().is_match(s) {
            return s.to_string();
        }
        if let Some((_, rest)) = s.split_once(':') {
            if s.to_ascii_lowercase().starts_with("bonded:") {
                return format!("羁绊：{}", self.translate_mod_to_zh(rest.trim()));
            }
        }
        if let Some(cap) = allocates_en_re().captures(s) {
            let raw_n = cap[1].trim();
            if let Some(zh_n) = self.anoints.get(&raw_n.to_lowercase()) {
                return format!("配置 {zh_n}");
            }
            return format!("配置 {raw_n}");
        }
        if let Some(cap) = grants_skill_en_re().captures(s) {
            let lvl = &cap[1];
            let raw_sk = cap[2].trim();
            let zh_sk = self
                .skills
                .get(&raw_sk.to_lowercase())
                .map(String::as_str)
                .unwrap_or(raw_sk);
            return format!("获得技能：等级 {lvl} {zh_sk}");
        }
        let et = norm_mod_template(s);
        let tpl = self
            .mod_en_to_local
            .get(&et)
            .or_else(|| {
                let alt = et.replace(" to ", " - ");
                self.mod_en_to_local.get(&alt)
            });
        if let Some(zh_tpl) = tpl {
            let nums = extract_mod_numbers(s);
            if nums.len() == zh_tpl.matches('#').count() {
                let mut out = zh_tpl.clone();
                for num in nums {
                    if let Some(pos) = out.find('#') {
                        out.replace_range(pos..pos + 1, &num);
                    }
                }
                return out;
            }
        }
        s.to_string()
    }
}

/// Normalize a mod line into a `#`-placeholder lowercase template matching upstream.
pub fn norm_mod_template(text: &str) -> String {
    let s = whitespace_re().replace_all(text.trim(), " ");
    let s = norm_paren_range_re().replace_all(&s, "#");
    let s = norm_num_re().replace_all(&s, "#");
    whitespace_re()
        .replace_all(&s, " ")
        .trim()
        .to_lowercase()
}

#[cfg(feature = "datapack")]
fn norm_template_keep_case(text: &str) -> String {
    let s = norm_paren_range_re().replace_all(text.trim(), "#");
    norm_num_re().replace_all(&s, "#").into_owned()
}

fn extract_mod_numbers(text: &str) -> Vec<String> {
    static RE: OnceLock<Regex> = OnceLock::new();
    let re = RE.get_or_init(|| {
        Regex::new(r"\(\s*-?\d+(?:\.\d+)?\s*[—–-]\s*-?\d+(?:\.\d+)?\s*\)|-?\d+(?:\.\d+)?")
            .unwrap()
    });
    re.find_iter(text).map(|m| m.as_str().to_string()).collect()
}

fn is_metadata(text: &str) -> bool {
    METADATA_PREFIXES.iter().any(|p| text.starts_with(p)) || metadata_label_re().is_match(text)
}

fn safe_label(text: &str) -> String {
    let t = text.trim();
    if t.is_empty() || is_metadata(t) || any_tag_re().is_match(t) {
        String::new()
    } else {
        t.to_string()
    }
}

fn decimal_scale(d: Decimal) -> u32 {
    d.normalize().scale()
}

fn decimal_raw_scale(text: &str) -> u32 {
    if let Some((_, frac)) = text.split_once('.') {
        frac.len() as u32
    } else {
        0
    }
}

fn format_decimal(value: Decimal) -> String {
    let mut text = value.to_string();
    if text.contains('.') {
        while text.ends_with('0') {
            text.pop();
        }
        if text.ends_with('.') {
            text.pop();
        }
    }
    if text.is_empty() || text == "-0" {
        "0".to_string()
    } else {
        text
    }
}

fn rounded_with_places(low: Decimal, high: Decimal, ratio: Decimal, places: u32) -> Decimal {
    let value = low + (high - low) * ratio;
    value.round_dp_with_strategy(places, RoundingStrategy::MidpointNearestEven)
}

fn json_number(d: Decimal) -> serde_json::Value {
    let norm = d.normalize();
    if norm.scale() == 0 {
        if let Ok(i) = norm.to_string().parse::<i64>() {
            return serde_json::Value::from(i);
        }
    }
    serde_json::Number::from_f64(d.to_string().parse::<f64>().unwrap_or(0.0))
        .map(serde_json::Value::Number)
        .unwrap_or(serde_json::Value::Null)
}

fn parse_checked_decimal(val: &serde_json::Value, label: &str) -> Result<Decimal> {
    if val.is_boolean() || !val.is_number() {
        return Err(CoreError::InvalidInput(format!(
            "{label} must be a finite number"
        )));
    }
    let s = val.to_string();
    let num = Decimal::from_str(&s)
        .map_err(|_| CoreError::InvalidInput(format!("{label} must be a finite number")))?;
    let max_abs = Decimal::from(1_000_000_000_000i64);
    if num.abs() > max_abs {
        return Err(CoreError::InvalidInput(format!(
            "{label} must be a finite number within the supported range"
        )));
    }
    if decimal_scale(num) > MAX_DECIMAL_PLACES {
        return Err(CoreError::InvalidInput(format!(
            "{label} supports at most {MAX_DECIMAL_PLACES} decimal places"
        )));
    }
    Ok(num)
}

/// Public numeric field contract for an editable modifier.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
pub struct ProjectedField {
    #[ts(type = "number")]
    pub value: serde_json::Value,
    #[ts(type = "number")]
    pub min: serde_json::Value,
    #[ts(type = "number")]
    pub max: serde_json::Value,
    #[ts(type = "number")]
    pub step: serde_json::Value,
}

/// Public projected modifier line.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
pub struct ProjectedMod {
    pub id: usize,
    pub text: String,
    pub field: String,
    pub fields: Vec<ProjectedField>,
}

/// Public projected item contract.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
pub struct ProjectedItem {
    pub name: String,
    pub base: String,
    pub rarity: String,
    pub ilvl: u32,
    pub quality: i32,
    pub sockets_total: u32,
    pub socketed_runes: Vec<String>,
    pub corrupted: bool,
    pub mods: Vec<ProjectedMod>,
}

/// A single modifier numeric edit request.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, TS)]
pub struct ValueChange {
    pub id: usize,
    #[ts(type = "number[]")]
    pub values: Vec<serde_json::Value>,
}

#[derive(Debug, Clone)]
struct FieldSpan {
    value: Decimal,
    minimum: Decimal,
    maximum: Decimal,
    step: Decimal,
    places: u32,
    start: usize,
    end: usize,
    tag_span: Option<(usize, usize, String)>,
    ranged: bool,
    ratio_index: usize,
}

impl FieldSpan {
    fn to_public(&self) -> ProjectedField {
        ProjectedField {
            value: json_number(self.value),
            min: json_number(self.minimum),
            max: json_number(self.maximum),
            step: json_number(self.step),
        }
    }
}

#[derive(Debug, Clone)]
struct InternalMod {
    line_index: usize,
    text: String,
    group: String,
    fields: Vec<FieldSpan>,
}

#[derive(Debug, Clone)]
struct InternalItem {
    lines: Vec<Line>,
    name: String,
    base: String,
    rarity: String,
    ilvl: u32,
    quality: i32,
    sockets_total: u32,
    socketed_runes: Vec<String>,
    corrupted: bool,
    mods: Vec<InternalMod>,
    mod_start: usize,
    newline: LineEnding,
}

fn fields_for_line(body: &str) -> (Vec<FieldSpan>, bool) {
    let ranges: Vec<regex::Captures<'_>> = range_token_re().captures_iter(body).collect();
    let tags: Vec<regex::Captures<'_>> = range_tag_re().captures_iter(body).collect();
    if !ranges.is_empty() && tags.is_empty() {
        return (Vec::new(), false);
    }

    let mut ratios: Vec<((usize, usize, String), usize, Decimal)> = Vec::new();
    for tag in &tags {
        let full = tag.get(0).unwrap();
        let inner = tag.get(1).unwrap().as_str();
        let parts: Vec<&str> = inner.split(',').filter(|p| !p.trim().is_empty()).collect();
        if parts.is_empty() {
            return (Vec::new(), false);
        }
        for (idx, part) in parts.iter().enumerate() {
            let Ok(ratio) = Decimal::from_str(part.trim()) else {
                return (Vec::new(), false);
            };
            if ratio < Decimal::ZERO || ratio > Decimal::ONE {
                return (Vec::new(), false);
            }
            ratios.push(((full.start(), full.end(), inner.to_string()), idx, ratio));
        }
    }
    if ratios.len() != ranges.len() {
        return (Vec::new(), false);
    }

    // Mask ranges and range tags with NUL bytes so their inner numbers cannot become direct fields.
    // Note: byte offsets are preserved 1:1 because every replaced byte is ASCII or UTF-8 len matched.
    let mut masked_bytes = body.as_bytes().to_vec();
    for m in range_token_re().find_iter(body) {
        for b in &mut masked_bytes[m.start()..m.end()] {
            *b = 0;
        }
    }
    for m in range_tag_re().find_iter(body) {
        for b in &mut masked_bytes[m.start()..m.end()] {
            *b = 0;
        }
    }
    let masked = String::from_utf8(masked_bytes).unwrap_or_default();

    let mut fields = Vec::new();
    for (cap, (tag_span, ratio_index, ratio)) in ranges.iter().zip(ratios.into_iter()) {
        let full = cap.get(0).unwrap();
        let lo_s = cap.get(1).unwrap().as_str();
        let hi_s = cap.get(2).unwrap().as_str();
        let (Ok(low), Ok(high)) = (Decimal::from_str(lo_s), Decimal::from_str(hi_s)) else {
            return (Vec::new(), false);
        };
        if low > high {
            return (Vec::new(), false);
        }
        let places = decimal_raw_scale(lo_s).max(decimal_raw_scale(hi_s));
        let value = rounded_with_places(low, high, ratio, places);
        let step = Decimal::new(1, places);
        fields.push(FieldSpan {
            value,
            minimum: low,
            maximum: high,
            step,
            places,
            start: full.start(),
            end: full.end(),
            tag_span: Some(tag_span),
            ranged: true,
            ratio_index,
        });
    }

    for m in number_token_re().find_iter(&masked) {
        if let Ok(value) = Decimal::from_str(m.as_str()) {
            fields.push(FieldSpan {
                value,
                minimum: value,
                maximum: value,
                step: Decimal::ZERO,
                places: decimal_raw_scale(m.as_str()),
                start: m.start(),
                end: m.end(),
                tag_span: None,
                ranged: false,
                ratio_index: 0,
            });
        }
    }
    fields.sort_by_key(|f| f.start);
    let has = !fields.is_empty();
    (fields, has)
}

fn parse_internal(raw: &str, translator: &ItemTranslator, lang: Lang) -> Result<InternalItem> {
    if raw.is_empty() || raw.chars().count() > MAX_RAW_LENGTH {
        return Err(CoreError::InvalidInput(
            "raw item text is empty or too large".to_string(),
        ));
    }
    if raw.chars().any(|ch| {
        let c = ch as u32;
        c < 32 && !matches!(ch, '\r' | '\n' | '\t')
    }) {
        return Err(CoreError::InvalidInput(
            "raw item text contains invalid control characters".to_string(),
        ));
    }
    let lines = split_lines_lossless(raw);
    if lines.len() > MAX_LINES {
        return Err(CoreError::InvalidInput(
            "raw item text has too many lines".to_string(),
        ));
    }
    let stripped: Vec<&str> = lines.iter().map(|l| l.body.trim()).collect();
    let Some(first) = stripped.iter().position(|s| !s.is_empty()) else {
        return Err(CoreError::InvalidInput(
            "raw item text must start with a PoB2 Rarity line".to_string(),
        ));
    };
    let Some(rcap) = rarity_re().captures(stripped[first]) else {
        return Err(CoreError::InvalidInput(
            "raw item text must start with a PoB2 Rarity line".to_string(),
        ));
    };
    let rarity = normalize_rarity(&rcap[1]);

    let mut cursor = first + 1;
    while cursor < lines.len() && stripped[cursor].is_empty() {
        cursor += 1;
    }
    if cursor >= lines.len() {
        return Err(CoreError::InvalidInput(
            "raw item text is incomplete".to_string(),
        ));
    }
    let header = stripped[cursor];
    cursor += 1;
    if is_metadata(header) {
        return Err(CoreError::InvalidInput(
            "raw item text is missing its item name or base".to_string(),
        ));
    }
    let (raw_name, raw_base) = if cursor < lines.len()
        && (rarity == "Rare" || rarity == "Unique")
        && !is_metadata(stripped[cursor])
        && !stripped[cursor].starts_with('{')
    {
        let b = stripped[cursor];
        cursor += 1;
        (header, b)
    } else {
        (header, header)
    };

    let mut ilvl: u32 = 0;
    let mut quality: i32 = 0;
    let mut sockets_total: u32 = 0;
    let mut runes: Vec<String> = Vec::new();
    let mut corrupted = false;
    let mut mod_start = lines.len();

    let parse_quality = |line: &str| -> Result<i32> {
        let rest = line.split_once(':').map(|(_, r)| r).unwrap_or("");
        let cap = quality_num_re()
            .captures(rest)
            .ok_or_else(|| CoreError::InvalidInput("invalid Quality".to_string()))?;
        let d = Decimal::from_str(&cap[1])
            .map_err(|_| CoreError::InvalidInput("invalid Quality".to_string()))?;
        Ok(d.trunc().to_string().parse::<i32>().unwrap_or(0))
    };

    let parse_ilvl = |line: &str| -> Result<u32> {
        let rest = line.split_once(':').map(|(_, r)| r).unwrap_or("").trim();
        rest.parse::<i64>()
            .map(|n| n.max(0) as u32)
            .map_err(|_| CoreError::InvalidInput("invalid Item Level".to_string()))
    };

    for (i, line) in stripped.iter().enumerate().skip(cursor) {
        if line.starts_with("Item Level:") {
            ilvl = parse_ilvl(line)?;
        } else if line.starts_with("Quality:") {
            quality = parse_quality(line)?;
        } else if line.starts_with("Sockets:") {
            let rest = line.split_once(':').map(|(_, r)| r).unwrap_or("");
            sockets_total = socket_letter_re().find_iter(rest).count() as u32;
        } else if let Some(rest) = line.strip_prefix("Rune:") {
            let label = safe_label(rest);
            if !label.is_empty() {
                runes.push(label);
            }
        } else if *line == "Corrupted" {
            corrupted = true;
        } else if line.starts_with("Implicits:") {
            mod_start = i + 1;
            break;
        }
    }

    let mut implicit_remaining: i64 = if mod_start > 0 && mod_start <= stripped.len() {
        stripped[mod_start - 1]
            .split_once(':')
            .and_then(|(_, r)| r.trim().parse::<i64>().ok())
            .unwrap_or(0)
    } else {
        0
    };

    let mut mods = Vec::new();
    for (i, line) in lines.iter().enumerate().skip(mod_start) {
        let original = line.body.trim();
        if original.is_empty() {
            continue;
        }
        if original == "Corrupted" {
            corrupted = true;
            continue;
        }
        if is_metadata(original) {
            if original.starts_with("Item Level:") {
                ilvl = parse_ilvl(original)?;
            } else if original.starts_with("Quality:") {
                quality = parse_quality(original)?;
            } else if original.starts_with("Sockets:") {
                let rest = original.split_once(':').map(|(_, r)| r).unwrap_or("");
                sockets_total = socket_letter_re().find_iter(rest).count() as u32;
            } else if let Some(rest) = original.strip_prefix("Rune:") {
                let label = safe_label(rest);
                if !label.is_empty() {
                    runes.push(label);
                }
            }
            continue;
        }

        let (mut fields, numeric) = fields_for_line(original);
        let template_text = any_tag_re().replace_all(original, "").trim().to_string();
        let visible = crate::pob::parser::resolve_pob_ranges(original);
        let text = if lang == Lang::En {
            visible.clone()
        } else {
            translator.translate_mod_to_zh(&visible)
        };

        let mut group = if implicit_remaining > 0 {
            implicit_remaining -= 1;
            "implicits"
        } else {
            "explicits"
        };
        if visible.starts_with("Grants Skill:") || visible.starts_with("获得技能") {
            group = "granted_skills";
        } else if original.contains("{rune}") {
            group = "rune_mods";
        } else if original.contains("{desecrated}") {
            group = "desecrated";
        } else if original.contains("{enchant}")
            || visible.starts_with("Allocates ")
            || visible.starts_with("配置 ")
        {
            group = "enchants";
        }

        let editable = !visible.starts_with("Grants Skill:")
            && !visible.starts_with("获得技能")
            && !visible.starts_with("Allocates ")
            && !visible.starts_with("配置 ");
        let template = norm_mod_template(&visible);
        let canonical = translator.known_templates.contains(&template)
            || simple_numeric_property_re().is_match(&template_text);
        if numeric && (!editable || !canonical || fields.len() != template.matches('#').count()) {
            fields.clear();
        }
        mods.push(InternalMod {
            line_index: i,
            text,
            group: group.to_string(),
            fields,
        });
    }

    let newline = if lines.iter().any(|l| l.ending == LineEnding::CrLf) {
        LineEnding::CrLf
    } else {
        LineEnding::Lf
    };

    let resolved_name = translator.resolve_name("uniques", raw_name);
    let resolved_base = translator.resolve_name("bases", raw_base);

    Ok(InternalItem {
        lines,
        name: resolved_name,
        base: resolved_base,
        rarity,
        ilvl,
        quality,
        sockets_total,
        socketed_runes: runes,
        corrupted,
        mods,
        mod_start,
        newline,
    })
}

/// Project a raw PoB2 item into the public numeric-editing contract.
pub fn project_item(raw: &str, translator: &ItemTranslator, lang: Lang) -> Result<ProjectedItem> {
    let item = parse_internal(raw, translator, lang)?;
    Ok(ProjectedItem {
        name: item.name,
        base: item.base,
        rarity: item.rarity,
        ilvl: item.ilvl,
        quality: item.quality,
        sockets_total: item.sockets_total,
        socketed_runes: item.socketed_runes,
        corrupted: item.corrupted,
        mods: item
            .mods
            .into_iter()
            .enumerate()
            .map(|(id, m)| ProjectedMod {
                id,
                text: m.text,
                field: m.group,
                fields: m.fields.iter().map(FieldSpan::to_public).collect(),
            })
            .collect(),
    })
}

fn replace_range_tag(line: &str, field: &FieldSpan, ratio: Decimal) -> String {
    let (start, end, inner) = field.tag_span.as_ref().expect("ranged field has tag span");
    let mut parts: Vec<String> = inner.split(',').map(str::to_string).collect();
    // Match Python's 28-digit Decimal precision on repeating decimals (e.g. 2/3 -> 0.6666...67).
    parts[field.ratio_index] = format_decimal(ratio);
    format!(
        "{}{{range:{}}}{}",
        &line[..*start],
        parts.join(","),
        &line[*end..]
    )
}

fn replace_direct(line: &str, field: &FieldSpan, value: Decimal) -> String {
    let prefix = if line[field.start..].starts_with('+') && value >= Decimal::ZERO {
        "+"
    } else {
        ""
    };
    format!(
        "{}{}{}{}",
        &line[..field.start],
        prefix,
        format_decimal(value),
        &line[field.end..]
    )
}

fn direct_range(line: &str, field: &FieldSpan, value: Decimal) -> Result<String> {
    if let Some((_, _, inner)) = &field.tag_span {
        if inner.contains(',') {
            return Err(CoreError::InvalidInput(
                "this range value cannot be represented exactly without changing another value"
                    .to_string(),
            ));
        }
    }
    let replacement = format_decimal(value);
    let mut out = line.to_string();
    // Replace from right to left so offsets stay valid.
    if let Some((tstart, tend, _)) = &field.tag_span {
        if *tstart > field.end {
            out.replace_range(*tstart..*tend, "");
        }
    }
    out.replace_range(field.start..field.end, &replacement);
    if let Some((tstart, tend, _)) = &field.tag_span {
        if *tstart < field.start {
            out.replace_range(*tstart..*tend, "");
        }
    }
    Ok(out)
}

fn edit_quality(item: &mut InternalItem, quality: i32) {
    for line in &mut item.lines {
        if line.body.trim().starts_with("Quality:") {
            line.body = format!("Quality: +{quality}%");
            return;
        }
    }
    let mut insertion = item.mod_start;
    for i in 0..item.mod_start {
        if item.lines[i].body.trim().starts_with("Item Level:") {
            insertion = i + 1;
            break;
        }
    }
    item.lines.insert(
        insertion,
        Line {
            body: format!("Quality: +{quality}%"),
            ending: item.newline,
        },
    );
    item.mod_start += 1;
    for m in &mut item.mods {
        if m.line_index >= insertion {
            m.line_index += 1;
        }
    }
}

/// Apply validated projected values back into raw PoB2 item text while preserving
/// every untouched line and exact line endings byte-for-byte.
pub fn edit_item(
    raw: &str,
    quality: Option<i32>,
    changes: &[ValueChange],
    translator: Option<&ItemTranslator>,
) -> Result<String> {
    if let Some(q) = quality {
        if !(0..=100).contains(&q) {
            return Err(CoreError::InvalidInput(
                "quality must be an integer from 0 to 100 or None".to_string(),
            ));
        }
    }
    if changes.len() > MAX_CHANGES {
        return Err(CoreError::InvalidInput(
            "changes must be a bounded list".to_string(),
        ));
    }
    let default_tr = ItemTranslator::default();
    let tr = translator.unwrap_or(&default_tr);
    let mut item = parse_internal(raw, tr, Lang::Zh)?;
    let mut seen: HashSet<usize> = HashSet::new();

    for change in changes {
        let mod_id = change.id;
        if mod_id >= item.mods.len() {
            return Err(CoreError::InvalidInput(
                "unknown or invalid mod id".to_string(),
            ));
        }
        if !seen.insert(mod_id) {
            return Err(CoreError::InvalidInput("duplicate mod id".to_string()));
        }
        let field_count = item.mods[mod_id].fields.len();
        if change.values.len() != field_count {
            return Err(CoreError::InvalidInput(
                "values must match the projected field count".to_string(),
            ));
        }
        if change.values.is_empty() {
            return Err(CoreError::InvalidInput(
                "read-only mods cannot be edited".to_string(),
            ));
        }
        let mut parsed_values = Vec::with_capacity(change.values.len());
        for v in &change.values {
            parsed_values.push(parse_checked_decimal(v, "field value")?);
        }

        let line_index = item.mods[mod_id].line_index;
        let mut body = item.lines[line_index].body.clone();
        // Re-parse after each edit so offsets and field order remain exact.
        let joined = item
            .lines
            .iter()
            .map(|l| l.body.as_str())
            .collect::<Vec<_>>()
            .join("\n");
        let mut current_fields = parse_internal(&joined, tr, Lang::Zh)?.mods[mod_id].fields.clone();

        for (field_index, value) in parsed_values.into_iter().enumerate() {
            let old_field = &current_fields[field_index];
            if value == old_field.value {
                continue;
            }
            if (old_field.value > Decimal::ZERO && value <= Decimal::ZERO)
                || (old_field.value < Decimal::ZERO && value >= Decimal::ZERO)
            {
                return Err(CoreError::InvalidInput(
                    "field value must keep its original sign".to_string(),
                ));
            }
            if old_field.ranged {
                if value < old_field.minimum || value > old_field.maximum {
                    return Err(CoreError::InvalidInput(
                        "range value is outside the original roll range".to_string(),
                    ));
                }
                if old_field.maximum == old_field.minimum {
                    body = direct_range(&body, old_field, value)?;
                } else {
                    let ratio = (value - old_field.minimum) / (old_field.maximum - old_field.minimum);
                    // Match Python's 28-digit Decimal division precision (rust_decimal produces 28-29 digits).
                    let rounded_ratio = ratio.round_dp_with_strategy(28, RoundingStrategy::MidpointNearestEven);
                    if rounded_with_places(
                        old_field.minimum,
                        old_field.maximum,
                        rounded_ratio,
                        old_field.places,
                    ) == value
                    {
                        body = replace_range_tag(&body, old_field, rounded_ratio);
                    } else {
                        body = direct_range(&body, old_field, value)?;
                    }
                }
            } else {
                body = replace_direct(&body, old_field, value);
            }
            if field_index + 1 < current_fields.len() {
                let updated_joined = item
                    .lines
                    .iter()
                    .enumerate()
                    .map(|(j, l)| if j == line_index { body.as_str() } else { l.body.as_str() })
                    .collect::<Vec<_>>()
                    .join("\n");
                current_fields = parse_internal(&updated_joined, tr, Lang::Zh)?.mods[mod_id]
                    .fields
                    .clone();
            }
        }
        item.lines[line_index].body = body;
    }

    if let Some(q) = quality {
        edit_quality(&mut item, q);
    }

    let mut out = String::with_capacity(raw.len() + 32);
    for line in &item.lines {
        out.push_str(&line.body);
        out.push_str(line.ending.as_str());
    }
    Ok(out)
}

/// Build (and lazily cache per `Lang` on `DataPack`) an `ItemTranslator`.
#[cfg(feature = "datapack")]
pub fn load_translator_cached(
    pack: &crate::datapack::DataPack,
    lang: Lang,
) -> Result<std::sync::Arc<ItemTranslator>> {
    pack.get_or_try_init_pob_translator(lang, || load_translator_uncached(pack, lang))
}

/// Build an `ItemTranslator` directly from the compiled DataPack SQLite databases.
/// Backed by `DataPack`'s lazy per-language cache.
#[cfg(feature = "datapack")]
pub fn load_translator(pack: &crate::datapack::DataPack, lang: Lang) -> Result<ItemTranslator> {
    Ok((*load_translator_cached(pack, lang)?).clone())
}

#[cfg(feature = "datapack")]
fn load_translator_uncached(pack: &crate::datapack::DataPack, lang: Lang) -> Result<ItemTranslator> {
    let mut tr = ItemTranslator::default();
    tr.legacy_aliases
        .insert("Mage's Legacy 继承".to_string(), "法师遗产".to_string());

    // Hardcoded jewel base pairs (matches build_diagnosis._get_en_zh_translator).
    for (en, zh) in [
        ("ruby", "红玉"),
        ("emerald", "翠绿"),
        ("sapphire", "蓝玉"),
        ("diamond", "钻石"),
        ("time-lost ruby", "失时红玉"),
        ("time-lost emerald", "失时翠绿"),
        ("time-lost sapphire", "失时蓝玉"),
        ("time-lost diamond", "失时钻石"),
    ] {
        tr.bases.insert(en.to_string(), zh.to_string());
    }

    // Bases, skills, anoints, passive notables from core.sqlite.
    pack.with_conn(None, |conn| {
        {
            let mut stmt = conn.prepare_cached("SELECT name_en, name FROM bases_core")?;
            let rows = stmt.query_map([], |row| {
                Ok((row.get::<_, Option<String>>(0)?, row.get::<_, Option<String>>(1)?))
            })?;
            for r in rows {
                let (en_opt, zh_opt) = r?;
                if let (Some(en), Some(zh)) = (en_opt, zh_opt) {
                    let en_t = en.trim();
                    let zh_t = zh.trim();
                    if !en_t.is_empty() && !zh_t.is_empty() {
                        tr.bases.insert(en_t.to_lowercase(), zh_t.to_string());
                    }
                }
            }
        }
        {
            let mut stmt = conn.prepare_cached("SELECT english_name, name FROM uniques_core")?;
            let rows = stmt.query_map([], |row| {
                Ok((row.get::<_, Option<String>>(0)?, row.get::<_, Option<String>>(1)?))
            })?;
            for r in rows {
                let (en_opt, zh_opt) = r?;
                if let (Some(en), Some(zh)) = (en_opt, zh_opt) {
                    let en_t = en.trim();
                    let zh_t = zh.trim();
                    if !en_t.is_empty() && !zh_t.is_empty() {
                        tr.uniques.insert(en_t.to_lowercase(), zh_t.to_string());
                    }
                }
            }
        }
        {
            let mut stmt = conn.prepare_cached("SELECT english_name, name FROM skills_core")?;
            let rows = stmt.query_map([], |row| {
                Ok((row.get::<_, Option<String>>(0)?, row.get::<_, Option<String>>(1)?))
            })?;
            for r in rows {
                let (en_opt, zh_opt) = r?;
                if let (Some(en), Some(zh)) = (en_opt, zh_opt) {
                    let en_t = en.trim();
                    let zh_t = zh.trim();
                    if !en_t.is_empty() && !zh_t.is_empty() {
                        tr.skills.insert(en_t.to_lowercase(), zh_t.to_string());
                    }
                }
            }
        }
        {
            let mut stmt = conn.prepare_cached("SELECT english_name, name FROM anoints_core")?;
            let rows = stmt.query_map([], |row| {
                Ok((row.get::<_, Option<String>>(0)?, row.get::<_, Option<String>>(1)?))
            })?;
            for r in rows {
                let (en_opt, zh_opt) = r?;
                if let (Some(en), Some(zh)) = (en_opt, zh_opt) {
                    let en_t = en.trim();
                    let zh_t = zh.trim();
                    if !en_t.is_empty() && !zh_t.is_empty() {
                        tr.anoints.insert(en_t.to_lowercase(), zh_t.to_string());
                    }
                }
            }
        }
        {
            let mut stmt = conn.prepare_cached("SELECT name FROM passive_nodes")?;
            let rows = stmt.query_map([], |row| row.get::<_, String>(0))?;
            static SPLIT_RE: OnceLock<Regex> = OnceLock::new();
            let re = SPLIT_RE.get_or_init(|| Regex::new(r"^([A-Za-z0-9 '\-]+)\(([^)]+)\)$").unwrap());
            for r in rows {
                let name = r?;
                if let Some(cap) = re.captures(name.trim()) {
                    let en = cap[1].trim().to_lowercase();
                    let zh = cap[2].trim().to_string();
                    tr.anoints.entry(en).or_insert(zh);
                }
            }
        }
        {
            let mut stmt = conn.prepare_cached("SELECT slug, name FROM keywords_core WHERE slug LIKE 'Legacy_of_%'")?;
            let rows = stmt.query_map([], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, Option<String>>(1)?))
            })?;
            for r in rows {
                let (slug, name_opt) = r?;
                if let Some(name) = name_opt {
                    if let Some(prefix) = name.strip_suffix("遗产") {
                        register_pair(&mut tr, &slug.replace('_', " "), &name);
                        tr.legacy_aliases.insert(format!("{prefix} 继承"), name);
                    }
                }
            }
        }
        Ok(())
    })?;

    // If language is EN, still populate known_templates from lang-en mods so editability matches.
    let target_lang = if lang == Lang::Tw && pack.has_lang(Lang::Tw) {
        Lang::Tw
    } else {
        Lang::Zh
    };

    if pack.has_lang(Lang::En) && pack.has_lang(target_lang) {
        let mut en_mods: HashMap<String, String> = HashMap::new();
        let mut en_uniques: HashMap<String, serde_json::Value> = HashMap::new();
        pack.with_conn(Some(Lang::En), |conn| {
            {
                let mut stmt = conn.prepare_cached(
                    "SELECT entity_id, payload_json FROM lang.i18n_records WHERE entity_type = 'mod'",
                )?;
                let rows = stmt.query_map([], |row| {
                    Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
                })?;
                for r in rows {
                    let (id, raw) = r?;
                    if let Ok(v) = serde_json::from_str::<serde_json::Value>(&raw) {
                        if let Some(t) = v.get("text").and_then(|x| x.as_str()) {
                            tr.known_templates.insert(norm_mod_template(t));
                            en_mods.insert(id, t.trim().to_string());
                        }
                    }
                }
            }
            {
                let mut stmt = conn.prepare_cached(
                    "SELECT entity_id, payload_json FROM lang.i18n_records WHERE entity_type = 'unique'",
                )?;
                let rows = stmt.query_map([], |row| {
                    Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
                })?;
                for r in rows {
                    let (slug, raw) = r?;
                    if let Ok(v) = serde_json::from_str::<serde_json::Value>(&raw) {
                        en_uniques.insert(slug, v);
                    }
                }
            }
            Ok(())
        })?;

        pack.with_conn(Some(target_lang), |conn| {
            // Pair uniques first (matching build_diagnosis._get_en_zh_translator order).
            {
                let mut stmt = conn.prepare_cached(
                    "SELECT entity_id, payload_json FROM lang.i18n_records WHERE entity_type = 'unique'",
                )?;
                let rows = stmt.query_map([], |row| {
                    Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
                })?;
                for r in rows {
                    let (slug, raw) = r?;
                    let (Ok(zu), Some(eu)) = (
                        serde_json::from_str::<serde_json::Value>(&raw),
                        en_uniques.get(&slug),
                    ) else {
                        continue;
                    };
                    for field in ["implicit_mods", "explicit_mods", "cultivated_mods"] {
                        let (Some(zl), Some(el)) = (
                            zu.get(field).and_then(|x| x.as_array()),
                            eu.get(field).and_then(|x| x.as_array()),
                        ) else {
                            continue;
                        };
                        if zl.len() == el.len() {
                            for (zv, ev) in zl.iter().zip(el.iter()) {
                                if let (Some(zt), Some(et)) = (zv.as_str(), ev.as_str()) {
                                    register_pair(&mut tr, et, zt);
                                }
                            }
                        }
                    }
                }
            }
            // Pair mods by entity_id (aligned index in PoE2 Foundry DataPack).
            {
                let mut stmt = conn.prepare_cached(
                    "SELECT entity_id, payload_json FROM lang.i18n_records WHERE entity_type = 'mod'",
                )?;
                let rows = stmt.query_map([], |row| {
                    Ok((row.get::<_, String>(0)?, row.get::<_, String>(1)?))
                })?;
                for r in rows {
                    let (id, raw) = r?;
                    if let Ok(v) = serde_json::from_str::<serde_json::Value>(&raw) {
                        if let Some(zt) = v.get("text").and_then(|x| x.as_str()) {
                            let zt = zt.trim();
                            tr.known_templates.insert(norm_mod_template(zt));
                            if let Some(et) = en_mods.get(&id) {
                                register_pair(&mut tr, et, zt);
                                if et.contains(" / ") && zt.contains(" / ") {
                                    let ep: Vec<&str> = et.split(" / ").map(str::trim).collect();
                                    let zp: Vec<&str> = zt.split(" / ").map(str::trim).collect();
                                    if ep.len() == zp.len() {
                                        for (es, zs) in ep.into_iter().zip(zp.into_iter()) {
                                            register_pair(&mut tr, es, zs);
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
            Ok(())
        })?;
    }

    if lang == Lang::En {
        tr.bases.clear();
        tr.uniques.clear();
    }

    Ok(tr)
}

#[cfg(feature = "datapack")]
fn register_pair(tr: &mut ItemTranslator, en_txt: &str, zh_txt: &str) {
    let en_t = en_txt.trim();
    let zh_t = zh_txt.trim();
    if en_t.is_empty() || zh_t.is_empty() {
        return;
    }
    let et = norm_mod_template(en_t);
    let zt = norm_mod_template(zh_t);
    if et.is_empty() || zt.is_empty() {
        return;
    }
    if et.matches('#').count() == zt.matches('#').count() {
        let zh_clean = norm_template_keep_case(zh_t);
        let en_clean = norm_template_keep_case(en_t);
        if zh_clean.matches('#').count() == et.matches('#').count() {
            tr.mod_en_to_local.entry(et.clone()).or_insert(zh_clean);
            tr.known_templates.insert(et);
        }
        if en_clean.matches('#').count() == zt.matches('#').count() {
            tr.mod_local_to_en.entry(zt.clone()).or_insert(en_clean);
            tr.known_templates.insert(zt);
        }
    }
}

/// Convenience wrapper loading the cached translator from `pack` and projecting `raw`.
#[cfg(feature = "datapack")]
pub fn project_item_with_pack(
    raw: &str,
    pack: &crate::datapack::DataPack,
    lang: Lang,
) -> Result<ProjectedItem> {
    let tr = load_translator_cached(pack, lang)?;
    project_item(raw, &tr, lang)
}

/// Convenience wrapper loading the cached translator from `pack` and editing `raw`.
#[cfg(feature = "datapack")]
pub fn edit_item_with_pack(
    raw: &str,
    quality: Option<i32>,
    changes: &[ValueChange],
    pack: &crate::datapack::DataPack,
    lang: Lang,
) -> Result<String> {
    let tr = load_translator_cached(pack, lang)?;
    edit_item(raw, quality, changes, Some(&tr))
}
