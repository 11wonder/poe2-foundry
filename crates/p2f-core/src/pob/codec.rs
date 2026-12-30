//! Lossless PoB2 export-code codec with streaming zlib bomb guard, trailing-garbage
//! rejection, DTD/entity rejection, and stale-stat stripping on encode.

use std::io::{Read, Write};
use std::sync::OnceLock;

use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use flate2::read::ZlibDecoder;
use flate2::write::ZlibEncoder;
use flate2::Compression;
use regex::Regex;

use crate::pob::xml_dom::{XmlDocument, XmlElement};
use crate::{CoreError, Result};

/// Hard limit on decompressed PoB2 XML size (10 MiB).
pub const MAX_POB_XML_BYTES: usize = 10 * 1024 * 1024;

/// Tags stripped from `<Build>` on encode so PoB2 recalculates stale numbers.
const STALE_BUILD_TAGS: &[&str] = &["PlayerStat", "MinionStat", "FullDPSSkill", "Buffs"];

fn dtd_or_entity_re() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"(?i)<!\s*(?:DOCTYPE|ENTITY)\b").unwrap())
}

/// Reject oversized payloads, DTD/entity declarations, and invalid XML control characters.
pub fn validate_xml_security(xml: &str) -> Result<()> {
    if xml.len() > MAX_POB_XML_BYTES {
        return Err(CoreError::Codec(
            "PoB2 XML exceeds 10 MiB / PoB2 XML 超过 10 MiB".to_string(),
        ));
    }
    if dtd_or_entity_re().is_match(xml) {
        return Err(CoreError::Codec(
            "DTD and entity declarations are not allowed / 不支持 DTD 和实体声明".to_string(),
        ));
    }
    if xml.chars().any(|ch| {
        let code = ch as u32;
        (code < 0x20 && !matches!(ch, '\t' | '\n' | '\r')) || (0xD800..=0xDFFF).contains(&code)
    }) {
        return Err(CoreError::Codec(
            "PoB2 XML contains invalid control characters / PoB2 XML 包含无效控制字符"
                .to_string(),
        ));
    }
    Ok(())
}

/// Decode a PoB2 URL-safe base64 + zlib export code into UTF-8 XML.
///
/// Enforces:
/// - streaming `Take(MAX_POB_XML_BYTES + 1)` decompression bomb guard;
/// - rejection of trailing garbage after the zlib stream;
/// - rejection of `<!DOCTYPE` / `<!ENTITY` and invalid XML control characters;
/// - presence of `<PathOfBuilding`.
pub fn decode_pob_code(code: &str) -> Result<String> {
    let compact: String = code.chars().filter(|c| !c.is_whitespace()).collect();
    if compact.is_empty() {
        return Err(CoreError::Codec(
            "Cannot decode PoB2 source / 无法解码 PoB2 原档".to_string(),
        ));
    }
    let unpadded = compact.trim_end_matches('=');
    let compressed = URL_SAFE_NO_PAD
        .decode(unpadded.as_bytes())
        .map_err(|e| CoreError::Codec(format!("Invalid base64 PoB2 code: {e}")))?;

    let mut decoder = ZlibDecoder::new(compressed.as_slice());
    let mut xml_bytes = Vec::new();
    decoder
        .by_ref()
        .take((MAX_POB_XML_BYTES + 1) as u64)
        .read_to_end(&mut xml_bytes)
        .map_err(|e| CoreError::Codec(format!("Invalid zlib PoB2 stream: {e}")))?;

    if xml_bytes.len() > MAX_POB_XML_BYTES {
        return Err(CoreError::Codec(
            "PoB2 XML exceeds 10 MiB / PoB2 XML 超过 10 MiB".to_string(),
        ));
    }

    // Reject trailing garbage after the zlib stream ends.
    let consumed = decoder.total_in() as usize;
    if consumed != compressed.len() {
        return Err(CoreError::Codec(
            "PoB2 code contains trailing garbage after zlib stream".to_string(),
        ));
    }

    let raw_text = String::from_utf8(xml_bytes)
        .map_err(|e| CoreError::Codec(format!("PoB2 XML is not valid UTF-8: {e}")))?;
    let xml_text = raw_text.strip_prefix('\u{feff}').unwrap_or(&raw_text);
    if !xml_text.contains("<PathOfBuilding") {
        return Err(CoreError::Codec(
            "Expected a PoB2 build / 需要有效的 PoB2 构筑".to_string(),
        ));
    }
    validate_xml_security(xml_text)?;
    Ok(xml_text.to_string())
}

/// Strip stale cached stats from `<Build>` and set `p2fStale="true"`.
pub fn strip_stale_build_stats(root: &mut XmlElement) {
    if let Some(build) = root.child_mut("Build") {
        build.children.retain(|node| match node {
            crate::pob::xml_dom::XmlNode::Element(el) => !STALE_BUILD_TAGS.contains(&el.tag.as_str()),
            _ => true,
        });
        build.set_attr("p2fStale", "true");
    }
}

/// Encode a PoB2 DOM root into a URL-safe base64 + zlib export code.
///
/// Strips `<PlayerStat>`, `<MinionStat>`, `<FullDPSSkill>`, and `<Buffs>` from `<Build>`
/// and sets `p2fStale="true"` (leaving the caller's element unmodified).
pub fn encode_pob_code(root: &XmlElement) -> Result<String> {
    let mut cloned = root.clone();
    strip_stale_build_stats(&mut cloned);
    let xml = cloned.to_xml();
    encode_raw_xml_bytes(xml.as_bytes())
}

/// Encode a full PoB2 XML document (preserving prolog/epilog comments).
pub fn encode_pob_document(doc: &XmlDocument) -> Result<String> {
    let mut cloned = doc.clone();
    strip_stale_build_stats(&mut cloned.root);
    let xml = cloned.to_xml();
    encode_raw_xml_bytes(xml.as_bytes())
}

/// Parse XML text, strip stale `<Build>` stats, set `p2fStale="true"`, and encode.
pub fn encode_pob_xml(xml: &str) -> Result<String> {
    validate_xml_security(xml)?;
    let doc = XmlDocument::parse(xml)?;
    encode_pob_document(&doc)
}

fn encode_raw_xml_bytes(raw: &[u8]) -> Result<String> {
    if raw.len() > MAX_POB_XML_BYTES {
        return Err(CoreError::Codec(
            "Build exceeds 10 MiB / 构筑超过 10 MiB".to_string(),
        ));
    }
    let mut encoder = ZlibEncoder::new(Vec::new(), Compression::default());
    encoder
        .write_all(raw)
        .map_err(|e| CoreError::Codec(format!("zlib encode error: {e}")))?;
    let compressed = encoder
        .finish()
        .map_err(|e| CoreError::Codec(format!("zlib finish error: {e}")))?;
    // Match Python base64.urlsafe_b64encode (padded).
    Ok(base64::engine::general_purpose::URL_SAFE.encode(&compressed))
}
