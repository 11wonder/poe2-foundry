"""Typed views over the existing lossless card format, shared by all importers.

Keep one copy of each gem. The legacy JSON key 'supports' also holds socketed
active skills; application code consumes SkillGroup.socketed_gems instead.
Unknown source fields, PoB XML, and edit history remain owned by the adapters.
"""
from dataclasses import dataclass
from typing import Optional


@dataclass(frozen=True)
class Gem:
    data: dict
    role: str

    @property
    def level(self):
        return self.data.get("level")

    @property
    def quality(self):
        return self.data.get("quality")

    @property
    def enabled(self):
        return self.data.get("enabled", True)


@dataclass(frozen=True)
class SkillGroup:
    main: Gem
    socketed_gems: tuple
    source: str
    group_index: Optional[int]

    @classmethod
    def read(cls, row, origin, data=None):
        gems = []
        for gem in row.get("supports") or ():
            role = gem.get("role")
            if role not in ("support", "active", "unknown"):
                flag = gem.get("is_support")
                role = "active" if flag is False else "support" if flag is True else "unknown"
                if role == "unknown" and origin in ("poe_ninja", "ninja_build"):
                    role = "support"
            if role == "unknown" and data is not None:
                from game_data import gem_role
                role = gem_role(data.skill(gem) or {})
            gems.append(Gem(gem, role))
        return cls(Gem(row, row.get("role") or "active"), tuple(gems),
                   row.get("skill_source") or "unknown", row.get("group_index"))

    def project(self):
        row = self.main.data
        row["role"] = self.main.role
        row["skill_source"] = self.source
        for gem in self.socketed_gems:
            gem.data["role"] = gem.role
            if gem.role != "unknown":
                gem.data["is_support"] = gem.role == "support"


@dataclass(frozen=True)
class Build:
    source: str
    character: dict
    equipment: tuple
    companion_equipment: tuple
    jewels: tuple
    skill_groups: tuple
    passive_tree: dict
    stats: dict
    raw: dict

    @classmethod
    def read(cls, snapshot, data=None):
        origin = snapshot.get("source") or "unknown"
        return cls(origin, snapshot.get("character") or {}, tuple(snapshot.get("items") or ()),
                   tuple(snapshot.get("squire_items") or ()), tuple(snapshot.get("jewels") or ()),
                   tuple(SkillGroup.read(row, origin, data) for row in snapshot.get("skills") or ()),
                   snapshot.get("tree_build") or {}, snapshot.get("stats") or {}, snapshot)

    @property
    def all_equipment(self):
        return self.equipment + self.companion_equipment

    def project(self):
        for group in self.skill_groups:
            group.project()
        return self.raw


def pob_source(group, squire=False):
    if squire:
        return "companion"
    marker = group.get("source", "").partition(":")[0].strip().lower()
    if group.get("sourceItem") or marker == "item":
        return "item"
    if group.get("sourceNode") or marker == "tree":
        return "passive"
    return "generated" if marker else "gem"
