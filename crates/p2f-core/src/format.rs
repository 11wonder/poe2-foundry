//! Pure presentation formatters for LLM context, precheck findings, and structured diffs.
//! Always compiles without the `datapack` feature (WASM-safe).

use std::collections::{HashMap, HashSet};

use crate::diagnosis::{
    aggregate_passive_stats, has_squire, safe_i64, slot_label, stats_unavailable, PassiveNodeLite,
    SQUIRE_SKILLS,
};
use crate::model::{CheckResult, CheckSeverity, DiffEntry, Lang, TreePlan};

fn fmt_commas(n: i64) -> String {
    let neg = n < 0;
    let s = n.unsigned_abs().to_string();
    let mut out = String::new();
    for (i, ch) in s.chars().rev().enumerate() {
        if i > 0 && i % 3 == 0 {
            out.push(',');
        }
        out.push(ch);
    }
    if neg {
        out.push('-');
    }
    out.chars().rev().collect()
}

fn str_list(val: Option<&serde_json::Value>) -> Vec<&str> {
    val.and_then(|v| v.as_array())
        .map(|a| a.iter().filter_map(|x| x.as_str()).collect())
        .unwrap_or_default()
}

/// Format Knight Squire (`侍从`) gear/skills section lines (mirrors `_squire_lines`).
pub fn format_squire_lines(snapshot: &serde_json::Value, lang: Lang) -> Vec<String> {
    if !has_squire(snapshot) {
        return Vec::new();
    }
    let is_en = lang == Lang::En;
    let mut lines = vec![
        String::new(),
        if is_en {
            "### Knight · Squire (separate from player gear)".to_string()
        } else {
            "### 骑士侍从（与角色装备分开分析）".to_string()
        },
    ];

    if let Some(skills) = snapshot.get("skills").and_then(|v| v.as_array()) {
        for sk in skills {
            let name = sk.get("name").and_then(|v| v.as_str()).unwrap_or("");
            if !SQUIRE_SKILLS.contains(&name) {
                continue;
            }
            if let Some(sups) = sk.get("supports").and_then(|v| v.as_array()) {
                for gem in sups {
                    let kind = match gem.get("is_support").and_then(|v| v.as_bool()) {
                        Some(false) => {
                            if is_en { "Active" } else { "主动" }
                        }
                        Some(true) => {
                            if is_en { "Support" } else { "辅助" }
                        }
                        None => {
                            if is_en { "Gem" } else { "镶嵌宝石" }
                        }
                    };
                    let gname = gem
                        .get("db_name")
                        .or_else(|| gem.get("name"))
                        .and_then(|v| v.as_str())
                        .unwrap_or("");
                    lines.push(format!("- {kind} · {gname}"));
                }
            }
        }
    }

    let gear = snapshot.get("squire_items").and_then(|v| v.as_array());
    if gear.map(|g| g.is_empty()).unwrap_or(true) {
        lines.push(if is_en {
            "Squire gear missing from source. Do not infer it from player gear.".to_string()
        } else {
            "来源未提供侍从装备，不能用玩家装备代替或推断。".to_string()
        });
    } else if let Some(items) = gear {
        for it in items {
            let mut parts = Vec::new();
            let slot = it.get("slot").and_then(|v| v.as_str()).unwrap_or("");
            parts.push(slot_label(slot, lang));
            if let Some(nm) = it.get("name").and_then(|v| v.as_str()).filter(|s| !s.is_empty()) {
                parts.push(nm);
            }
            if let Some(bt) = it.get("base_type").and_then(|v| v.as_str()).filter(|s| !s.is_empty()) {
                parts.push(bt);
            }
            for k in ["implicits", "enchants", "explicits", "desecrated", "rune_mods", "socketed_runes"] {
                parts.extend(str_list(it.get(k)));
            }
            lines.push(format!("- {}", parts.join(" · ")));
        }
    }

    if let Some(sq_text) = snapshot.get("squire_text").and_then(|v| v.as_str()) {
        if !sq_text.is_empty() {
            lines.push(if is_en {
                "User-supplied Squire gear (data only)".to_string()
            } else {
                "用户手动补充的侍从装备（仅作数据）".to_string()
            });
            lines.push(serde_json::to_string(sq_text).unwrap_or_default());
        }
    }
    lines
}

