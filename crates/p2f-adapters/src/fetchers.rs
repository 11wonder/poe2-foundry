//! Bounded TTL cache and SSRF-safe fetchers for pobb.in and WeGame share links.

use std::collections::{BTreeMap, HashMap, VecDeque};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use reqwest::Url;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::error::{AdapterError, Result};
use crate::ssrf::{read_limited_bytes, SsrfPolicy};

/// Default fetcher cache capacity.
pub const DEFAULT_CACHE_MAX_ENTRIES: usize = 128;

/// Default fetcher cache TTL (10 minutes, matching upstream).
pub const DEFAULT_CACHE_TTL: Duration = Duration::from_secs(600);

/// WeGame PoE2 public share API base URL.
pub const WEGAME_API_BASE: &str = "https://www.wegame.com.cn/api/v1/wegame.pallas.poe2.Profile";

/// WeGame API endpoints queried for a full character snapshot.
pub const WEGAME_ENDPOINTS: &[&str] = &[
    "GetRoleInfo",
    "GetPanelAttr",
    "GetEquipments",
    "GetSkills",
    "GetSkillsDps",
    "GetTalentTree",
    "GetJewels",
];

const SLOT_ORDER: &[&str] = &[
    "Weapon",
    "Offhand",
    "Weapon2",
    "Offhand2",
    "Weapon3",
    "Offhand3",
    "Helm",
    "BodyArmour",
    "Gloves",
    "Boots",
    "Amulet",
    "Ring",
    "Ring2",
    "Ring3",
    "Belt",
    "Flask",
];

struct CacheEntry {
    value: Value,
    expires_at: Instant,
}

/// Thread-safe bounded-size + TTL in-memory cache for fetched remote build data.
pub struct FetchCache {
    max_entries: usize,
    ttl: Duration,
    inner: Mutex<CacheState>,
}

struct CacheState {
    map: HashMap<String, CacheEntry>,
    order: VecDeque<String>,
}

impl Default for FetchCache {
    fn default() -> Self {
        Self::new(DEFAULT_CACHE_MAX_ENTRIES, DEFAULT_CACHE_TTL)
    }
}

impl FetchCache {
    pub fn new(max_entries: usize, ttl: Duration) -> Self {
        Self {
            max_entries: max_entries.max(1),
            ttl,
            inner: Mutex::new(CacheState {
                map: HashMap::new(),
                order: VecDeque::new(),
            }),
        }
    }

    pub fn get(&self, key: &str) -> Option<Value> {
        let mut state = self.inner.lock().ok()?;
        let now = Instant::now();
        if let Some(entry) = state.map.get(key) {
            if entry.expires_at > now {
                return Some(entry.value.clone());
            }
        }
        state.map.remove(key);
        state.order.retain(|k| k != key);
        None
    }

    pub fn insert(&self, key: impl Into<String>, value: Value) {
        let Ok(mut state) = self.inner.lock() else {
            return;
        };
        let key = key.into();
        let now = Instant::now();

        // Purge expired entries first.
        let expired: Vec<String> = state
            .map
            .iter()
            .filter(|(_, e)| e.expires_at <= now)
            .map(|(k, _)| k.clone())
            .collect();
        for ek in expired {
            state.map.remove(&ek);
            state.order.retain(|k| k != &ek);
        }

        if state.map.contains_key(&key) {
            state.order.retain(|k| k != &key);
        } else {
            while state.map.len() >= self.max_entries {
                if let Some(oldest) = state.order.pop_front() {
                    state.map.remove(&oldest);
                } else {
                    break;
                }
            }
        }

        state.order.push_back(key.clone());
        state.map.insert(
            key,
            CacheEntry {
                value,
                expires_at: now + self.ttl,
            },
        );
    }

    pub fn remove(&self, key: &str) {
        if let Ok(mut state) = self.inner.lock() {
            state.map.remove(key);
            state.order.retain(|k| k != key);
        }
    }

    pub fn len(&self) -> usize {
        self.inner.lock().map(|s| s.map.len()).unwrap_or(0)
    }

    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }

    pub fn clear(&self) {
        if let Ok(mut state) = self.inner.lock() {
            state.map.clear();
            state.order.clear();
        }
    }
}

