"""Server-side, lossless projection of editable numeric PoB2 item values.

Only :func:`project` output may cross the browser boundary.  Raw PoB text,
internal tags, unique IDs, and other source metadata stay on the server.
Modifier ids are positions in ``mods`` and are stable for an unchanged item.
"""
from __future__ import annotations

from dataclasses import dataclass
from decimal import Decimal, InvalidOperation, ROUND_HALF_EVEN
import re
from typing import Any, Dict, List, Optional, Tuple

import build_diagnosis as bd


_RARITY_RE = re.compile(r"Rarity:\s*(Normal|Magic|Rare|Unique|Relic)\s*\Z", re.I)
_NUMBER = r"[+-]?\d+(?:\.\d+)?"
_RANGE_TOKEN_RE = re.compile(r"\(\s*(" + _NUMBER + r")\s*[-—–]\s*(" + _NUMBER + r")\s*\)")
_NUMBER_TOKEN_RE = re.compile(_NUMBER)
_RANGE_TAG_RE = re.compile(r"\{range:([0-9.,]+)\}")
_TAG_RE = re.compile(r"\{[^{}]*\}")
_METADATA_PREFIXES = (
    "Item Level:", "Quality:", "Sockets:", "LevelReq:", "Implicits:",
    "Unique ID:", "Variant:", "Selected Variant:", "Prefix:", "Suffix:",
    "Crafted:", "Rune:", "Note:", "Requires ", "Has ", "Can be ",
)
_METADATA_LABEL_RE = re.compile(
    r"^(?:Item Level|Quality|Sockets|LevelReq|Implicits|Unique ID|Variant|"
    r"Selected Variant|Prefix|Suffix|Crafted|Rune|Note)\s*:",
    re.I,
)
_MAX_RAW_LENGTH = 65536
_MAX_LINES = 512
_MAX_CHANGES = 256
_MAX_ABS_VALUE = Decimal("1000000000000")
_MAX_DECIMAL_PLACES = 6
_SIMPLE_NUMERIC_PROPERTY_RE = re.compile(
    r"^(?:[+-]?\d+(?:\.\d+)?(?:%|\s+to\s+|%?\s+(?:increased|reduced|chance)\b)"
    r"|Adds\s+[+-]?\d+(?:\.\d+)?\s+to\s+[+-]?\d+(?:\.\d+)?\s+)",
    re.I,
)


@dataclass
class _Line:
    body: str
    ending: str


@dataclass
class _Field:
    value: Decimal
    minimum: Decimal
    maximum: Decimal
    step: Decimal
    start: int
    end: int
    tag: Optional[re.Match]
    ranged: bool
    ratio_index: int = 0

    def public(self) -> Dict[str, Any]:
        return {
            "value": _json_number(self.value),
            "min": _json_number(self.minimum),
            "max": _json_number(self.maximum),
            # Zero denotes a fixed, directly writable number, not a fake range.
            "step": _json_number(self.step),
        }


@dataclass
class _Mod:
    line_index: int
    text: str
    group: str
    fields: List[_Field]


@dataclass
class _Item:
    lines: List[_Line]
    name: str
    base: str
    rarity: str
    ilvl: int
    quality: int
    sockets_total: int
    socketed_runes: List[str]
    corrupted: bool
    mods: List[_Mod]
    mod_start: int
    newline: str


def _split_lines(raw: str) -> List[_Line]:
    result = []
    for line in raw.splitlines(keepends=True):
        if line.endswith("\r\n"):
            result.append(_Line(line[:-2], "\r\n"))
        elif line.endswith(("\r", "\n")):
            result.append(_Line(line[:-1], line[-1]))
        else:
            result.append(_Line(line, ""))
    return result


def _is_metadata(text: str) -> bool:
    return text.startswith(_METADATA_PREFIXES) or bool(_METADATA_LABEL_RE.match(text))


def _safe_label(text: str) -> str:
    text = text.strip()
    return "" if not text or _is_metadata(text) or _TAG_RE.search(text) else text


