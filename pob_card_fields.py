"""Pure PoB2 build-card field access using only :mod:`xml.etree.ElementTree`.

The functions operate on the active item/skill sets only.  Item definitions are
shared in PoB files, so editing an item referenced by more than one slot first
clones that definition and moves only the selected slot to the clone.
"""
from __future__ import annotations

import copy
import re
import xml.etree.ElementTree as ET
from typing import Dict, List, Optional, Tuple


# PoE2's ordinary equipment slots.  Existing slots outside this list (for
# example jewel sockets) are retained and returned in document order.
_STANDARD_SLOTS = (
    "Weapon 1",
    "Weapon 2",
    "Helmet",
    "Body Armour",
    "Gloves",
    "Boots",
    "Amulet",
    "Ring 1",
    "Ring 2",
    "Belt",
    "Weapon 1 Swap",
    "Weapon 2 Swap",
    "Weapon 1 Set 3",
    "Weapon 2 Set 3",
    "Flask 1",
    "Flask 2",
    "Charm 1",
    "Charm 2",
    "Charm 3",
)
_SQUIRE_SKILLS = {"召唤侍从", "召喚侍從", "Summon Squire", "SquireCompanionPlayer"}
_RARITY_RE = re.compile(r"Rarity:\s*(NORMAL|MAGIC|RARE|UNIQUE)\s*\Z", re.IGNORECASE)
_INTEGER_RE = re.compile(r"[0-9]+\Z")
_BAD_XML_CHARS_RE = re.compile("[\x00-\x08\x0b\x0c\x0e-\x1f\ud800-\udfff]")


def _error(message: str) -> ValueError:
    # All validation failures expose both languages, including callers that
    # only catch ValueError at an API boundary.
    chinese = "输入或 XML 结构无效"
    translations = (
        ("Invalid integer attribute", "整数属性无效"),
        ("Attribute out of range", "属性超出范围"),
        ("Invalid boolean attribute", "布尔属性无效"),
        ("Expected exactly one", "元素数量必须恰好为一个"),
        ("Expected at most one", "元素数量最多只能有一个"),
        ("is missing its id", "缺少 id"),
        ("Duplicate ItemSet id", "ItemSet 的 id 重复"),
        ("Duplicate SkillSet id", "SkillSet 的 id 重复"),
        ("Duplicate Item id", "Item 的 id 重复"),
        ("Slot is missing", "槽位缺少名称"),
        ("Duplicate slot", "当前物品套组的槽位重复"),
        ("Slot references a missing Item", "槽位引用了不存在的物品"),
        ("Gem is missing its name", "宝石缺少名称"),
        ("PathOfBuilding root", "根元素无效"),
        ("Character level", "角色等级无效"),
        ("Item text must be a string", "物品文本必须是字符串"),
        ("invalid XML characters", "物品文本包含无效的 XML 字符"),
        ("must start with a PoB2 Rarity line", "物品文本必须以 PoB2 的 Rarity 行开头"),
        ("Item text is incomplete", "物品文本不完整"),
        ("more than one Rarity line", "物品文本包含多个 Rarity 行"),
        ("Operation must be an object", "操作必须是对象"),
        ("Unsupported operation kind", "不支持的操作类型"),
        ("Invalid fields for operation", "操作字段无效"),
        ("Unknown or invalid slot name", "槽位名称未知或无效"),
        ("Item definition must contain text only", "物品定义只能包含文本"),
        ("Items element is required for item edits", "编辑物品需要 Items 元素"),
        ("Skills element is required for gem edits", "编辑宝石需要 Skills 元素"),
        ("Skill group index out of range", "技能组索引超出范围"),
        ("Gem index out of range", "宝石索引超出范围"),
        ("Gem level must be a positive integer", "宝石等级必须是正整数"),
        ("Gem quality must be a non-negative integer", "宝石品质必须是非负整数"),
        ("Gem enabled must be a boolean", "宝石启用状态必须是布尔值"),
        ("Active ItemSet does not exist", "当前物品套组不存在"),
        ("Active SkillSet does not exist", "当前技能套组不存在"),
    )
    for english, translated in translations:
        if message.startswith(english):
            chinese = translated + "：" + message[len(english):]
            break
    return ValueError(message + " / " + chinese)


def _integer_attr(el: ET.Element, name: str, default: int, minimum: int,
                  maximum: Optional[int] = None) -> int:
    raw = el.get(name)
    if raw is None:
        return default
    if not _INTEGER_RE.fullmatch(raw):
        raise _error("Invalid integer attribute: " + name)
    value = int(raw)
    if value < minimum or (maximum is not None and value > maximum):
        raise _error("Attribute out of range: " + name)
    return value


