"""Write a confirmed planner build into the active PoB2 spec (no I/O).

The input ``root`` is mutated in place; a deterministic summary is returned.
Only the active Spec's nodes, weapon sets and attribute overrides are changed.
Unsupported planner features fail before *any* mutation.
"""
from __future__ import annotations

import re
import xml.etree.ElementTree as ET


_ATTRS = ("str", "dex", "int")
_ID = re.compile(r"[0-9]+\Z")
_ATTR_NODE = re.compile(r"^Attribute\b|\(能力\)|\(属性\)|任何能力值\+5|\+5\s*任意属性|\+5 to any Attribute", re.I)


def _fail(reason):
    raise ValueError("Unsafe tree write-back: " + reason)


def _ids(value, field):
    if not isinstance(value, (list, tuple)):
        _fail("%s must be an array / %s 必须是数组" % (field, field))
    out = {}
    for item in value:
        if isinstance(item, bool) or not isinstance(item, (str, int)):
            _fail("invalid node id in %s / %s 含无效节点 ID" % (field, field))
        node_id = str(item)
        if not _ID.fullmatch(node_id):
            _fail("invalid node id in %s / %s 含无效节点 ID" % (field, field))
        out[node_id] = None
    return list(out)


def _csv(value, field):
    if value is None:
        return []
    if not isinstance(value, str):
        _fail("invalid %s XML / %s XML 无效" % (field, field))
    return _ids([part.strip() for part in value.split(",") if part.strip()], field)


def _version(value):
    return str(value or "").strip().replace("-", "_").replace(".", "_").lstrip("v")


def _attr_node(db, node_id):
    node = db.passive_nodes.get(node_id)
    if not node or node.get("ascendancy"):
        return False
    text = str(node.get("name") or "") + " " + " ".join(node.get("stats") or [])
    return bool(_ATTR_NODE.search(text))


def _identity(value, starts, expected_start, field):
    value = str(value or "").strip()
    expected = starts.get(value)
    if expected is None:
        folded = value.casefold()
        folded_en = value.split("(", 1)[0].strip().casefold() if "(" in value else ""
        expected = next((start for name, start in starts.items()
                         if folded in (name.casefold(), name.split("(", 1)[0].casefold(),
                                       name.rsplit("(", 1)[-1].rstrip(")").casefold())
                         or (folded_en and folded_en == name.split("(", 1)[0].strip().casefold())), None)
    if expected != expected_start:
        _fail("%s does not match the current build / %s 与当前构筑不一致"
              % (field, field))


def _set_weapon_set(spec, number, nodes):
    tag = "WeaponSet%d" % number
    element = spec.find(tag)
    if element is None:
        element = ET.Element(tag)
        # Keep the conventional PoB ordering: URL, WeaponSet1..3, Sockets, Overrides.
        index = len(spec)
        later_sets = {"WeaponSet%d" % n for n in range(number + 1, 4)}
        for i, child in enumerate(spec):
            if child.tag in ("Sockets", "Overrides") or child.tag in later_sets:
                index = i
                break
        spec.insert(index, element)
    element.attrib.pop("nodes", None)
    if nodes:
        element.set("nodes", ",".join(nodes))


