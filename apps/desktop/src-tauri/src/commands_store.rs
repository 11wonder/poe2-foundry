//! Unified Desktop SQLite (`UserStore`) and secret vault (`SecretsStore`) Tauri IPC commands.

use std::collections::{BTreeMap, HashSet};
use std::fs;

use p2f_adapters::{
    provider_api_key_name, BuildRecord, ConversationRecord, ConversationWithMessages,
    MessageRecord, ProviderRecord, TreePlanRecord, PROVIDER_API_KEY_PREFIX, VISION_API_KEY,
};
use serde_json::{json, Map, Value};
use tauri::State;

use crate::state::DesktopState;

/// Logical desktop storage ceiling displayed in the UI (1 GiB).
const DESKTOP_QUOTA_LIMIT_BYTES: u64 = 1024 * 1024 * 1024;

fn now_millis() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

fn build_record_to_summary(b: &BuildRecord) -> Value {
    let snap = b.compact_snapshot_json.as_ref();
    let name = snap
        .and_then(|s| {
            s.get("name")
                .or_else(|| s.get("build_name"))
                .or_else(|| s.get("character").and_then(|c| c.get("name")))
                .and_then(Value::as_str)
        })
        .filter(|s| !s.trim().is_empty())
        .or_else(|| (!b.source_label.trim().is_empty()).then_some(b.source_label.as_str()))
        .unwrap_or(&b.id);
    let class_name = snap
        .and_then(|s| {
            s.get("className")
                .or_else(|| s.get("class_name"))
                .and_then(Value::as_str)
        })
        .unwrap_or("");
    let ascendancy_name = snap
        .and_then(|s| {
            s.get("ascendancyName")
                .or_else(|| s.get("ascendancy_name"))
                .and_then(Value::as_str)
        })
        .unwrap_or("");
    let level = snap
        .and_then(|s| s.get("level").and_then(Value::as_u64))
        .unwrap_or(1);
    let source = match b.source_kind.as_str() {
        "pob" | "pobbin" | "wegame" | "ninja" | "xml" | "manual" => b.source_kind.as_str(),
        _ => "manual",
    };

    json!({
        "id": b.id,
        "name": name,
        "className": class_name,
        "ascendancyName": ascendancy_name,
        "level": level,
        "source": source,
        "note": b.note,
        "updatedAt": b.updated_at,
        "hasPob": b.pob_current.as_deref().is_some_and(|s| !s.trim().is_empty())
            || b.pob_original.as_deref().is_some_and(|s| !s.trim().is_empty()),
        "revision": b.revision,
    })
}

fn build_record_to_stored_card(b: &BuildRecord, revisions: Vec<Value>) -> Value {
    let mut obj = build_record_to_summary(b)
        .as_object()
        .cloned()
        .unwrap_or_default();
    if let Some(ref orig) = b.pob_original {
        obj.insert("pobOriginal".to_string(), json!(orig));
    }
    if let Some(ref cur) = b.pob_current {
        obj.insert("pobCurrent".to_string(), json!(cur));
    }
    if let Some(ref sq) = b.squire_text {
        obj.insert("squireText".to_string(), json!(sq));
    }
    if let Some(ref snap) = b.compact_snapshot_json {
        obj.insert("snapshot".to_string(), snap.clone());
    }
    if !revisions.is_empty() {
        obj.insert("revisions".to_string(), Value::Array(revisions));
    }
    Value::Object(obj)
}