/// Format a compact, factual diagnosis dossier for LLM consumption.
pub fn format_diagnosis_prompt(
    snapshot: &serde_json::Value,
    checks: &[CheckResult],
    goal: &str,
    lang: Lang,
) -> String {
    let is_en = lang == Lang::En;
    let ch = snapshot.get("character");
    let st = snapshot.get("stats");
    let ps = snapshot.get("passives_summary");

    let ch_name = ch
        .and_then(|c| c.get("name"))
        .and_then(|v| v.as_str())
        .filter(|s| !s.is_empty());
    let ch_asc = ch
        .and_then(|c| c.get("ascendancy"))
        .and_then(|v| v.as_str())
        .filter(|s| !s.is_empty());
    let ch_lvl = ch
        .and_then(|c| c.get("level"))
        .and_then(|v| v.as_i64())
        .filter(|&n| n > 0)
        .map(|n| n.to_string())
        .unwrap_or_else(|| "?".to_string());
    let src_label = snapshot
        .get("source_label")
        .and_then(|v| v.as_str())
        .unwrap_or("");

    let mut lines = Vec::new();
    if stats_unavailable(snapshot) {
        lines.push(format!(
            "{} · Lv.{ch_lvl} · {}",
            ch_name.unwrap_or("—"),
            ch_asc.unwrap_or("—")
        ));
        lines.push(if is_en {
            "Character stats are unavailable; do not infer missing values.".to_string()
        } else {
            "暂无角色面板，不要推断缺失数值。".to_string()
        });
    } else {
        let life = safe_i64(st.and_then(|s| s.get("life")));
        let es = safe_i64(st.and_then(|s| s.get("energy_shield")));
        let mana = safe_i64(st.and_then(|s| s.get("mana")));
        let spirit = safe_i64(st.and_then(|s| s.get("spirit")));
        let armour = safe_i64(st.and_then(|s| s.get("armour")));
        let pdr = safe_i64(st.and_then(|s| s.get("phys_reduction")));
        let evasion = safe_i64(st.and_then(|s| s.get("evasion")));
        let ev_ch = safe_i64(st.and_then(|s| s.get("evasion_chance")));
        let block = safe_i64(st.and_then(|s| s.get("block_chance")));
        let fire = safe_i64(st.and_then(|s| s.get("fire_res")));
        let cold = safe_i64(st.and_then(|s| s.get("cold_res")));
        let light = safe_i64(st.and_then(|s| s.get("lightning_res")));
        let chaos = safe_i64(st.and_then(|s| s.get("chaos_res")));
        let str_v = safe_i64(st.and_then(|s| s.get("strength")));
        let dex_v = safe_i64(st.and_then(|s| s.get("dexterity")));
        let int_v = safe_i64(st.and_then(|s| s.get("intelligence")));

        if is_en {
            let g = if goal.trim().is_empty() {
                "Comprehensive build diagnosis"
            } else {
                goal.trim()
            };
            lines.push(format!(
                "Please diagnose this PoE2 build strictly from the imported data below. Goal: {g}."
            ));
            lines.push(String::new());
            lines.push(format!("### Character ({src_label})"));
            lines.push(format!(
                "- Name: **{}** | Ascendancy: **{}** | Level: **{ch_lvl}**",
                ch_name.unwrap_or("Unknown"),
                ch_asc.unwrap_or("Unknown")
            ));
            lines.push(format!(
                "- Stats: Life {life} / ES {es} / Mana {mana} / Spirit {spirit} | Armour {armour} ({pdr}%) / Evasion {evasion} ({ev_ch}%) / Block {block}%"
            ));
            lines.push(format!(
                "- Res: Fire {fire}% / Cold {cold}% / Lightning {light}% / Chaos {chaos}% | STR {str_v} / DEX {dex_v} / INT {int_v}"
            ));
        } else {
            let g = if goal.trim().is_empty() {
                "全面体检（致命短板、生存补强、输出提升、换装与天赋优化）"
            } else {
                goal.trim()
            };
            lines.push(format!("请根据以下导入的 PoE2 角色真实数据帮我做 BD 诊断。诊断目标：{g}。"));
            lines.push(String::new());
            lines.push(format!("### 角色档案（{src_label}）"));
            lines.push(format!(
                "- 角色：**{}**｜升华：**{}**｜等级：**{ch_lvl}**",
                ch_name.unwrap_or("未知"),
                ch_asc.unwrap_or("未知")
            ));
            lines.push(format!(
                "- 面板：生命 {life} / 护盾 {es} / 魔力 {mana} / 精魂 {spirit}｜护甲 {armour} ({pdr}%) / 闪避 {evasion} ({ev_ch}%) / 格挡 {block}%"
            ));
            lines.push(format!(
                "- 抗性与属性：火 {fire}% / 冰 {cold}% / 电 {light}% / 混沌 {chaos}%｜力量 {str_v} / 敏捷 {dex_v} / 智慧 {int_v}"
            ));
        }
    }

    let dps = safe_i64(st.and_then(|s| s.get("dps")));
    let ehp = safe_i64(st.and_then(|s| s.get("ehp")));
    if dps != 0 || ehp != 0 {
        lines.push(format!("- DPS: {} | EHP: {}", fmt_commas(dps), fmt_commas(ehp)));
    }

    if !checks.is_empty() {
        lines.push(String::new());
        lines.push(if is_en {
            "### Automated Checks".to_string()
        } else {
            "### 自动体检".to_string()
        });
        lines.push(render_check_results(checks, lang));
    }

    if let Some(items) = snapshot.get("items").and_then(|v| v.as_array()) {
        let gear: Vec<&serde_json::Value> = items
            .iter()
            .filter(|it| it.get("slot").and_then(|v| v.as_str()) != Some("Flask"))
            .collect();
        if !gear.is_empty() {
            lines.push(String::new());
            lines.push(if is_en {
                "### Equipped Gear".to_string()
            } else {
                "### 当前装备".to_string()
            });
            for it in gear {
                let slot = it.get("slot").and_then(|v| v.as_str()).unwrap_or("");
                let slbl = slot_label(slot, lang);
                let rarity = it.get("rarity").and_then(|v| v.as_str()).unwrap_or("");
                let name = it.get("name").and_then(|v| v.as_str()).unwrap_or("");
                let db_name = it.get("db_name").and_then(|v| v.as_str()).unwrap_or("");
                let bt = it.get("base_type").and_then(|v| v.as_str()).unwrap_or("");
                let base_title = if !db_name.is_empty() {
                    db_name
                } else if !name.is_empty() {
                    name
                } else {
                    bt
                };
                let title = if !name.is_empty() && !bt.is_empty() && name != bt {
                    format!("{base_title}（{bt}）")
                } else {
                    base_title.to_string()
                };
                let mut mods = Vec::new();
                mods.extend(str_list(it.get("enchants")));
                mods.extend(str_list(it.get("implicits")).into_iter().take(2));
                mods.extend(str_list(it.get("explicits")).into_iter().take(5));
                mods.extend(str_list(it.get("rune_mods")).into_iter().take(2));
                let mods_str = mods.into_iter().take(6).collect::<Vec<_>>().join("；");
                if mods_str.is_empty() {
                    lines.push(format!("- **{slbl}** [{rarity}] {title}"));
                } else {
                    lines.push(format!("- **{slbl}** [{rarity}] {title}：{mods_str}"));
                }
            }
        }
    }

    if let Some(skills) = snapshot.get("skills").and_then(|v| v.as_array()) {
        if !skills.is_empty() {
            lines.push(String::new());
            lines.push(if is_en {
                "### Skill Links".to_string()
            } else {
                "### 技能连线".to_string()
            });
            for sk in skills {
                let sname = sk
                    .get("db_name")
                    .or_else(|| sk.get("name"))
                    .and_then(|v| v.as_str())
                    .unwrap_or("");
                let lvl = safe_i64(sk.get("level"));
                let lvl_str = if lvl > 0 { format!("Lv.{lvl}") } else { String::new() };
                let sups: Vec<String> = sk
                    .get("supports")
                    .and_then(|v| v.as_array())
                    .map(|arr| {
                        arr.iter()
                            .map(|g| {
                                let label = g
                                    .get("db_name")
                                    .or_else(|| g.get("name"))
                                    .and_then(|v| v.as_str())
                                    .unwrap_or("");
                                if g.get("is_support").and_then(|v| v.as_bool()) == Some(false) {
                                    format!("{}{label}", if is_en { "Active · " } else { "主动 · " })
                                } else {
                                    label.to_string()
                                }
                            })
                            .collect()
                    })
                    .unwrap_or_default();
                let sup_txt = if sups.is_empty() {
                    if is_en { "(none)".to_string() } else { "（无辅助）".to_string() }
                } else {
                    sups.join(" + ")
                };
                lines.push(format!("- **{sname}** {lvl_str} → {sup_txt}"));
            }
        }
    }

    lines.push(String::new());
    lines.extend(format_squire_lines(snapshot, lang));
    lines.push(if is_en {
        "### Passives & Jewels".to_string()
    } else {
        "### 天赋与珠宝".to_string()
    });
    let total_alloc = safe_i64(ps.and_then(|p| p.get("total_allocated")));
    let asc_alloc = safe_i64(ps.and_then(|p| p.get("ascendancy_allocated")));
    let anoint = ps.and_then(|p| p.get("anoint")).and_then(|v| v.as_str()).unwrap_or("");
    if is_en {
        let mut s = format!("- Passives: {total_alloc} | Ascendancy: {asc_alloc}");
        if !anoint.is_empty() {
            s.push_str(&format!(" | Anoint: {anoint}"));
        }
        lines.push(s);
    } else {
        let mut s = format!("- 主天赋：{total_alloc} 点｜升华：{asc_alloc} 点");
        if !anoint.is_empty() {
            s.push_str(&format!("｜涂油：{anoint}"));
        }
        lines.push(s);
    }

    if let Some(asc_nodes) = ps.and_then(|p| p.get("ascendancy_nodes")).and_then(|v| v.as_array()) {
        if !asc_nodes.is_empty() {
            let names: Vec<&str> = asc_nodes
                .iter()
                .filter(|n| {
                    n.get("is_notable").and_then(|v| v.as_bool()).unwrap_or(false)
                        || asc_nodes.len() <= 8
                })
                .filter_map(|n| n.get("name").and_then(|v| v.as_str()))
                .collect();
            if !names.is_empty() {
                lines.push(format!(
                    "- {}{}",
                    if is_en { "Ascendancy: " } else { "升华大点：" },
                    names.join("、")
                ));
            }
        }
    }
    if let Some(ks) = ps.and_then(|p| p.get("keystones")).and_then(|v| v.as_array()) {
        let names: Vec<&str> = ks
            .iter()
            .filter_map(|n| n.get("name").and_then(|v| v.as_str()))
            .collect();
        if !names.is_empty() {
            lines.push(format!(
                "- {}{}",
                if is_en { "Keystones: " } else { "基石天赋：" },
                names.join("、")
            ));
        }
    }
    if let Some(nots) = ps.and_then(|p| p.get("notables")).and_then(|v| v.as_array()) {
        let names: Vec<&str> = nots
            .iter()
            .take(24)
            .filter_map(|n| n.get("name").and_then(|v| v.as_str()))
            .collect();
        if !names.is_empty() {
            lines.push(format!(
                "- {}{}",
                if is_en { "Notables: " } else { "核心大点：" },
                names.join("、")
            ));
        }
    }
    if let Some(jewels) = snapshot.get("jewels").and_then(|v| v.as_array()) {
        if !jewels.is_empty() {
            let j_strs: Vec<String> = jewels
                .iter()
                .take(8)
                .map(|j| {
                    let nm = j
                        .get("db_name")
                        .or_else(|| j.get("name"))
                        .or_else(|| j.get("base_type"))
                        .and_then(|v| v.as_str())
                        .unwrap_or("");
                    let ms = str_list(j.get("mods")).into_iter().take(2).collect::<Vec<_>>().join("；");
                    format!("{nm}（{ms}）")
                })
                .collect();
            lines.push(format!(
                "- {}{}",
                if is_en { "Jewels: " } else { "珠宝：" },
                j_strs.join(" | ")
            ));
        }
    }

    lines.join("\n")
}