def _json_number(value: Decimal) -> Any:
    return int(value) if value == value.to_integral_value() else float(value)


def _decimal(value: Any, label: str) -> Decimal:
    if isinstance(value, bool) or not isinstance(value, (int, float, Decimal)):
        raise ValueError(f"{label} must be a finite number")
    try:
        number = Decimal(str(value))
    except (InvalidOperation, ValueError):
        raise ValueError(f"{label} must be a finite number") from None
    if not number.is_finite() or abs(number) > _MAX_ABS_VALUE:
        raise ValueError(f"{label} must be a finite number within the supported range")
    if number.as_tuple().exponent < -_MAX_DECIMAL_PLACES:
        raise ValueError(f"{label} supports at most {_MAX_DECIMAL_PLACES} decimal places")
    return number


def _format_decimal(value: Decimal) -> str:
    text = format(value, "f")
    if "." in text:
        text = text.rstrip("0").rstrip(".")
    return "0" if text in ("", "-0") else text


def _rounded(low: Decimal, high: Decimal, ratio: Decimal) -> Decimal:
    value = low + (high - low) * ratio
    places = max(-low.as_tuple().exponent, -high.as_tuple().exponent)
    return value.quantize(Decimal(1).scaleb(-places), rounding=ROUND_HALF_EVEN)


def _step_for(low: Decimal, high: Decimal) -> Decimal:
    places = max(-low.as_tuple().exponent, -high.as_tuple().exponent)
    return Decimal(1).scaleb(-places)


def _known_templates(db: Any) -> set:
    templates = set()
    for mod in getattr(db, "mods", []) or []:
        if isinstance(mod, dict) and isinstance(mod.get("text"), str):
            templates.add(bd._norm_mod_template(mod["text"]))
    trans = bd._get_en_zh_translator(db)
    for text in list((trans.get("mods") or {}).keys()) + list((trans.get("mods_zh_en") or {}).keys()):
        if isinstance(text, str):
            templates.add(bd._norm_mod_template(text))
    return templates


def _localized_name(records: Any, raw: str) -> str:
    if not raw:
        return ""
    needle = raw.casefold()
    for record in records or []:
        if not isinstance(record, dict):
            continue
        english = str(record.get("name_en") or record.get("english_name") or "")
        chinese = str(record.get("name") or "")
        if english.casefold() == needle or chinese == raw:
            value = chinese or english or raw
            return _safe_label(value)
    return _safe_label(raw)


def _fields_for_line(body: str) -> Tuple[List[_Field], bool]:
    """Return safely located fields and whether this looks like a numeric mod.

    Numbers inside tags are never tokenized.  Every range ratio must map to
    exactly one parenthesized range, in order; ambiguous lines stay read-only.
    """
    ranges = list(_RANGE_TOKEN_RE.finditer(body))
    tags = list(_RANGE_TAG_RE.finditer(body))
    if ranges and not tags:
        return [], False
    ratios: List[Tuple[re.Match, int, Decimal]] = []
    for tag in tags:
        parts = [p for p in tag.group(1).split(",") if p.strip()]
        if not parts:
            return [], False
        for index, part in enumerate(parts):
            try:
                ratio = Decimal(part)
            except InvalidOperation:
                return [], False
            if not ratio.is_finite() or not Decimal(0) <= ratio <= Decimal(1):
                return [], False
            ratios.append((tag, index, ratio))
    if len(ratios) != len(ranges):
        return [], False

    # Replace ranges first so their endpoints cannot become separate fields.
    masked = _RANGE_TOKEN_RE.sub(lambda m: "\x00" * (m.end() - m.start()), body)
    masked = _RANGE_TAG_RE.sub(lambda m: "\x00" * (m.end() - m.start()), masked)
    direct = list(_NUMBER_TOKEN_RE.finditer(masked))
    fields: List[_Field] = []
    for match, (tag, ratio_index, ratio) in zip(ranges, ratios):
        try:
            low, high = Decimal(match.group(1)), Decimal(match.group(2))
        except InvalidOperation:
            return [], False
        if low > high:
            return [], False
        value = _rounded(low, high, ratio)
        fields.append(_Field(value, low, high, _step_for(low, high), match.start(), match.end(), tag, True, ratio_index))
    for match in direct:
        try:
            value = Decimal(match.group())
        except InvalidOperation:
            continue
        fields.append(_Field(value, value, value, Decimal(0), match.start(), match.end(), None, False))
    fields.sort(key=lambda field: field.start)
    return fields, bool(fields)


