//! Architectural boundary guard for `crates/p2f-core/src/**/*.rs`.
//!
//! Asserts that non-test production code in `p2f-core` contains:
//! - zero network APIs (`reqwest`, `TcpStream`, `UdpSocket`)
//! - zero disk write APIs (`fs::write`, `File::create`, `OpenOptions`)
//! - zero mutable global singletons (`static mut`)

use std::path::{Path, PathBuf};

use p2f_parity::repo_root;

const FORBIDDEN_PATTERNS: &[(&str, &str)] = &[
    ("reqwest", "network dependency"),
    ("TcpStream", "network socket"),
    ("UdpSocket", "network socket"),
    ("fs::write", "disk write"),
    ("File::create", "disk write"),
    ("OpenOptions", "disk write / mutable file handle"),
    ("static mut", "mutable global singleton"),
];

fn collect_rs_files(dir: &Path, out: &mut Vec<PathBuf>) {
    let entries = std::fs::read_dir(dir)
        .unwrap_or_else(|e| panic!("read_dir {}: {e}", dir.display()));
    for entry in entries {
        let path = entry.expect("dir entry").path();
        if path.is_dir() {
            collect_rs_files(&path, out);
        } else if path.extension().and_then(|s| s.to_str()) == Some("rs") {
            out.push(path);
        }
    }
}

/// Remove comments, string literals, and `#[cfg(...test...)]`-gated items from Rust source,
/// keeping line count identical (newlines preserved) so violation line numbers stay accurate.
fn strip_non_prod_code(src: &str) -> String {
    let bytes = src.as_bytes();
    let n = bytes.len();
    let mut out = vec![b' '; n];
    let mut i = 0;

    // Pass 1: copy only non-comment, non-string code tokens (preserve `\n`).
    while i < n {
        let b = bytes[i];
        if b == b'\n' {
            out[i] = b'\n';
            i += 1;
            continue;
        }
        // Line comment `// ...`
        if b == b'/' && i + 1 < n && bytes[i + 1] == b'/' {
            while i < n && bytes[i] != b'\n' {
                i += 1;
            }
            continue;
        }
        // Nested block comment `/* ... */`
        if b == b'/' && i + 1 < n && bytes[i + 1] == b'*' {
            let mut depth = 1usize;
            i += 2;
            while i < n && depth > 0 {
                if bytes[i] == b'\n' {
                    out[i] = b'\n';
                    i += 1;
                } else if bytes[i] == b'/' && i + 1 < n && bytes[i + 1] == b'*' {
                    depth += 1;
                    i += 2;
                } else if bytes[i] == b'*' && i + 1 < n && bytes[i + 1] == b'/' {
                    depth -= 1;
                    i += 2;
                } else {
                    i += 1;
                }
            }
            continue;
        }
        // Raw string literal `r"..."`, `r#"..."#`, `br#"..."#`
        if (b == b'r' || (b == b'b' && i + 1 < n && bytes[i + 1] == b'r'))
            && (i == 0 || !is_ident_char(bytes[i - 1]))
        {
            let mut j = if b == b'b' { i + 2 } else { i + 1 };
            let mut hashes = 0usize;
            while j < n && bytes[j] == b'#' {
                hashes += 1;
                j += 1;
            }
            if j < n && bytes[j] == b'"' {
                j += 1;
                while j < n {
                    if bytes[j] == b'\n' {
                        out[j] = b'\n';
                    }
                    if bytes[j] == b'"' {
                        let mut matched = 0usize;
                        while matched < hashes && j + 1 + matched < n && bytes[j + 1 + matched] == b'#' {
                            matched += 1;
                        }
                        if matched == hashes {
                            j += 1 + hashes;
                            break;
                        }
                    }
                    j += 1;
                }
                i = j;
                continue;
            }
        }
        // Normal string literal `"..."` (or byte string `b"..."`)
        if b == b'"' {
            i += 1;
            while i < n {
                if bytes[i] == b'\n' {
                    out[i] = b'\n';
                }
                if bytes[i] == b'\\' && i + 1 < n {
                    if bytes[i + 1] == b'\n' {
                        out[i + 1] = b'\n';
                    }
                    i += 2;
                    continue;
                }
                if bytes[i] == b'"' {
                    i += 1;
                    break;
                }
                i += 1;
            }
            continue;
        }
        // Char literal `'...'` (skip lifetimes like `'a`)
        if b == b'\'' {
            if let Some(end) = match_char_literal(bytes, i) {
                i = end;
                continue;
            }
        }
        out[i] = b;
        i += 1;
    }

    // Pass 2: blank out items annotated with `#[cfg(...test...)]`.
    blank_cfg_test_items(&mut out);

    String::from_utf8(out).expect("ascii-clean stripped source")
}

