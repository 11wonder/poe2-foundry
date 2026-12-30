//! Outbound SSRF-guarded `reqwest::Client` builder and URL/IP validator.
//!
//! Blocks loopback (unless `allow_loopback` is explicitly true), RFC1918 private networks,
//! link-local / cloud metadata (`169.254.0.0/16`, `fe80::/10`), CGNAT (`100.64.0.0/10`),
//! IPv6 ULA (`fc00::/7`), multicast, and unspecified addresses — both on literal URLs and
//! after DNS resolution right before TCP connect.

use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr};
use std::sync::Arc;
use std::time::Duration;

use reqwest::dns::{Addrs, Name, Resolve, Resolving};
use reqwest::redirect::Policy;
use reqwest::{Client, Url};

use crate::types::AiError;

/// Outbound SSRF guard policy.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct SsrfPolicy {
    /// Allow `http://` and loopback IPs (`127.0.0.0/8`, `::1`, `localhost`). Defaults to `false`.
    pub allow_loopback: bool,
    /// Optional explicit hostname allowlist (case-insensitive exact match).
    pub allowed_hosts: Option<Vec<String>>,
}

impl SsrfPolicy {
    pub fn strict() -> Self {
        Self::default()
    }

    pub fn allow_loopback_for_tests() -> Self {
        Self {
            allow_loopback: true,
            allowed_hosts: None,
        }
    }
}

/// Strip surrounding `[` and `]` from IPv6 host literals.
fn normalize_host(host: &str) -> String {
    host.trim()
        .trim_start_matches('[')
        .trim_end_matches(']')
        .trim_end_matches('.')
        .to_ascii_lowercase()
}

fn is_loopback_host_name(host: &str) -> bool {
    let h = normalize_host(host);
    if h == "localhost" {
        return true;
    }
    if let Ok(ip) = h.parse::<IpAddr>() {
        return match ip {
            IpAddr::V4(v4) => v4.is_loopback(),
            IpAddr::V6(v6) => {
                v6.is_loopback() || v6.to_ipv4_mapped().is_some_and(|v4| v4.is_loopback())
            }
        };
    }
    false
}

/// Returns `true` if `ip` must be blocked under the given `allow_loopback` setting.
pub fn is_blocked_ip(ip: IpAddr, allow_loopback: bool) -> bool {
    match ip {
        IpAddr::V4(v4) => is_blocked_ipv4(v4, allow_loopback),
        IpAddr::V6(v6) => is_blocked_ipv6(v6, allow_loopback),
    }
}

fn is_blocked_ipv4(ip: Ipv4Addr, allow_loopback: bool) -> bool {
    let octets = ip.octets();
    // Unspecified 0.0.0.0/8
    if octets[0] == 0 {
        return true;
    }
    // Loopback 127.0.0.0/8
    if ip.is_loopback() {
        return !allow_loopback;
    }
    // RFC1918: 10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16
    if ip.is_private() {
        return true;
    }
    // Link-local / cloud metadata: 169.254.0.0/16
    if ip.is_link_local() {
        return true;
    }
    // CGNAT / shared address space: 100.64.0.0/10
    if octets[0] == 100 && (octets[1] & 0b1100_0000) == 64 {
        return true;
    }
    // Multicast 224.0.0.0/4 & broadcast 255.255.255.255
    if ip.is_multicast() || ip.is_broadcast() {
        return true;
    }
    // Benchmarking / documentation / reserved ranges
    if (octets[0] == 198 && (octets[1] == 18 || octets[1] == 19)) || octets[0] >= 240 {
        return true;
    }
    false
}

fn is_blocked_ipv6(ip: Ipv6Addr, allow_loopback: bool) -> bool {
    // Check IPv4-mapped IPv6 addresses (::ffff:a.b.c.d) against IPv4 rules.
    if let Some(v4) = ip.to_ipv4_mapped() {
        return is_blocked_ipv4(v4, allow_loopback);
    }
    // Unspecified ::
    if ip.is_unspecified() {
        return true;
    }
    // Loopback ::1
    if ip.is_loopback() {
        return !allow_loopback;
    }
    // Multicast ff00::/8
    if ip.is_multicast() {
        return true;
    }
    let seg0 = ip.segments()[0];
    // Unique local addresses (ULA): fc00::/7
    if (seg0 & 0xfe00) == 0xfc00 {
        return true;
    }
    // Link-local unicast: fe80::/10
    if (seg0 & 0xffc0) == 0xfe80 {
        return true;
    }
    false
}