/// Serialize full uncut build data for LLM context (mirrors `format_full_build_for_llm`).
pub fn format_full_build_for_llm(
    record: &serde_json::Value,
    passive_nodes: Option<&HashMap<String, PassiveNodeLite>>,
    affinity_lines_by_jewel: Option<&HashMap<String, Vec<String>>>,
    lang: Lang,
    index: usize,
) -> String {
    let is_en = lang == Lang::En;
    let snapshot = record.get("snapshot").unwrap_or(record);
    let ch = snapshot.get("character");
    let st = snapshot.get("stats");
    let ps = snapshot.get("passives_summary");
    let tb = snapshot.get("tree_build");

    let cname = ch
        .and_then(|c| c.get("name"))
        .and_then(|v| v.as_str())
        .filter(|s| !s.is_empty())
        .unwrap_or(if is_en { "Unnamed" } else { "未命名角色" });
    let note = record
        .get("note")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .trim();
    let asc_zh = ch
        .and_then(|c| c.get("ascendancy_zh").or_else(|| c.get("ascendancy")))
        .and_then(|v| v.as_str())
        .unwrap_or("");
    let asc_en = ch
        .and_then(|c| c.get("ascendancy_en"))
        .and_then(|v| v.as_str())
        .unwrap_or("");
    let asc_disp = if is_en {
        if !asc_en.is_empty() {
            asc_en.to_string()
        } else if !asc_zh.is_empty() {
            asc_zh.to_string()
        } else {
            "Unknown".to_string()
        }
    } else if !asc_zh.is_empty() && !asc_en.is_empty() && asc_zh != asc_en {
        format!("{asc_zh} ({asc_en})")
    } else if !asc_zh.is_empty() {
        asc_zh.to_string()
    } else if !asc_en.is_empty() {
        asc_en.to_string()
    } else {
        "未知".to_string()
    };
    let lvl_str = ch
        .and_then(|c| c.get("level"))
        .and_then(|v| v.as_i64())
        .filter(|&n| n > 0)
        .map(|n| n.to_string())
        .unwrap_or_else(|| "?".to_string());

    let mut lines = Vec::new();
    if is_en {
        if !note.is_empty() {
            lines.push(format!(
                "## [Imported Build #{index}] Note: {note} (Name: {cname} — {asc_disp} Lv.{lvl_str})"
            ));
        } else {
            lines.push(format!("## [Imported Build #{index}] {cname} — {asc_disp} Lv.{lvl_str}"));
        }
        let mut meta = vec![format!(
            "Source: {}",
            snapshot
                .get("source_label")
                .or_else(|| snapshot.get("source"))
                .and_then(|v| v.as_str())
                .unwrap_or("-")
        )];
        if let Some(acc) = ch.and_then(|c| c.get("account")).and_then(|v| v.as_str()).filter(|s| !s.is_empty()) {
            meta.push(format!("Account: {acc}"));
        }
        if let Some(lg) = ch.and_then(|c| c.get("league")).and_then(|v| v.as_str()).filter(|s| !s.is_empty()) {
            meta.push(format!("League: {lg}"));
        }
        lines.push(format!("- Profile: {}", meta.join(" | ")));
    } else {
        if !note.is_empty() {
            lines.push(format!(
                "## [导入角色 #{index}] 备注:{note}（原名:{cname} — {asc_disp} Lv.{lvl_str}）"
            ));
        } else {
            lines.push(format!("## [导入角色 #{index}] {cname} — {asc_disp} Lv.{lvl_str}"));
        }
        let mut meta = vec![format!(
            "来源: {}",
            snapshot
                .get("source_label")
                .or_else(|| snapshot.get("source"))
                .and_then(|v| v.as_str())
                .unwrap_or("-")
        )];
        if let Some(acc) = ch.and_then(|c| c.get("account")).and_then(|v| v.as_str()).filter(|s| !s.is_empty()) {
            meta.push(format!("账号: {acc}"));
        }
        if let Some(lg) = ch.and_then(|c| c.get("league")).and_then(|v| v.as_str()).filter(|s| !s.is_empty()) {
            meta.push(format!("赛季: {lg}"));
        }
        lines.push(format!("- 基本信息: {}", meta.join(" | ")));
    }

    if stats_unavailable(snapshot) {
        lines.push(if is_en {
            "Character stats are unavailable; do not infer missing values.".to_string()
        } else {
            "暂无角色面板，不要推断缺失数值。".to_string()
        });
    } else {
        let life = safe_i64(st.and_then(|s| s.get("life")));
        let es = safe_i64(st.and_then(|s| s.get("energy_shield")));
        let pool = life + es;
        let mana = safe_i64(st.and_then(|s| s.get("mana")));
        let spirit = safe_i64(st.and_then(|s| s.get("spirit")));
        let armour = safe_i64(st.and_then(|s| s.get("armour")));
        let pdr = safe_i64(st.and_then(|s| s.get("phys_reduction")));
        let evasion = safe_i64(st.and_then(|s| s.get("evasion")));
        let ev_ch = safe_i64(st.and_then(|s| s.get("evasion_chance")));
        let block = safe_i64(st.and_then(|s| s.get("block_chance")));
        let ms = safe_i64(st.and_then(|s| s.get("movement_speed")));
        let fire = safe_i64(st.and_then(|s| s.get("fire_res")));
        let cold = safe_i64(st.and_then(|s| s.get("cold_res")));
        let light = safe_i64(st.and_then(|s| s.get("lightning_res")));
        let chaos = safe_i64(st.and_then(|s| s.get("chaos_res")));
        let str_v = safe_i64(st.and_then(|s| s.get("strength")));
        let dex_v = safe_i64(st.and_then(|s| s.get("dexterity")));
        let int_v = safe_i64(st.and_then(|s| s.get("intelligence")));
        let dps = safe_i64(st.and_then(|s| s.get("dps")));
        let ehp = safe_i64(st.and_then(|s| s.get("ehp")));

        if is_en {
            lines.push(format!(
                "- Pool & Resources: Life {life} / ES {es} (Life+ES={pool}) / Mana {mana} / Spirit {spirit}"
            ));
            lines.push(format!(
                "- Defences & Mobility: Armour {armour} (PDR {pdr}%) / Evasion {evasion} (Evade {ev_ch}%) / Block {block}% / MS {ms}%"
            ));
            lines.push(format!(
                "- Resistances: Fire {fire}% / Cold {cold}% / Lightning {light}% / Chaos {chaos}%"
            ));
            lines.push(format!("- Attributes: STR {str_v} / DEX {dex_v} / INT {int_v}"));
            if dps != 0 || ehp != 0 {
                lines.push(format!("- Metrics: DPS {} | EHP {}", fmt_commas(dps), fmt_commas(ehp)));
            }
        } else {
            lines.push(format!(
                "- 生存与资源: 生命 {life} / 护盾 {es} (血+盾={pool}) / 魔力 {mana} / 精魂 {spirit}"
            ));
            lines.push(format!(
                "- 防御与机动: 护甲 {armour} (物理减伤 {pdr}%) / 闪避 {evasion} (闪避率 {ev_ch}%) / 格挡 {block}% / 移速 {ms}%"
            ));
            lines.push(format!(
                "- 抗性: 火焰 {fire}% / 冰霜 {cold}% / 闪电 {light}% / 混沌 {chaos}%"
            ));
            lines.push(format!(
                "- 三维属性: 力量 STR {str_v} / 敏捷 DEX {dex_v} / 智慧 INT {int_v}"
            ));
            if dps != 0 || ehp != 0 {
                lines.push(format!("- 面板指标: DPS {} | EHP {}", fmt_commas(dps), fmt_commas(ehp)));
            }
        }
    }

    let items = snapshot.get("items").and_then(|v| v.as_array());
    if let Some(all_items) = items {
        let gear: Vec<&serde_json::Value> = all_items
            .iter()
            .filter(|it| it.get("slot").and_then(|v| v.as_str()) != Some("Flask"))
            .collect();
        let flasks: Vec<&serde_json::Value> = all_items
            .iter()
            .filter(|it| it.get("slot").and_then(|v| v.as_str()) == Some("Flask"))
            .collect();

        if !gear.is_empty() {
            lines.push(String::new());
            lines.push(if is_en {
                "### Full Equipment List".to_string()
            } else {
                "### 完整装备清单（含全部词缀、附魔、基底、符文、亵渎与自带技能）".to_string()
            });
            for it in gear {
                let slot = it.get("slot").and_then(|v| v.as_str()).unwrap_or("");
                let slbl = slot_label(slot, lang);
                let rarity = it.get("rarity").and_then(|v| v.as_str()).unwrap_or("");
                let orig_name = it.get("name").and_then(|v| v.as_str()).unwrap_or("");
                let bt = it.get("base_type").and_then(|v| v.as_str()).unwrap_or("");
                let title = it
                    .get("db_name")
                    .and_then(|v| v.as_str())
                    .filter(|s| !s.is_empty())
                    .unwrap_or(if !orig_name.is_empty() { orig_name } else { bt });
                let mut hdr = vec![format!("**{slbl}**"), format!("[{rarity}]"), title.to_string()];
                if !orig_name.is_empty() && orig_name != title {
                    hdr.push(format!("({orig_name})"));
                }
                if !bt.is_empty() && bt != title {
                    hdr.push(format!("底材:{bt}"));
                }
                lines.push(format!("- {}", hdr.join(" ")));
                for (lbl, key) in [
                    ("附魔/涂油", "enchants"),
                    ("基底", "implicits"),
                    ("自带技能", "granted_skills"),
                    ("符文", "rune_mods"),
                    ("亵渎", "desecrated"),
                    ("显性词缀", "explicits"),
                ] {
                    let vals = str_list(it.get(key));
                    if !vals.is_empty() {
                        lines.push(format!("  - {lbl}: {}", vals.join(" ; ")));
                    }
                }
            }
        }

        if !flasks.is_empty() {
            lines.push(String::new());
            lines.push("### 药剂与咒符（完整）".to_string());
            for (idx_f, fl) in flasks.iter().enumerate() {
                let kind = if fl.get("subkind").and_then(|v| v.as_str()) == Some("charm") {
                    "咒符"
                } else {
                    "药剂"
                };
                let nm = fl
                    .get("db_name")
                    .or_else(|| fl.get("name"))
                    .or_else(|| fl.get("base_type"))
                    .and_then(|v| v.as_str())
                    .unwrap_or("");
                let mut mods = Vec::new();
                for k in ["enchants", "implicits", "explicits", "desecrated"] {
                    mods.extend(str_list(fl.get(k)));
                }
                let rarity = fl.get("rarity").and_then(|v| v.as_str()).unwrap_or("");
                lines.push(format!(
                    "- {kind}{} [{rarity}] {nm}{}",
                    idx_f + 1,
                    if mods.is_empty() {
                        String::new()
                    } else {
                        format!(": {}", mods.join(" ; "))
                    }
                ));
            }
        }
    }

    if let Some(jewels) = snapshot.get("jewels").and_then(|v| v.as_array()) {
        if !jewels.is_empty() {
            lines.push(String::new());
            lines.push(format!("### 天赋珠宝（共 {} 颗，完整词缀）", jewels.len()));
            for (idx_j, jw) in jewels.iter().enumerate() {
                let nm = jw
                    .get("db_name")
                    .or_else(|| jw.get("name"))
                    .or_else(|| jw.get("base_type"))
                    .and_then(|v| v.as_str())
                    .unwrap_or("珠宝");
                let sock = jw
                    .get("socket")
                    .and_then(|v| v.as_str())
                    .filter(|s| !s.is_empty())
                    .map(str::to_string)
                    .unwrap_or_else(|| format!("槽位{}", idx_j + 1));
                let rarity = jw.get("rarity").and_then(|v| v.as_str()).unwrap_or("");
                let mods = str_list(jw.get("mods"));
                lines.push(format!(
                    "- [{sock}] [{rarity}] {nm}{}",
                    if mods.is_empty() {
                        String::new()
                    } else {
                        format!(": {}", mods.join(" ; "))
                    }
                ));
                if let Some(aff_map) = affinity_lines_by_jewel {
                    if let Some(affs) = aff_map.get(nm).or_else(|| aff_map.get(&sock)) {
                        if !affs.is_empty() {
                            lines.push(if is_en {
                                "  · Affinity rule: Each equipped item carrying a mod with the matching tag grants +1 stage (multiple matching mods on one item do not double-count); stages unlock cumulatively:".to_string()
                            } else {
                                "  · 苍白王谕亲和机制：每件已装备物品只要含对应标签词缀即计 1 层（单件多条同标签词缀不重复计数），按层数依次解锁对应阶段效果：".to_string()
                            });
                            for al in affs {
                                lines.push(format!("  · {al}"));
                            }
                        }
                    }
                }
            }
        }
    }

    lines.extend(format_squire_lines(snapshot, lang));

    if let Some(pnodes) = passive_nodes {
        let mut all_hashes: Vec<String> = snapshot
            .get("passive_hashes")
            .and_then(|v| v.as_array())
            .map(|a| {
                a.iter()
                    .filter_map(|x| x.as_str().map(str::to_string))
                    .collect()
            })
            .unwrap_or_default();
        if all_hashes.is_empty() {
            if let Some(tb_obj) = tb.and_then(|v| v.as_object()) {
                for key in ["passives", "ascendancy_passives"] {
                    if let Some(arr) = tb_obj.get(key).and_then(|v| v.as_array()) {
                        all_hashes.extend(arr.iter().filter_map(|x| x.as_str().map(str::to_string)));
                    }
                }
            }
        }
        if !all_hashes.is_empty() {
            let agg = aggregate_passive_stats(&all_hashes, pnodes);
            if !agg.is_empty() {
                lines.push(String::new());
                lines.push(format!(
                    "- 全天赋树词条累加汇总（含全部过路小点，共 {} 项）:",
                    agg.len()
                ));
                lines.push(format!("  {}", agg.join(" | ")));
            }
        }
    }

    let _ = ps;
    lines.join("\n")
}

