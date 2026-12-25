#!/usr/bin/env python3
"""Collect public PoE2DB essence/alloy icons and descriptions (stdlib only).

Reads only the tracked English modifier dataset and public poe2db.tw pages.
Downloads are sequential and rate-limited; no credentials or user data are used.
"""
from __future__ import annotations

import argparse
import hashlib
import html
from html.parser import HTMLParser
import json
from pathlib import Path
import re
import time
import urllib.parse
import urllib.request

ROOT = Path(__file__).resolve().parents[1]
MODS = ROOT / "output" / "en" / "poe2_mods.jsonl"
OUTPUT = ROOT / "assets" / "affix-crafts.json"
ICON_DIR = ROOT / "assets"
BASE = "https://poe2db.tw"
ESSENCES = BASE + "/us/Essence"
ALLOYS = BASE + "/us/Alloy"
USER_AGENT = "P2F-public-icon-collector/1.0 (+local offline dataset)"
REQUIRED = {
    "Greater Essence of the Infinite",
    "Greater Essence of Sorcery",
    "Transcendent Alloy",
}
VOID = {"area", "base", "br", "col", "embed", "hr", "img", "input", "link",
        "meta", "param", "source", "track", "wbr"}


class Node:
    def __init__(self, tag="document", attrs=None, parent=None):
        self.tag = tag
        self.attrs = dict(attrs or {})
        self.parent = parent
        self.children = []

    def walk(self):
        yield self
        for child in self.children:
            if isinstance(child, Node):
                yield from child.walk()

    def text(self):
        return " ".join(" ".join(c.text() if isinstance(c, Node) else c
                                 for c in self.children).split())


class Tree(HTMLParser):
    def __init__(self, source):
        super().__init__(convert_charrefs=True)
        self.root = Node()
        self.stack = [self.root]
        self.feed(source)
        self.close()

    def handle_starttag(self, tag, attrs):
        node = Node(tag, attrs, self.stack[-1])
        self.stack[-1].children.append(node)
        if tag not in VOID:
            self.stack.append(node)

    def handle_startendtag(self, tag, attrs):
        self.stack[-1].children.append(Node(tag, attrs, self.stack[-1]))

    def handle_endtag(self, tag):
        for index in range(len(self.stack) - 1, 0, -1):
            if self.stack[index].tag == tag:
                del self.stack[index:]
                return

    def handle_data(self, data):
        self.stack[-1].children.append(data)


def fetch(url, timeout, delay):
    time.sleep(delay)
    request = urllib.request.Request(url, headers={
        "User-Agent": USER_AGENT,
        "Accept": "text/html,application/xhtml+xml,image/webp;q=0.9,*/*;q=0.5",
    })
    with urllib.request.urlopen(request, timeout=timeout) as response:
        data = response.read(12 * 1024 * 1024 + 1)
        if len(data) > 12 * 1024 * 1024:
            raise ValueError("public response exceeds 12 MiB")
        return data


def closest(node, tag, class_name=None):
    current = node.parent
    while current and current.tag != "document":
        if current.tag == tag and (not class_name or class_name in current.attrs.get("class", "").split()):
            return current
        current = current.parent
    return None


def unique_text(nodes):
    out = []
    for node in nodes:
        value = node.text()
        if value and value not in out:
            out.append(value)
    return out


def essence_entries(source):
    tree = Tree(source)
    entries = {}
    for link in tree.root.walk():
        if link.tag != "a" or "Essence" not in link.attrs.get("href", ""):
            continue
        name = link.text()
        if "Essence" not in name:
            continue
        images = [child for child in link.walk() if child.tag == "img" and child.attrs.get("src")]
        if not images:
            continue
        card = closest(link, "div", "col") or closest(link, "div")
        mods = [] if card is None else [n for n in card.walk() if "explicitMod" in n.attrs.get("class", "").split()]
        entries[name] = {
            "icon": images[0].attrs["src"],
            "description": "\n".join(unique_text(mods)),
            "url": BASE + "/us/" + urllib.parse.quote(link.attrs["href"].replace(" ", "_")),
        }
    return entries