/// Validate an outbound URL strictly against `policy` before issuing any request.
pub fn validate_url(raw_url: &str, policy: &SsrfPolicy) -> Result<Url, AiError> {
    let url = Url::parse(raw_url)
        .map_err(|e| AiError::SsrfBlocked(format!("invalid URL: {e}")))?;

    if !url.username().is_empty() || url.password().is_some() {
        return Err(AiError::SsrfBlocked(
            "URL must not contain embedded credentials".to_string(),
        ));
    }
    if url.fragment().is_some() {
        return Err(AiError::SsrfBlocked(
            "URL must not contain a fragment".to_string(),
        ));
    }

    let host_raw = url
        .host_str()
        .ok_or_else(|| AiError::SsrfBlocked("URL is missing a host".to_string()))?;
    let host = normalize_host(host_raw);
    if host.is_empty() {
        return Err(AiError::SsrfBlocked("URL host is empty".to_string()));
    }

    // Scheme enforcement: HTTPS-only unless allow_loopback && loopback host.
    match url.scheme() {
        "https" => {}
        "http" => {
            if !(policy.allow_loopback && is_loopback_host_name(&host)) {
                return Err(AiError::SsrfBlocked(
                    "HTTP is blocked; use HTTPS (or loopback only when explicitly enabled)"
                        .to_string(),
                ));
            }
        }
        other => {
            return Err(AiError::SsrfBlocked(format!(
                "unsupported URL scheme: {other}"
            )));
        }
    }

    // Explicit allowlist check (if configured).
    if let Some(allowlist) = &policy.allowed_hosts {
        let allowed = allowlist.iter().any(|entry| normalize_host(entry) == host);
        if !allowed {
            return Err(AiError::SsrfBlocked(format!(
                "host '{host}' is not in the configured allowlist"
            )));
        }
    }

    // Literal IP check immediately (before DNS).
    if let Ok(ip) = host.parse::<IpAddr>() {
        if is_blocked_ip(ip, policy.allow_loopback) {
            return Err(AiError::SsrfBlocked(format!(
                "target IP '{ip}' is blocked by SSRF policy"
            )));
        }
    } else if host == "localhost" && !policy.allow_loopback {
        return Err(AiError::SsrfBlocked(
            "loopback host 'localhost' is blocked by SSRF policy".to_string(),
        ));
    }

    Ok(url)
}

/// Custom `reqwest::dns::Resolve` implementation that rejects DNS results pointing to blocked IPs.
struct SsrfDnsResolver {
    allow_loopback: bool,
    allowed_hosts: Option<Vec<String>>,
}

impl Resolve for SsrfDnsResolver {
    fn resolve(&self, name: Name) -> Resolving {
        let host_raw = name.as_str().to_string();
        let host = normalize_host(&host_raw);
        let allow_loopback = self.allow_loopback;
        let allowed_hosts = self.allowed_hosts.clone();

        Box::pin(async move {
            if let Some(allowlist) = &allowed_hosts {
                if !allowlist.iter().any(|entry| normalize_host(entry) == host) {
                    return Err(Box::new(AiError::SsrfBlocked(format!(
                        "resolved host '{host}' is not in allowlist"
                    ))) as Box<dyn std::error::Error + Send + Sync>);
                }
            }

            if let Ok(ip) = host.parse::<IpAddr>() {
                if is_blocked_ip(ip, allow_loopback) {
                    return Err(Box::new(AiError::SsrfBlocked(format!(
                        "resolved IP '{ip}' is blocked by SSRF policy"
                    ))) as Box<dyn std::error::Error + Send + Sync>);
                }
                let addrs: Addrs = Box::new(std::iter::once(SocketAddr::new(ip, 0)));
                return Ok(addrs);
            }

            let resolved: Vec<SocketAddr> = tokio::net::lookup_host((host.as_str(), 0))
                .await
                .map_err(|e| Box::new(e) as Box<dyn std::error::Error + Send + Sync>)?
                .collect();

            if resolved.is_empty() {
                return Err(Box::new(AiError::SsrfBlocked(format!(
                    "DNS returned no addresses for '{host}'"
                ))) as Box<dyn std::error::Error + Send + Sync>);
            }

            let mut safe = Vec::with_capacity(resolved.len());
            for addr in resolved {
                if is_blocked_ip(addr.ip(), allow_loopback) {
                    return Err(Box::new(AiError::SsrfBlocked(format!(
                        "DNS for '{host}' resolved to blocked IP '{}'",
                        addr.ip()
                    ))) as Box<dyn std::error::Error + Send + Sync>);
                }
                safe.push(addr);
            }

            let addrs: Addrs = Box::new(safe.into_iter());
            Ok(addrs)
        })
    }
}

