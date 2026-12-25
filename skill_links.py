"""Resolve skill links against the finished, language-specific gem catalogue."""
from __future__ import annotations

SUPPORT_CATEGORIES = {"辅助宝石", "Support Gem"}


def clean_skill_links(skills: list[dict]) -> None:
    """Drop unavailable targets, preserving source order and distinct recommendation tiers."""
    by_slug = {s["slug"]: s for s in skills if s.get("slug")}
    supports = {k for k, v in by_slug.items() if v.get("category") in SUPPORT_CATEGORIES}
    aliases = {by_slug[k]["page_slug"]: k for k in supports if by_slug[k].get("page_slug")}
    active = by_slug.keys() - supports

    for gem in skills:
        for field, valid in (("supported_by", supports), ("supported_gems", active)):
            if field in gem:
                refs = gem[field] or []
                if field == "supported_by":
                    refs = [aliases.get(k, k) for k in refs]
                gem[field] = list(dict.fromkeys(k for k in refs if k in valid))

        if "recommended_supports" not in gem:
            continue
        tiers = []
        for tier in gem["recommended_supports"] or []:
            gems = []
            seen = set()
            for ref in tier.get("gems") or []:
                slug = ref.get("slug")
                slug = aliases.get(slug, slug)
                if slug in supports and slug not in seen:
                    seen.add(slug)
                    gems.append(dict(ref, slug=slug, name=by_slug[slug]["name"]))
            if gems:
                tiers.append(dict(tier, gems=gems))
        gem["recommended_supports"] = tiers