/// Result of fetching a WeGame PoE2 shared build.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WeGameFetchResult {
    pub share_code: String,
    pub raw_responses: BTreeMap<String, Value>,
    pub snapshot: Value,
}

/// Parse a pobb.in paste ID from a bare ID or `https://pobb.in/<id>` URL.
pub fn parse_pobbin_id(url_or_id: &str) -> Result<String> {
    let trimmed = url_or_id.trim();
    if trimmed.is_empty() {
        return Err(AdapterError::Validation("pobb.in ID or URL is empty".to_string()));
    }

    let id = if trimmed.contains("://") {
        let url = Url::parse(trimmed)
            .map_err(|e| AdapterError::Validation(format!("invalid pobb.in URL: {e}")))?;
        if url.scheme() != "https" && url.scheme() != "http" {
            return Err(AdapterError::Ssrf(format!(
                "disallowed pobb.in URL scheme '{}'",
                url.scheme()
            )));
        }
        let host = url
            .host_str()
            .unwrap_or("")
            .trim_end_matches('.')
            .to_ascii_lowercase();
        if host != "pobb.in" {
            return Err(AdapterError::Ssrf(format!(
                "disallowed pobb.in host '{host}'"
            )));
        }
        let seg = url
            .path_segments()
            .and_then(|mut s| s.next())
            .unwrap_or("")
            .trim();
        seg.to_string()
    } else if let Some(rest) = trimmed
        .strip_prefix("pobb.in/")
        .or_else(|| trimmed.strip_prefix("POBB.IN/"))
    {
        rest.split('/').next().unwrap_or("").trim().to_string()
    } else {
        trimmed.to_string()
    };

    if id.is_empty()
        || id.len() > 64
        || !id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
    {
        return Err(AdapterError::Validation(format!(
            "invalid pobb.in paste ID '{id}'"
        )));
    }
    Ok(id)
}

/// Fetch raw PoB2 export code from `https://pobb.in/{id}/raw` using strict host allowlisting.
pub async fn fetch_pobbin(
    url_or_id: &str,
    cache: Option<&FetchCache>,
    ssrf: &SsrfPolicy,
) -> Result<String> {
    let code_id = parse_pobbin_id(url_or_id)?;
    let cache_key = format!("pobbin:{code_id}");
    if let Some(c) = cache {
        if let Some(Value::String(cached)) = c.get(&cache_key) {
            return Ok(cached);
        }
    }

    let policy = ssrf.narrowed_to(&["pobb.in"])?;
    let raw_url = format!("https://pobb.in/{code_id}/raw");
    let url = policy.validate_url(&raw_url)?;
    let client = policy.build_client()?;

    let resp = client
        .get(url)
        .header("Accept", "text/plain, application/json, */*")
        .send()
        .await?;
    let status = resp.status();
    if !status.is_success() {
        return Err(AdapterError::Validation(format!(
            "pobb.in returned HTTP {status} for '{code_id}'"
        )));
    }
    let bytes = read_limited_bytes(resp, policy.max_response_bytes).await?;
    let text = String::from_utf8_lossy(&bytes).trim().to_string();
    if text.is_empty() {
        return Err(AdapterError::Validation(format!(
            "pobb.in returned empty body for '{code_id}'"
        )));
    }

    if let Some(c) = cache {
        c.insert(cache_key, Value::String(text.clone()));
    }
    Ok(text)
}

