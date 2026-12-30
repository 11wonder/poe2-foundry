use clap::Parser;

#[derive(Debug, Parser)]
#[command(name = "p2f", version, about = "PoE2 Foundry CLI & MCP server")]
struct Cli {}

fn main() {
    let _cli = Cli::parse();
}