fn is_ident_char(b: u8) -> bool {
    b.is_ascii_alphanumeric() || b == b'_'
}

fn match_char_literal(bytes: &[u8], start: usize) -> Option<usize> {
    let n = bytes.len();
    if start + 2 >= n {
        return None;
    }
    if bytes[start + 1] == b'\\' {
        // Escaped char literal like '\'' or '\n' or '\u{...}'
        let mut j = start + 2;
        while j < n && bytes[j] != b'\'' && bytes[j] != b'\n' {
            j += 1;
        }
        if j < n && bytes[j] == b'\'' {
            return Some(j + 1);
        }
        None
    } else if bytes[start + 2] == b'\'' {
        Some(start + 3)
    } else {
        None
    }
}

fn is_cfg_test_attr(attr_slice: &[u8]) -> bool {
    let s = std::str::from_utf8(attr_slice).unwrap_or("");
    let compact: String = s.chars().filter(|c| !c.is_ascii_whitespace()).collect();
    if !compact.starts_with("#[cfg(") || !compact.ends_with(")]") {
        return false;
    }
    let inner = &compact["#[cfg(".len()..compact.len() - 2];
    // Treat `test` token inside `cfg(...)` (excluding `not(test)`) as a test-only item.
    if inner.contains("not(test)") {
        return false;
    }
    inner == "test"
        || inner.contains("all(test,")
        || inner.contains(",test)")
        || inner.contains(",test,")
        || inner.contains("(test,")
}

fn blank_range(buf: &mut [u8], start: usize, end: usize) {
    for b in &mut buf[start..end] {
        if *b != b'\n' {
            *b = b' ';
        }
    }
}

fn blank_cfg_test_items(buf: &mut [u8]) {
    let n = buf.len();
    let mut i = 0;
    while i + 6 < n {
        if buf[i] == b'#' && i + 1 < n && buf[i + 1] == b'[' {
            let attr_start = i;
            let mut bracket_depth = 1usize;
            i += 2;
            while i < n && bracket_depth > 0 {
                match buf[i] {
                    b'[' => bracket_depth += 1,
                    b']' => bracket_depth -= 1,
                    _ => {}
                }
                i += 1;
            }
            if is_cfg_test_attr(&buf[attr_start..i]) {
                // Skip any chained outer attributes `#[...]` and whitespace.
                while i < n {
                    while i < n && buf[i].is_ascii_whitespace() {
                        i += 1;
                    }
                    if i + 1 < n && buf[i] == b'#' && buf[i + 1] == b'[' {
                        let mut d = 1usize;
                        i += 2;
                        while i < n && d > 0 {
                            match buf[i] {
                                b'[' => d += 1,
                                b']' => d -= 1,
                                _ => {}
                            }
                            i += 1;
                        }
                    } else {
                        break;
                    }
                }
                // Advance to either `{ ... }` block or `;` (for `#[cfg(test)] mod tests;`).
                while i < n && buf[i] != b'{' && buf[i] != b';' {
                    i += 1;
                }
                if i < n && buf[i] == b';' {
                    i += 1;
                    blank_range(buf, attr_start, i);
                } else if i < n && buf[i] == b'{' {
                    let mut brace_depth = 1usize;
                    i += 1;
                    while i < n && brace_depth > 0 {
                        match buf[i] {
                            b'{' => brace_depth += 1,
                            b'}' => brace_depth -= 1,
                            _ => {}
                        }
                        i += 1;
                    }
                    blank_range(buf, attr_start, i);
                }
                continue;
            }
        }
        i += 1;
    }
}