/// Build an SSRF-guarded `reqwest::Client` with redirects disabled and env proxies ignored.
pub fn build_http_client(policy: &SsrfPolicy, timeout: Duration) -> Result<Client, AiError> {
    let resolver = SsrfDnsResolver {
        allow_loopback: policy.allow_loopback,
        allowed_hosts: policy.allowed_hosts.clone(),
    };

    Client::builder()
        .dns_resolver(Arc::new(resolver))
        .redirect(Policy::none())
        .no_proxy()
        .timeout(timeout)
        .connect_timeout(timeout.min(Duration::from_secs(30)))
        .build()
        .map_err(|e| AiError::Network(format!("failed to build HTTP client: {e}")))
}

/// Normalize an API base URL (trimming trailing slashes and adding `/v1` when path is empty).
pub fn normalize_api_base(base_url: &str) -> String {
    let trimmed = base_url.trim().trim_end_matches('/');
    if let Ok(url) = Url::parse(trimmed) {
        if url.path().trim_matches('/').is_empty() {
            return format!("{trimmed}/v1");
        }
    }
    trimmed.to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn blocks_loopback_private_metadata_ula_cgnat() {
        let strict = SsrfPolicy::strict();
        for url in [
            "http://127.0.0.1:8080/v1/models",
            "https://127.0.0.1/v1/models",
            "https://localhost/v1/models",
            "https://169.254.169.254/latest/meta-data/",
            "https://10.0.0.1/v1/chat/completions",
            "https://172.16.5.4/v1/chat/completions",
            "https://192.168.1.10/v1/chat/completions",
            "https://100.64.0.1/v1/chat/completions",
            "https://[::1]/v1/chat/completions",
            "https://[fc00::1]/v1/chat/completions",
            "https://[fe80::1]/v1/chat/completions",
            "https://[::ffff:127.0.0.1]/v1/chat/completions",
            "https://[::ffff:169.254.169.254]/v1/chat/completions",
            "http://api.openai.com/v1/models",
            "https://user:pass@api.openai.com/v1/models",
            "https://api.openai.com/v1/models#frag",
            "file:///etc/passwd",
        ] {
            let err = validate_url(url, &strict);
            assert!(err.is_err(), "expected URL to be blocked: {url}");
        }
    }

    #[test]
    fn allow_loopback_permits_only_loopback_http() {
        let policy = SsrfPolicy {
            allow_loopback: true,
            allowed_hosts: None,
        };
        assert!(validate_url("http://127.0.0.1:12345/v1/chat/completions", &policy).is_ok());
        assert!(validate_url("http://localhost:12345/v1/models", &policy).is_ok());
        assert!(validate_url("http://[::1]:12345/v1/models", &policy).is_ok());
        // Still blocks private/metadata/non-loopback HTTP!
        assert!(validate_url("http://169.254.169.254/latest/meta-data/", &policy).is_err());
        assert!(validate_url("https://10.0.0.1/v1/models", &policy).is_err());
        assert!(validate_url("http://example.com/v1/models", &policy).is_err());
    }

    #[test]
    fn allowlist_restricts_hosts() {
        let policy = SsrfPolicy {
            allow_loopback: false,
            allowed_hosts: Some(vec!["api.openai.com".to_string()]),
        };
        assert!(validate_url("https://api.openai.com/v1/chat/completions", &policy).is_ok());
        assert!(validate_url("https://api.anthropic.com/v1/messages", &policy).is_err());
    }

    #[test]
    fn normalizes_api_base() {
        assert_eq!(
            normalize_api_base("https://api.openai.com"),
            "https://api.openai.com/v1"
        );
        assert_eq!(
            normalize_api_base("https://api.openai.com/"),
            "https://api.openai.com/v1"
        );
        assert_eq!(
            normalize_api_base("https://api.deepseek.com/v1/"),
            "https://api.deepseek.com/v1"
        );
    }
}
