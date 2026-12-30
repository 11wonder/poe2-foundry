//! CLI flag and environment variable parsing for `p2f-server`.
//!
//! Zero `clap` dependency; supports `--flag value` and `--flag=value`.
//! Sensitive values (`api_token`, `openai_api_key`) are strictly redacted in `Debug`.

use std::fmt;
use std::path::PathBuf;

use p2f_ai::LlmProtocol;

/// Optional operator-configured outbound LLM fallback (used only when a request
/// omits BYOK credentials).
#[derive(Clone)]
pub struct OperatorLlmConfig {
    pub protocol: LlmProtocol,
    pub base_url: String,
    pub api_key: String,
    pub model: String,
}

impl fmt::Debug for OperatorLlmConfig {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("OperatorLlmConfig")
            .field("protocol", &self.protocol)
            .field("base_url", &self.base_url)
            .field("api_key", &if self.api_key.is_empty() { "" } else { "<redacted>" })
            .field("model", &self.model)
            .finish()
    }
}

/// Complete server runtime configuration.
#[derive(Clone)]
pub struct ServerConfig {
    pub host: String,
    pub port: u16,
    pub pack_dir: PathBuf,
    pub media_dir: Option<PathBuf>,
    pub web_dir: Option<PathBuf>,
    pub api_token: Option<String>,
    pub allowed_llm_hosts: Option<Vec<String>>,
    pub operator_llm: Option<OperatorLlmConfig>,
}

impl fmt::Debug for ServerConfig {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("ServerConfig")
            .field("host", &self.host)
            .field("port", &self.port)
            .field("pack_dir", &self.pack_dir)
            .field("media_dir", &self.media_dir)
            .field("web_dir", &self.web_dir)
            .field("api_token", &self.api_token.as_ref().map(|_| "<redacted>"))
            .field("allowed_llm_hosts", &self.allowed_llm_hosts)
            .field("operator_llm", &self.operator_llm)
            .finish()
    }
}

fn non_empty_env(name: &str) -> Option<String> {
    std::env::var(name)
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
}

fn parse_allowlist(raw: &str) -> Option<Vec<String>> {
    let items: Vec<String> = raw
        .split(',')
        .map(|s| {
            s.trim()
                .trim_start_matches('[')
                .trim_end_matches(']')
                .trim_end_matches('.')
                .to_ascii_lowercase()
        })
        .filter(|s| !s.is_empty())
        .collect();
    if items.is_empty() {
        None
    } else {
        Some(items)
    }
}

fn default_pack_dir() -> PathBuf {
    let candidate = PathBuf::from("dist/packs/1.0.1");
    if candidate.is_dir() {
        return candidate;
    }
    PathBuf::from("/data/packs/1.0.1")
}

pub fn usage() -> &'static str {
    "Usage: p2f-server [OPTIONS]\n\n\
     Options:\n\
       --host <ADDR>           Bind address (env: P2F_HOST, default: 127.0.0.1)\n\
       --port <PORT>           Listen port (env: P2F_PORT, default: 8765)\n\
       --pack-dir <DIR>        Compiled DataPack directory (env: P2F_PACK_DIR, default: dist/packs/1.0.1)\n\
       --media-dir <DIR>       Optional media artwork directory served at /pack-assets/* (env: P2F_MEDIA_DIR)\n\
       --web-dir <DIR>         Optional static web dist directory with SPA fallback (env: P2F_WEB_DIR)\n\
       -h, --help              Show this help message\n\n\
     Security & LLM Environment Variables:\n\
       P2F_API_TOKEN           Optional Bearer token required on /api/v1/* (except /api/v1/health)\n\
       ALLOWED_LLM_HOSTS       Optional comma-separated outbound LLM host allowlist\n\
       OPENAI_API_KEY          Optional operator LLM API key (never logged)\n\
       OPENAI_BASE_URL         Optional operator LLM base URL (default: https://api.openai.com/v1)\n\
       OPENAI_MODEL            Optional operator LLM default model\n"
}

impl ServerConfig {
    /// Load configuration from environment variables overridden by CLI flags.
    pub fn from_args_and_env<I>(args: I) -> Result<Option<Self>, String>
    where
        I: IntoIterator<Item = String>,
    {
        let mut host = non_empty_env("P2F_HOST").unwrap_or_else(|| "127.0.0.1".to_string());
        let mut port = match non_empty_env("P2F_PORT") {
            Some(v) => v
                .parse::<u16>()
                .map_err(|_| format!("invalid P2F_PORT value: {v}"))?,
            None => 8765,
        };
        let mut pack_dir = non_empty_env("P2F_PACK_DIR")
            .map(PathBuf::from)
            .unwrap_or_else(default_pack_dir);
        let mut media_dir = non_empty_env("P2F_MEDIA_DIR").map(PathBuf::from);
        let mut web_dir = non_empty_env("P2F_WEB_DIR").map(PathBuf::from);
        let api_token = non_empty_env("P2F_API_TOKEN");
        let allowed_llm_hosts = non_empty_env("ALLOWED_LLM_HOSTS").and_then(|v| parse_allowlist(&v));

        let operator_llm = non_empty_env("OPENAI_API_KEY").map(|api_key| OperatorLlmConfig {
            protocol: LlmProtocol::OpenAiChat,
            base_url: non_empty_env("OPENAI_BASE_URL")
                .unwrap_or_else(|| "https://api.openai.com/v1".to_string()),
            api_key,
            model: non_empty_env("OPENAI_MODEL").unwrap_or_default(),
        });

        let mut iter = args.into_iter().skip(1);
        while let Some(arg) = iter.next() {
            if arg == "-h" || arg == "--help" {
                return Ok(None);
            }
            let (flag, inline_val) = match arg.split_once('=') {
                Some((k, v)) => (k, Some(v.to_string())),
                None => (arg.as_str(), None),
            };
            let next_val = |flag_name: &str,
                            inline: Option<String>,
                            it: &mut dyn Iterator<Item = String>|
             -> Result<String, String> {
                if let Some(v) = inline {
                    return Ok(v);
                }
                it.next()
                    .ok_or_else(|| format!("missing value for {flag_name}"))
            };
            match flag {
                "--host" => host = next_val("--host", inline_val, &mut iter)?,
                "--port" => {
                    let raw = next_val("--port", inline_val, &mut iter)?;
                    port = raw
                        .parse::<u16>()
                        .map_err(|_| format!("invalid --port value: {raw}"))?;
                }
                "--pack-dir" => {
                    pack_dir = PathBuf::from(next_val("--pack-dir", inline_val, &mut iter)?);
                }
                "--media-dir" => {
                    media_dir = Some(PathBuf::from(next_val("--media-dir", inline_val, &mut iter)?));
                }
                "--web-dir" => {
                    web_dir = Some(PathBuf::from(next_val("--web-dir", inline_val, &mut iter)?));
                }
                other => return Err(format!("unknown argument: {other}")),
            }
        }

        Ok(Some(Self {
            host,
            port,
            pack_dir,
            media_dir,
            web_dir,
            api_token,
            allowed_llm_hosts,
            operator_llm,
        }))
    }
}
