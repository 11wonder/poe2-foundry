"""Local equipment panel. Imported totals always win over base/estimated values."""
import re
from functools import lru_cache
from equipment_data import catalog

LABELS = {
    "Quality": "品质", "Armour": "护甲", "Evasion": "闪避值", "Energy Shield": "能量护盾",
    "Ward": "结界", "Block Chance": "格挡几率", "Physical Damage": "物理伤害",
    "Elemental Damage": "元素伤害", "Fire Damage": "火焰伤害", "Cold Damage": "冰霜伤害",
    "Lightning Damage": "闪电伤害", "Chaos Damage": "混沌伤害", "Critical Hit Chance": "暴击率",
    "Attacks per Second": "每秒攻击次数", "Weapon Range": "武器范围", "Spirit": "精魂",
    "Level": "等级", "Str": "力量", "Dex": "敏捷", "Int": "智慧",
}
KEYS = {label.casefold(): key for key, value in LABELS.items() for label in (key, value)}
KEYS.update({
    "levelreq": "Level", "evasion rating": "Evasion", "critical strike chance": "Critical Hit Chance",
    "strengthreq": "Str", "dexterityreq": "Dex", "intelligencereq": "Int",
    "intelligence": "Int", "dexterity": "Dex", "strength": "Str", "闪避": "Evasion",
    "能量護盾": "Energy Shield", "暴击几率": "Critical Hit Chance", "等級": "Level",
    "品質": "Quality", "護甲": "Armour", "es": "Energy Shield",
})
REQ = ("Level", "Str", "Dex", "Int")


def _add(dst, key, value):
    field = KEYS.get(key.strip().casefold())
    if not field:
        return
    value = re.sub(r"\s*\((?:augmented|已增强|已增幅)\)$", "", str(value).strip(), flags=re.I)
    if field in REQ:
        if value.isdigit() and 0 < int(value) <= 9999:
            dst[field] = int(value)
    elif field == "Quality":
        if re.fullmatch(r"[+-]?\d{1,3}%?", value):
            dst[field] = int(value.rstrip("%"))
    elif re.fullmatch(r"[\d+%., —–\-]+", value) and len(value) <= 65:
        dst[field] = value


def pob_stats(lines):
    """Parse imported PoB property lines, preserving exact displayed strings."""
    result = {}
    for line in lines or []:
        if not isinstance(line, str):
            continue
        key, sep, value = line.replace("：", ":").partition(":")
        if key.strip() == "Implicits":
            break
        if not sep:
            continue
        if key.strip() in ("Requires", "Requirements", "需求"):
            for part in re.split("[,，]", value):
                match = re.fullmatch(r"\s*(?:([\w]+)\s*:?\s*(\d+)|(\d+)\s*([^\d\s]+))\s*", part)
                if match:
                    _add(result, match[1] or match[4], match[2] or match[3])
        else:
            _add(result, key, value)
    return result


def wegame_stats(eq):
    """Parse WeGame properties/requirements; never infer a missing defence total."""
    result = {}
    for key in ("properties", "requirements"):
        for row in (eq or {}).get(key) or []:
            if not isinstance(row, dict):
                continue
            values = [str(v[0]) for v in row.get("values") or []
                      if isinstance(v, (list, tuple)) and v]
            if values:
                _add(result, str(row.get("name") or ""), ", ".join(values))
    return result


@lru_cache(maxsize=1)
def _bases():
    out = {}
    for base in catalog()["items"]:
        for field in ("name", "en", "slug"):
            if base.get(field):
                out[base["unique"], base[field].casefold()] = base
    return out


def _estimate(field, base, item, quality):
    """Estimate only simple local armour; return None rather than false precision."""
    if item.get("slot") not in ("Helm", "BodyArmour", "Gloves", "Boots", "Offhand", "Offhand2"):
        return None
    zh = LABELS[field]
    en = "Evasion Rating" if field == "Evasion" else field
    flat = increased = 0
    for group in ("implicits", "explicits", "enchants", "desecrated", "rune_mods"):
        for line in item.get(group) or []:
            if not isinstance(line, str):
                continue
            if re.match(r"^(Bonded|羁绊|绑定)[:：]", line, re.I):
                continue
            if zh not in line and field.lower() not in line.lower():
                continue
            match = re.fullmatch(rf"\+(\d+)\s*(?:{zh}(?:上限)?|最大{zh}|to (?:maximum )?{en})", line, re.I)
            if match:
                flat += int(match[1])
                continue
            match = re.fullmatch(rf"(?:该装备的)?{zh}提高\s*(\d+)%|(\d+)% increased {en}", line, re.I)
            if match:
                increased += int(match[1] or match[2])
                continue
            return None
    return ((base + flat) * (100 + increased) * (100 + quality) + 5000) // 10000


def panel(item, english=False):
    bases = _bases()
    unique = str(item.get("rarity") or "").lower() in ("unique", "暗金", "传奇", "傳奇")
    base = next((bases[unique, key.casefold()]
                 for key in (item.get("db_slug"), item.get("name"), item.get("base_type_en"), item.get("base_type"))
                 if isinstance(key, str) and key and (unique, key.casefold()) in bases), {})
    if unique and not base:
        base = bases.get((False, str(item.get("base_type_en") or item.get("base_type") or "").casefold()), {})
    raw = item.get("panel_values") if isinstance(item.get("panel_values"), dict) else {}
    props = {}
    for entry in base.get("properties") or []:
        name, _, value = str(entry).partition(":")
        _add(props, name, value)
    stats = []
    for key in LABELS:
        if key in REQ:
            continue
        value = raw.get(key)
        origin = "item"
        if key == "Quality" and value is not None:
            value = f"{value:+d}%"
        if value is None and key in props:
            value, origin = props[key], "base"
            if key in ("Armour", "Evasion", "Energy Shield") and "Quality" in raw and str(value).isdigit() and not unique:
                total = _estimate(key, int(value), item, raw["Quality"])
                if total is not None:
                    value, origin = total, "estimate"
        if value is not None:
            stats.append({"label": key if english else LABELS[key], "value": value, "origin": origin})
    requirements = []
    for key in REQ:
        value = raw.get(key) or base.get(key)
        if value:
            requirements.append({"label": key if english else LABELS[key], "value": value,
                                 "origin": "item" if key in raw else "base"})
    category = base.get("category", "")
    if english:
        category = {"Helm": "Helmet", "Gloves": "Gloves", "BodyArmour": "Body Armour", "Boots": "Boots",
                    "Amulet": "Amulet", "Ring": "Ring", "Ring2": "Ring", "Ring3": "Ring", "Belt": "Belt",
                    "Weapon": "Main hand", "Weapon2": "Main hand II", "Offhand": "Off hand",
                    "Offhand2": "Off hand II"}.get(item.get("slot"), item.get("slot", ""))
    return {"category": category, "stats": stats, "requirements": requirements}