def _boolean_attr(el: ET.Element, name: str, default: bool) -> bool:
    raw = el.get(name)
    if raw is None:
        return default
    value = raw.strip().lower()
    if value in ("true", "1"):
        return True
    if value in ("false", "0"):
        return False
    raise _error("Invalid boolean attribute: " + name)


def _one_child(parent: ET.Element, name: str) -> ET.Element:
    children = parent.findall(name)
    if len(children) != 1:
        raise _error("Expected exactly one <" + name + "> element")
    return children[0]


def _optional_child(parent: ET.Element, name: str) -> Optional[ET.Element]:
    children = parent.findall(name)
    if len(children) > 1:
        raise _error("Expected at most one <" + name + "> element")
    return children[0] if children else None


def _active_set(parent: ET.Element, set_name: str, active_name: str) -> ET.Element:
    sets = parent.findall(set_name)
    by_id: Dict[str, ET.Element] = {}
    for item_set in sets:
        set_id = item_set.get("id")
        if not set_id:
            raise _error(set_name + " is missing its id")
        if set_id in by_id:
            raise _error("Duplicate " + set_name + " id: " + set_id)
        by_id[set_id] = item_set
    active_id = parent.get(active_name) or "1"
    if active_id not in by_id:
        raise _error("Active " + set_name + " does not exist: " + active_id)
    return by_id[active_id]


def _set_or_parent(parent: ET.Element, set_name: str, active_name: str) -> ET.Element:
    """Use the active subset when present, otherwise the flat parent itself."""
    return _active_set(parent, set_name, active_name) if parent.findall(set_name) else parent


def _item_definitions(items: ET.Element) -> Dict[str, ET.Element]:
    definitions: Dict[str, ET.Element] = {}
    for item in items.findall("Item"):
        item_id = item.get("id")
        if not item_id:
            raise _error("Item is missing its id")
        if item_id in definitions:
            raise _error("Duplicate Item id: " + item_id)
        definitions[item_id] = item
    return definitions


def _slot_map(item_set: ET.Element) -> Tuple[Dict[str, ET.Element], List[str]]:
    slots: Dict[str, ET.Element] = {}
    for slot in item_set.findall("Slot"):
        name = slot.get("name")
        if not name:
            raise _error("Slot is missing its name")
        if name in slots:
            raise _error("Duplicate slot in active item set: " + name)
        slots[name] = slot
    names = list(_STANDARD_SLOTS)
    names.extend(name for name in slots if name not in _STANDARD_SLOTS)
    return slots, names


def _item_text_for_slot(slot: ET.Element, definitions: Dict[str, ET.Element]) -> str:
    item_id = slot.get("itemId") or "0"
    if item_id == "0":
        return ""
    item = definitions.get(item_id)
    if item is None:
        raise _error("Slot references a missing Item: " + item_id)
    return item.text or ""


def spares(root: ET.Element) -> Dict[str, ET.Element]:
    """Definitions not used by any slot, alternate set, squire or tree socket."""
    items = _optional_child(root, 'Items')
    if items is None:
        return {}
    used = {element.get('itemId') for element in root.iter()}
    return {key: item for key, item in _item_definitions(items).items()
            if key != '0' and key not in used}


def re_equip(root: ET.Element, name: str, item_id: str) -> None:
    items = _one_child(root, 'Items')
    item_set = _set_or_parent(items, 'ItemSet', 'activeItemSet')
    slots, names = _slot_map(item_set)
    if not isinstance(name, str) or name not in names:
        raise _error('Unknown or invalid slot name')
    if not isinstance(item_id, str) or item_id not in spares(root):
        raise ValueError('That item is not in spare gear / 该物品不在备用装备里')
    dest = slots.get(name)
    if dest is None:
        dest = ET.SubElement(item_set, 'Slot', {'name': name})
    dest.set('itemId', item_id)


def _gem_name(gem: ET.Element) -> str:
    name = gem.get("nameSpec") or gem.get("skillId") or gem.get("gemId")
    if not name:
        raise _error("Gem is missing its name")
    return name


def _gem_is_support(gem: ET.Element) -> bool:
    # Keep this identical to build_diagnosis.parse_pob_code's card selection.
    return ("Support" in (gem.get("gemId") or "")
            or "Support" in (gem.get("skillId") or "")
            or (gem.get("nameSpec") or "").endswith("Support"))


