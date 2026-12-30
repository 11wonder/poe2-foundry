//! Shared SSRF-safe `reqwest::Client` builder and URL/IP validation policy.

use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr};
use std::sync::Arc;
use std::time::Duration;

use reqwest::dns::{Addrs, Name, Resolve, Resolving};
use reqwest::redirect::Policy;
use reqwest::{Client, Response, Url};

use crate::error::{AdapterError, Result};

/// Default browser-like User-Agent used by fetchers.
pub const DEFAULT_USER_AGENT: &str =
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

/// Default maximum HTTP response size (10 MiB).
pub const DEFAULT_MAX_RESPONSE_BYTES: usize = 10 * 1024 * 1024;

/// Policy governing outbound HTTP requests made by adapters.
#[derive(Debug, Clone)]
pub struct SsrfPolicy {
    /// Require `https://` scheme only (default: `true`).
    pub https_only: bool,
    /// Optional explicit allowlist of exact hostnames (lowercase).
    pub allowed_hosts: Option<Vec<String>>,
    /// Per-request total timeout.
    pub timeout: Duration,
    /// TCP/TLS connect timeout.
    pub connect_timeout: Duration,
    /// Maximum response body size in bytes.
    pub max_response_bytes: usize,
    /// User-Agent header value.
    pub user_agent: String,
    /// Allow loopback targets (strictly disabled by default; intended for local test harnesses).
    pub allow_loopback: bool,
}

impl Default for SsrfPolicy {
    fn default() -> Self {
        Self {
            https_only: true,
            allowed_hosts: None,
            timeout: Duration::from_secs(15),
            connect_timeout: Duration::from_secs(10),
            max_response_bytes: DEFAULT_MAX_RESPONSE_BYTES,
            user_agent: DEFAULT_USER_AGENT.to_string(),
            allow_loopback: false,
        }
    }
}

impl SsrfPolicy {
    /// Create a policy restricted to an explicit set of hostnames.
    pub fn with_allowlist<I, S>(hosts: I) -> Self
    where
        I: IntoIterator<Item = S>,
        S: Into<String>,
    {
        let normalized = hosts
            .into_iter()
            .map(|h| h.into().trim().to_ascii_lowercase())
            .filter(|h| !h.is_empty())
            .collect();
        Self {
            allowed_hosts: Some(normalized),
            ..Self::default()
        }
    }

    /// Return a cloned policy narrowed to the intersection of `self.allowed_hosts` and `hosts`.
    pub fn narrowed_to(&self, hosts: &[&str]) -> Result<Self> {
        let target: Vec<String> = hosts
            .iter()
            .map(|h| h.trim().to_ascii_lowercase())
            .collect();
        let merged = match &self.allowed_hosts {
            None => target,
            Some(existing) => {
                let intersected: Vec<String> = target
                    .into_iter()
                    .filter(|h| existing.iter().any(|e| e == h))
                    .collect();
                if intersected.is_empty() {
                    return Err(AdapterError::Ssrf(
                        "caller SSRF allowlist excludes required hosts".to_string(),
                    ));
                }
                intersected
            }
        };
        let mut next = self.clone();
        next.allowed_hosts = Some(merged);
        Ok(next)
    }

    /// Validate a URL string against scheme, userinfo, allowlist, and IP literal rules.
    pub fn validate_url(&self, raw: &str) -> Result<Url> {
        let url = Url::parse(raw.trim())
            .map_err(|e| AdapterError::Ssrf(format!("invalid URL '{raw}': {e}")))?;
        self.validate_parsed_url(&url)?;
        Ok(url)
    }