fn stored_card_to_build_record(card: &Value) -> Result<BuildRecord, String> {
    let id = card
        .get("id")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "build card missing 'id'".to_string())?
        .to_string();

    let name = card
        .get("name")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let note = card
        .get("note")
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    let source_kind = card
        .get("source")
        .or_else(|| card.get("source_kind"))
        .and_then(Value::as_str)
        .unwrap_or("manual")
        .to_string();
    let updated_at = card
        .get("updatedAt")
        .or_else(|| card.get("updated_at"))
        .and_then(Value::as_i64)
        .unwrap_or_else(now_millis);
    let revision = card.get("revision").and_then(Value::as_i64).unwrap_or(1);

    let pob_original = card
        .get("pobOriginal")
        .or_else(|| card.get("pob_original"))
        .and_then(Value::as_str)
        .map(str::to_string);
    let pob_current = card
        .get("pobCurrent")
        .or_else(|| card.get("pob_current"))
        .and_then(Value::as_str)
        .map(str::to_string);
    let squire_text = card
        .get("squireText")
        .or_else(|| card.get("squire_text"))
        .and_then(Value::as_str)
        .map(str::to_string);

    let mut snapshot = card
        .get("snapshot")
        .cloned()
        .filter(|v| v.is_object())
        .unwrap_or_else(|| json!({}));
    if let Some(obj) = snapshot.as_object_mut() {
        if !name.is_empty() && !obj.contains_key("name") {
            obj.insert("name".to_string(), json!(name));
        }
        if let Some(cn) = card.get("className").and_then(Value::as_str) {
            obj.entry("className".to_string()).or_insert_with(|| json!(cn));
        }
        if let Some(an) = card.get("ascendancyName").and_then(Value::as_str) {
            obj.entry("ascendancyName".to_string())
                .or_insert_with(|| json!(an));
        }
        if let Some(lvl) = card.get("level").and_then(Value::as_u64) {
            obj.entry("level".to_string()).or_insert_with(|| json!(lvl));
        }
    }

    Ok(BuildRecord {
        id,
        note,
        source_kind,
        source_label: name,
        source_key: String::new(),
        pob_original,
        pob_current,
        squire_text,
        compact_snapshot_json: Some(snapshot),
        revision,
        updated_at,
    })
}

fn tree_record_to_json(t: &TreePlanRecord) -> Value {
    if t.data_json.is_object() {
        let mut obj = t.data_json.as_object().cloned().unwrap_or_default();
        obj.entry("id".to_string()).or_insert_with(|| json!(t.id));
        obj.entry("name".to_string()).or_insert_with(|| json!(t.name));
        obj.entry("updatedAt".to_string())
            .or_insert_with(|| json!(t.updated_at));
        return Value::Object(obj);
    }
    json!({
        "id": t.id,
        "name": t.name,
        "updatedAt": t.updated_at,
        "className": "",
        "ascendancyName": "",
        "allocated": [],
        "weaponSet1": [],
        "weaponSet2": [],
        "weaponSet3": [],
        "attrChoices": {},
        "jewels": {},
    })
}

fn conv_to_meta(c: &ConversationRecord, approx_bytes: u64, msg_count: usize) -> Value {
    let created_at = c
        .meta_json
        .get("createdAt")
        .or_else(|| c.meta_json.get("created_at"))
        .and_then(Value::as_i64)
        .unwrap_or(c.updated_at);
    let stored_count = c
        .meta_json
        .get("messageCount")
        .and_then(Value::as_u64)
        .map(|n| n as usize)
        .unwrap_or(msg_count);
    let stored_bytes = c
        .meta_json
        .get("approxBytes")
        .and_then(Value::as_u64)
        .unwrap_or(approx_bytes);
    let pinned = c
        .meta_json
        .get("pinned")
        .and_then(Value::as_bool)
        .unwrap_or(false);

    json!({
        "id": c.id,
        "title": c.title,
        "createdAt": created_at,
        "updatedAt": c.updated_at,
        "messageCount": stored_count,
        "approxBytes": stored_bytes,
        "compressed": false,
        "pinned": pinned,
    })
}

// ---------------------------------------------------------------------------
// Builds
// ---------------------------------------------------------------------------

