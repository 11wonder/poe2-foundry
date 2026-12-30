//! Read-only poe.ninja `.build` JSON importer and catalogue crosswalk.
//!
//! Mirrors upstream `ninja_build_import.py`. Strictly rejects duplicate object keys,
//! non-finite JSON constants (`NaN`, `Infinity`, `-Infinity`), excessive nesting,
//! and oversized payloads (> 10 MiB).

use std::collections::BTreeMap;
#[cfg(feature = "datapack")]
use std::collections::{BTreeSet, HashMap, HashSet};
#[cfg(feature = "datapack")]
use std::sync::OnceLock;

#[cfg(feature = "datapack")]
use regex::Regex;
use serde::{Deserialize, Serialize};

#[cfg(feature = "datapack")]
use crate::model::{BuildSnapshot, Gem, Lang, SkillGroup, TreePlan};
#[cfg(not(feature = "datapack"))]
use crate::model::BuildSnapshot;
use crate::{CoreError, Result};

pub const MAX_BUILD_BYTES: usize = 10 * 1024 * 1024;
pub const MAX_JSON_DEPTH: usize = 160;
pub const SOURCE_LABEL: &str = "poe.ninja .build";

#[cfg(feature = "datapack")]
const SUPPORT_CATEGORIES: &[&str] = &["辅助宝石", "Support Gem", "輔助寶石"];

