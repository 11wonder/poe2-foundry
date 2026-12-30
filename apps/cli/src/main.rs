//! PoE2 Foundry (`p2f`) CLI & MCP stdio server.

mod commands;
mod io_util;
mod mcp;
mod remote;

use std::path::PathBuf;
use std::process::ExitCode;

use clap::{Parser, Subcommand};
use serde_json::json;

use crate::commands::GlobalCtx;
use crate::io_util::{emit_json, parse_lang, resolve_cli_data_dir};

#[derive(Debug, Parser)]
#[command(
    name = "p2f",
    version,
    about = "PoE2 Foundry CLI and MCP stdio server"
)]
struct Cli {
    /// Override user data directory (default: ~/.p2f)
    #[arg(long, global = true, env = "P2F_DATA_DIR")]
    data_dir: Option<PathBuf>,

    /// Override compiled DataPack directory
    #[arg(long, global = true, env = "P2F_PACK_DIR")]
    pack_dir: Option<PathBuf>,

    /// Catalog/output language: zh | en | tw
    #[arg(long, global = true, default_value = "zh")]
    lang: String,

    /// Optional remote p2f-server base URL (e.g. http://127.0.0.1:8080)
    #[arg(long, global = true, env = "P2F_SERVER")]
    server: Option<String>,

    /// Optional Bearer API token for --server mode
    #[arg(long, global = true, env = "P2F_API_TOKEN")]
    token: Option<String>,

    /// Write JSON output to file instead of stdout (for backup export / import-legacy, specifies the output .p2f.zip)
    #[arg(long, global = true)]
    out: Option<PathBuf>,

    #[command(subcommand)]
    command: Commands,
}

#[derive(Debug, Subcommand)]
enum Commands {
    /// Query catalog datasets locally or via --server (/api/v1/search/{kind})
    Query {
        /// Dataset kind (mods, uniques, bases, skills, keywords, metadata, ...)
        kind: String,
        /// Search query text
        #[arg(short, long)]
        q: Option<String>,
        /// Maximum number of results to return
        #[arg(long)]
        limit: Option<usize>,
        /// Category / slot / item_class / section filter
        #[arg(long)]
        cat: Option<String>,
    },

    /// Deterministic calculators (mod probability, mechanism search, skill ranking)
    Calc {
        #[command(subcommand)]
        action: CalcCmd,
    },

    /// Passive skill tree pathfinding and in-memory planner editing
    Tree {
        #[command(subcommand)]
        action: TreeCmd,
    },

    /// Timeless Jewel inspection, parallel seed sweep, and trade URL generation
    Timeless {
        #[command(subcommand)]
        action: TimelessCmd,
    },

    /// PoB2 inspect, stateless edit, diagnosis precheck, and multi-source import
    Pob {
        #[command(subcommand)]
        action: PobCmd,
    },

    /// DataPack status and integrity verification
    Pack {
        #[command(subcommand)]
        action: PackCmd,
    },

    /// Export or import `.p2f.zip` user backup bundles
    Backup {
        #[command(subcommand)]
        action: BackupCmd,
    },

    /// Import legacy 0.4.x userdata/ and optional browser JSON into a `.p2f.zip` bundle (requires `--out <zip>`)
    #[command(name = "import-legacy")]
    ImportLegacy {
        /// Legacy userdata directory
        #[arg(long)]
        userdata: PathBuf,
        /// Optional browser localStorage JSON export
        #[arg(long)]
        browser: Option<PathBuf>,
    },

    /// Run JSON-RPC 2.0 MCP server over stdio
    Mcp {
        /// Override language for tool descriptions and resources (zh | en | tw)
        #[arg(long)]
        lang: Option<String>,
    },
}

#[derive(Debug, Subcommand)]
enum CalcCmd {
    /// Compute exact modifier roll probability
    Prob {
        /// ModProbabilityInput JSON (`json`, `@file`, or `-` for stdin)
        #[arg(long)]
        args: String,
    },
    /// Cross-dataset scaling/conversion/cost mechanism search
    Mechanism {
        /// Core stat keyword
        #[arg(short, long)]
        q: String,
        /// Optional goal keyword
        #[arg(long)]
        goal: Option<String>,
        /// Search scope: all | skills | equipment
        #[arg(long, default_value = "all")]
        scope: String,
    },
    /// Rank skills by level table metrics
    #[command(name = "rank-skills")]
    RankSkills {
        /// Optional tag filter
        #[arg(short, long)]
        q: Option<String>,
        /// Skill gem level (1-40)
        #[arg(long, default_value_t = 20)]
        level: u32,
        /// Ranking metric: attack_multiplier | spell_damage | mana
        #[arg(long, default_value = "attack_multiplier")]
        metric: String,
        /// Number of top entries to return
        #[arg(long, default_value_t = 20)]
        top_n: usize,
    },
}