fn contains_token(haystack: &str, needle: &str) -> bool {
    let mut start = 0;
    while let Some(pos) = haystack[start..].find(needle) {
        let abs = start + pos;
        let end = abs + needle.len();
        let before_ok = abs == 0 || !is_ident_char(haystack.as_bytes()[abs - 1]);
        let after_ok = end == haystack.len() || !is_ident_char(haystack.as_bytes()[end]);
        if before_ok && after_ok {
            return true;
        }
        start = abs + 1;
    }
    false
}

fn is_standalone_test_module(path: &Path, src_root: &Path) -> bool {
    let rel = path.strip_prefix(src_root).unwrap_or(path);
    let rel_str = rel.to_string_lossy().replace('\\', "/");
    // Only skip standalone `tests.rs` if its sibling `mod.rs` declares `#[cfg(test)] mod tests;`
    if path.file_name().and_then(|s| s.to_str()) == Some("tests.rs") {
        let mod_rs = path.parent().map(|p| p.join("mod.rs"));
        if let Some(m) = mod_rs {
            if let Ok(content) = std::fs::read_to_string(m) {
                let compact: String = content.chars().filter(|c| !c.is_ascii_whitespace()).collect();
                if compact.contains("#[cfg(test)]modtests;") {
                    return true;
                }
            }
        }
        // Explicitly report unexpected standalone tests.rs if not gated
        panic!("found un-gated tests.rs file: {rel_str}");
    }
    false
}

#[test]
fn pure_core_has_no_network_disk_write_or_static_mut() {
    let src_root = repo_root().join("crates").join("p2f-core").join("src");
    let mut files = Vec::new();
    collect_rs_files(&src_root, &mut files);
    files.sort();
    assert!(!files.is_empty(), "expected rust source files in p2f-core/src");

    let mut violations = Vec::new();
    let mut scanned = 0usize;

    for file in files {
        if is_standalone_test_module(&file, &src_root) {
            continue;
        }
        let raw = std::fs::read_to_string(&file)
            .unwrap_or_else(|e| panic!("read {}: {e}", file.display()));
        let prod = strip_non_prod_code(&raw);
        let rel = file.strip_prefix(&src_root).unwrap_or(&file).display();
        scanned += 1;

        for (line_idx, line) in prod.lines().enumerate() {
            for &(pat, reason) in FORBIDDEN_PATTERNS {
                if contains_token(line, pat) {
                    violations.push(format!(
                        "{rel}:{}: forbidden `{pat}` ({reason}): {}",
                        line_idx + 1,
                        line.trim()
                    ));
                }
            }
        }
    }

    assert!(scanned >= 15, "expected >=15 production files scanned, got {scanned}");
    assert!(
        violations.is_empty(),
        "Pure-Core Guard violations found:\n{}",
        violations.join("\n")
    );
}

#[test]
fn pure_core_guard_stripper_self_test() {
    let sample = r##"
// reqwest TcpStream fs::write static mut
pub fn ok() {
    let s = "File::create OpenOptions UdpSocket";
    let r = r#"reqwest::get"#;
    let _ = (s, r);
}
#[cfg(test)]
mod tests {
    fn allowed_in_test() {
        let _ = std::fs::write("x", "y");
    }
}
pub fn bad() {
    let _ = std::fs::write("x", "y");
}
"##;
    let stripped = strip_non_prod_code(sample);
    assert!(!contains_token(&stripped, "reqwest"));
    assert!(!contains_token(&stripped, "TcpStream"));
    assert!(!contains_token(&stripped, "File::create"));
    // Production `bad()` must NOT be stripped
    assert!(contains_token(&stripped, "fs::write"));
    assert!(contains_token(&stripped, "pub fn bad"));
}