/// Parse a WeGame PoE2 share code from a share URL, JSON params, or raw share code.
pub fn parse_wegame_share_code(url_or_params: &str) -> Result<String> {
    let trimmed = url_or_params.trim();
    if trimmed.is_empty() {
        return Err(AdapterError::Validation(
            "WeGame share URL or code is empty".to_string(),
        ));
    }

    let code = if trimmed.starts_with('{') {
        let obj: Value = serde_json::from_str(trimmed)?;
        obj.get("share_code")
            .and_then(|v| v.as_str())
            .unwrap_or("")
            .trim()
            .to_string()
    } else if trimmed.contains("wegame.com.cn") || trimmed.contains("://") {
        let candidate = if trimmed.contains("://") {
            trimmed.to_string()
        } else {
            format!("https://{trimmed}")
        };
        let url = Url::parse(&candidate)
            .map_err(|e| AdapterError::Validation(format!("invalid WeGame URL: {e}")))?;
        if url.scheme() != "https" && url.scheme() != "http" {
            return Err(AdapterError::Ssrf(format!(
                "disallowed WeGame URL scheme '{}'",
                url.scheme()
            )));
        }
        let host = url
            .host_str()
            .unwrap_or("")
            .trim_end_matches('.')
            .to_ascii_lowercase();
        if host != "wegame.com.cn" && host != "www.wegame.com.cn" {
            return Err(AdapterError::Ssrf(format!(
                "disallowed WeGame host '{host}'"
            )));
        }
        extract_share_code_from_url(&url).unwrap_or_default()
    } else {
        trimmed.to_string()
    };

    if code.is_empty()
        || code.len() > 256
        || !code
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
    {
        return Err(AdapterError::Validation(format!(
            "invalid WeGame share code '{code}'"
        )));
    }
    Ok(code)
}

fn extract_share_code_from_url(url: &Url) -> Option<String> {
    let combined = format!(
        "{}#{}",
        url.path(),
        url.fragment().unwrap_or_default()
    );
    let marker = "/share/";
    if let Some(idx) = combined.find(marker) {
        let after = &combined[idx + marker.len()..];
        let end = after
            .find(|c: char| !c.is_ascii_alphanumeric() && c != '_' && c != '-')
            .unwrap_or(after.len());
        let code = &after[..end];
        if !code.is_empty() {
            return Some(code.to_string());
        }
    }
    for (k, v) in url.query_pairs() {
        if k == "share_code" && !v.trim().is_empty() {
            return Some(v.trim().to_string());
        }
    }
    None
}

/// Fetch complete character snapshot from WeGame public share API with strict host allowlisting.
pub async fn fetch_wegame(
    url_or_params: &str,
    cache: Option<&FetchCache>,
    ssrf: &SsrfPolicy,
) -> Result<WeGameFetchResult> {
    let share_code = parse_wegame_share_code(url_or_params)?;
    let cache_key = format!("wegame:{share_code}");
    if let Some(c) = cache {
        if let Some(val) = c.get(&cache_key) {
            if let Ok(parsed) = serde_json::from_value::<WeGameFetchResult>(val) {
                return Ok(parsed);
            }
        }
    }

    let policy = ssrf.narrowed_to(&["wegame.com.cn", "www.wegame.com.cn"])?;
    let client = policy.build_client()?;
    let body = json!({
        "share_code": share_code,
        "from_src": "poe2_helper",
    });

    let mut join_set = tokio::task::JoinSet::new();
    for &endpoint in WEGAME_ENDPOINTS {
        let url_str = format!("{WEGAME_API_BASE}/{endpoint}");
        let url = policy.validate_url(&url_str)?;
        let client_clone = client.clone();
        let body_clone = body.clone();
        let max_bytes = policy.max_response_bytes;
        let ep_name = endpoint.to_string();

        join_set.spawn(async move {
            let res: Result<Value> = async {
                let resp = client_clone
                    .post(url)
                    .header("Content-Type", "application/json")
                    .header("Origin", "https://www.wegame.com.cn")
                    .header("Referer", "https://www.wegame.com.cn/helper/poe2/")
                    .json(&body_clone)
                    .send()
                    .await?;
                let bytes = read_limited_bytes(resp, max_bytes).await?;
                let val: Value = serde_json::from_slice(&bytes)?;
                Ok(val)
            }
            .await;

            match res {
                Ok(val) => (ep_name, val),
                Err(err) => (
                    ep_name,
                    json!({
                        "result": {
                            "error_code": -1,
                            "error_message": err.to_string(),
                        }
                    }),
                ),
            }
        });
    }

    let mut raw_responses = BTreeMap::new();
    while let Some(joined) = join_set.join_next().await {
        if let Ok((ep, val)) = joined {
            raw_responses.insert(ep, val);
        }
    }

    let snapshot = build_wegame_snapshot(&share_code, &raw_responses)?;
    let result = WeGameFetchResult {
        share_code,
        raw_responses,
        snapshot,
    };

    if let Some(c) = cache {
        if let Ok(val) = serde_json::to_value(&result) {
            c.insert(cache_key, val);
        }
    }
    Ok(result)
}