#[derive(Debug, Subcommand)]
enum TreeCmd {
    /// Compute shortest BFS path between class start and target passive nodes
    Path {
        /// Comma-separated target passive node names or IDs
        #[arg(long)]
        targets: String,
        /// Starting class/ascendancy name or node ID (defaults to Witch)
        #[arg(long)]
        class: Option<String>,
    },
    /// Apply a PlannerEditCmd to a TreePlan JSON purely in-memory
    Edit {
        /// Input TreePlan JSON (`@file`, `-`, or literal JSON)
        #[arg(long = "in")]
        input: String,
        /// PlannerEditCmd JSON (`@file`, `-`, or literal JSON)
        #[arg(long)]
        op: String,
    },
}

#[derive(Debug, Subcommand)]
enum TimelessCmd {
    /// Inspect a single Timeless Jewel seed inside a socket
    Inspect {
        /// Jewel type ID or slug/alias (e.g. 7, 2, heroic_tragedy, undying_hate)
        #[arg(long)]
        jewel: String,
        /// Jewel seed number
        #[arg(long)]
        seed: u32,
        /// Passive tree jewel socket node ID
        #[arg(long)]
        socket: u32,
        /// Optional conqueror key
        #[arg(long)]
        conqueror: Option<String>,
        /// Optional override notable 1
        #[arg(long)]
        override1: Option<String>,
        /// Optional override notable 2
        #[arg(long)]
        override2: Option<String>,
    },
    /// Sweep a seed range for matching notable allocations
    Sweep {
        /// SweepRequest JSON (`json`, `@file`, or `-` for stdin)
        #[arg(long)]
        req: String,
    },
    /// Build Trade 2 search URLs and batches for seed lists
    #[command(name = "trade-url")]
    TradeUrl {
        /// TradeUrlRequest JSON (`json`, `@file`, or `-` for stdin)
        #[arg(long)]
        req: String,
    },
}

#[derive(Debug, Subcommand)]
enum PobCmd {
    /// Inspect a PoB2 code or XML document into structured BuildSnapshot JSON
    Inspect {
        /// PoB2 share code, XML, `@file`, or `-` for stdin
        input: String,
    },
    /// Apply a stateless EditOp to a PoB2 export code
    Edit {
        /// PoB2 share code, `@file`, or `-` for stdin
        #[arg(long = "in")]
        input: String,
        /// EditOp JSON (`json`, `@file`, or `-` for stdin)
        #[arg(long)]
        op: String,
    },
    /// Run deterministic build precheck diagnostics on a PoB2 code or XML
    Diagnose {
        /// PoB2 share code, XML, `@file`, or `-` for stdin
        input: String,
    },
    /// Import a build from PoB code, XML, poe.ninja .build JSON, pobb.in URL, or WeGame URL
    Import {
        /// Build input, URL, `@file`, or `-` for stdin
        input: String,
    },
}

#[derive(Debug, Subcommand)]
enum PackCmd {
    /// Show resolved DataPack location, version, languages, and counts
    Status,
    /// Verify DataPack integrity (and Ed25519 signature when signed manifest + pubkey provided)
    Verify {
        /// Override pack directory to verify
        #[arg(long)]
        dir: Option<PathBuf>,
        /// Hex-encoded Ed25519 verifying key for manifest.signed.json
        #[arg(long, env = "P2F_PACK_PUBKEY_HEX")]
        pubkey_hex: Option<String>,
    },
}

#[derive(Debug, Subcommand)]
enum BackupCmd {
    /// Export user.db (and optional encrypted secrets) to `.p2f.zip` (requires `--out <zip>`)
    Export {
        /// Include encrypted non-OAuth secrets in secrets.enc.json
        #[arg(long)]
        include_secrets: bool,
        /// Environment variable containing the encryption passphrase
        #[arg(long)]
        passphrase_env: Option<String>,
    },
    /// Preview or import a `.p2f.zip` backup bundle into user.db
    Import {
        /// Input `.p2f.zip` path
        zip: PathBuf,
        /// Preview conflicts without modifying user.db
        #[arg(long)]
        dry_run: bool,
        /// Conflict policy: skip | overwrite | keep_both | merge_union
        #[arg(long, default_value = "keep_both")]
        conflict: String,
        /// Optional environment variable containing decryption passphrase
        #[arg(long)]
        passphrase_env: Option<String>,
    },
}

#[tokio::main]
async fn main() -> ExitCode {
    // Always route tracing logs strictly to stderr so stdout stays pure JSON / JSON-RPC.
    let _ = tracing_subscriber::fmt()
        .with_writer(std::io::stderr)
        .with_env_filter(tracing_subscriber::EnvFilter::from_default_env())
        .try_init();

    let cli = Cli::parse();
    let is_mcp = matches!(cli.command, Commands::Mcp { .. });

    match run(cli).await {
        Ok(()) => ExitCode::SUCCESS,
        Err(err) => {
            if is_mcp {
                eprintln!("p2f mcp error: {err}");
            } else {
                let payload = json!({ "error": err });
                let _ = emit_json(&payload, None);
                eprintln!("error: {err}");
            }
            ExitCode::FAILURE
        }
    }
}