    /// Validate an already-parsed URL.
    pub fn validate_parsed_url(&self, url: &Url) -> Result<()> {
        match url.scheme() {
            "https" => {}
            "http" if !self.https_only => {}
            other => {
                return Err(AdapterError::Ssrf(format!(
                    "disallowed URL scheme '{other}' (https_only={})",
                    self.https_only
                )));
            }
        }

        if !url.username().is_empty() || url.password().is_some() {
            return Err(AdapterError::Ssrf(
                "URL userinfo credentials are not permitted".to_string(),
            ));
        }

        let host_str = url
            .host_str()
            .ok_or_else(|| AdapterError::Ssrf("URL is missing host".to_string()))?;
        let host_lc = host_str.trim_end_matches('.').to_ascii_lowercase();
        if host_lc.is_empty() {
            return Err(AdapterError::Ssrf("URL host is empty".to_string()));
        }

        if let Some(allow) = &self.allowed_hosts {
            if !allow.iter().any(|a| a.trim_end_matches('.') == host_lc) {
                return Err(AdapterError::Ssrf(format!(
                    "host '{host_lc}' is not in allowlist"
                )));
            }
        }

        // Check literal IPv4 / IPv6 hosts immediately before DNS resolution.
        if let Ok(ip) = host_lc
            .trim_start_matches('[')
            .trim_end_matches(']')
            .parse::<IpAddr>()
        {
            if is_blocked_ip_with_policy(ip, self.allow_loopback) {
                return Err(AdapterError::Ssrf(format!(
                    "blocked literal IP address {ip}"
                )));
            }
        }

        // Block well-known metadata/localhost hostnames unless loopback explicitly allowed.
        if !self.allow_loopback
            && (matches!(
                host_lc.as_str(),
                "localhost"
                    | "metadata.google.internal"
                    | "metadata.goog"
                    | "metadata"
                    | "instance-data"
            ) || host_lc.ends_with(".localhost")
                || host_lc.ends_with(".local"))
        {
            return Err(AdapterError::Ssrf(format!(
                "blocked hostname '{host_lc}'"
            )));
        }

        Ok(())
    }

    /// Construct a standalone `SsrfResolver` matching this policy.
    pub fn resolver(&self) -> SsrfResolver {
        SsrfResolver {
            allowed_hosts: self.allowed_hosts.clone(),
            allow_loopback: self.allow_loopback,
        }
    }

    /// Build an SSRF-hardened `reqwest::Client` honoring this policy.
    ///
    /// Disables redirects (`Policy::none()`) and ignores system HTTP proxies (`no_proxy()`)
    /// so every hop is enforced through `SsrfResolver`.
    pub fn build_client(&self) -> Result<Client> {
        let resolver = Arc::new(self.resolver());
        let client = Client::builder()
            .https_only(self.https_only)
            .redirect(Policy::none())
            .no_proxy()
            .dns_resolver(resolver)
            .timeout(self.timeout)
            .connect_timeout(self.connect_timeout)
            .user_agent(&self.user_agent)
            .build()?;
        Ok(client)
    }
}

/// Returns `true` if `ip` belongs to any non-public / SSRF-sensitive range:
/// loopback, RFC1918 private, link-local / cloud metadata, ULA, CGNAT,
/// multicast, unspecified, documentation/benchmarking, or reserved ranges.
pub fn is_blocked_ip(ip: IpAddr) -> bool {
    is_blocked_ip_with_policy(ip, false)
}

pub(crate) fn is_blocked_ip_with_policy(ip: IpAddr, allow_loopback: bool) -> bool {
    match ip {
        IpAddr::V4(v4) => is_blocked_ipv4(v4, allow_loopback),
        IpAddr::V6(v6) => is_blocked_ipv6(v6, allow_loopback),
    }
}

fn is_blocked_ipv4(ip: Ipv4Addr, allow_loopback: bool) -> bool {
    let oct = ip.octets();
    if ip.is_loopback() {
        return !allow_loopback;
    }
    if ip.is_private()          // 10/8, 172.16/12, 192.168/16
        || ip.is_link_local()   // 169.254/16 (includes AWS/GCP/Azure metadata 169.254.169.254)
        || ip.is_multicast()    // 224/4
        || ip.is_unspecified()  // 0.0.0.0
        || ip.is_broadcast()    // 255.255.255.255
        || ip.is_documentation()
    {
        return true;
    }
    // 0.0.0.0/8 ("this host on this network")
    if oct[0] == 0 {
        return true;
    }
    // 100.64.0.0/10 (RFC 6598 CGNAT / Tailscale / cloud metadata alt)
    if oct[0] == 100 && (oct[1] & 0xC0) == 64 {
        return true;
    }
    // 192.0.0.0/24 (IETF protocol assignments)
    if oct[0] == 192 && oct[1] == 0 && oct[2] == 0 {
        return true;
    }
    // 198.18.0.0/15 (benchmarking)
    if oct[0] == 198 && (oct[1] == 18 || oct[1] == 19) {
        return true;
    }
    // 240.0.0.0/4 (reserved for future use)
    if oct[0] >= 240 {
        return true;
    }
    false
}

