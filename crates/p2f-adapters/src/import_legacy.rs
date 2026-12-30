//! Offline importer converting 0.4.x `userdata/` + optional browser `localStorage` JSON
//! into a validated `.p2f.zip` backup bundle.

use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};

use rusqlite::{Connection, OpenFlags};
use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::backup::{export_bundle_from_data, read_bundle_verified, BundleData};
use crate::error::{unix_now_secs, AdapterError, Result};
use crate::user_store::{
    BuildRecord, ConversationRecord, ConversationWithMessages, MessageRecord, TreePlanRecord,
};

/// Summary produced by `import_legacy`.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct LegacyImportReport {
    pub source_dir: PathBuf,
    pub output_zip: PathBuf,
    pub builds_imported: usize,
    pub builds_stripped_prompts: usize,
    pub trees_imported: usize,
    pub unique_tags_imported: usize,
    pub custom_logic_langs: Vec<String>,
    pub settings_imported: bool,
    pub conversations_imported: usize,
    pub warnings: Vec<String>,
}

/// Import legacy 0.4.x `userdata/` files and an optional browser `localStorage` JSON dump
/// into a checksum-verified `.p2f.zip` bundle.
///
/// Legacy files inspected in `userdata_dir`:
/// - `p2f.db` (`cards` table)
/// - `runtime_settings.json` (secrets filtered out)
/// - `planner_tree_state.json`
/// - `unique_tags.json`
/// - `custom_logic.md` (`zh`)
/// - `custom_logic.en.md` (`en`)
///
/// For PoB cards, stale `prompt` and `checks` fields are stripped while preserving `note`,
/// `squire_text`, `pob_original`, `pob_current`, and snapshot fallback for WeGame/Ninja cards.
pub fn import_legacy(
    userdata_dir: &Path,
    browser_export_json: Option<&Path>,
    out_zip: &Path,
) -> Result<LegacyImportReport> {
    if !userdata_dir.is_dir() {
        return Err(AdapterError::NotFound(format!(
            "legacy userdata directory '{}' does not exist",
            userdata_dir.display()
        )));
    }

    let mut report = LegacyImportReport {
        source_dir: userdata_dir.to_path_buf(),
        output_zip: out_zip.to_path_buf(),
        ..LegacyImportReport::default()
    };

    let mut bundle = BundleData {
        source_app: "migrate-v0".to_string(),
        app_version: "0.4.x".to_string(),
        ..BundleData::default()
    };

    let mut builds_by_id: BTreeMap<String, BuildRecord> = BTreeMap::new();
    let mut trees_by_id: BTreeMap<String, TreePlanRecord> = BTreeMap::new();
    let mut convs_by_id: BTreeMap<String, ConversationWithMessages> = BTreeMap::new();

    // 1. userdata/p2f.db (0.4.x `cards` table)
    let legacy_db = userdata_dir.join("p2f.db");
    if legacy_db.is_file() {
        match read_legacy_cards_db(&legacy_db) {
            Ok(rows) => {
                for raw in rows {
                    let (rec, stripped) = convert_legacy_card(&raw);
                    if stripped {
                        report.builds_stripped_prompts += 1;
                    }
                    builds_by_id.insert(rec.id.clone(), rec);
                }
            }
            Err(err) => {
                report
                    .warnings
                    .push(format!("failed to read legacy p2f.db: {err}"));
            }
        }
    }

    // 2. userdata/runtime_settings.json (strip plaintext secrets)
    let settings_path = userdata_dir.join("runtime_settings.json");
    if settings_path.is_file() {
        match read_json_file(&settings_path) {
            Ok(Value::Object(map)) => {
                let mut clean = BTreeMap::new();
                for (k, v) in map {
                    if is_legacy_secret_setting(&k) {
                        report
                            .warnings
                            .push(format!("omitted sensitive setting '{k}' from backup bundle"));
                        continue;
                    }
                    clean.insert(k, v);
                }
                if !clean.is_empty() {
                    bundle.settings = Some(clean);
                    report.settings_imported = true;
                }
            }
            Ok(_) => report
                .warnings
                .push("runtime_settings.json is not a JSON object".to_string()),
            Err(err) => report
                .warnings
                .push(format!("failed to read runtime_settings.json: {err}")),
        }
    }

    // 3. userdata/planner_tree_state.json
    let tree_path = userdata_dir.join("planner_tree_state.json");
    if tree_path.is_file() {
        match read_json_file(&tree_path) {
            Ok(val) => {
                for (idx, plan) in extract_legacy_trees(&val).into_iter().enumerate() {
                    let mut p = plan;
                    if p.id.is_empty() {
                        p.id = format!("legacy-tree-{idx}");
                    }
                    trees_by_id.insert(p.id.clone(), p);
                }
            }
            Err(err) => report
                .warnings
                .push(format!("failed to read planner_tree_state.json: {err}")),
        }
    }

    // 4. userdata/unique_tags.json
    let tags_path = userdata_dir.join("unique_tags.json");
    if tags_path.is_file() {
        match read_json_file(&tags_path) {
            Ok(val) => {
                merge_unique_tags_value(&mut bundle.unique_tags, &val);
            }
            Err(err) => report
                .warnings
                .push(format!("failed to read unique_tags.json: {err}")),
        }
    }

    // 5. userdata/custom_logic.md & custom_logic.en.md
    for (filename, lang) in [
        ("custom_logic.md", "zh"),
        ("custom_logic.en.md", "en"),
        ("custom_logic.tw.md", "tw"),
    ] {
        let p = userdata_dir.join(filename);
        if p.is_file() {
            match fs::read_to_string(&p) {
                Ok(text) => {
                    let cleaned = text.trim_start_matches('\u{feff}').to_string();
                    bundle.custom_logic.insert(lang.to_string(), cleaned);
                }
                Err(err) => report
                    .warnings
                    .push(format!("failed to read {filename}: {err}")),
            }
        }
    }

    // 6. Optional browser localStorage JSON dump
    if let Some(browser_path) = browser_export_json {
        if browser_path.is_file() {
            match read_json_file(browser_path) {
                Ok(val) => {
                    merge_browser_export(
                        &val,
                        &mut bundle,
                        &mut builds_by_id,
                        &mut trees_by_id,
                        &mut convs_by_id,
                        &mut report,
                    );
                }
                Err(err) => report
                    .warnings
                    .push(format!("failed to read browser export JSON: {err}")),
            }
        } else {
            return Err(AdapterError::NotFound(format!(
                "browser export JSON '{}' does not exist",
                browser_path.display()
            )));
        }
    }

    bundle.builds = builds_by_id.into_values().collect();
    bundle.trees = trees_by_id.into_values().collect();
    bundle.conversations = convs_by_id.into_values().collect();

    report.builds_imported = bundle.builds.len();
    report.trees_imported = bundle.trees.len();
    report.unique_tags_imported = bundle.unique_tags.len();
    report.custom_logic_langs = bundle.custom_logic.keys().cloned().collect();
    report.conversations_imported = bundle.conversations.len();

    // Write bundle and validate checksums + structure by re-reading it.
    export_bundle_from_data(&bundle, out_zip, None, None)?;
    let _ = read_bundle_verified(out_zip)?;
    Ok(report)
}