/// Strip WeGame `[Keyword|显示词]` markup and normalize whitespace.
pub fn clean_wegame_text(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut chars = text.chars().peekable();
    while let Some(ch) = chars.next() {
        if ch == '[' {
            let mut inner = String::new();
            let mut closed = false;
            for next in chars.by_ref() {
                if next == ']' {
                    closed = true;
                    break;
                }
                inner.push(next);
            }
            if closed {
                if let Some((_, display)) = inner.split_once('|') {
                    out.push_str(display);
                } else {
                    out.push_str(&inner);
                }
            } else {
                out.push('[');
                out.push_str(&inner);
            }
        } else {
            out.push(ch);
        }
    }
    out.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn safe_i64(val: Option<&Value>) -> i64 {
    match val {
        Some(Value::Number(n)) => n
            .as_i64()
            .or_else(|| n.as_f64().map(|f| f as i64))
            .unwrap_or(0),
        Some(Value::String(s)) => {
            let cleaned = s.replace(',', "");
            let t = cleaned.trim();
            t.parse::<i64>()
                .or_else(|_| t.parse::<f64>().map(|f| f as i64))
                .unwrap_or(0)
        }
        _ => 0,
    }
}

fn normalize_rarity(raw: &str) -> &'static str {
    let lc = raw.to_ascii_lowercase();
    if lc.contains("unique") {
        "Unique"
    } else if lc.contains("rare") {
        "Rare"
    } else if lc.contains("magic") {
        "Magic"
    } else {
        "Normal"
    }
}

fn extract_mods(list: Option<&Value>) -> (Vec<String>, Vec<String>) {
    let mut regular = Vec::new();
    let mut desecrated = Vec::new();
    let Some(arr) = list.and_then(Value::as_array) else {
        return (regular, desecrated);
    };
    for m in arr {
        let (raw_text, is_desecrated) = match m {
            Value::String(s) => (s.as_str(), false),
            Value::Object(obj) => {
                let text = obj
                    .get("description")
                    .or_else(|| obj.get("text"))
                    .and_then(Value::as_str)
                    .unwrap_or("");
                let desec = obj
                    .get("flags")
                    .and_then(|f| f.get("desecrated"))
                    .and_then(Value::as_bool)
                    .unwrap_or(false);
                (text, desec)
            }
            _ => ("", false),
        };
        let cleaned = clean_wegame_text(raw_text);
        if cleaned.is_empty() {
            continue;
        }
        if is_desecrated {
            desecrated.push(cleaned);
        } else {
            regular.push(cleaned);
        }
    }
    (regular, desecrated)
}