def apply_tree(root, plan, db):
    """Apply ``treeBuildData()`` output to ``root``'s active Spec.

    ``db`` is ``web_ui.get_db(lang)``.  Returns a small deterministic summary.
    Raises ValueError (English / Chinese) without partial writes on unsafe input.
    """
    if not isinstance(root, ET.Element) or root.tag != "PathOfBuilding2":
        _fail("expected PathOfBuilding2 root / 需要 PathOfBuilding2 根元素")
    if not isinstance(plan, dict) or plan.get("app") != "poe2-foundry" or plan.get("kind") != "passive-build":
        _fail("not a planner passive build / 不是规划器天赋构筑")
    if type(plan.get("version")) is not int or plan["version"] != 1:
        _fail("unsupported plan version / 不支持的规划器版本")
    tree = root.find("Tree")
    if tree is None:
        _fail("missing Tree / 缺少 Tree")
    try:
        active = int(tree.get("activeSpec", ""))
    except ValueError:
        _fail("invalid activeSpec / activeSpec 无效")
    specs = tree.findall("Spec")
    if not 1 <= active <= len(specs):
        _fail("invalid activeSpec / activeSpec 无效")
    spec = specs[active - 1]

    nodes = getattr(db, "passive_nodes", {})
    meta_version = _version((getattr(db, "passive_meta", None) or {}).get("data_version"))
    if not meta_version or _version(spec.get("treeVersion")) != meta_version:
        _fail("tree version differs from the local database / 天赋树版本与本地数据库不一致")
    if plan.get("jewel_radii"):
        _fail("jewel radii cannot be written back / 珠宝半径无法写回")
    if plan.get("anoint"):
        _fail("anoints cannot be written back / 涂油无法写回")

    class_start = str(plan.get("class_start") or "")
    asc_start = str(plan.get("ascendancy_start") or "")
    if not _ID.fullmatch(class_start) or not _ID.fullmatch(asc_start):
        _fail("missing class or ascendancy start / 缺少职业或升华起点")
    _identity(plan.get("class"), getattr(db, "passive_class_starts", {}), class_start, "class")
    _identity(plan.get("ascendancy"), getattr(db, "passive_ascendancy_starts", {}), asc_start, "ascendancy")
    build = root.find("Build")
    if build is None:
        _fail("missing Build / 缺少 Build")
    _identity(build.get("className"), getattr(db, "passive_class_starts", {}), class_start, "current class")
    _identity(build.get("ascendClassName"), getattr(db, "passive_ascendancy_starts", {}), asc_start, "current ascendancy")
    class_node = nodes.get(class_start)
    if not class_node or class_node.get("node_type") not in ("职业起点", "Class Start"):
        _fail("unknown class start / 未知职业起点")
    asc_node = nodes.get(asc_start)
    if not asc_node or not asc_node.get("ascendancy"):
        _fail("unknown ascendancy start / 未知升华起点")

    current = set(_csv(spec.get("nodes"), "nodes"))
    old_sets = {number: set(_csv(spec.find("WeaponSet%d" % number).get("nodes") if spec.find("WeaponSet%d" % number) is not None else None,
                                "WeaponSet%d" % number)) for number in (1, 2, 3)}
    current_all = current.union(*old_sets.values())
    if current_all - nodes.keys():
        _fail("unknown node in current Spec / 当前 Spec 含未知节点")
    if class_start not in current_all or asc_start not in current_all:
        _fail("class/ascendancy differs from the current build / 职业或升华与当前构筑不一致")

    groups = {"main": _ids(plan.get("passives"), "passives"),
              "asc": _ids(plan.get("ascendancy_passives"), "ascendancy_passives")}
    for number in (1, 2, 3):
        groups["weapon%d" % number] = _ids(plan.get("weapon_set_%d" % number, []), "weapon_set_%d" % number)
    all_new = set(groups["main"] + groups["asc"])
    for group in groups.values():
        for node_id in group:
            node = nodes.get(node_id)
            if not node or node.get("is_dnt") or node.get("node_type") in ("专精", "Mastery"):
                _fail("unknown or unsupported node %s / 未知或不支持的节点 %s" % (node_id, node_id))
    for node_id in groups["main"]:
        if nodes[node_id].get("ascendancy"):
            _fail("ascendancy node in passives / 升华节点出现在主干中")
    for node_id in groups["asc"]:
        if not nodes[node_id].get("ascendancy"):
            _fail("non-ascendancy node in ascendancy list / 升华列表含非升华节点")
    allowed = {nid for nid, node in nodes.items() if node.get("ascendancy") == asc_node.get("ascendancy")}
    if not set(groups["asc"]).issubset(allowed):
        _fail("cross-ascendancy nodes / 跨升华节点")
    # The real PoB importer repeats weapon nodes in Spec.nodes/passives.  Treat
    # that as one allocation; only duplicates across weapon sets are unsafe.
    weapon_nodes = set(groups["weapon1"] + groups["weapon2"] + groups["weapon3"])
    all_new.difference_update(weapon_nodes)
    for number in (1, 2, 3):
        for other in range(number + 1, 4):
            if set(groups["weapon%d" % number]) & set(groups["weapon%d" % other]):
                _fail("node repeated across weapon sets / 节点跨武器套重复")
        for node_id in groups["weapon%d" % number]:
            if nodes[node_id].get("ascendancy"):
                _fail("ascendancy node in weapon set / 武器套含升华节点")

    new_all = all_new | {class_start, asc_start}
    for number in (1, 2, 3):
        new_all.update(groups["weapon%d" % number])

    choices = plan.get("attr_choices", {})
    if not isinstance(choices, dict):
        _fail("attr_choices must be an object / attr_choices 必须是对象")
    choices = {str(node_id): attr for node_id, attr in choices.items()}
    for node_id, attr in choices.items():
        if node_id not in new_all or attr not in _ATTRS or not _attr_node(db, node_id):
            _fail("invalid attribute choice / 无效属性选择")

    sockets = spec.find("Sockets")
    socket_nodes = set()
    if sockets is not None:
        for socket in sockets.findall("Socket"):
            node_id = str(socket.get("nodeId") or "")
            if not _ID.fullmatch(node_id):
                _fail("invalid socket node / 珠宝插槽节点无效")
            socket_nodes.add(node_id)
            if socket.get("itemId", "0") not in ("", "0") and node_id not in new_all:
                _fail("removing an occupied jewel socket / 将移除已插珠宝的插槽")
    if socket_nodes - new_all:
        _fail("removing a jewel socket / 将移除珠宝插槽")

    # PoB's Spec.nodes includes every allocated node, including weapon sets.
    spec_nodes = sorted(new_all, key=int)
    weapon_sets = {number: sorted(set(groups["weapon%d" % number]), key=int) for number in (1, 2, 3)}
    overrides = spec.find("Overrides")
    old_attr = {}
    if overrides is not None:
        if len(overrides.findall('AttributeOverride')) > 1:
            _fail('ambiguous attribute overrides / 多个属性覆盖组，无法安全写回')
        for child in overrides.findall("AttributeOverride"):
            for attr in _ATTRS:
                for node_id in _csv(child.get(attr + "Nodes"), "AttributeOverride"):
                    if node_id not in old_attr:
                        old_attr[node_id] = attr
                    elif old_attr[node_id] != attr:
                        _fail("conflicting AttributeOverride / AttributeOverride 属性冲突")
        for node_id in old_attr:
            if node_id not in current_all or not _attr_node(db, node_id):
                _fail("invalid existing AttributeOverride / 现有 AttributeOverride 无效")
    effective_choices = {node_id: attr for node_id, attr in old_attr.items() if node_id in new_all}
    effective_choices.update(choices)

    # The URL is a versioned import payload for the old tree; do not leave it stale.
    url = spec.find("URL")
    if url is not None:
        spec.remove(url)
    spec.set("nodes", ",".join(spec_nodes))
    for number in (1, 2, 3):
        _set_weapon_set(spec, number, weapon_sets[number])
    for attr in _ATTRS:
        selected = sorted((nid for nid, value in effective_choices.items() if value == attr), key=int)
        if not selected and overrides is None:
            continue
        if overrides is None:
            overrides = ET.SubElement(spec, "Overrides")
        element = overrides.find("AttributeOverride")
        if element is None:
            element = ET.SubElement(overrides, "AttributeOverride")
        element.attrib.pop(attr + "Nodes", None)
        if selected:
            element.set(attr + "Nodes", ",".join(selected))
    if overrides is not None:
        element = overrides.find("AttributeOverride")
        if element is not None and not element.attrib:
            overrides.remove(element)
        if overrides is not None and not len(overrides):
            spec.remove(overrides)
    return {"active_spec": active, "tree_version": meta_version,
            "nodes": len(spec_nodes), "weapon_sets": {str(k): len(v) for k, v in weapon_sets.items()},
            "attr_choices": len(effective_choices)}