/// Verified fallback aliases for Ninja IDs whose internal name differs from the current catalogue.
#[cfg(feature = "datapack")]
const VERIFIED_ID_ALIASES: &[(&str, &str)] = &[
    ("SupportGemFireInfusion", "Fire Attunement"),
    ("SupportGemMartialTempo", "Rapid Attacks I"),
    ("SupportGemMartialTempoTwo", "Rapid Attacks II"),
    ("SupportGemScattershot", "Multishot I"),
    ("SupportGemScattershotTwo", "Multishot II"),
    ("SupportGemAcceleration", "Projectile Acceleration"),
    ("SupportGemAccelerationTwo", "Phasing"),
    ("SupportGemColdInfusion", "Cold Attunement"),
    ("SupportGemBullseye", "Heightened Accuracy I"),
    ("SupportGemBullseyeTwo", "Heightened Accuracy II"),
    ("SupportGemMagnifiedEffect", "Magnified Area I"),
    ("SupportGemMagnifiedEffectTwo", "Magnified Area II"),
    ("SupportGemLightningInfusion", "Lightning Attunement"),
    ("SupportGemInspiration", "Efficiency I"),
    ("SupportGemInspirationTwo", "Efficiency II"),
    ("SupportGemBludgeon", "Knockback"),
    ("SupportGemLifeThief", "Life Leech I"),
    ("SupportGemLifeThiefTwo", "Life Leech II"),
    ("SupportGemLifeThiefThree", "Life Leech III"),
    ("SupportGemSoulThief", "Mana Leech"),
    ("SupportGemChaosInfusion", "Chaos Attunement"),
    ("SupportGemPierce", "Pierce I"),
    ("SupportGemArcaneTempo", "Rapid Casting I"),
    ("SupportGemArcaneTempoTwo", "Rapid Casting II"),
    ("SupportGemArcaneTempoThree", "Shifting Rapid Casting"),
    ("SkillGemVileDisruption", "His Vile Intrusion"),
    ("SupportGemConcentratedEffect", "Concentrated Area"),
    ("SupportGemBlind", "Surprise Attack"),
    ("SupportGemBlindTwo", "Blinding Potency"),
    ("SupportGemFirePenetration", "Elemental Penetration"),
    ("SupportGemColdPenetration", "Elemental Penetration"),
    ("SupportGemLightningPenetration", "Elemental Penetration"),
    ("SupportGemChain", "Chain I"),
    ("SupportGemDeceleration", "Heavy Projectiles I"),
    ("SupportGemDecelerationTwo", "Heavy Projectiles II"),
    ("SupportGemIceBite", "Ice Bite I"),
    ("SupportGemGlaciation", "Freeze"),
    ("SupportGemConduction", "Shock"),
    ("SkillGemSpiralingConspiracy", "Spiralling Conspiracy"),
    ("SupportGemBrutality", "Brutality I"),
    ("SupportGemBrutalityThree", "Pure Brutality"),
    ("SupportGemCloseCombat", "Close Combat I"),
    ("SupportGemRage", "Rage I"),
    ("SkillGemLeechBearer", "Blood Reservoir"),
    ("SupportGemFeedingFrenzy", "Feeding Frenzy I"),
    ("SupportGemMeatShield", "Meat Shield I"),
    ("SupportGemInfernalLegion", "Infernal Legion I"),
    ("SupportGemSecondWind", "Second Wind I"),
    ("SkillGemSigilOfLife", "Rite of Restoration"),
    ("SupportGemAtaluiBloodletting", "Ataluis Bloodletting"),
    ("SupportGemBehead", "Behead I"),
    ("SupportGemExecute", "Execute I"),
    ("SupportGemOvercharge", "Overamplification"),
    ("SupportGemJaggedGroundTwo", "Tectonic Ground"),
    ("SupportGemFastForward", "Compressed Duration I"),
    ("SupportGemFastForwardTwo", "Compressed Duration II"),
    ("SupportGemFistOfWar", "Fist of War I"),
    ("SupportGemPersistence", "Prolonged Duration I"),
    ("SupportGemPersistenceTwo", "Prolonged Duration II"),
    ("SkillGemRipwireBallista", "Artillery Ballista"),
    ("SkillGemHyenaCackle", "Cackling Companions"),
    ("SkillGemBearMaul", "Maul"),
    ("SkillGemWolfPounce", "Pounce"),
    ("SkillGemBearRampage", "Rampage"),
    ("SupportGemIgnition", "Ignite I"),
    ("SupportGemIgnitionTwo", "Ignite II"),
    ("SupportGemIgnitionThree", "Ignite III"),
    ("SupportGemSearingFlame", "Searing Flame I"),
    ("SupportGemEternalFlame", "Eternal Flame I"),
    ("SupportGemEternalFlameThree", "Inferno"),
    ("SupportGemEnragedWarcry", "Enraged Warcry I"),
    ("SkillGemArohonguiBloodMoon", "Arohonguis Bloodmoon"),
    ("SkillGemCorpseCloud", "Decompose"),
    ("SupportGemFortress", "Fortress I"),
    ("SupportGemOverabundance", "Overabundance I"),
    ("SupportGemBitingFrost", "Biting Frost I"),
    ("SupportGemDeadlyHeralds", "Deadly Herald"),
    ("SupportGemOverpower", "Stun I"),
    ("SupportGemOverpowerTwo", "Stun II"),
    ("SupportGemOverpowerThree", "Relentless Stun"),
    ("SupportGemAmbush", "Find Weakness"),
    ("SkillGemSkeletalWarriorWeaponSkill", "Skeletal Warrior"),
    ("SupportGemComorbidity", "Escalating Poison"),
    ("SupportGemProfusion", "Charge Profusion I"),
    ("SupportGemProfusionTwo", "Charge Profusion II"),
    ("SkillGemScatteringCalamity", "His Scattering Calamity"),
    ("SupportGemDemolisher", "Armour Demolisher I"),
    ("SupportGemDemolisherTwo", "Armour Demolisher II"),
    ("SkillGemAscendancySupportingFire", "Supporting Fire"),
    ("SupportGemCrescendo", "Crescendo I"),
    ("SupportGemCrescendoThree", "Ancestral Crescendo"),
    ("SupportGemDeadlyPoison", "Deadly Poison I"),
    ("SupportGemDeepCuts", "Deep Cuts I"),
    ("SupportGemCorruptingCry", "Corrupting Cry I"),
    ("SupportGemCorruptingCryThree", "Paquates Pact"),
    ("SupportGemWindowOfOpportunity", "Window of Opportunity I"),
    ("SupportGemComboFinisher", "Combo Finisher I"),
    ("SupportGemAilithLineage", "Ailiths Chimes"),
    ("SupportGemEncumbrance", "Slow Potency"),
    ("SupportGemPrecision", "Precision I"),
    ("SupportGemClarity", "Clarity I"),
    ("SupportGemVitality", "Vitality I"),
    ("SupportGemHerbalism", "Herbalism I"),
    ("SupportGemCannibalism", "Cannibalism I"),
    ("SkillGemCorpsewadeCorpseCloud", "Decompose"),
    ("SupportGemLongshot", "Longshot I"),
    ("SupportGemPrimalArmament", "Elemental Armament I"),
    ("SupportGemPrimalArmamentTwo", "Elemental Armament II"),
    ("SupportGemPrimalArmamentThree", "Elemental Confluence"),
    ("SupportGemIngenuity", "Cooldown Recovery I"),
    ("SupportGemIngenuityTwo", "Cooldown Recovery II"),
    ("SupportGemAftershock", "Aftershock I"),
    ("SupportGemSlamAftershocks", "Tectonic Slams"),
    ("SkillGemLightningSpellOnHit", "Thundergods Wrath"),
    ("SkillGemAscendancyApocalypse", "Apocalypse"),
    ("SupportGemMarkOfSiphoning", "Mark of Siphoning I"),
    ("SupportGemThrillOfTheKill", "Thrill of the Kill I"),
    ("SupportGemExplosiveGrowth", "Accelerated Growth"),
    ("SupportGemExplosiveGrowthTwo", "Malignant Growth"),
    ("SupportGemFanTheFlames", "Fan The Flames I"),
    ("SupportGemDeadlyCurrent", "Coursing Current"),
    ("SupportGemEmpoweredSparks", "Charged Sparks"),
    ("SupportGemEmpoweredSparksTwo", "Polar Sparks"),
    ("SupportGemNovaProjectilesTwo", "Burst Nova"),
    ("SupportGemMinionMeleeSplash", "Minion Splash I"),
    ("SupportGemMinionMeleeSplashTwo", "Minion Splash II"),
    ("SkillGemByrnabasTornadoCold", "Storm Caster"),
    ("SkillGemByrnabasTornadoLightning", "Storm Caster"),
    ("SkillGemAncientGifts", "Wildwoods Gifts"),
    ("SkillGemAzmerianSwarm", "Azmerian Swarms"),
    ("SkillGemGlacialClash", "Soaring Midnight"),
    ("SkillGemMidnightStar", "Midnight Zenith"),
    ("SkillGemAscendancyVirtuousBarrier", "Virtuous Barrier"),
    ("SkillGemBlueflameBracersFrostflame", "Frostflame"),
    ("SkillGemVerisiumManifestation", "Verisium Manifestations"),
    ("SkillGemUniqueAtziriHerald", "Herald of the Royal Queen"),
    ("SupportOlrothsConviction", "Olroths Conviction"),
    ("SkillGemEnduringLegacyReservation", "Enduring Legacy"),
    ("SkillGemTriggeredThunderousImpact", "Thunderous Impact"),
    ("SkillGemAscendancySquireCompanion", "Summon Squire"),
    ("SkillGemArcticTombPlayer", "Arctic Tomb"),
    ("SkillGemLiguriumSelfSacrificePlayer", "Self Sacrifice"),
    ("SupportGemAdditionalRemnant", "Abundant Remnants I"),
    ("SupportGemAdditionalRemnantTwo", "Abundant Remnants II"),
    ("SupportGemImpendingDoomTwo", "Imminent Doom"),
    ("SupportGemImpalingBlade", "Impaling Blade I"),
    ("SupportGemBloodRage", "Bloodthirst"),
    ("SupportGemDismember", "Dismember I"),
    ("SupportGemGrowingStorms", "Growing Storm"),
    ("SupportGemPuppetMaster", "Puppet Master I"),
    ("SkillGemChayulaClone", "Keeper of the Flame"),
    ("SupportGemFireAncestralBoost", "Ancestral Inferno"),
    ("SkillGemChayulaCloneBodySwap", "Dreamers Path"),
    ("SupportGemLineageViridisLead", "Viridis Lead"),
    ("SkillGemTriggeredBloodMoonCrystal", "Bloodmoon Crystals"),
    ("SupportGemGalvanisingBlades", "Galvanising Blades I"),
    ("SkillGemAscendancyBloodstalker", "Bloodstalker"),
    ("SkillGemSummonSpiritOfNgamahu", "Spirit of Ngamahu"),
    ("SkillGemBloodHarvestReservation", "Feasting Blade"),
    ("SkillGemEmpoweredMedallion", "Empower Medallion"),
    ("SkillGemAscendancyScapegoat", "Scapegoat"),
    ("SkillGemAscendancyDartTraps", "Dart Traps"),
    ("SupportGemResilientShades", "Resilient Shades I"),
    ("SkillGemMaligarosPerfection", "Maligaros Extraction"),
    ("SkillGemAscendancyIntoTheShadows", "Into The Shadows"),
    ("SkillGemWeaverTrap", "Weavers Trap"),
    ("SupportGemSandCoated", "Sand and Death"),
];