fn convert_wegame_item(eq: &Value) -> Option<Value> {
    let obj = eq.as_object()?;
    let slot = obj
        .get("inventoryId")
        .and_then(Value::as_str)
        .unwrap_or("Unknown");
    let rarity_raw = obj
        .get("frameTypeId")
        .or_else(|| obj.get("rarity"))
        .and_then(Value::as_str)
        .unwrap_or("Normal");
    let rarity = normalize_rarity(rarity_raw);
    let name = clean_wegame_text(obj.get("name").and_then(Value::as_str).unwrap_or(""));
    let base_type = clean_wegame_text(
        obj.get("baseType")
            .or_else(|| obj.get("typeLine"))
            .and_then(Value::as_str)
            .unwrap_or(""),
    );
    let (mut implicits, _) = extract_mods(obj.get("implicitMods"));
    let (enchants, _) = extract_mods(obj.get("enchantMods"));
    let (explicits, desecrated) = extract_mods(obj.get("explicitMods"));
    let (rune_mods, _) = extract_mods(obj.get("runeMods"));
    let (util_mods, _) = extract_mods(obj.get("utilityMods"));
    if !util_mods.is_empty() {
        let mut merged = util_mods;
        merged.extend(implicits);
        implicits = merged;
    }

    let mut granted = Vec::new();
    if let Some(arr) = obj.get("grantedSkills").and_then(Value::as_array) {
        for gs in arr {
            if let Some(first) = gs
                .get("values")
                .and_then(Value::as_array)
                .and_then(|v| v.first())
                .and_then(Value::as_array)
                .and_then(|v| v.first())
                .and_then(Value::as_str)
            {
                granted.push(clean_wegame_text(first));
            }
        }
    }

    let mut socketed_runes = Vec::new();
    if let Some(arr) = obj.get("socketedItems").and_then(Value::as_array) {
        for si in arr {
            let sn = clean_wegame_text(
                si.get("baseType")
                    .or_else(|| si.get("typeLine"))
                    .or_else(|| si.get("name"))
                    .and_then(Value::as_str)
                    .unwrap_or(""),
            );
            if !sn.is_empty() {
                socketed_runes.push(sn);
            }
        }
    }

    let sockets_total = obj
        .get("sockets")
        .and_then(Value::as_array)
        .map(|a| a.len())
        .unwrap_or(0);
    let subkind = if slot == "Flask" {
        if base_type.contains("咒符") || base_type.contains("Charm") {
            "charm"
        } else {
            "flask"
        }
    } else {
        ""
    };

    Some(json!({
        "slot": slot,
        "subkind": subkind,
        "rarity": rarity,
        "name": name,
        "base_type": base_type,
        "ilvl": safe_i64(obj.get("ilvl")),
        "corrupted": obj.get("corrupted").and_then(Value::as_bool).unwrap_or(false),
        "implicits": implicits,
        "enchants": enchants,
        "desecrated": desecrated,
        "explicits": explicits,
        "rune_mods": rune_mods,
        "granted_skills": granted,
        "socketed_runes": socketed_runes,
        "sockets_total": sockets_total,
        "icon": obj.get("icon").and_then(Value::as_str).unwrap_or(""),
    }))
}