def _display_gem_indices(group: ET.Element) -> List[int]:
    """Original gem indices used by parse_pob_code's card for this group."""
    if not _boolean_attr(group, "enabled", True):
        return []
    gems = group.findall("Gem")
    enabled = [index for index, gem in enumerate(gems)
               if _boolean_attr(gem, "enabled", True)]
    if not enabled:
        return []
    actives = [index for index in enabled if not _gem_is_support(gems[index])]
    supports = [index for index in enabled if _gem_is_support(gems[index])]
    if not actives:
        main_index = enabled[0]
        supports = enabled[1:]
    else:
        main_index = actives[0]
    main = gems[main_index]
    is_squire = (main.get("nameSpec") in _SQUIRE_SKILLS
                 or main.get("skillId") == "SquireCompanionPlayer")
    if is_squire:
        return [main_index] + [index for index in enabled if index != main_index]
    return [main_index] + supports


def fields(root: ET.Element) -> Dict[str, object]:
    """Return character level, active equipment slots, and active skill groups.

    Group and gem indices are zero-based positions among the original direct
    children, including disabled groups/gems; callers can pass them back to
    :func:`apply` without any filtering or reindexing.
    """
    if not isinstance(root, ET.Element) or root.tag not in ("PathOfBuilding", "PathOfBuilding2"):
        raise _error("Expected a PathOfBuilding or PathOfBuilding2 root")
    build = _one_child(root, "Build")
    level = _integer_attr(build, "level", 1, 1)
    if level > 100:
        raise _error("Character level must be between 1 and 100")

    items = _optional_child(root, "Items")
    if items is None:
        slots_by_name: Dict[str, ET.Element] = {}
        slot_names = list(_STANDARD_SLOTS)
        slots = [{"name": name, "item": ""} for name in slot_names]
    else:
        item_set = _set_or_parent(items, "ItemSet", "activeItemSet")
        definitions = _item_definitions(items)
        slots_by_name, slot_names = _slot_map(item_set)
        slots = [
            {"name": name, "item": _item_text_for_slot(slots_by_name.get(name), definitions)}
            if name in slots_by_name else {"name": name, "item": ""}
            for name in slot_names
        ]

    skills = _optional_child(root, "Skills")
    skill_set = (_set_or_parent(skills, "SkillSet", "activeSkillSet")
                 if skills is not None else None)
    groups: List[Dict[str, object]] = []
    for group_index, group in enumerate(skill_set.findall("Skill") if skill_set is not None else []):
        gems: List[Dict[str, object]] = []
        for gem_index, gem in enumerate(group.findall("Gem")):
            gems.append({
                "index": gem_index,
                "name": _gem_name(gem),
                "level": _integer_attr(gem, "level", 20, 1, 100),
                "quality": _integer_attr(gem, "quality", 0, 0, 100),
                "enabled": _boolean_attr(gem, "enabled", True),
            })
        groups.append({
            "index": group_index,
            "label": group.get("label") or "",
            "enabled": _boolean_attr(group, "enabled", True),
            "gems": gems,
            "display": _display_gem_indices(group),
        })
    return {"level": level, "slots": slots, "groups": groups}


def _new_item_id(items: ET.Element, root: ET.Element) -> str:
    used = {item.get("id") for item in items.findall("Item")}
    # A dangling slot/tree-socket reference must not accidentally become valid
    # when a new definition receives its would-be id.
    used.update(element.get("itemId") for element in root.iter())
    numeric = [int(item_id) for item_id in used if item_id and item_id.isdigit()]
    candidate = max(numeric, default=0) + 1
    while str(candidate) in used:
        candidate += 1
    return str(candidate)


def _validate_item_text(item: str) -> str:
    if not isinstance(item, str):
        raise _error("Item text must be a string")
    if not item.strip():
        return ""
    if _BAD_XML_CHARS_RE.search(item):
        raise _error("Item text contains invalid XML characters")
    text = item.strip()
    lines = text.splitlines()
    if not lines or not _RARITY_RE.fullmatch(lines[0].strip()):
        raise _error("Item text must start with a PoB2 Rarity line")
    if not any(line.strip() for line in lines[1:]):
        raise _error("Item text is incomplete")
    if sum(bool(_RARITY_RE.fullmatch(line.strip())) for line in lines[1:]) != 0:
        raise _error("Item text contains more than one Rarity line")
    return text


def _set_bool(el: ET.Element, name: str, value: bool) -> None:
    serialized = "true" if value else "false"
    if el.get(name) != serialized:
        el.set(name, serialized)


def _set_int(el: ET.Element, name: str, value: int) -> None:
    serialized = str(value)
    if el.get(name) != serialized:
        el.set(name, serialized)


def _validate_operation(op: object) -> Tuple[str, Dict[str, object]]:
    if not isinstance(op, dict):
        raise _error("Operation must be an object")
    kind = op.get("kind")
    schemas = {
        "level": {"kind", "level"},
        "item": {"kind", "slot", "item"},
        "replace_item": {"kind", "slot", "item"},
        "gem": {"kind", "group", "gem", "level", "quality", "enabled"},
    }
    if not isinstance(kind, str) or kind not in schemas:
        raise _error("Unsupported operation kind")
    if set(op) != schemas[kind]:
        raise _error("Invalid fields for operation: " + kind)
    return kind, op