fn read_legacy_cards_db(path: &Path) -> Result<Vec<Value>> {
    let flags = OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX;
    let conn = Connection::open_with_flags(path, flags)?;
    let table_exists: bool = conn.query_row(
        "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='cards')",
        [],
        |r| r.get(0),
    )?;
    if !table_exists {
        return Ok(Vec::new());
    }
    let mut stmt = conn.prepare("SELECT body FROM cards ORDER BY updated DESC, rowid DESC")?;
    let rows = stmt.query_map([], |r| r.get::<_, String>(0))?;
    let mut out = Vec::new();
    for row in rows {
        let body = row?;
        let val: Value = serde_json::from_str(&body)?;
        if val.is_object() {
            out.push(val);
        }
    }
    Ok(out)
}

/// Convert a legacy 0.4.x card JSON into a normalized `BuildRecord`.
/// Returns `(record, stripped_stale_prompt_or_checks)`.
fn convert_legacy_card(raw: &Value) -> (BuildRecord, bool) {
    let obj = raw.as_object();
    let id = obj
        .and_then(|o| o.get("id"))
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .unwrap_or_else(|| format!("legacy-{}", crate::error::random_uuid_v4()));

    let note = obj
        .and_then(|o| o.get("note"))
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let squire_text = obj
        .and_then(|o| o.get("squire_text").or_else(|| o.get("squireText")))
        .and_then(Value::as_str)
        .map(str::to_string);
    let updated_at = obj
        .and_then(|o| o.get("updated_at").or_else(|| o.get("updatedAt")))
        .and_then(|v| {
            v.as_i64()
                .or_else(|| v.as_f64().map(|f| f as i64))
        })
        .unwrap_or_else(|| unix_now_secs() as i64);

    let pob_original = obj
        .and_then(|o| o.get("pob_original").or_else(|| o.get("pobOriginal")).or_else(|| o.get("pob_code")))
        .and_then(Value::as_str)
        .filter(|s| !s.trim().is_empty())
        .map(str::to_string);
    let pob_current = obj
        .and_then(|o| {
            o.get("pob_current")
                .or_else(|| o.get("pobCurrent"))
                .or_else(|| o.get("pob_code"))
        })
        .and_then(Value::as_str)
        .filter(|s| !s.trim().is_empty())
        .map(str::to_string)
        .or_else(|| pob_original.clone());

    let mut stripped = false;
    if let Some(o) = obj {
        if o.contains_key("prompt") || o.contains_key("checks") {
            stripped = true;
        }
    }

    let raw_snapshot = obj.and_then(|o| o.get("snapshot")).cloned();
    let source_kind = raw_snapshot
        .as_ref()
        .and_then(|s| s.get("source"))
        .and_then(Value::as_str)
        .or_else(|| obj.and_then(|o| o.get("source")).and_then(Value::as_str))
        .unwrap_or_else(|| if pob_current.is_some() { "pob" } else { "manual" })
        .to_ascii_lowercase();

    let source_label = raw_snapshot
        .as_ref()
        .and_then(|s| s.get("source_label"))
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let source_key = raw_snapshot
        .as_ref()
        .and_then(|s| s.get("source_key"))
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();

    let is_pob_card = matches!(source_kind.as_str(), "pob" | "pobbin" | "pob_code" | "pob_xml" | "xml")
        || pob_current.is_some();

    let compact_snapshot_json = raw_snapshot.map(|mut snap| {
        if let Some(so) = snap.as_object_mut() {
            if so.remove("prompt").is_some() {
                stripped = true;
            }
            if so.remove("checks").is_some() {
                stripped = true;
            }
            // For PoB cards we also drop bulky regenerated diagnosis blobs; for WeGame/Ninja keep full snapshot fallback.
            if is_pob_card {
                so.remove("diagnosis_prompt");
                so.remove("prechecks");
            }
        }
        snap
    });

    let record = BuildRecord {
        id,
        note,
        source_kind,
        source_label,
        source_key,
        pob_original,
        pob_current,
        squire_text,
        compact_snapshot_json,
        revision: 1,
        updated_at,
    };
    (record, stripped)
}