/// Format a canonical `TreePlan` into compact, lossless Markdown for LLM context.
pub fn format_planner_tree_for_llm(
    tree: &TreePlan,
    passive_nodes: Option<&HashMap<String, PassiveNodeLite>>,
    lang: Lang,
    index: Option<usize>,
) -> String {
    let is_en = lang == Lang::En;
    let shared_ids = &tree.passives;
    let w1_ids = &tree.weapon_set_1;
    let w2_ids = &tree.weapon_set_2;
    let w3_ids = &tree.weapon_set_3;
    let asc_ids = &tree.ascendancy_passives;

    let mut all_main_ids = Vec::new();
    let mut seen = HashSet::new();
    for id in shared_ids
        .iter()
        .chain(w1_ids.iter())
        .chain(w2_ids.iter())
        .chain(w3_ids.iter())
    {
        if seen.insert(id.as_str()) {
            all_main_ids.push(id.clone());
        }
    }

    let max_ws = w1_ids.len().max(w2_ids.len()).max(w3_ids.len());
    let total_main_pts = shared_ids.len() + max_ws;
    let plan_name = if tree.name.is_empty() {
        if is_en { "Current Planner Tree" } else { "当前规划器天赋树" }
    } else {
        tree.name.as_str()
    };
    let cls_label = if !tree.class.is_empty() {
        tree.class.as_str()
    } else if !tree.class_key.is_empty() {
        tree.class_key.as_str()
    } else if is_en {
        "Unknown Class"
    } else {
        "未选职业"
    };
    let asc_label = if !tree.ascendancy.is_empty() {
        tree.ascendancy.as_str()
    } else if is_en {
        "None"
    } else {
        "未选升华"
    };

    let tag = match index {
        Some(i) if is_en => format!("[Planner Tree #{i}] "),
        Some(i) => format!("[导入天赋方案 #{i}] "),
        None => String::new(),
    };
    let mut lines = vec![format!("## {tag}{plan_name} — {cls_label} / {asc_label}")];

    if is_en {
        let mut ws = format!("Set I={} / II={}", w1_ids.len(), w2_ids.len());
        if !w3_ids.is_empty() {
            ws.push_str(&format!(" / III={}", w3_ids.len()));
        }
        lines.push(format!(
            "- Points: Main {total_main_pts} (Shared Trunk {}, {ws}) | Ascendancy {} | Active Jewel/Keystone Radii: {}",
            shared_ids.len(),
            asc_ids.len(),
            tree.jewel_radii.len()
        ));
    } else {
        let mut ws = format!("武器套 I={} / II={}", w1_ids.len(), w2_ids.len());
        if !w3_ids.is_empty() {
            ws.push_str(&format!(" / III={}", w3_ids.len()));
        }
        lines.push(format!(
            "- 天赋点数: 主树 {total_main_pts} 点（共用主干 {}，{ws}）| 升华 {} 点 | 激活珠宝/从无到有范围: {} 个",
            shared_ids.len(),
            asc_ids.len(),
            tree.jewel_radii.len()
        ));
    }

    let str_cnt = all_main_ids
        .iter()
        .filter(|id| tree.attr_choices.get(*id).map(String::as_str) == Some("str"))
        .count();
    let dex_cnt = all_main_ids
        .iter()
        .filter(|id| tree.attr_choices.get(*id).map(String::as_str) == Some("dex"))
        .count();
    let int_cnt = all_main_ids
        .iter()
        .filter(|id| tree.attr_choices.get(*id).map(String::as_str) == Some("int"))
        .count();
    if str_cnt > 0 || dex_cnt > 0 || int_cnt > 0 {
        if is_en {
            lines.push(format!(
                "- Attribute Travel Nodes (+5 each): STR +{} ({str_cnt}) | DEX +{} ({dex_cnt}) | INT +{} ({int_cnt})",
                str_cnt * 5,
                dex_cnt * 5,
                int_cnt * 5
            ));
        } else {
            lines.push(format!(
                "- 属性过路小点（各 +5）: 力量 +{}（{str_cnt}点）| 敏捷 +{}（{dex_cnt}点）| 智慧 +{}（{int_cnt}点）",
                str_cnt * 5,
                dex_cnt * 5,
                int_cnt * 5
            ));
        }
    }

    if let Some(pnodes) = passive_nodes {
        if let Some(anoint_id) = tree.anoint.as_deref() {
            if let Some(an) = pnodes.get(anoint_id) {
                let stats = an.stats.join(" ; ");
                let lbl = if is_en { "Anointed Notable" } else { "标记涂油大点" };
                lines.push(format!(
                    "- {lbl}: **{}**{}",
                    an.name,
                    if stats.is_empty() {
                        String::new()
                    } else {
                        format!(" — {stats}")
                    }
                ));
            }
        }

        if !asc_ids.is_empty() {
            lines.push(format!(
                "### {} ({})",
                if is_en { "Ascendancy Passives" } else { "升华天赋" },
                asc_ids.len()
            ));
            for nid in asc_ids {
                if let Some(nd) = pnodes.get(nid) {
                    let st = nd.stats.join(" ; ");
                    lines.push(if st.is_empty() {
                        format!("- {} (#{nid})", nd.name)
                    } else {
                        format!("- {} (#{nid}): {st}", nd.name)
                    });
                }
            }
        }

        let mut keystones = Vec::new();
        let mut shared_notables = Vec::new();
        for nid in shared_ids {
            if let Some(nd) = pnodes.get(nid) {
                if nd.is_keystone || nd.node_type == "基石天赋" {
                    keystones.push(nd);
                } else if nd.is_notable || nd.node_type == "核心天赋" {
                    shared_notables.push(nd);
                }
            }
        }
        if !keystones.is_empty() {
            lines.push(format!(
                "### {} ({})",
                if is_en { "Keystones" } else { "基石天赋" },
                keystones.len()
            ));
            for nd in keystones {
                let st = nd.stats.join(" ; ");
                lines.push(if st.is_empty() {
                    format!("- **{}** (#{})", nd.name, nd.id)
                } else {
                    format!("- **{}** (#{}): {st}", nd.name, nd.id)
                });
            }
        }
        if !shared_notables.is_empty() {
            lines.push(format!(
                "### {} ({})",
                if is_en { "Shared Trunk Notables" } else { "共用主干核心大点" },
                shared_notables.len()
            ));
            for nd in shared_notables {
                let st = nd.stats.join(" ; ");
                lines.push(if st.is_empty() {
                    format!("- {} (#{})", nd.name, nd.id)
                } else {
                    format!("- {} (#{}): {st}", nd.name, nd.id)
                });
            }
        }

        let mut all_with_asc = all_main_ids.clone();
        all_with_asc.extend(asc_ids.iter().cloned());
        let agg = aggregate_passive_stats(&all_with_asc, pnodes);
        if !agg.is_empty() {
            lines.push(format!(
                "### {} ({})",
                if is_en { "Aggregated Passive Stats" } else { "全树属性汇总" },
                agg.len()
            ));
            lines.push(agg.join(" | "));
        }
    }

    lines.join("\n")
}

