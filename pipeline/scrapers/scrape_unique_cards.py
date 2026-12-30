"""Build structured, offline unique item cards for the P2F compendium."""

from concurrent.futures import ThreadPoolExecutor
import json
from pathlib import Path
import subprocess
import time
from urllib.parse import quote, unquote

ROOT = Path(__file__).resolve().parent
CACHE = ROOT / "cache/item-pages"
OUT = ROOT / "output"
LOCALES = {"cn": "", "tw": "tw", "us": "en"}


def catalog(lang):
    return [
        json.loads(line)
        for line in (OUT / LOCALES[lang] / "uniques/poe2_uniques.jsonl")
        .read_text(encoding="utf-8")
        .splitlines()
    ]


def cached(lang, slug):
    return CACHE / lang / (quote(slug, safe="") + ".html")


def fetch(pair):
    lang, slug = pair
    path = cached(lang, slug)
    if path.exists():
        return
    url = "https://poe2db.tw/" + lang + "/" + quote(unquote(slug), safe="_-")
    time.sleep(0.35)
    result = subprocess.run(
        ["curl", "-fsSL", "--max-time", "20", "--retry", "1", url],
        stdout=subprocess.PIPE,
        check=False,
    )
    if result.returncode or b"UniquePopup" not in result.stdout:
        print("missing", lang, slug, flush=True)
        return
    path.write_bytes(result.stdout)


def download():
    for lang in LOCALES:
        (CACHE / lang).mkdir(exist_ok=True, parents=True)
    tasks = [(lang, r["slug"]) for lang in LOCALES for r in catalog(lang)]
    with ThreadPoolExecutor(max_workers=6) as pool:
        for i, _ in enumerate(pool.map(fetch, tasks)):
            if i % 100 == 0:
                print(i, len(tasks), flush=True)


def parse_card(path):
    from bs4 import BeautifulSoup

    markup = (
        path.read_text(encoding="utf-8")
        .split("newItemPopup UniquePopup", 1)[1]
        .split('<div class="itemboximage"', 1)[0]
    )
    popup = BeautifulSoup(
        '<div class="newItemPopup UniquePopup' + markup, "html.parser"
    )
    title = [t.get_text(strip=True) for t in popup.select(".itemHeader .lc")]
    rows = []

    def add(row):
        kind = next(iter(row.get("class", [])), "english")
        parts = []
        for node in row.children:
            if node.name == "img":
                continue
            if node.name == "br":
                parts.append(["br", ""])
                continue
            if node.name == "a" and "KeywordPopups" not in node.get("class", []):
                parts.append(
                    ["skill", node.get_text(), unquote(node["href"].split("/")[-1])]
                )
            elif node.name:
                parts.append([next(iter(node.get("class", [])), ""), node.get_text()])
            elif str(node).strip() or str(node) == " ":
                parts.append(["", str(node).strip("\n\r\t")])
        if parts:
            parts[0][1] = parts[0][1].lstrip()
            parts[-1][1] = parts[-1][1].rstrip()
        if kind == "separator" or parts:
            rows.append([kind, parts])

    for child in popup.select_one(".content").find_all(recursive=False):
        if "Stats" in child.get("class", []):
            for row in child.find_all(recursive=False):
                add(row)
        else:
            add(child)
    if len(title) != 2 or not rows:
        raise ValueError(path)
    return {"title": title, "rows": rows}


def build():
    for lang, prefix in LOCALES.items():
        cards = {r["slug"]: parse_card(cached(lang, r["slug"])) for r in catalog(lang)}
        target = OUT / prefix / "uniques/poe2_unique_cards.json"
        target.write_text(
            json.dumps(cards, ensure_ascii=False, separators=(",", ":")),
            encoding="utf-8",
        )
        print(lang, len(cards))


if __name__ == "__main__":
    import sys

    if "--fetch" in sys.argv:
        download()
    build()