#[cfg(feature = "datapack")]
fn norm_alnum_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"[^a-z0-9]").unwrap())
}

#[cfg(feature = "datapack")]
fn tier_suffix_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"^(.*?)(One|Two|Three|Four)$").unwrap())
}

#[cfg(feature = "datapack")]
fn normalized_key(value: &str) -> String {
    norm_alnum_re()
        .replace_all(&value.to_lowercase(), "")
        .into_owned()
}

// ---------- Strict JSON parser (rejects duplicate keys & NaN/Infinity) ----------

struct StrictJsonParser<'a> {
    src: &'a [u8],
    pos: usize,
    line: usize,
}

impl<'a> StrictJsonParser<'a> {
    fn new(text: &'a str) -> Self {
        Self {
            src: text.as_bytes(),
            pos: 0,
            line: 1,
        }
    }

    fn syntax_err(&self, msg: &str) -> CoreError {
        CoreError::InvalidInput(format!("Ninja JSON 格式无效：{msg}（第 {} 行）。", self.line))
    }

    fn skip_ws(&mut self) {
        while self.pos < self.src.len() {
            match self.src[self.pos] {
                b' ' | b'\t' | b'\r' => self.pos += 1,
                b'\n' => {
                    self.pos += 1;
                    self.line += 1;
                }
                _ => break,
            }
        }
    }

    fn peek(&self) -> Option<u8> {
        self.src.get(self.pos).copied()
    }

    fn parse_root(&mut self) -> Result<serde_json::Value> {
        self.skip_ws();
        let val = self.parse_value(0)?;
        self.skip_ws();
        if self.pos != self.src.len() {
            return Err(self.syntax_err("Extra data"));
        }
        Ok(val)
    }

    fn parse_value(&mut self, depth: usize) -> Result<serde_json::Value> {
        if depth > MAX_JSON_DEPTH {
            return Err(CoreError::InvalidInput(format!(
                "JSON 嵌套超过 {MAX_JSON_DEPTH} 层。"
            )));
        }
        self.skip_ws();
        match self.peek() {
            Some(b'{') => self.parse_object(depth + 1),
            Some(b'[') => self.parse_array(depth + 1),
            Some(b'"') => Ok(serde_json::Value::String(self.parse_string()?)),
            Some(b't') => self.expect_literal(b"true", serde_json::Value::Bool(true)),
            Some(b'f') => self.expect_literal(b"false", serde_json::Value::Bool(false)),
            Some(b'n') => self.expect_literal(b"null", serde_json::Value::Null),
            Some(b'N') => {
                if self.src[self.pos..].starts_with(b"NaN") {
                    Err(CoreError::InvalidInput(
                        "JSON 不支持非有限数字 NaN".to_string(),
                    ))
                } else {
                    Err(self.syntax_err("Expecting value"))
                }
            }
            Some(b'I') => {
                if self.src[self.pos..].starts_with(b"Infinity") {
                    Err(CoreError::InvalidInput(
                        "JSON 不支持非有限数字 Infinity".to_string(),
                    ))
                } else {
                    Err(self.syntax_err("Expecting value"))
                }
            }
            Some(b'-') => {
                if self.src[self.pos..].starts_with(b"-Infinity") {
                    Err(CoreError::InvalidInput(
                        "JSON 不支持非有限数字 -Infinity".to_string(),
                    ))
                } else {
                    self.parse_number()
                }
            }
            Some(c) if c.is_ascii_digit() => self.parse_number(),
            _ => Err(self.syntax_err("Expecting value")),
        }
    }

    fn expect_literal(&mut self, lit: &[u8], val: serde_json::Value) -> Result<serde_json::Value> {
        if self.src[self.pos..].starts_with(lit) {
            self.pos += lit.len();
            Ok(val)
        } else {
            Err(self.syntax_err("Expecting value"))
        }
    }

    fn parse_object(&mut self, depth: usize) -> Result<serde_json::Value> {
        self.pos += 1; // '{'
        let mut map = serde_json::Map::new();
        self.skip_ws();
        if self.peek() == Some(b'}') {
            self.pos += 1;
            return Ok(serde_json::Value::Object(map));
        }
        loop {
            self.skip_ws();
            if self.peek() != Some(b'"') {
                return Err(self.syntax_err(
                    "Expecting property name enclosed in double quotes",
                ));
            }
            let key = self.parse_string()?;
            if map.contains_key(&key) {
                return Err(CoreError::InvalidInput(format!(
                    "发现重复字段 {key}，请先消除歧义。"
                )));
            }
            self.skip_ws();
            if self.peek() != Some(b':') {
                return Err(self.syntax_err("Expecting ':' delimiter"));
            }
            self.pos += 1;
            let val = self.parse_value(depth)?;
            map.insert(key, val);
            self.skip_ws();
            match self.peek() {
                Some(b',') => self.pos += 1,
                Some(b'}') => {
                    self.pos += 1;
                    return Ok(serde_json::Value::Object(map));
                }
                _ => return Err(self.syntax_err("Expecting ',' delimiter")),
            }
        }
    }

    fn parse_array(&mut self, depth: usize) -> Result<serde_json::Value> {
        self.pos += 1; // '['
        let mut arr = Vec::new();
        self.skip_ws();
        if self.peek() == Some(b']') {
            self.pos += 1;
            return Ok(serde_json::Value::Array(arr));
        }
        loop {
            let val = self.parse_value(depth)?;
            arr.push(val);
            self.skip_ws();
            match self.peek() {
                Some(b',') => self.pos += 1,
                Some(b']') => {
                    self.pos += 1;
                    return Ok(serde_json::Value::Array(arr));
                }
                _ => return Err(self.syntax_err("Expecting ',' delimiter")),
            }
        }
    }