async fn run(cli: Cli) -> Result<(), String> {
    let lang = parse_lang(&cli.lang)?;
    let resolved_data_dir = resolve_cli_data_dir(cli.data_dir.as_deref())?;
    let ctx = GlobalCtx {
        data_dir: resolved_data_dir.path,
        pack_override: cli.pack_dir,
        lang,
        server: cli.server,
        token: cli.token,
    };
    let out = cli.out.as_deref();

    match cli.command {
        Commands::Mcp { lang: mcp_lang } => {
            let override_lang = mcp_lang.as_deref().map(parse_lang).transpose()?;
            mcp::run_mcp_stdio(&ctx, override_lang)
        }
        Commands::Query {
            kind,
            q,
            limit,
            cat,
        } => {
            let val =
                commands::cmd_query(&ctx, &kind, q.as_deref(), limit, cat.as_deref()).await?;
            emit_json(&val, out)
        }
        Commands::Calc { action } => {
            let val = match action {
                CalcCmd::Prob { args } => commands::cmd_calc_prob(&ctx, &args)?,
                CalcCmd::Mechanism { q, goal, scope } => {
                    commands::cmd_calc_mechanism(&ctx, &q, goal.as_deref(), &scope)?
                }
                CalcCmd::RankSkills {
                    q,
                    level,
                    metric,
                    top_n,
                } => commands::cmd_calc_rank_skills(&ctx, q.as_deref(), level, &metric, top_n)?,
            };
            emit_json(&val, out)
        }
        Commands::Tree { action } => {
            let val = match action {
                TreeCmd::Path { targets, class } => {
                    commands::cmd_tree_path(&ctx, &targets, class.as_deref())?
                }
                TreeCmd::Edit { input, op } => commands::cmd_tree_edit(&ctx, &input, &op)?,
            };
            emit_json(&val, out)
        }
        Commands::Timeless { action } => {
            let val = match action {
                TimelessCmd::Inspect {
                    jewel,
                    seed,
                    socket,
                    conqueror,
                    override1,
                    override2,
                } => commands::cmd_timeless_inspect(
                    &ctx,
                    &jewel,
                    seed,
                    socket,
                    conqueror.as_deref(),
                    override1.as_deref(),
                    override2.as_deref(),
                )?,
                TimelessCmd::Sweep { req } => commands::cmd_timeless_sweep(&ctx, &req)?,
                TimelessCmd::TradeUrl { req } => commands::cmd_timeless_trade_url(&ctx, &req)?,
            };
            emit_json(&val, out)
        }
        Commands::Pob { action } => {
            let val = match action {
                PobCmd::Inspect { input } => commands::cmd_pob_inspect(&input)?,
                PobCmd::Edit { input, op } => commands::cmd_pob_edit(&ctx, &input, &op)?,
                PobCmd::Diagnose { input } => commands::cmd_pob_diagnose(&ctx, &input)?,
                PobCmd::Import { input } => commands::cmd_pob_import(&ctx, &input).await?,
            };
            emit_json(&val, out)
        }
        Commands::Pack { action } => {
            let val = match action {
                PackCmd::Status => commands::cmd_pack_status(&ctx)?,
                PackCmd::Verify { dir, pubkey_hex } => {
                    commands::cmd_pack_verify(&ctx, dir.as_deref(), pubkey_hex.as_deref())?
                }
            };
            emit_json(&val, out)
        }
        Commands::Backup { action } => match action {
            BackupCmd::Export {
                include_secrets,
                passphrase_env,
            } => {
                let zip_out = out
                    .ok_or_else(|| "--out <zip> is required for backup export".to_string())?;
                let val = commands::cmd_backup_export(
                    &ctx,
                    zip_out,
                    include_secrets,
                    passphrase_env.as_deref(),
                )?;
                emit_json(&val, None)
            }
            BackupCmd::Import {
                zip,
                dry_run,
                conflict,
                passphrase_env,
            } => {
                let val = commands::cmd_backup_import(
                    &ctx,
                    &zip,
                    dry_run,
                    &conflict,
                    passphrase_env.as_deref(),
                )?;
                emit_json(&val, out)
            }
        },
        Commands::ImportLegacy { userdata, browser } => {
            let zip_out = out
                .ok_or_else(|| "--out <zip> is required for import-legacy".to_string())?;
            let val = commands::cmd_import_legacy(&userdata, browser.as_deref(), zip_out)?;
            emit_json(&val, None)
        }
    }
}