fn is_blocked_ipv6(ip: Ipv6Addr, allow_loopback: bool) -> bool {
    if ip.is_loopback() {
        return !allow_loopback;
    }
    if ip.is_unspecified() || ip.is_multicast() {
        return true;
    }
    // Unwrap IPv4-mapped (::ffff:a.b.c.d) and IPv4-compatible (::a.b.c.d).
    if let Some(v4) = ip.to_ipv4_mapped() {
        return is_blocked_ipv4(v4, allow_loopback);
    }
    let segs = ip.segments();
    if segs[0] == 0 && segs[1] == 0 && segs[2] == 0 && segs[3] == 0 && segs[4] == 0 && segs[5] == 0
    {
        return is_blocked_ipv4(
            Ipv4Addr::from(((segs[6] as u32) << 16) | (segs[7] as u32)),
            allow_loopback,
        );
    }
    // Unique local address fc00::/7
    if (segs[0] & 0xfe00) == 0xfc00 {
        return true;
    }
    // Link-local unicast fe80::/10
    if (segs[0] & 0xffc0) == 0xfe80 {
        return true;
    }
    // Site-local deprecated fec0::/10
    if (segs[0] & 0xffc0) == 0xfec0 {
        return true;
    }
    // NAT64 well-known 64:ff9b::/96 and local-use 64:ff9b:1::/48
    if segs[0] == 0x0064 && segs[1] == 0xff9b {
        return true;
    }
    // Discard-only 100::/64
    if segs[0] == 0x0100 && segs[1] == 0 && segs[2] == 0 && segs[3] == 0 {
        return true;
    }
    // Documentation 2001:db8::/32
    if segs[0] == 0x2001 && segs[1] == 0x0db8 {
        return true;
    }
    false
}

/// Custom `reqwest::dns::Resolve` implementation that validates host allowlists
/// and rejects any resolution containing blocked IP addresses.
#[derive(Debug, Clone)]
pub struct SsrfResolver {
    allowed_hosts: Option<Vec<String>>,
    allow_loopback: bool,
}

impl Resolve for SsrfResolver {
    fn resolve(&self, name: Name) -> Resolving {
        let host = name.as_str().trim_end_matches('.').to_ascii_lowercase();
        let allowed_hosts = self.allowed_hosts.clone();
        let allow_loopback = self.allow_loopback;

        Box::pin(async move {
            if let Some(allow) = &allowed_hosts {
                if !allow.iter().any(|a| a.trim_end_matches('.') == host) {
                    return Err(Box::new(AdapterError::Ssrf(format!(
                        "DNS resolve denied for host '{host}' (not in allowlist)"
                    ))) as Box<dyn std::error::Error + Send + Sync>);
                }
            }

            if let Ok(ip) = host
                .trim_start_matches('[')
                .trim_end_matches(']')
                .parse::<IpAddr>()
            {
                if is_blocked_ip_with_policy(ip, allow_loopback) {
                    return Err(Box::new(AdapterError::Ssrf(format!(
                        "DNS blocked literal IP {ip}"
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
                return Err(Box::new(AdapterError::Ssrf(format!(
                    "DNS returned no addresses for '{host}'"
                ))) as Box<dyn std::error::Error + Send + Sync>);
            }

            for addr in &resolved {
                if is_blocked_ip_with_policy(addr.ip(), allow_loopback) {
                    return Err(Box::new(AdapterError::Ssrf(format!(
                        "DNS resolution for '{host}' returned blocked IP {}",
                        addr.ip()
                    ))) as Box<dyn std::error::Error + Send + Sync>);
                }
            }

            let addrs: Addrs = Box::new(resolved.into_iter());
            Ok(addrs)
        })
    }
}

/// Read an HTTP response body while enforcing an upper byte limit.
pub async fn read_limited_bytes(mut resp: Response, max_bytes: usize) -> Result<Vec<u8>> {
    if let Some(len) = resp.content_length() {
        if len > max_bytes as u64 {
            return Err(AdapterError::Validation(format!(
                "response content-length {len} exceeds limit {max_bytes}"
            )));
        }
    }
    let mut out = Vec::new();
    while let Some(chunk) = resp.chunk().await? {
        if out.len().saturating_add(chunk.len()) > max_bytes {
            return Err(AdapterError::Validation(format!(
                "response body exceeds limit {max_bytes} bytes"
            )));
        }
        out.extend_from_slice(&chunk);
    }
    Ok(out)
}