fn extract_legacy_trees(val: &Value) -> Vec<TreePlanRecord> {
    let now = unix_now_secs() as i64;
    if let Some(arr) = val.as_array() {
        return arr
            .iter()
            .enumerate()
            .map(|(i, item)| TreePlanRecord {
                id: item
                    .get("id")
                    .and_then(Value::as_str)
                    .map(str::to_string)
                    .unwrap_or_else(|| format!("legacy-tree-{i}")),
                is_active: i == 0,
                name: item
                    .get("name")
                    .and_then(Value::as_str)
                    .unwrap_or("Imported Plan")
                    .to_string(),
                data_json: item.clone(),
                updated_at: item
                    .get("updatedAt")
                    .or_else(|| item.get("updated_at"))
                    .and_then(Value::as_i64)
                    .unwrap_or(now),
            })
            .collect();
    }
    if let Some(obj) = val.as_object() {
        if let Some(plans) = obj.get("plans").and_then(Value::as_array) {
            let active_id = obj.get("activeId").or_else(|| obj.get("active_id")).and_then(Value::as_str);
            return plans
                .iter()
                .enumerate()
                .map(|(i, item)| {
                    let id = item
                        .get("id")
                        .and_then(Value::as_str)
                        .map(str::to_string)
                        .unwrap_or_else(|| format!("legacy-tree-{i}"));
                    let is_active = active_id
                        .map(|a| a == id)
                        .unwrap_or(i == 0);
                    TreePlanRecord {
                        id,
                        is_active,
                        name: item
                            .get("name")
                            .and_then(Value::as_str)
                            .unwrap_or("Imported Plan")
                            .to_string(),
                        data_json: item.clone(),
                        updated_at: item
                            .get("updatedAt")
                            .or_else(|| item.get("updated_at"))
                            .and_then(Value::as_i64)
                            .unwrap_or(now),
                    }
                })
                .collect();
        }
        return vec![TreePlanRecord {
            id: obj
                .get("id")
                .and_then(Value::as_str)
                .unwrap_or("legacy-active")
                .to_string(),
            is_active: true,
            name: obj
                .get("name")
                .and_then(Value::as_str)
                .unwrap_or("Legacy Tree")
                .to_string(),
            data_json: val.clone(),
            updated_at: now,
        }];
    }
    Vec::new()
}

fn merge_unique_tags_value(target: &mut BTreeMap<String, Vec<String>>, val: &Value) {
    let Some(obj) = val.as_object() else {
        return;
    };
    for (slug, tags_val) in obj {
        let Some(arr) = tags_val.as_array() else {
            continue;
        };
        let entry = target.entry(slug.clone()).or_default();
        for t in arr {
            if let Some(s) = t.as_str() {
                if !entry.iter().any(|existing| existing == s) {
                    entry.push(s.to_string());
                }
            }
        }
    }
}