def _parse(raw: str, db: Any) -> _Item:
    if not isinstance(raw, str):
        raise ValueError("raw must be a string")
    if not raw or len(raw) > _MAX_RAW_LENGTH:
        raise ValueError("raw item text is empty or too large")
    if any((ord(ch) < 32 and ch not in "\r\n\t") or 0xD800 <= ord(ch) <= 0xDFFF for ch in raw):
        raise ValueError("raw item text contains invalid control characters")
    lines = _split_lines(raw)
    if len(lines) > _MAX_LINES:
        raise ValueError("raw item text has too many lines")
    stripped = [line.body.strip() for line in lines]
    first = next((i for i, line in enumerate(stripped) if line), None)
    if first is None or not _RARITY_RE.fullmatch(stripped[first]):
        raise ValueError("raw item text must start with a PoB2 Rarity line")
    rarity = bd._normalize_rarity(_RARITY_RE.fullmatch(stripped[first]).group(1))

    name = base = ""
    cursor = first + 1
    while cursor < len(lines) and not stripped[cursor]:
        cursor += 1
    if cursor < len(lines):
        header = stripped[cursor]
        cursor += 1
        if _is_metadata(header):
            raise ValueError("raw item text is missing its item name or base")
        if cursor < len(lines) and rarity in ("Rare", "Unique") and not _is_metadata(stripped[cursor]) and not stripped[cursor].startswith("{"):
            name, base = header, stripped[cursor]
            cursor += 1
        else:
            name = base = header
    else:
        raise ValueError("raw item text is incomplete")

    ilvl = quality = sockets_total = 0
    runes: List[str] = []
    corrupted = False
    mod_start = len(lines)
    for i in range(cursor, len(lines)):
        line = stripped[i]
        if line.startswith("Item Level:"):
            try:
                ilvl = int(line.split(":", 1)[1].strip())
            except ValueError:
                raise ValueError("invalid Item Level") from None
        elif line.startswith("Quality:"):
            match = re.search(r"(" + _NUMBER + r")\s*%?", line.split(":", 1)[1])
            if not match:
                raise ValueError("invalid Quality")
            try:
                quality = int(Decimal(match.group(1)))
            except InvalidOperation:
                raise ValueError("invalid Quality") from None
        elif line.startswith("Sockets:"):
            sockets_total = len(re.findall(r"[SRGBW]", line.split(":", 1)[1]))
        elif line.startswith("Rune:") and line.split(":", 1)[1].strip():
            rune = _safe_label(line.split(":", 1)[1])
            if rune:
                runes.append(rune)
        elif line == "Corrupted":
            corrupted = True
        elif line.startswith("Implicits:"):
            mod_start = i + 1
            break

    trans = bd._get_en_zh_translator(db)
    known = _known_templates(db)
    mods: List[_Mod] = []
    implicit_remaining = 0
    try:
        implicit_remaining = int(stripped[mod_start - 1].split(":", 1)[1].strip()) if mod_start else 0
    except (ValueError, IndexError):
        implicit_remaining = 0
    for i in range(mod_start, len(lines)):
        original = lines[i].body.strip()
        if not original:
            continue
        if original == "Corrupted":
            corrupted = True
            continue
        if _is_metadata(original):
            if original.startswith("Item Level:"):
                try:
                    ilvl = int(original.split(":", 1)[1].strip())
                except ValueError:
                    raise ValueError("invalid Item Level") from None
            elif original.startswith("Quality:"):
                match = re.search(r"(" + _NUMBER + r")\s*%?", original.split(":", 1)[1])
                if not match:
                    raise ValueError("invalid Quality")
                try:
                    quality = int(Decimal(match.group(1)))
                except InvalidOperation:
                    raise ValueError("invalid Quality") from None
            elif original.startswith("Sockets:"):
                sockets_total = len(re.findall(r"[SRGBW]", original.split(":", 1)[1]))
            elif original.startswith("Rune:"):
                rune = original.split(":", 1)[1].strip()
                rune = _safe_label(rune)
                if rune:
                    runes.append(rune)
            continue
        fields, numeric = _fields_for_line(original)
        template_text = _TAG_RE.sub('', original).strip()
        visible = bd._resolve_pob_ranges(original).strip()
        text = visible if getattr(db, 'lang', 'zh') == 'en' else bd._translate_mod_en_to_zh(visible, trans)
        if implicit_remaining > 0:
            group = "implicits"
            implicit_remaining -= 1
        else:
            group = "explicits"
        if visible.startswith(("Grants Skill:", "获得技能")):
            group = "granted_skills"
        elif "{rune}" in original:
            group = "rune_mods"
        elif "{desecrated}" in original:
            group = "desecrated"
        elif "{enchant}" in original or visible.startswith(("Allocates ", "配置 ")):
            group = "enchants"
        # Numeric editing is allowed only for a canonical template with the
        # exact same arity.  Notes, skill levels, and prose remain read-only.
        editable = not visible.startswith(("Grants Skill:", "获得技能", "Allocates ", "配置 "))
        template = bd._norm_mod_template(visible)
        canonical = template in known or bool(_SIMPLE_NUMERIC_PROPERTY_RE.match(template_text))
        if numeric and (not editable or not canonical or len(fields) != template.count("#")):
            fields = []
        mods.append(_Mod(i, text, group, fields))

    newline = "\r\n" if any(line.ending == "\r\n" for line in lines) else "\n"
    return _Item(
        lines=lines,
        name=_localized_name(getattr(db, "uniques", []), name),
        base=_localized_name(getattr(db, "bases", []), base),
        rarity=rarity,
        ilvl=ilvl,
        quality=quality,
        sockets_total=sockets_total,
        socketed_runes=runes,
        corrupted=corrupted,
        mods=mods,
        mod_start=mod_start,
        newline=newline,
    )