#[tauri::command]
pub fn p2f_store_list_builds(state: State<'_, DesktopState>) -> Result<Vec<Value>, String> {
    let store = state.lock_store()?;
    let rows = store.list_builds().map_err(|e| e.to_string())?;
    Ok(rows.iter().map(build_record_to_summary).collect())
}

#[tauri::command]
pub fn p2f_store_get_build(
    state: State<'_, DesktopState>,
    id: String,
) -> Result<Option<Value>, String> {
    let store = state.lock_store()?;
    let Some(row) = store.get_build(&id).map_err(|e| e.to_string())? else {
        return Ok(None);
    };
    let revs = store
        .list_build_revisions(&id)
        .map_err(|e| e.to_string())?
        .into_iter()
        .map(|r| {
            json!({
                "revision": r.seq,
                "updatedAt": r.created_at,
                "label": r.direction,
                "pobXml": r.pob_code,
            })
        })
        .collect();
    Ok(Some(build_record_to_stored_card(&row, revs)))
}

#[tauri::command]
pub fn p2f_store_save_build(state: State<'_, DesktopState>, card: Value) -> Result<(), String> {
    let record = stored_card_to_build_record(&card)?;
    let store = state.lock_store()?;
    store
        .save_build(&record, None)
        .map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub fn p2f_store_delete_build(state: State<'_, DesktopState>, id: String) -> Result<(), String> {
    let store = state.lock_store()?;
    store.delete_build(&id).map_err(|e| e.to_string())?;
    Ok(())
}

// ---------------------------------------------------------------------------
// Passive Tree Plans
// ---------------------------------------------------------------------------

#[tauri::command]
pub fn p2f_store_list_trees(state: State<'_, DesktopState>) -> Result<Vec<Value>, String> {
    let store = state.lock_store()?;
    let rows = store.list_tree_plans().map_err(|e| e.to_string())?;
    Ok(rows.iter().map(tree_record_to_json).collect())
}

#[tauri::command]
pub fn p2f_store_get_tree(
    state: State<'_, DesktopState>,
    id: String,
) -> Result<Option<Value>, String> {
    let store = state.lock_store()?;
    let row = store.get_tree_plan(&id).map_err(|e| e.to_string())?;
    Ok(row.as_ref().map(tree_record_to_json))
}

#[tauri::command]
pub fn p2f_store_save_tree(state: State<'_, DesktopState>, plan: Value) -> Result<(), String> {
    let id = plan
        .get("id")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "tree plan missing 'id'".to_string())?
        .to_string();
    let name = plan
        .get("name")
        .and_then(Value::as_str)
        .unwrap_or("Untitled Tree")
        .to_string();
    let updated_at = plan
        .get("updatedAt")
        .or_else(|| plan.get("updated_at"))
        .and_then(Value::as_i64)
        .unwrap_or_else(now_millis);
    let is_active = plan
        .get("isActive")
        .or_else(|| plan.get("is_active"))
        .and_then(Value::as_bool)
        .unwrap_or(false);

    let rec = TreePlanRecord {
        id,
        is_active,
        name,
        data_json: plan,
        updated_at,
    };
    let store = state.lock_store()?;
    store.save_tree_plan(&rec).map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub fn p2f_store_delete_tree(state: State<'_, DesktopState>, id: String) -> Result<(), String> {
    let store = state.lock_store()?;
    store.delete_tree_plan(&id).map_err(|e| e.to_string())?;
    Ok(())
}

// ---------------------------------------------------------------------------
// Conversations
// ---------------------------------------------------------------------------

#[tauri::command]
pub fn p2f_store_list_convs(state: State<'_, DesktopState>) -> Result<Vec<Value>, String> {
    let store = state.lock_store()?;
    let rows = store.list_conversations().map_err(|e| e.to_string())?;
    Ok(rows
        .iter()
        .map(|c| {
            let approx = c.meta_json.to_string().len() as u64;
            conv_to_meta(c, approx, 0)
        })
        .collect())
}

#[tauri::command]
pub fn p2f_store_get_conv(
    state: State<'_, DesktopState>,
    id: String,
) -> Result<Option<Value>, String> {
    let store = state.lock_store()?;
    let Some(full) = store.get_conversation(&id).map_err(|e| e.to_string())? else {
        return Ok(None);
    };
    let created_at = full
        .conversation
        .meta_json
        .get("createdAt")
        .and_then(Value::as_i64)
        .unwrap_or(full.conversation.updated_at);
    let pinned = full
        .conversation
        .meta_json
        .get("pinned")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let attached_build_ids = full
        .conversation
        .meta_json
        .get("attachedBuildIds")
        .cloned()
        .unwrap_or_else(|| json!([]));
    let messages: Vec<Value> = full
        .messages
        .into_iter()
        .map(|m| m.payload_json)
        .collect();

    Ok(Some(json!({
        "id": full.conversation.id,
        "title": full.conversation.title,
        "createdAt": created_at,
        "updatedAt": full.conversation.updated_at,
        "pinned": pinned,
        "attachedBuildIds": attached_build_ids,
        "messages": messages,
    })))
}

#[tauri::command]
pub fn p2f_store_save_conv(state: State<'_, DesktopState>, conv: Value) -> Result<(), String> {
    let id = conv
        .get("id")
        .and_then(Value::as_str)
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "conversation missing 'id'".to_string())?
        .to_string();
    let title = conv
        .get("title")
        .and_then(Value::as_str)
        .unwrap_or("New Chat")
        .to_string();
    let updated_at = conv
        .get("updatedAt")
        .or_else(|| conv.get("updated_at"))
        .and_then(Value::as_i64)
        .unwrap_or_else(now_millis);
    let created_at = conv
        .get("createdAt")
        .or_else(|| conv.get("created_at"))
        .and_then(Value::as_i64)
        .unwrap_or(updated_at);
    let pinned = conv.get("pinned").and_then(Value::as_bool).unwrap_or(false);
    let attached = conv
        .get("attachedBuildIds")
        .cloned()
        .unwrap_or_else(|| json!([]));

    let raw_messages = conv
        .get("messages")
        .and_then(Value::as_array)
        .cloned()
        .unwrap_or_default();
    let mut messages = Vec::with_capacity(raw_messages.len());
    let mut approx_bytes = 0u64;
    for (idx, msg) in raw_messages.into_iter().enumerate() {
        let mid = msg
            .get("id")
            .and_then(Value::as_str)
            .filter(|s| !s.trim().is_empty())
            .map(str::to_string)
            .unwrap_or_else(|| format!("{id}-m{}", idx + 1));
        approx_bytes += serde_json::to_string(&msg)
            .map(|s| s.len() as u64)
            .unwrap_or(0);
        messages.push(MessageRecord {
            id: mid,
            conv_id: id.clone(),
            seq: (idx + 1) as i64,
            payload_json: msg,
        });
    }

    let meta_json = json!({
        "createdAt": created_at,
        "pinned": pinned,
        "attachedBuildIds": attached,
        "messageCount": messages.len(),
        "approxBytes": approx_bytes,
    });

    let item = ConversationWithMessages {
        conversation: ConversationRecord {
            id,
            title,
            updated_at,
            meta_json,
        },
        messages,
    };

    let store = state.lock_store()?;
    store.save_conversation(&item).map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub fn p2f_store_delete_conv(state: State<'_, DesktopState>, id: String) -> Result<(), String> {
    let store = state.lock_store()?;
    store.delete_conversation(&id).map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub fn p2f_store_prune_convs(
    state: State<'_, DesktopState>,
    ids: Vec<String>,
) -> Result<usize, String> {
    let store = state.lock_store()?;
    let mut removed = 0usize;
    for id in ids {
        if store.delete_conversation(&id).map_err(|e| e.to_string())? {
            removed += 1;
        }
    }
    Ok(removed)
}

#[tauri::command]
pub fn p2f_store_clear_convs(state: State<'_, DesktopState>) -> Result<(), String> {
    let store = state.lock_store()?;
    store.clear_conversations().map_err(|e| e.to_string())?;
    Ok(())
}

// ---------------------------------------------------------------------------
// Preferences, Custom Logic, Unique Tags, Providers, Secrets
// ---------------------------------------------------------------------------

#[tauri::command]
pub fn p2f_store_get_prefs(state: State<'_, DesktopState>) -> Result<Value, String> {
    let store = state.lock_store()?;
    store.get_all_prefs_json().map_err(|e| e.to_string())
}

#[tauri::command]
pub fn p2f_store_save_prefs(state: State<'_, DesktopState>, prefs: Value) -> Result<(), String> {
    let map = prefs
        .as_object()
        .ok_or_else(|| "prefs must be a JSON object".to_string())?;
    let batch: BTreeMap<String, Value> = map
        .iter()
        .map(|(k, v)| (k.clone(), v.clone()))
        .collect();
    let store = state.lock_store()?;
    store.set_prefs_batch(&batch).map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub fn p2f_store_get_custom_logic(
    state: State<'_, DesktopState>,
    lang: String,
) -> Result<String, String> {
    let store = state.lock_store()?;
    Ok(store
        .get_custom_logic(&lang)
        .map_err(|e| e.to_string())?
        .unwrap_or_default())
}

#[tauri::command]
pub fn p2f_store_save_custom_logic(
    state: State<'_, DesktopState>,
    lang: String,
    content: String,
) -> Result<(), String> {
    let store = state.lock_store()?;
    store
        .set_custom_logic(&lang, &content)
        .map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub fn p2f_store_get_unique_tags(state: State<'_, DesktopState>) -> Result<Value, String> {
    let store = state.lock_store()?;
    let tags = store.get_unique_tags().map_err(|e| e.to_string())?;
    serde_json::to_value(tags).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn p2f_store_save_unique_tags(
    state: State<'_, DesktopState>,
    tags: BTreeMap<String, Vec<String>>,
) -> Result<(), String> {
    let store = state.lock_store()?;
    store.set_unique_tags(&tags).map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub fn p2f_store_get_providers(state: State<'_, DesktopState>) -> Result<Vec<Value>, String> {
    let store = state.lock_store()?;
    let rows = store.list_providers().map_err(|e| e.to_string())?;
    Ok(rows.into_iter().map(|p| p.profile_json).collect())
}

#[tauri::command]
pub fn p2f_store_save_providers(
    state: State<'_, DesktopState>,
    providers: Vec<Value>,
) -> Result<(), String> {
    let store = state.lock_store()?;
    let now = now_millis();
    let existing = store.list_providers().map_err(|e| e.to_string())?;
    let mut keep_ids = HashSet::new();

    for prof in providers {
        let id = prof
            .get("id")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .ok_or_else(|| "provider profile missing 'id'".to_string())?
            .to_string();
        keep_ids.insert(id.clone());
        store
            .upsert_provider(&ProviderRecord {
                id,
                profile_json: prof,
                updated_at: now,
            })
            .map_err(|e| e.to_string())?;
    }

    for old in existing {
        if !keep_ids.contains(&old.id) {
            store.delete_provider(&old.id).map_err(|e| e.to_string())?;
        }
    }
    Ok(())
}

#[tauri::command]
pub fn p2f_store_get_secrets(state: State<'_, DesktopState>) -> Result<Value, String> {
    let keys = state.secrets.list_keys().map_err(|e| e.to_string())?;
    let mut api_keys = Map::new();
    let mut vision_api_key: Option<String> = None;

    for key in keys {
        if let Some(pid) = key.strip_prefix(PROVIDER_API_KEY_PREFIX) {
            if let Some(val) = state.secrets.get(&key).map_err(|e| e.to_string())? {
                api_keys.insert(pid.to_string(), json!(val));
            }
        } else if key == VISION_API_KEY {
            vision_api_key = state.secrets.get(&key).map_err(|e| e.to_string())?;
        }
    }

    let mut out = Map::new();
    out.insert("api_keys".to_string(), Value::Object(api_keys));
    if let Some(vk) = vision_api_key {
        out.insert("vision_api_key".to_string(), json!(vk));
    }
    Ok(Value::Object(out))
}

#[tauri::command]
pub fn p2f_store_save_secrets(
    state: State<'_, DesktopState>,
    secrets: Value,
) -> Result<(), String> {
    let existing = state.secrets.list_keys().map_err(|e| e.to_string())?;
    let mut keep_provider_keys = HashSet::new();

    if let Some(map) = secrets.get("api_keys").and_then(Value::as_object) {
        for (pid, val) in map {
            let trimmed_pid = pid.trim();
            if trimmed_pid.is_empty() {
                continue;
            }
            let key_name = provider_api_key_name(trimmed_pid);
            let secret_val = val.as_str().unwrap_or("").trim();
            if secret_val.is_empty() {
                state.secrets.delete(&key_name).map_err(|e| e.to_string())?;
            } else {
                state
                    .secrets
                    .set(&key_name, secret_val)
                    .map_err(|e| e.to_string())?;
                keep_provider_keys.insert(key_name);
            }
        }
    }

    for old_key in existing {
        if old_key.starts_with(PROVIDER_API_KEY_PREFIX) && !keep_provider_keys.contains(&old_key) {
            state.secrets.delete(&old_key).map_err(|e| e.to_string())?;
        }
    }

    if let Some(vk_val) = secrets.get("vision_api_key") {
        let vk = vk_val.as_str().unwrap_or("").trim();
        if vk.is_empty() {
            state
                .secrets
                .delete(VISION_API_KEY)
                .map_err(|e| e.to_string())?;
        } else {
            state
                .secrets
                .set(VISION_API_KEY, vk)
                .map_err(|e| e.to_string())?;
        }
    }

    Ok(())
}

// ---------------------------------------------------------------------------
// Quota Breakdown
// ---------------------------------------------------------------------------

#[tauri::command]
pub fn p2f_store_quota(state: State<'_, DesktopState>) -> Result<Value, String> {
    let store = state.lock_store()?;
    let snap = store.export_snapshot().map_err(|e| e.to_string())?;

    let conversations_bytes: u64 = snap
        .conversations
        .iter()
        .map(|c| serde_json::to_string(c).map(|s| s.len() as u64).unwrap_or(0))
        .sum();
    let builds_bytes: u64 = snap
        .builds
        .iter()
        .map(|b| serde_json::to_string(b).map(|s| s.len() as u64).unwrap_or(0))
        .sum();
    let trees_bytes: u64 = snap
        .tree_plans
        .iter()
        .map(|t| serde_json::to_string(t).map(|s| s.len() as u64).unwrap_or(0))
        .sum();
    drop(store);

    let db_path = state.db_path();
    let db_disk_bytes: u64 = [
        db_path.clone(),
        db_path.with_extension("db-wal"),
        db_path.with_extension("db-shm"),
    ]
    .iter()
    .filter_map(|p| fs::metadata(p).ok().map(|m| m.len()))
    .sum();

    let logical_sum = conversations_bytes + builds_bytes + trees_bytes;
    let total_bytes = db_disk_bytes.max(logical_sum);
    let other_bytes = total_bytes.saturating_sub(logical_sum);

    Ok(json!({
        "totalBytes": total_bytes,
        "conversationsBytes": conversations_bytes,
        "buildsBytes": builds_bytes,
        "treesBytes": trees_bytes,
        "otherBytes": other_bytes,
        "limitBytes": DESKTOP_QUOTA_LIMIT_BYTES,
    }))
}