fn merge_browser_export(
    root: &Value,
    bundle: &mut BundleData,
    builds: &mut BTreeMap<String, BuildRecord>,
    trees: &mut BTreeMap<String, TreePlanRecord>,
    convs: &mut BTreeMap<String, ConversationWithMessages>,
    report: &mut LegacyImportReport,
) {
    let Some(obj) = root.as_object() else {
        report
            .warnings
            .push("browser export JSON is not an object".to_string());
        return;
    };

    // Unwrap `{ "localStorage": { ... } }` if wrapped.
    let map = obj
        .get("localStorage")
        .and_then(Value::as_object)
        .unwrap_or(obj);

    for (key, raw_val) in map {
        let parsed: Value = match raw_val {
            Value::String(s) => serde_json::from_str(s).unwrap_or_else(|_| Value::String(s.clone())),
            other => other.clone(),
        };

        let key_lc = key.to_ascii_lowercase();
        if key_lc == "cards" || key_lc.contains("build_cards") || key_lc.contains("local_builds") {
            if let Some(arr) = parsed.as_array() {
                for card in arr {
                    let (rec, stripped) = convert_legacy_card(card);
                    if stripped {
                        report.builds_stripped_prompts += 1;
                    }
                    builds.entry(rec.id.clone()).or_insert(rec);
                }
            }
        } else if key_lc == "trees" || key_lc.contains("planner_tree") || key_lc.contains("tree_plans") {
            for t in extract_legacy_trees(&parsed) {
                trees.entry(t.id.clone()).or_insert(t);
            }
        } else if key_lc == "conversations" || key_lc.contains("chat_history") || key_lc.contains("p2f_conv") {
            if let Some(arr) = parsed.as_array() {
                for item in arr {
                    if let Some(c) = convert_legacy_conversation(item) {
                        convs.entry(c.conversation.id.clone()).or_insert(c);
                    }
                }
            }
        } else if key_lc == "uniquetags" || key_lc == "unique_tags" {
            merge_unique_tags_value(&mut bundle.unique_tags, &parsed);
        } else if key_lc == "customlogic" || key_lc == "custom_logic" {
            if let Some(m) = parsed.as_object() {
                for (lang, v) in m {
                    if let Some(text) = v.as_str() {
                        bundle
                            .custom_logic
                            .entry(lang.clone())
                            .or_insert_with(|| text.to_string());
                    }
                }
            }
        } else if key_lc == "settings" || key_lc.contains("runtime_settings") {
            if let Some(m) = parsed.as_object() {
                let target = bundle.settings.get_or_insert_with(BTreeMap::new);
                for (sk, sv) in m {
                    if !is_legacy_secret_setting(sk) {
                        target.entry(sk.clone()).or_insert_with(|| sv.clone());
                    }
                }
                report.settings_imported = !target.is_empty();
            }
        }
    }
}

fn convert_legacy_conversation(val: &Value) -> Option<ConversationWithMessages> {
    let obj = val.as_object()?;
    let id = obj
        .get("id")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .map(str::to_string)?;
    let title = obj
        .get("title")
        .and_then(Value::as_str)
        .unwrap_or("Imported Conversation")
        .to_string();
    let now = unix_now_secs() as i64;
    let updated_at = obj
        .get("updatedAt")
        .or_else(|| obj.get("updated_at"))
        .and_then(Value::as_i64)
        .unwrap_or(now);

    let mut messages = Vec::new();
    if let Some(arr) = obj.get("messages").and_then(Value::as_array) {
        for (idx, m) in arr.iter().enumerate() {
            let mid = m
                .get("id")
                .and_then(Value::as_str)
                .filter(|s| !s.is_empty())
                .map(str::to_string)
                .unwrap_or_else(|| format!("{id}-msg-{idx}"));
            messages.push(MessageRecord {
                id: mid,
                conv_id: id.clone(),
                seq: (idx + 1) as i64,
                payload_json: m.clone(),
            });
        }
    }

    Some(ConversationWithMessages {
        conversation: ConversationRecord {
            id,
            title,
            updated_at,
            meta_json: Value::Object(serde_json::Map::new()),
        },
        messages,
    })
}

fn is_legacy_secret_setting(key: &str) -> bool {
    let lc = key.to_ascii_lowercase();
    lc.contains("api_key")
        || lc.contains("apikey")
        || lc.contains("secret")
        || lc.contains("token")
        || lc.contains("password")
        || lc.contains("oauth")
}

fn read_json_file(path: &Path) -> Result<Value> {
    let raw = fs::read_to_string(path)?;
    let trimmed = raw.trim_start_matches('\u{feff}');
    Ok(serde_json::from_str(trimmed)?)
}
