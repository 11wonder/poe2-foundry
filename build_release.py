#!/usr/bin/env python3
"""Build a slim, production-verified PoE2-Foundry-vX.Y.Z-all-in-one.zip release archive.

Excludes non-runtime bloat (README/tutorial screenshots, cover artwork, raw scraper
tree dumps, redundant markdown mirrors, scraper scripts, tests, and untracked drafts),
then runs updater._stage() preflight verification on the resulting ZIP.
"""
from __future__ import annotations

import argparse
import hashlib
import subprocess
import tempfile
import zipfile
from pathlib import Path

import updater

ROOT = Path(__file__).resolve().parent

EXCLUDE_PREFIXES = (
    ".git/",
    ".p2f/",
    ".ruff_cache/",
    "__pycache__/",
    "assets/screenshots/",
    "cache/",
    "dist/",
    "projects/",
    "promo-video/",
    "tests/",
    "ui-studies/",
    "userdata/",
    "video/",
    "output/ascendancies/md/",
    "output/bases/md/",
    "output/liquid_emotions/md/",
    "output/skills/md/",
    "output/uniques/md/",
)

EXCLUDE_EXACT = {
    ".DS_Store",
    ".gitattributes",
    ".gitignore",
    "HANDOFF.md",
    "build_release.py",
    "assets/poe2-foundry-banner.jpg",
    "assets/poe2-foundry-readme-banner.jpg",
    "output/README.md",
    "output/ascendancies/reference_1.0.json",
    "output/bases/README.md",
    "output/bases/cn_overlay.json",
    "output/bases/vaal_enchants.md",
    "output/bosses/bosses.md",
    "output/crafting/poe2_crafting.md",
    "output/keywords/poe2_keywords.md",
    "output/liquid_emotions/cn_overlay.json",
    "output/mods_cn_overlay.json",
    "output/monsters/monster_mods.md",
    "output/passive_tree/ggg_en_to_cn_dict.json",
    "output/passive_tree/t2s_chars.json",
    "output/passive_tree/t2s_phrases.json",
    "output/skills/README.md",
    "output/skills/cn_overlay.json",
    "output/tw/fallback.json",
    "output/uniques/README.md",
    "output/uniques/cn_overlay.json",
    "output/uniques/patch_0_4.json",
}


def should_include(rel: str) -> bool:
    if not rel or rel in EXCLUDE_EXACT:
        return False
    if any(rel.startswith(p) for p in EXCLUDE_PREFIXES):
        return False
    name = rel.rsplit("/", 1)[-1]
    if name in (".DS_Store", "Thumbs.db") or name.endswith((".pyc", ".pyo", ".docx")):
        return False
    if rel.startswith("scrape_") and rel.endswith(".py"):
        return False
    if rel.startswith("assets/cover-"):
        return False
    if rel.startswith("output/passive_tree/") and (
        name.startswith(("raw_", "tm_"))
    ):
        return False
    if rel.startswith("output/md/") and name != "00_词缀数据说明.md":
        return False
    return True


def collect_release_files() -> list[str]:
    raw_out = subprocess.check_output(
        ["git", "ls-files", "-z"], cwd=ROOT
    ).decode("utf-8")
    tracked = [p for p in raw_out.split("\0") if p]
    candidates = set(tracked)
    # Ensure runtime-required generated artifacts are included even before commit
    for must in (
        "output/passive_tree/ninja_passive_ids.json",
        "output/timeless/poe2_timeless_meta.json",
        "output/tw/aliases.json",
        "output/tw/tools.json",
    ):
        if (ROOT / must).is_file():
            candidates.add(must)
    return sorted(
        rel for rel in candidates
        if should_include(rel) and (ROOT / rel).is_file()
    )


def build_release(version: str | None = None, verify: bool = True) -> Path:
    ver = (version or updater.get_local_version()).strip().lstrip("vV")
    tag = f"v{ver}"
    prefix = f"PoE2-Foundry-{tag}"
    out_dir = ROOT / "dist"
    out_dir.mkdir(parents=True, exist_ok=True)
    out_zip = out_dir / f"{prefix}-all-in-one.zip"

    files = collect_release_files()
    raw_total = 0
    with zipfile.ZipFile(
        out_zip, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=9
    ) as zf:
        for rel in files:
            src = ROOT / rel
            raw_total += src.stat().st_size
            zf.write(src, arcname=f"{prefix}/{rel}")

    digest = hashlib.sha256(out_zip.read_bytes()).hexdigest()
    comp_mb = out_zip.stat().st_size / 1048576
    raw_mb = raw_total / 1048576
    print(f"Built {out_zip.name}: {len(files)} files, {comp_mb:.2f} MB compressed ({raw_mb:.2f} MB uncompressed)")
    print(f"SHA-256: sha256:{digest}")

    if verify:
        with tempfile.TemporaryDirectory(prefix="p2f-verify-") as tmp:
            updater._stage(out_zip, Path(tmp) / "stage", ver)
        print("Updater preflight (_stage + zh/en/tw + timeless boot check): PASSED")

    return out_zip


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--version", default="", help="Override target x.y.z version")
    parser.add_argument("--no-verify", action="store_true", help="Skip updater._stage verification")
    args = parser.parse_args()
    build_release(version=args.version or None, verify=not args.no_verify)


if __name__ == "__main__":
    main()