def apply(root: ET.Element, op: Dict[str, object]) -> None:
    """Validate and apply one operation to *root* in place.

    Validation completes before mutation.  An empty item string unequips the
    slot by setting its itemId to zero; the old Item definition is retained for
    other sets or slots that may still reference it.
    """
    kind, values = _validate_operation(op)
    if not isinstance(root, ET.Element) or root.tag not in ("PathOfBuilding", "PathOfBuilding2"):
        raise _error("Expected a PathOfBuilding root")
    if kind == "level":
        level = values["level"]
        if type(level) is not int or not 1 <= level <= 100:
            raise _error("Character level must be an integer between 1 and 100")
        build = _one_child(root, "Build")
        _set_int(build, "level", level)
        return

    if kind in ('item', 'replace_item'):
        items = _optional_child(root, "Items")
        if items is None:
            raise _error("Items element is required for item edits")
        item_set = _set_or_parent(items, "ItemSet", "activeItemSet")
        definitions = _item_definitions(items)
        slots, slot_names = _slot_map(item_set)
        slot_name = values["slot"]
        if not isinstance(slot_name, str) or not slot_name or slot_name not in slot_names:
            raise _error("Unknown or invalid slot name")
        text = _validate_item_text(values["item"])
        slot: Optional[ET.Element] = slots.get(slot_name)
        if slot is not None and _item_text_for_slot(slot, definitions).strip() == text:
            return
        if slot is None and not text:
            return
        if slot is None:
            slot = ET.SubElement(item_set, "Slot", {"name": slot_name})
        if not text:
            slot.set("itemId", "0")
            return

        if kind == 'replace_item':
            # Atlas replacement creates a new entry. The displaced original is
            # still available even after undo history is pruned or exported.
            new_id = _new_item_id(items, root)
            ET.SubElement(items, 'Item', {'id': new_id}).text = text
            slot.set('itemId', new_id)
            return

        # Count references across every item set, including the squire's set
        # and repeated slots in the active set.  Shared definitions must never
        # be edited in place.
        old_id = slot.get("itemId") or "0"
        if old_id != "0" and old_id not in definitions:
            raise _error("Slot references a missing Item: " + old_id)
        # Count every XML reference, not just ItemSet slots: passive-tree
        # Socket elements also share jewel definitions with equipment slots.
        references = sum(1 for element in root.iter()
                         if element.get("itemId") == old_id)
        if old_id != '0' and any(c.tag != 'ModRange' for c in definitions[old_id]):
            raise _error("Item definition must contain text only")
        if old_id != "0" and references > 1:
            new_id = _new_item_id(items, root)
            new_item = copy.deepcopy(definitions[old_id])
            new_item.set("id", new_id)
            items.append(new_item)
            slot.set("itemId", new_id)
        elif old_id == "0":
            new_id = _new_item_id(items, root)
            new_item = ET.Element("Item", {"id": new_id})
            items.append(new_item)
            slot.set("itemId", new_id)
        else:
            new_item = definitions[old_id]
        # ModRange indices refer to the old modifier order. The new PoB text
        # supplies its own inline {range:...} tags; do not reapply old rolls.
        for cached in new_item.findall('ModRange'):
            new_item.remove(cached)
        new_item.text = text
        return

    # Gem edit: resolve against the original active SkillSet indices before
    # changing any attribute, so disabled groups and multi-active groups are
    # addressed exactly as returned by fields().
    skills = _optional_child(root, "Skills")
    if skills is None:
        raise _error("Skills element is required for gem edits")
    skill_set = _set_or_parent(skills, "SkillSet", "activeSkillSet")
    groups = skill_set.findall("Skill")
    group_index = values["group"]
    gem_index = values["gem"]
    level = values["level"]
    quality = values["quality"]
    enabled = values["enabled"]
    if type(group_index) is not int or not 0 <= group_index < len(groups):
        raise _error("Skill group index out of range")
    gems = groups[group_index].findall("Gem")
    if type(gem_index) is not int or not 0 <= gem_index < len(gems):
        raise _error("Gem index out of range")
    if type(level) is not int or not 1 <= level <= 100:
        raise _error("Gem level must be a positive integer")
    if type(quality) is not int or not 0 <= quality <= 100:
        raise _error("Gem quality must be a non-negative integer")
    if type(enabled) is not bool:
        raise _error("Gem enabled must be a boolean")
    gem = gems[gem_index]
    if not _gem_name(gem):
        raise _error("Gem is missing its name")
    _set_int(gem, "level", level)
    _set_int(gem, "quality", quality)
    _set_bool(gem, "enabled", enabled)