/// Convert raw WeGame endpoint responses into a normalized build snapshot JSON matching upstream.
pub fn build_wegame_snapshot(
    share_code: &str,
    raw: &BTreeMap<String, Value>,
) -> Result<Value> {
    let role_resp = raw.get("GetRoleInfo").unwrap_or(&Value::Null);
    let err_code = role_resp
        .get("result")
        .and_then(|r| r.get("error_code"))
        .and_then(Value::as_i64)
        .unwrap_or(-1);
    let role = role_resp.get("role").and_then(Value::as_object);
    if err_code != 0 || role.is_none() {
        let msg = role_resp
            .get("result")
            .and_then(|r| r.get("error_message"))
            .and_then(Value::as_str)
            .map(str::to_string)
            .unwrap_or_else(|| format!("error_code={err_code}"));
        return Err(AdapterError::Validation(format!(
            "WeGame fetch failed ({msg}); verify share link is valid and public"
        )));
    }
    let role = role.unwrap();
    let panel = raw.get("GetPanelAttr").unwrap_or(&Value::Null);
    let eq_resp = raw.get("GetEquipments").unwrap_or(&Value::Null);

    let mut items: Vec<Value> = eq_resp
        .get("equipments")
        .and_then(Value::as_array)
        .map(|arr| arr.iter().filter_map(convert_wegame_item).collect())
        .unwrap_or_default();
    items.sort_by_key(|it| {
        let slot = it.get("slot").and_then(Value::as_str).unwrap_or("");
        let idx = SLOT_ORDER.iter().position(|s| *s == slot).unwrap_or(99);
        (idx, slot.to_string())
    });

    let squire_items: Vec<Value> = eq_resp
        .get("squire")
        .and_then(Value::as_array)
        .map(|arr| arr.iter().filter_map(convert_wegame_item).collect())
        .unwrap_or_default();

    let mut skills = Vec::new();
    if let Some(arr) = raw
        .get("GetSkills")
        .and_then(|v| v.get("skills"))
        .and_then(Value::as_array)
    {
        for sk in arr {
            let gem_name = clean_wegame_text(
                sk.get("baseType")
                    .or_else(|| sk.get("typeLine"))
                    .or_else(|| sk.get("name"))
                    .and_then(Value::as_str)
                    .unwrap_or(""),
            );
            if gem_name.is_empty() {
                continue;
            }
            let mut level = 0i64;
            let mut quality = 0i64;
            if let Some(props) = sk.get("properties").and_then(Value::as_array) {
                for prop in props {
                    let pname = prop.get("name").and_then(Value::as_str).unwrap_or("");
                    let v0 = prop
                        .get("values")
                        .and_then(Value::as_array)
                        .and_then(|v| v.first())
                        .and_then(Value::as_array)
                        .and_then(|v| v.first())
                        .and_then(Value::as_str)
                        .unwrap_or("");
                    let digits: String = v0.chars().filter(|c| c.is_ascii_digit()).collect();
                    if pname == "等级" || pname == "Level" {
                        level = digits.parse::<i64>().unwrap_or(0);
                    } else if pname == "品质" || pname == "Quality" {
                        quality = digits.parse::<i64>().unwrap_or(0);
                    }
                }
            }
            let mut supports = Vec::new();
            if let Some(sups) = sk.get("socketedItems").and_then(Value::as_array) {
                for sup in sups {
                    let sname = clean_wegame_text(
                        sup.get("baseType")
                            .or_else(|| sup.get("typeLine"))
                            .or_else(|| sup.get("name"))
                            .and_then(Value::as_str)
                            .unwrap_or(""),
                    );
                    if sname.is_empty() {
                        continue;
                    }
                    let mut gem = json!({
                        "name": sname,
                        "icon": sup.get("icon").and_then(Value::as_str).unwrap_or(""),
                    });
                    if let Some(is_sup) = sup.get("support").and_then(Value::as_bool) {
                        gem["is_support"] = Value::Bool(is_sup);
                    }
                    supports.push(gem);
                }
            }
            let gem_sockets = sk
                .get("gemSockets")
                .and_then(Value::as_array)
                .map(|a| a.len())
                .unwrap_or(0);
            skills.push(json!({
                "name": gem_name,
                "level": level,
                "quality": quality,
                "sockets_total": gem_sockets,
                "icon": sk.get("gemSkill").or_else(|| sk.get("icon")).and_then(Value::as_str).unwrap_or(""),
                "supports": supports,
            }));
        }
    }

    let jewels_raw_val = raw
        .get("GetJewels")
        .and_then(|v| v.get("jewel_data"))
        .cloned()
        .unwrap_or(Value::Null);
    let jewels_arr: Vec<Value> = match jewels_raw_val {
        Value::String(s) => serde_json::from_str(&s).unwrap_or_default(),
        Value::Array(a) => a,
        _ => Vec::new(),
    };
    let mut jewels = Vec::new();
    for jw in &jewels_arr {
        let Some(jobj) = jw.get("jewel").and_then(Value::as_object) else {
            continue;
        };
        let mut mods = Vec::new();
        if let Some(mds) = jobj.get("mod_descriptions").and_then(Value::as_array) {
            for md in mds {
                if let Some(vals) = md.get("values").and_then(Value::as_array) {
                    for v in vals {
                        let cleaned = clean_wegame_text(&v.as_str().map(str::to_string).unwrap_or_else(|| v.to_string()));
                        if !cleaned.is_empty() {
                            mods.push(cleaned);
                        }
                    }
                }
            }
        }
        if mods.is_empty() {
            let (normal, desec) = extract_mods(jobj.get("explicitMods"));
            mods.extend(normal);
            mods.extend(desec);
        }
        let rnum = jobj.get("rarity").and_then(Value::as_i64).unwrap_or(2);
        let jrarity = match rnum {
            3 => "Unique",
            2 => "Rare",
            1 => "Magic",
            _ => "Normal",
        };
        jewels.push(json!({
            "socket": jw.get("socket_name").or_else(|| jw.get("socket_id")).cloned().unwrap_or(Value::String(String::new())),
            "rarity": jrarity,
            "name": clean_wegame_text(jobj.get("display_name").and_then(Value::as_str).unwrap_or("")),
            "base_type": clean_wegame_text(jobj.get("name").and_then(Value::as_str).unwrap_or("")),
            "icon": jobj.get("icon").and_then(Value::as_str).unwrap_or(""),
            "mods": mods,
        }));
    }

    let talent = raw
        .get("GetTalentTree")
        .and_then(|v| v.get("talent_tree"))
        .unwrap_or(&Value::Null);
    let hashes: Vec<String> = talent
        .get("hashes")
        .and_then(Value::as_array)
        .map(|arr| {
            arr.iter()
                .map(|h| match h {
                    Value::String(s) => s.clone(),
                    other => other.to_string(),
                })
                .collect()
        })
        .unwrap_or_default();

    let mut ws1 = Vec::new();
    let mut ws2 = Vec::new();
    let mut ws3 = Vec::new();
    if let Some(specs) = talent.get("specialisations").and_then(Value::as_object) {
        for (k, v) in specs {
            let Some(arr) = v.as_array() else {
                continue;
            };
            let target = match k.to_ascii_lowercase().as_str() {
                "1" | "set1" | "weapon_set_1" | "weaponset1" => &mut ws1,
                "2" | "set2" | "weapon_set_2" | "weaponset2" => &mut ws2,
                "3" | "set3" | "weapon_set_3" | "weaponset3" => &mut ws3,
                _ => continue,
            };
            for x in arr {
                let s = match x {
                    Value::String(s) => s.clone(),
                    other => other.to_string(),
                };
                if !s.is_empty() && s.chars().all(|c| c.is_ascii_digit()) {
                    target.push(s);
                }
            }
        }
    }

    let max_dps = raw
        .get("GetSkillsDps")
        .and_then(|v| v.get("skills_dps"))
        .and_then(Value::as_array)
        .map(|arr| arr.iter().map(|d| safe_i64(d.get("dps"))).max().unwrap_or(0))
        .unwrap_or(0);

    Ok(json!({
        "source": "wegame",
        "squire_items": squire_items,
        "source_label": "WeGame 分享",
        "source_key": format!("wegame:{share_code}"),
        "share_code": share_code,
        "active_weapon_set": 1,
        "character": {
            "name": role.get("name").and_then(Value::as_str).unwrap_or(""),
            "account": role.get("account_name").and_then(Value::as_str).unwrap_or(""),
            "level": safe_i64(role.get("level")),
            "ascendancy_raw": role.get("class_name").and_then(Value::as_str).unwrap_or(""),
            "league": role.get("phrase").and_then(Value::as_str).unwrap_or(""),
        },
        "stats": {
            "life": safe_i64(panel.get("life")),
            "energy_shield": safe_i64(panel.get("energy_shield")),
            "mana": safe_i64(panel.get("mana")),
            "spirit": safe_i64(panel.get("spirit")),
            "strength": safe_i64(panel.get("strength")),
            "dexterity": safe_i64(panel.get("dexterity")),
            "intelligence": safe_i64(panel.get("intelligence")),
            "armour": safe_i64(panel.get("armour")),
            "phys_reduction": safe_i64(panel.get("estimated_physical_damage_reduction")),
            "evasion": safe_i64(panel.get("evasion_rating")),
            "evasion_chance": safe_i64(panel.get("estimated_evasion_chance")),
            "block_chance": safe_i64(panel.get("block_chance")),
            "fire_res": safe_i64(panel.get("fire_resistance")),
            "cold_res": safe_i64(panel.get("cold_resistance")),
            "lightning_res": safe_i64(panel.get("lightning_resistance")),
            "chaos_res": safe_i64(panel.get("chaos_resistance")),
            "movement_speed": safe_i64(panel.get("movement_velocity")),
            "dps": max_dps,
            "ehp": 0,
        },
        "items": items,
        "skills": skills,
        "jewels": jewels,
        "passive_hashes": hashes,
        "weapon_set_1_hashes": ws1,
        "weapon_set_2_hashes": ws2,
        "weapon_set_3_hashes": ws3,
    }))
}