/// Convenience wrapper accepting raw `serde_json::Value` tree data.
pub fn format_planner_tree_value_for_llm(
    tree_data: &serde_json::Value,
    passive_nodes: Option<&HashMap<String, PassiveNodeLite>>,
    lang: Lang,
    index: Option<usize>,
) -> String {
    let plan: TreePlan = serde_json::from_value(tree_data.clone()).unwrap_or_default();
    format_planner_tree_for_llm(&plan, passive_nodes, lang, index)
}

/// Render structured diagnosis `CheckResult` entries as localized Markdown bullets.
pub fn render_check_results(checks: &[CheckResult], lang: Lang) -> String {
    let is_en = lang == Lang::En;
    let mut lines = Vec::with_capacity(checks.len());
    for c in checks {
        let icon = match c.severity {
            CheckSeverity::Ok => "[OK]",
            CheckSeverity::Info => "[INFO]",
            CheckSeverity::Warn => "[WARN]",
            CheckSeverity::Error => "[ERROR]",
        };
        let cat = c.category.as_deref().unwrap_or("");
        let prefix = if cat.is_empty() {
            format!("- {icon} ")
        } else if is_en {
            format!("- {icon} **{cat}**: ")
        } else {
            format!("- {icon} **{cat}**：")
        };
        if c.detail.is_empty() {
            lines.push(format!("{prefix}{}", c.title));
        } else {
            lines.push(format!("{prefix}{} — {}", c.title, c.detail));
        }
    }
    lines.join("\n")
}