    fn parse_string(&mut self) -> Result<String> {
        let start = self.pos;
        self.pos += 1; // opening '"'
        while self.pos < self.src.len() {
            match self.src[self.pos] {
                b'\\' => {
                    self.pos += 2;
                }
                b'"' => {
                    self.pos += 1;
                    let slice = std::str::from_utf8(&self.src[start..self.pos])
                        .map_err(|_| self.syntax_err("Invalid UTF-8 in string"))?;
                    return serde_json::from_str::<String>(slice)
                        .map_err(|e| self.syntax_err(&e.to_string()));
                }
                b'\n' => {
                    return Err(self.syntax_err("Invalid control character in string"));
                }
                _ => self.pos += 1,
            }
        }
        Err(self.syntax_err("Unterminated string starting"))
    }

    fn parse_number(&mut self) -> Result<serde_json::Value> {
        let start = self.pos;
        if self.peek() == Some(b'-') {
            self.pos += 1;
        }
        let mut is_float = false;
        while self.pos < self.src.len() && self.src[self.pos].is_ascii_digit() {
            self.pos += 1;
        }
        if self.peek() == Some(b'.') {
            is_float = true;
            self.pos += 1;
            while self.pos < self.src.len() && self.src[self.pos].is_ascii_digit() {
                self.pos += 1;
            }
        }
        if matches!(self.peek(), Some(b'e' | b'E')) {
            is_float = true;
            self.pos += 1;
            if matches!(self.peek(), Some(b'+' | b'-')) {
                self.pos += 1;
            }
            while self.pos < self.src.len() && self.src[self.pos].is_ascii_digit() {
                self.pos += 1;
            }
        }
        let slice = std::str::from_utf8(&self.src[start..self.pos])
            .map_err(|_| self.syntax_err("Invalid number"))?;
        if is_float {
            let num: f64 = slice
                .parse()
                .map_err(|_| self.syntax_err("Invalid number"))?;
            if !num.is_finite() {
                return Err(CoreError::InvalidInput(
                    "JSON 不支持非有限数字。".to_string(),
                ));
            }
            serde_json::Number::from_f64(num)
                .map(serde_json::Value::Number)
                .ok_or_else(|| CoreError::InvalidInput("JSON 不支持非有限数字。".to_string()))
        } else {
            serde_json::from_str::<serde_json::Value>(slice)
                .map_err(|_| self.syntax_err("Invalid number"))
        }
    }
}

fn validate_non_neg_int(val: &serde_json::Value, path: &str) -> Result<i64> {
    if val.is_boolean() || !val.is_number() {
        return Err(CoreError::InvalidInput(format!("{path} 应为非负整数。")));
    }
    if let Some(i) = val.as_i64() {
        if i >= 0 {
            return Ok(i);
        }
    } else if let Some(u) = val.as_u64() {
        if u <= i64::MAX as u64 {
            return Ok(u as i64);
        }
    } else if let Some(f) = val.as_f64() {
        if f.is_finite() && f >= 0.0 && f.trunc() == f {
            return Ok(f as i64);
        }
    }
    Err(CoreError::InvalidInput(format!("{path} 应为非负整数。")))
}

fn validate_rows(val: &serde_json::Value, path: &str, allow_supports: bool) -> Result<()> {
    let arr = val
        .as_array()
        .ok_or_else(|| CoreError::InvalidInput(format!("{path} 应是数组。")))?;
    for (idx, row) in arr.iter().enumerate() {
        let row_path = format!("{path}[{idx}]");
        let obj = row
            .as_object()
            .ok_or_else(|| CoreError::InvalidInput(format!("{row_path} 应是对象。")))?;
        let game_id = obj
            .get("id")
            .and_then(|v| v.as_str())
            .ok_or_else(|| CoreError::InvalidInput(format!("{row_path}.id 应为非空字符串。")))?;
        if game_id.trim().is_empty() {
            return Err(CoreError::InvalidInput(format!(
                "{row_path}.id 应为非空字符串。"
            )));
        }
        if game_id.chars().any(|c| (c as u32) < 32) {
            return Err(CoreError::InvalidInput(format!(
                "{row_path}.id 含有控制字符。"
            )));
        }
        for key in ["level", "quality"] {
            if let Some(v) = obj.get(key) {
                validate_non_neg_int(v, &format!("{row_path}.{key}"))?;
            }
        }
        if let Some(ws) = obj.get("weapon_sets") {
            let ws_arr = ws.as_array().ok_or_else(|| {
                CoreError::InvalidInput(format!("{row_path}.weapon_sets 应只包含武器组 1、2、3。"))
            })?;
            for item in ws_arr {
                let n = if item.is_boolean() {
                    None
                } else {
                    item.as_i64()
                };
                if !matches!(n, Some(1 | 2 | 3)) {
                    return Err(CoreError::InvalidInput(format!(
                        "{row_path}.weapon_sets 应只包含武器组 1、2、3。"
                    )));
                }
            }
        }
        if let Some(sups) = obj.get("support_skills") {
            if !allow_supports {
                return Err(CoreError::InvalidInput(format!(
                    "{row_path} 不应再包含 support_skills。"
                )));
            }
            validate_rows(sups, &format!("{row_path}.support_skills"), false)?;
        }
    }
    Ok(())
}

