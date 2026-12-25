#!/usr/bin/env python3
"""Collect public PoE2DB rune, soul-core and idol icons without user data."""
from __future__ import annotations

import html
import json
import re
import time
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
ASSETS = ROOT / "assets"
SOURCES = (
    ("https://poe2db.tw/us/Runes", ""),
    ("https://poe2db.tw/us/Soul_Core", "/Currency/SoulCores/"),
    ("https://poe2db.tw/us/Idol", "/Currency/TormentedSpiritSocketables/"),
)
HEADERS = {"User-Agent": "Mozilla/5.0 (compatible; PoE2Foundry asset collector)"}


def get(url: str) -> bytes:
    with urllib.request.urlopen(urllib.request.Request(url, headers=HEADERS), timeout=15) as response:
        return response.read()


def text(value: str) -> str:
    return re.sub(r"\s+", " ", html.unescape(re.sub(r"<[^>]+>", " ", value))).strip()


def cards(page: str, image_fragment: str):
    starts = [match.start() for match in re.finditer(r'<div class="col">', page)]
    for index, start in enumerate(starts):
        end = starts[index + 1] if index + 1 < len(starts) else len(page)
        block = page[start:end]
        image = re.search(r'<img[^>]+src="([^"]+)"', block)
        name = re.search(
            r'<a class="[^"]*whiteitem[^"]*SoulCore[^"]*"[^>]*href="([^"]+)"[^>]*>([^<]*)</a>',
            block,
        )
        if not image or not name or image_fragment not in image.group(1):
            continue
        href, label = name.group(1), text(name.group(2))
        if not href or not label:
            continue
        description = text(block[name.end():])[:1200]
        yield href, label, image.group(1), description


def main() -> None:
    ASSETS.mkdir(parents=True, exist_ok=True)
    index = ASSETS / "affix-runes.json"
    records = json.loads(index.read_text(encoding="utf-8")) if index.exists() else {}
    if not isinstance(records, dict):
        raise ValueError("existing affix-runes.json is not an object")
    failures = []
    seen = set(records)
    for page_url, image_fragment in SOURCES:
        page = get(page_url).decode("utf-8", "replace")
        for href, label, image_url, description in cards(page, image_fragment):
            if label in seen:
                continue
            seen.add(label)
            slug = re.sub(r"[^A-Za-z0-9_-]+", "_", href).strip("_")
            filename = f"socket-{slug}.webp"
            try:
                target = ASSETS / filename
                data = target.read_bytes() if target.exists() else b""
                if len(data) < 12 or data[:4] != b"RIFF" or data[8:12] != b"WEBP":
                    data = get(image_url)
                    if len(data) < 12 or data[:4] != b"RIFF" or data[8:12] != b"WEBP":
                        raise ValueError("not a WebP image")
                    target.write_bytes(data)
                records[label] = {
                    "icon": f"/assets/{filename}",
                    "description": description,
                    "url": f"https://poe2db.tw/us/{href}",
                }
                print(f"OK {label} -> {filename}")
            except Exception as exc:
                failures.append((label, str(exc)))
                print(f"SKIP {label}: {exc}")
            time.sleep(0.08)
        time.sleep(0.2)
    index.write_text(
        json.dumps(records, ensure_ascii=False, indent=2, sort_keys=True) + "\n",
        encoding="utf-8",
    )
    print(f"Wrote {len(records)} records; {len(failures)} failures")


if __name__ == "__main__":
    main()