def alloy_links(source):
    tree = Tree(source)
    entries = {}
    for link in tree.root.walk():
        if link.tag != "a" or not link.attrs.get("href", "").endswith("_Alloy") and not link.attrs.get("href", "").endswith("Alloys_Alloy"):
            continue
        name = link.text()
        if "Alloy" not in name:
            continue
        images = [child for child in link.walk() if child.tag == "img" and child.attrs.get("src")]
        if images:
            entries[name] = {"icon": images[0].attrs["src"], "url": BASE + "/us/" + urllib.parse.quote(link.attrs["href"])}
    return entries


def page_description(source):
    tree = Tree(source)
    mods = [n for n in tree.root.walk() if "explicitMod" in n.attrs.get("class", "").split()]
    return "\n".join(unique_text(mods))


def icon_filename(name):
    slug = re.sub(r"[^a-z0-9]+", "-", name.lower()).strip("-")
    return "craft-" + slug + ".webp"


def collect(delay, timeout, reuse_icons=False):
    names = set()
    with MODS.open(encoding="utf-8") as handle:
        for line in handle:
            row = json.loads(line)
            if row.get("source_key") in ("essence", "perfect_essence") and row.get("name"):
                names.add(row["name"])
    entries = essence_entries(fetch(ESSENCES, timeout, delay).decode("utf-8"))
    entries.update(alloy_links(fetch(ALLOYS, timeout, delay).decode("utf-8")))
    selected = {name: entries[name] for name in sorted(names) if name in entries}
    missing = sorted(names - set(selected))
    for name in sorted(REQUIRED - set(selected)):
        if name in entries:
            selected[name] = entries[name]
        else:
            missing.append(name)
    result = {}
    failures = {}
    for name, entry in sorted(selected.items()):
        try:
            if name in {n for n in names if "Alloy" in n}:
                detail = fetch(entry["url"], timeout, delay).decode("utf-8")
                entry["description"] = page_description(detail)
            filename = icon_filename(name)
            destination = ICON_DIR / filename
            image = destination.read_bytes() if reuse_icons and destination.is_file() else b""
            if image and image.startswith(b"RIFF") and image[8:12] == b"WEBP":
                print("REUSE", name, len(image), flush=True)
            else:
                image = fetch(entry["icon"], timeout, delay)
                if not image.startswith(b"RIFF") or image[8:12] != b"WEBP":
                    raise ValueError("icon is not a WebP image")
                destination.write_bytes(image)
            result[name] = {
                "icon": "/assets/" + filename,
                "description": entry.get("description", ""),
                "url": entry["url"],
            }
            print("OK", name, len(image), hashlib.sha256(image).hexdigest()[:12], flush=True)
        except Exception as exc:
            failures[name] = str(exc)
            print("SKIP", name, str(exc)[:160], flush=True)
    OUTPUT.write_text(json.dumps(result, ensure_ascii=False, indent=2, sort_keys=True) + "\n", encoding="utf-8")
    print("Wrote", len(result), "entries to", OUTPUT)
    print("Missing:", ", ".join(sorted(set(missing))) or "none")
    print("Failures:", ", ".join(sorted(failures)) or "none")
    return 1 if REQUIRED - set(result) else 0


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--delay", type=float, default=0.15, help="seconds between public requests")
    parser.add_argument("--timeout", type=float, default=20, help="per-request timeout")
    parser.add_argument("--reuse-icons", action="store_true", help="reuse valid local WebP files while refreshing metadata")
    args = parser.parse_args()
    if args.delay < 0 or args.timeout <= 0:
        parser.error("delay must be non-negative and timeout must be positive")
    return collect(args.delay, args.timeout, args.reuse_icons)


if __name__ == "__main__":
    raise SystemExit(main())