/// Strictly parse and validate a raw poe.ninja `.build` JSON document (pure, WASM-safe).
pub fn parse_and_validate_ninja_json(raw: &str) -> Result<(serde_json::Map<String, serde_json::Value>, String)> {
    let text = raw
        .strip_prefix('\u{feff}')
        .unwrap_or(raw)
        .replace("\r\n", "\n")
        .replace('\r', "\n");
    if text.len() > MAX_BUILD_BYTES {
        return Err(CoreError::InvalidInput(
            "Ninja 构筑文件不能超过 10 MB。".to_string(),
        ));
    }
    let val = StrictJsonParser::new(&text).parse_root()?;
    let serde_json::Value::Object(map) = val else {
        return Err(CoreError::InvalidInput(
            "不是 poe.ninja 构筑：顶层应是对象。".to_string(),
        ));
    };
    if !map.contains_key("passives") && !map.contains_key("skills") {
        return Err(CoreError::InvalidInput(
            "不是 poe.ninja 构筑：缺少 passives 或 skills。".to_string(),
        ));
    }
    for key in ["name", "author", "ascendancy", "class", "class_key", "league"] {
        if let Some(v) = map.get(key) {
            if !v.is_string() {
                return Err(CoreError::InvalidInput(format!("{key} 应是文字。")));
            }
        }
    }
    if let Some(lvl) = map.get("level") {
        validate_non_neg_int(lvl, "level")?;
    }
    if let Some(p) = map.get("passives") {
        validate_rows(p, "passives", false)?;
    }
    if let Some(s) = map.get("skills") {
        validate_rows(s, "skills", true)?;
    }
    Ok((map, text))
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct NinjaWarning {
    pub code: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub id: Option<String>,
    pub detail: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct NinjaPassiveRecord {
    pub id: String,
    pub mapping_status: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub node_id: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub mapping_reason: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub weapon_sets: Option<Vec<i64>>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct NinjaSkillRecord {
    pub id: String,
    pub name: String,
    pub mapping_status: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub catalog_slug: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub mapping_reason: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub level: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub quality: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub supports: Option<Vec<NinjaSkillRecord>>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct NinjaCharacter {
    pub account: String,
    pub ascendancy_raw: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub author: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub class_raw: Option<String>,
    pub league: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub level: Option<i64>,
    pub name: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct NinjaImportSummary {
    pub mapped_skill_and_support_gems: usize,
    pub passive_records: usize,
    pub skill_and_support_gems: usize,
    pub skill_groups: usize,
    pub unique_passive_ids: usize,
    pub warning_count: usize,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct NinjaLocalReference {
    #[serde(skip_serializing_if = "Option::is_none")]
    pub passive_tree_generated_at: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub passive_tree_version: Option<String>,
    pub skill_records: usize,
}

/// Complete poe.ninja `.build` import outcome matching upstream `ninja_build_import.py`
/// plus a canonical `BuildSnapshot`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct NinjaBuildOutcome {
    pub source: String,
    pub source_label: String,
    pub source_key: String,
    pub source_digest: String,
    pub source_digest_algorithm: String,
    pub character: NinjaCharacter,
    pub ninja_ascendancy: String,
    pub items: Vec<serde_json::Value>,
    pub jewels: Vec<serde_json::Value>,
    pub stats: BTreeMap<String, serde_json::Value>,
    pub skills: Vec<NinjaSkillRecord>,
    pub passive_hashes: Vec<String>,
    pub weapon_set_1_hashes: Vec<String>,
    pub weapon_set_2_hashes: Vec<String>,
    pub weapon_set_3_hashes: Vec<String>,
    pub ninja_passives: Vec<NinjaPassiveRecord>,
    pub unavailable_fields: Vec<String>,
    pub local_reference: NinjaLocalReference,
    pub import_summary: NinjaImportSummary,
    pub import_warnings: Vec<NinjaWarning>,
    pub snapshot: BuildSnapshot,
}

#[cfg(feature = "datapack")]
#[derive(Debug, Clone)]
struct SkillRefRow {
    english_name: String,
    name: String,
    is_support: bool,
}

#[cfg(feature = "datapack")]
fn skill_keys(game_id: &str) -> Vec<String> {
    if !game_id.starts_with("Metadata/Items/") {
        return Vec::new();
    }
    let mut tail = game_id.rsplit('/').next().unwrap_or("");
    let mut keys = BTreeSet::new();
    if !tail.is_empty() {
        keys.insert(normalized_key(tail));
    }
    if game_id.starts_with("Metadata/Items/Gems/") {
        if let Some((_, alias)) = VERIFIED_ID_ALIASES.iter().find(|(k, _)| *k == tail) {
            keys.insert(normalized_key(alias));
        }
    }
    for prefix in ["SupportGem", "SkillGem", "ItemGem", "GrantedSkill"] {
        if let Some(rest) = tail.strip_prefix(prefix) {
            tail = rest;
            break;
        }
    }
    if !tail.is_empty() {
        keys.insert(normalized_key(tail));
    }
    if let Some(cap) = tier_suffix_re().captures(tail) {
        let base = &cap[1];
        if !base.is_empty() {
            let numeral = match &cap[2] {
                "One" => "i",
                "Two" => "ii",
                "Three" => "iii",
                "Four" => "iv",
                _ => "",
            };
            keys.insert(format!("{}{numeral}", normalized_key(base)));
        }
    }
    keys.into_iter().filter(|k| !k.is_empty()).collect()
}

#[cfg(feature = "datapack")]
fn resolve_skill(
    game_id: &str,
    support_context: bool,
    by_key: &HashMap<String, HashMap<String, SkillRefRow>>,
) -> (String, String, String, String) {
    let keys = skill_keys(game_id);
    if keys.is_empty() {
        return (
            game_id.to_string(),
            "unmapped".to_string(),
            "unsupported_id_namespace".to_string(),
            String::new(),
        );
    }
    let mut matches: HashMap<String, &SkillRefRow> = HashMap::new();
    for key in keys {
        if let Some(bucket) = by_key.get(&key) {
            for (slug, row) in bucket {
                matches.insert(slug.clone(), row);
            }
        }
    }
    if matches.is_empty() {
        return (
            game_id.to_string(),
            "unmapped".to_string(),
            "no_current_catalog_match".to_string(),
            String::new(),
        );
    }
    let explicit_support = game_id
        .rsplit('/')
        .next()
        .unwrap_or("")
        .starts_with("SupportGem");
    let expected_support = if explicit_support {
        true
    } else {
        support_context
    };
    let filtered: HashMap<String, &SkillRefRow> = matches
        .iter()
        .filter(|(_, r)| r.is_support == expected_support)
        .map(|(k, v)| (k.clone(), *v))
        .collect();
    let choices = if explicit_support || filtered.len() != matches.len() {
        filtered
    } else {
        matches
    };
    if choices.is_empty() {
        return (
            game_id.to_string(),
            "unmapped".to_string(),
            "catalog_type_conflict".to_string(),
            String::new(),
        );
    }
    if choices.len() == 1 {
        let (slug, row) = choices.into_iter().next().unwrap();
        let display = if !row.english_name.is_empty() {
            row.english_name.clone()
        } else if !row.name.is_empty() {
            row.name.clone()
        } else {
            game_id.to_string()
        };
        return (display, "mapped".to_string(), String::new(), slug);
    }
    (
        game_id.to_string(),
        "ambiguous".to_string(),
        "multiple_current_catalog_matches".to_string(),
        String::new(),
    )
}

#[cfg(feature = "datapack")]
fn build_skill_record(
    obj: &serde_json::Map<String, serde_json::Value>,
    support_context: bool,
    by_key: &HashMap<String, HashMap<String, SkillRefRow>>,
    warnings: &mut Vec<NinjaWarning>,
) -> NinjaSkillRecord {
    let game_id = obj
        .get("id")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    let (name, status, reason, catalog_slug) = resolve_skill(&game_id, support_context, by_key);
    let (slug_opt, reason_opt) = if status == "mapped" {
        (Some(catalog_slug), None)
    } else {
        warnings.push(NinjaWarning {
            code: format!("{status}_skill"),
            id: Some(game_id.clone()),
            detail: reason.clone(),
        });
        (None, Some(reason))
    };
    let level = obj
        .get("level")
        .and_then(|v| v.as_i64().or_else(|| v.as_f64().map(|f| f as i64)));
    let quality = obj
        .get("quality")
        .and_then(|v| v.as_i64().or_else(|| v.as_f64().map(|f| f as i64)));
    let supports = obj.get("support_skills").and_then(|v| v.as_array()).map(|arr| {
        arr.iter()
            .filter_map(|s| s.as_object())
            .map(|s| build_skill_record(s, true, by_key, warnings))
            .collect()
    });
    NinjaSkillRecord {
        id: game_id,
        name,
        mapping_status: status,
        catalog_slug: slug_opt,
        mapping_reason: reason_opt,
        level,
        quality,
        supports,
    }
}

/// Parse a poe.ninja `.build` JSON document using `passive_nodes.ninja_id` and `skills_core`
/// from the compiled DataPack.
#[cfg(feature = "datapack")]
pub fn parse_ninja_build(
    raw_json: &str,
    pack: &crate::datapack::DataPack,
    _lang: Lang,
) -> Result<NinjaBuildOutcome> {
    use std::collections::BTreeSet;

    let (data, text) = parse_and_validate_ninja_json(raw_json)?;
    let digest = crate::pob::sha256::sha256_hex(text.as_bytes());

    let has_skills = data
        .get("skills")
        .and_then(|v| v.as_array())
        .is_some_and(|a| !a.is_empty());
    let has_passives = data
        .get("passives")
        .and_then(|v| v.as_array())
        .is_some_and(|a| !a.is_empty());

    // Load skills reference from core.sqlite.
    let mut skill_by_key: HashMap<String, HashMap<String, SkillRefRow>> = HashMap::new();
    let mut skill_count: usize = 0;
    if has_skills {
        pack.with_conn(None, |conn| {
            let mut stmt = conn.prepare_cached(
                "SELECT slug, english_name, name, category FROM skills_core",
            )?;
            let rows = stmt.query_map([], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, Option<String>>(1)?.unwrap_or_default(),
                    row.get::<_, Option<String>>(2)?.unwrap_or_default(),
                    row.get::<_, Option<String>>(3)?.unwrap_or_default(),
                ))
            })?;
            for r in rows {
                let (slug, english_name, name, category) = r?;
                if slug.is_empty() || english_name.is_empty() {
                    continue;
                }
                skill_count += 1;
                let row = SkillRefRow {
                    english_name: english_name.clone(),
                    name,
                    is_support: SUPPORT_CATEGORIES.contains(&category.as_str()),
                };
                for k in [normalized_key(&english_name), normalized_key(&slug)] {
                    if !k.is_empty() {
                        skill_by_key.entry(k).or_default().insert(slug.clone(), row.clone());
                    }
                }
            }
            Ok(())
        })?;
    }

    // Load passive reference (ninja_id crosswalk + ascendancy names + meta) from core.sqlite.
    let mut nodes: HashSet<String> = HashSet::new();
    let mut by_ninja_id: HashMap<String, HashSet<String>> = HashMap::new();
    let mut ascendancy_names: HashMap<String, String> = HashMap::new();
    let mut data_version = String::new();
    let mut generated_at = String::new();

    if has_passives {
        pack.with_conn(None, |conn| {
            let mut stmt =
                conn.prepare_cached("SELECT id, ninja_id FROM passive_nodes")?;
            let rows = stmt.query_map([], |row| {
                Ok((row.get::<_, String>(0)?, row.get::<_, Option<String>>(1)?))
            })?;
            for r in rows {
                let (id, ninja_id_opt) = r?;
                nodes.insert(id.clone());
                if let Some(nid) = ninja_id_opt {
                    if !nid.is_empty() {
                        by_ninja_id.entry(nid).or_default().insert(id);
                    }
                }
            }
            Ok(())
        })?;

        if let Some(cg) = pack.read_core_kv("passive_meta", "class_groups")? {
            if let Some(groups) = cg.as_array() {
                for g in groups {
                    if let Some(ascs) = g.get("ascendancies").and_then(|v| v.as_array()) {
                        for a in ascs {
                            if let (Some(id), Some(label)) = (
                                a.get("id").and_then(|v| v.as_str()),
                                a.get("name").and_then(|v| v.as_str()),
                            ) {
                                let clean = label.split('(').next().unwrap_or(label).trim();
                                if !clean.is_empty() {
                                    ascendancy_names.insert(id.to_string(), clean.to_string());
                                }
                            }
                        }
                    }
                }
            }
        }
        if let Some(meta) = pack.read_core_kv("passive_meta", "meta")? {
            data_version = meta
                .get("data_version")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            generated_at = meta
                .get("generated_at")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
        }
    }

    let mut warnings: Vec<NinjaWarning> = Vec::new();
    let skills: Vec<NinjaSkillRecord> = data
        .get("skills")
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|r| r.as_object())
                .map(|r| build_skill_record(r, false, &skill_by_key, &mut warnings))
                .collect()
        })
        .unwrap_or_default();

    let mut skill_total = skills.len();
    let mut skill_mapped = 0usize;
    for sk in &skills {
        if sk.mapping_status == "mapped" {
            skill_mapped += 1;
        }
        if let Some(sups) = &sk.supports {
            skill_total += sups.len();
            skill_mapped += sups.iter().filter(|s| s.mapping_status == "mapped").count();
        }
    }

    let mut passive_records: Vec<NinjaPassiveRecord> = Vec::new();
    let mut passive_hashes: Vec<String> = Vec::new();
    let mut seen_passives: HashSet<String> = HashSet::new();
    let mut ws1: BTreeSet<String> = BTreeSet::new();
    let mut ws2: BTreeSet<String> = BTreeSet::new();
    let mut ws3: BTreeSet<String> = BTreeSet::new();

    if let Some(arr) = data.get("passives").and_then(|v| v.as_array()) {
        for row in arr {
            let Some(obj) = row.as_object() else {
                continue;
            };
            let game_id = obj
                .get("id")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            let (node_id, status, reason) = if game_id.starts_with("QuestFlagRewardPassive") {
                (
                    None,
                    "quest_reward".to_string(),
                    "not_a_passive_tree_node".to_string(),
                )
            } else if nodes.contains(&game_id) {
                (Some(game_id.clone()), "mapped".to_string(), String::new())
            } else if let Some(cands) = by_ninja_id.get(&game_id) {
                if cands.len() == 1 {
                    (
                        Some(cands.iter().next().unwrap().clone()),
                        "mapped".to_string(),
                        String::new(),
                    )
                } else if cands.len() > 1 {
                    (
                        None,
                        "ambiguous".to_string(),
                        "multiple_current_tree_nodes".to_string(),
                    )
                } else {
                    (
                        None,
                        "unmapped".to_string(),
                        "no_current_tree_match".to_string(),
                    )
                }
            } else {
                (
                    None,
                    "unmapped".to_string(),
                    "no_current_tree_match".to_string(),
                )
            };

            if let Some(ref nid) = node_id {
                if seen_passives.insert(nid.clone()) {
                    passive_hashes.push(nid.clone());
                }
            } else if status != "quest_reward" && seen_passives.insert(game_id.clone()) {
                passive_hashes.push(game_id.clone());
            }

            let mapping_reason = if status != "mapped" && status != "quest_reward" {
                warnings.push(NinjaWarning {
                    code: format!("{status}_passive"),
                    id: Some(game_id.clone()),
                    detail: reason.clone(),
                });
                Some(reason)
            } else {
                None
            };

            let weapon_sets = obj.get("weapon_sets").and_then(|v| v.as_array()).map(|ws| {
                let list: Vec<i64> = ws.iter().filter_map(|x| x.as_i64()).collect();
                if let Some(ref nid) = node_id {
                    for &n in &list {
                        match n {
                            1 => {
                                ws1.insert(nid.clone());
                            }
                            2 => {
                                ws2.insert(nid.clone());
                            }
                            3 => {
                                ws3.insert(nid.clone());
                            }
                            _ => {}
                        }
                    }
                }
                list
            });

            passive_records.push(NinjaPassiveRecord {
                id: game_id,
                mapping_status: status,
                node_id,
                mapping_reason,
                weapon_sets,
            });
        }
    }

    let raw_asc = data
        .get("ascendancy")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    let ascendancy_raw = ascendancy_names
        .get(&raw_asc)
        .cloned()
        .unwrap_or_else(|| raw_asc.clone());
    let char_name = data
        .get("name")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    let author = data
        .get("author")
        .and_then(|v| v.as_str())
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let league = data
        .get("league")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    let level = data
        .get("level")
        .and_then(|v| v.as_i64().or_else(|| v.as_f64().map(|f| f as i64)));
    let class_raw = data
        .get("class_key")
        .or_else(|| data.get("class"))
        .and_then(|v| v.as_str())
        .filter(|s| !s.is_empty())
        .map(str::to_string);

    let ws1_vec: Vec<String> = ws1.into_iter().collect();
    let ws2_vec: Vec<String> = ws2.into_iter().collect();
    let ws3_vec: Vec<String> = ws3.into_iter().collect();

    let local_reference = NinjaLocalReference {
        passive_tree_generated_at: if has_passives {
            Some(generated_at)
        } else {
            None
        },
        passive_tree_version: if has_passives {
            Some(data_version)
        } else {
            None
        },
        skill_records: skill_count,
    };

    let import_summary = NinjaImportSummary {
        passive_records: passive_records.len(),
        unique_passive_ids: seen_passives.len(),
        skill_groups: skills.len(),
        skill_and_support_gems: skill_total,
        mapped_skill_and_support_gems: skill_mapped,
        warning_count: warnings.len(),
    };

    // Build canonical BuildSnapshot.
    let snap_skills: Vec<SkillGroup> = skills
        .iter()
        .map(|sk| {
            let mut gems = vec![Gem {
                name: sk.name.clone(),
                name_en: sk.name.clone(),
                skill_id: sk.id.clone(),
                level: sk.level.unwrap_or(0).max(0) as u32,
                quality: sk.quality.unwrap_or(0).max(0) as u32,
                enabled: true,
                is_support: false,
                slug: sk.catalog_slug.clone().unwrap_or_default(),
                ..Default::default()
            }];
            if let Some(sups) = &sk.supports {
                for s in sups {
                    gems.push(Gem {
                        name: s.name.clone(),
                        name_en: s.name.clone(),
                        skill_id: s.id.clone(),
                        level: s.level.unwrap_or(0).max(0) as u32,
                        quality: s.quality.unwrap_or(0).max(0) as u32,
                        enabled: true,
                        is_support: true,
                        slug: s.catalog_slug.clone().unwrap_or_default(),
                        ..Default::default()
                    });
                }
            }
            SkillGroup {
                enabled: true,
                gems,
                ..Default::default()
            }
        })
        .collect();

    let tree_build = if !passive_hashes.is_empty() {
        Some(TreePlan {
            name: char_name.clone(),
            class: class_raw.clone().unwrap_or_default(),
            class_key: class_raw.clone().unwrap_or_default(),
            ascendancy: ascendancy_raw.clone(),
            passives: passive_hashes.clone(),
            weapon_set_1: ws1_vec.clone(),
            weapon_set_2: ws2_vec.clone(),
            weapon_set_3: ws3_vec.clone(),
            ..Default::default()
        })
    } else {
        None
    };

    let snap_warnings: Vec<String> = warnings
        .iter()
        .map(|w| {
            if let Some(id) = &w.id {
                format!("{}: {id} ({})", w.code, w.detail)
            } else {
                format!("{}: {}", w.code, w.detail)
            }
        })
        .collect();

    let snapshot = BuildSnapshot {
        source: "ninja_build".to_string(),
        source_label: SOURCE_LABEL.to_string(),
        character_name: char_name.clone(),
        class_name: class_raw.clone().unwrap_or_default(),
        ascendancy: ascendancy_raw.clone(),
        level: level.unwrap_or(0).max(0) as u32,
        stats: BTreeMap::new(),
        stats_stale: false,
        items: Vec::new(),
        skills: snap_skills,
        tree_build,
        squire_text: None,
        warnings: snap_warnings,
    };

    Ok(NinjaBuildOutcome {
        source: "ninja_build".to_string(),
        source_label: SOURCE_LABEL.to_string(),
        source_key: format!("ninja:{digest}"),
        source_digest: digest,
        source_digest_algorithm: "sha256".to_string(),
        character: NinjaCharacter {
            account: String::new(),
            ascendancy_raw,
            author,
            class_raw,
            league,
            level,
            name: char_name,
        },
        ninja_ascendancy: raw_asc,
        items: Vec::new(),
        jewels: Vec::new(),
        stats: BTreeMap::new(),
        skills,
        passive_hashes,
        weapon_set_1_hashes: ws1_vec,
        weapon_set_2_hashes: ws2_vec,
        weapon_set_3_hashes: ws3_vec,
        ninja_passives: passive_records,
        unavailable_fields: vec![
            "items".to_string(),
            "jewels".to_string(),
            "stats".to_string(),
            "active_weapon_set".to_string(),
        ],
        local_reference,
        import_summary,
        import_warnings: warnings,
        snapshot,
    })
}