def project(raw: str, db: Any) -> Dict[str, Any]:
    """Project a server-held item into the public numeric-editing contract."""
    item = _parse(raw, db)
    return {
        "name": item.name,
        "base": item.base,
        "rarity": item.rarity,
        "ilvl": item.ilvl,
        "quality": item.quality,
        "sockets_total": item.sockets_total,
        "socketed_runes": list(item.socketed_runes),
        "corrupted": item.corrupted,
        "mods": [
            {"id": index, "text": mod.text, "field": mod.group,
             "fields": [field.public() for field in mod.fields]}
            for index, mod in enumerate(item.mods)
        ],
    }


def _replace_range_tag(line: str, field: _Field, ratio: Decimal) -> str:
    assert field.tag is not None
    parts = field.tag.group(1).split(",")
    parts[field.ratio_index] = _format_decimal(ratio)
    return line[:field.tag.start()] + "{range:" + ",".join(parts) + "}" + line[field.tag.end():]


def _replace_direct(line: str, field: _Field, value: Decimal) -> str:
    prefix = "+" if line[field.start:field.start + 1] == "+" and value >= 0 else ""
    return line[:field.start] + prefix + _format_decimal(value) + line[field.end:]


def _direct_range(line: str, field: _Field, value: Decimal) -> str:
    if field.tag is not None and "," in field.tag.group(1):
        raise ValueError("this range value cannot be represented exactly without changing another value")
    replacement = _format_decimal(value)
    # Replace from right to left when both the range and its tag are removed.
    if field.tag is not None and field.tag.start() > field.end:
        line = line[:field.tag.start()] + line[field.tag.end():]
    line = line[:field.start] + replacement + line[field.end:]
    if field.tag is not None and field.tag.start() < field.start:
        line = line[:field.tag.start()] + line[field.tag.end():]
    return line


