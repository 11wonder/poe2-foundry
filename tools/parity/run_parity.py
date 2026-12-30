#!/usr/bin/env python3
"""Verify differential golden fixtures and run Rust `p2f-parity` tests."""
from __future__ import annotations

import argparse
import json
import subprocess
import sys
from pathlib import Path

DEFAULT_GOLDENS = Path(__file__).resolve().parent / "goldens"
REPO_ROOT = Path(__file__).resolve().parents[2]


def validate_goldens(goldens_dir: Path) -> int:
    manifest_path = goldens_dir / "manifest.json"
    if not manifest_path.is_file():
        print(f"[parity] ERROR: missing {manifest_path}", file=sys.stderr)
        return 1
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    files = manifest.get("files") or []
    print(f"[parity] manifest upstream_sha={manifest.get('upstream_sha')} data_version={manifest.get('data_version')} files={len(files)}")
    for name in files:
        p = goldens_dir / name
        if not p.is_file():
            print(f"[parity] ERROR: missing fixture {p}", file=sys.stderr)
            return 1
        json.loads(p.read_text(encoding="utf-8"))
        print(f"  OK {name:28s} ({p.stat().st_size:,} bytes)")
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description="Run PoE2 Foundry differential parity checks.")
    parser.add_argument("--goldens", type=Path, default=DEFAULT_GOLDENS)
    parser.add_argument("--module", type=str, default=None, help="Optional p2f-parity test filter")
    parser.add_argument("--validate-only", action="store_true", help="Only validate golden JSON structure")
    args = parser.parse_args()

    rc = validate_goldens(args.goldens.resolve())
    if rc != 0 or args.validate_only:
        return rc

    cmd = ["cargo", "test", "-p", "p2f-parity"]
    if args.module:
        cmd.extend(["--", args.module])
    print(f"[parity] running: {' '.join(cmd)}")
    proc = subprocess.run(cmd, cwd=str(REPO_ROOT))
    return proc.returncode


if __name__ == "__main__":
    sys.exit(main())