#[cfg(all(test, feature = "datapack"))]
mod tests {
    use super::*;
    use crate::datapack::DataPack;
    use std::path::PathBuf;

    fn repo_root() -> PathBuf {
        PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .parent()
            .unwrap()
            .parent()
            .unwrap()
            .to_path_buf()
    }

    fn open_pack() -> DataPack {
        DataPack::open(repo_root().join("dist/packs/1.0.1")).expect("open DataPack 1.0.1")
    }

    #[test]
    fn golden_ninja_import_all_5_cases() {
        let pack = open_pack();
        let golden_path = repo_root().join("tools/parity/goldens/ninja_import.json");
        let golden: serde_json::Value =
            serde_json::from_str(&std::fs::read_to_string(&golden_path).unwrap()).unwrap();
        let cases = golden["cases"].as_array().unwrap();
        assert_eq!(cases.len(), 5, "expected 5 ninja_import golden cases");

        for case in cases {
            let name = case["case"].as_str().unwrap();
            let input = case["input"].as_str().unwrap();
            let expected_err = case["error"].as_str();
            let actual = parse_ninja_build(input, &pack, Lang::Zh);

            if let Some(err_str) = expected_err {
                let err = actual.expect_err(&format!("case {name} should fail"));
                let msg = err.to_string();
                let expected_core = err_str.strip_prefix("ValueError: ").unwrap_or(err_str);
                match name {
                    "empty_object" => assert!(msg.contains("缺少 passives 或 skills"), "{name}: {msg}"),
                    "invalid_json" => assert!(msg.contains("Ninja JSON 格式无效"), "{name}: {msg}"),
                    "duplicate_key" => assert!(msg.contains("发现重复字段 level"), "{name}: {msg}"),
                    "non_finite_nan" => assert!(msg.contains("JSON 不支持非有限数字 NaN"), "{name}: {msg}"),
                    _ => assert!(msg.contains(expected_core), "{name}: {msg} vs {expected_core}"),
                }
            } else {
                let outcome = actual.expect(&format!("case {name} should succeed"));
                let expected = &case["result"];
                let mut actual_json = serde_json::to_value(&outcome).unwrap();
                actual_json.as_object_mut().unwrap().remove("snapshot");
                assert_eq!(
                    &actual_json, expected,
                    "case {name} JSON mismatch"
                );
                // Also sanity-check canonical snapshot.
                assert_eq!(outcome.snapshot.source, "ninja_build");
                assert_eq!(outcome.snapshot.level, 92);
                assert_eq!(outcome.snapshot.ascendancy, "Infernalist");
            }
        }
    }

    #[test]
    fn ninja_mapped_passive_and_skill_alias_work() {
        let pack = open_pack();
        let raw = r#"{
            "name": "Alias Test",
            "ascendancy": "Witch1",
            "level": 90,
            "passives": [{"id": "AscendancyDruid1Start", "weapon_sets": [1]}],
            "skills": [{
                "id": "Metadata/Items/Gems/SkillGemFireball",
                "level": 20,
                "quality": 20,
                "support_skills": [
                    {"id": "Metadata/Items/Gems/SupportGemFireInfusion", "level": 20, "quality": 0}
                ]
            }]
        }"#;
        let out = parse_ninja_build(raw, &pack, Lang::Zh).unwrap();
        assert_eq!(out.ninja_passives[0].mapping_status, "mapped");
        assert_eq!(out.ninja_passives[0].node_id.as_deref(), Some("42761"));
        assert_eq!(out.weapon_set_1_hashes, vec!["42761"]);
        assert_eq!(out.skills[0].mapping_status, "mapped");
        assert_eq!(out.skills[0].name, "Fireball");
        let sup = &out.skills[0].supports.as_ref().unwrap()[0];
        assert_eq!(sup.mapping_status, "mapped");
        assert_eq!(sup.name, "Fire Attunement");
    }
}