def _edit_quality(item: _Item, quality: int) -> None:
    for i, line in enumerate(item.lines):
        if line.body.strip().startswith("Quality:"):
            item.lines[i] = _Line("Quality: +" + str(quality) + "%", line.ending)
            return
    insertion = item.mod_start
    for i in range(item.mod_start):
        if item.lines[i].body.strip().startswith("Item Level:"):
            insertion = i + 1
            break
    item.lines.insert(insertion, _Line("Quality: +" + str(quality) + "%", item.newline))
    item.mod_start += 1
    for mod in item.mods:
        if mod.line_index >= insertion:
            mod.line_index += 1


def edit(raw: str, quality: Optional[int], changes: List[Dict[str, Any]], db: Any = None) -> str:
    """Apply validated projected values to the server-held raw item text.

    Range values edit their associated ``{range:...}`` ratio in place.  A
    fixed number is directly replaced.  If rounding makes a requested range
    value unrepresentable, only that range and its own tag are replaced by
    the exact value.  Every other line remains byte-for-byte unchanged.
    """
    if quality is not None and (isinstance(quality, bool) or not isinstance(quality, int) or not 0 <= quality <= 100):
        raise ValueError("quality must be an integer from 0 to 100 or None")
    if not isinstance(changes, list) or len(changes) > _MAX_CHANGES:
        raise ValueError("changes must be a bounded list")
    item = _parse(raw, db)
    seen = set()
    for change in changes:
        if not isinstance(change, dict) or set(change) != {"id", "values"}:
            raise ValueError("each change must contain exactly id and values")
        mod_id, values = change["id"], change["values"]
        if isinstance(mod_id, bool) or not isinstance(mod_id, int) or not 0 <= mod_id < len(item.mods):
            raise ValueError("unknown or invalid mod id")
        if mod_id in seen:
            raise ValueError("duplicate mod id")
        seen.add(mod_id)
        if not isinstance(values, list) or len(values) != len(item.mods[mod_id].fields):
            raise ValueError("values must match the projected field count")
        if not values:
            raise ValueError("read-only mods cannot be edited")
        parsed_values = [_decimal(value, "field value") for value in values]
        line_index = item.mods[mod_id].line_index
        line = item.lines[line_index]
        body = line.body
        # Reparse after each edit so offsets and field order remain exact.
        current_mods = _parse("\n".join(part.body for part in item.lines), db).mods
        current_fields = current_mods[mod_id].fields
        for field_index, value in enumerate(parsed_values):
            old_field = current_fields[field_index]
            if value == old_field.value:
                continue
            if (old_field.value > 0 and value <= 0) or (old_field.value < 0 and value >= 0):
                raise ValueError("field value must keep its original sign")
            if old_field.ranged:
                if not old_field.minimum <= value <= old_field.maximum:
                    raise ValueError("range value is outside the original roll range")
                if old_field.maximum == old_field.minimum:
                    body = _direct_range(body, old_field, value)
                else:
                    ratio = (value - old_field.minimum) / (old_field.maximum - old_field.minimum)
                    if _rounded(old_field.minimum, old_field.maximum, ratio) == value:
                        body = _replace_range_tag(body, old_field, ratio)
                    else:
                        body = _direct_range(body, old_field, value)
            else:
                body = _replace_direct(body, old_field, value)
            # A direct fixed replacement can change field positions only at
            # this point; later fields still refer to the updated body.
            if field_index + 1 < len(current_fields):
                updated = _parse("\n".join(
                    (body if j == line_index else item.lines[j].body)
                    for j in range(len(item.lines))
                ), db).mods[mod_id].fields
                current_fields = updated
        item.lines[line_index] = _Line(body, line.ending)
    if quality is not None:
        _edit_quality(item, quality)
    return "".join(line.body + line.ending for line in item.lines)