/// Render structured `DiffEntry` records as compact Markdown bullets.
pub fn render_diff_entries(entries: &[DiffEntry], lang: Lang) -> String {
    let is_en = lang == Lang::En;
    if entries.is_empty() {
        return if is_en {
            "No changes.".to_string()
        } else {
            "无变更。".to_string()
        };
    }
    let mut lines = Vec::with_capacity(entries.len());
    for e in entries {
        match (e.before.as_deref(), e.after.as_deref()) {
            (Some(b), Some(a)) => lines.push(format!("- [{}] `{}`: `{b}` → `{a}`", e.action, e.path)),
            (Some(b), None) => lines.push(format!("- [{}] `{}`: `{b}`", e.action, e.path)),
            (None, Some(a)) => lines.push(format!("- [{}] `{}`: `{a}`", e.action, e.path)),
            (None, None) => lines.push(format!("- [{}] `{}`", e.action, e.path)),
        }
    }
    lines.join("\n")
}

/// Serialize `CheckResult` list as compact JSON.
pub fn render_check_results_json(checks: &[CheckResult]) -> String {
    serde_json::to_string(checks).unwrap_or_else(|_| "[]".to_string())
}

/// Serialize `DiffEntry` list as compact JSON.
pub fn render_diff_entries_json(entries: &[DiffEntry]) -> String {
    serde_json::to_string(entries).unwrap_or_else(|_| "[]".to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn renders_checks_and_diffs() {
        let checks = vec![CheckResult {
            code: "elemental_res".to_string(),
            severity: CheckSeverity::Error,
            title: "元素抗性未满 75%".to_string(),
            detail: String::new(),
            category: Some("元素抗性".to_string()),
            data: None,
        }];
        let md = render_check_results(&checks, Lang::Zh);
        assert!(md.contains("[ERROR]"));
        assert!(md.contains("元素抗性"));
        assert!(render_check_results_json(&checks).starts_with('['));

        let diffs = vec![DiffEntry {
            path: "passives/123".to_string(),
            action: "add".to_string(),
            before: None,
            after: Some("Acrobatics".to_string()),
        }];
        assert!(render_diff_entries(&diffs, Lang::En).contains("Acrobatics"));
        assert!(render_diff_entries_json(&diffs).starts_with('['));
    }

    #[test]
    fn formats_diagnosis_and_planner_tree() {
        let snap = serde_json::json!({
            "source_label": "PoB2",
            "character": { "name": "KnightLv90", "ascendancy": "断罪骁骑", "ascendancy_raw": "Knight", "level": 90 },
            "stats": { "life": 2000, "energy_shield": 500, "fire_res": 75, "cold_res": 75, "lightning_res": 75, "chaos_res": 20 },
            "items": [{ "slot": "Amulet", "rarity": "Rare", "name": "Test", "base_type": "Gold Amulet", "explicits": ["+50 to maximum Life"] }],
            "skills": [{ "name": "召唤侍从", "level": 20, "supports": [{ "name": "重击", "is_support": true }] }],
            "passives_summary": { "total_allocated": 100, "ascendancy_allocated": 8 },
        });
        let prompt = format_diagnosis_prompt(&snap, &[], "", Lang::Zh);
        assert!(prompt.contains("骑士侍从"));
        assert!(prompt.contains("KnightLv90"));

        let tree = TreePlan {
            name: "Plan A".to_string(),
            class: "Huntress".to_string(),
            ascendancy: "Ritualist".to_string(),
            passives: vec!["1".to_string(), "2".to_string()],
            weapon_set_1: vec!["3".to_string()],
            ..Default::default()
        };
        let md = format_planner_tree_for_llm(&tree, None, Lang::En, Some(1));
        assert!(md.contains("[Planner Tree #1] Plan A"));
        assert!(md.contains("Main 3"));
    }
}
