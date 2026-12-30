"""Serve one ordered script and stylesheet without a Node build step.

Classic scripts deliberately share scope until the legacy inline handlers
have been retired. This manifest, not filesystem order, defines startup.
"""
from pathlib import Path

ROOT = Path(__file__).resolve().parent

STYLES = (
    "styles/layout.css",
    "styles/atlas.css",
    "styles/ascendancy.css",
    "styles/tooltip.css",
    "styles/planner.css",
    "styles/chat.css",
    "styles/settings.css",
    "styles/responsive.css",
    "styles/cards.css",
    "styles/workspace.css",
    "styles/unique-card.css",
    "styles/timeless.css",
)

SCRIPTS = (
    "core/providers.js",
    "core/i18n.js",
    "core/api.js",
    "core/state.js",
    "core/format.js",
    "settings/providers.js",
    "settings/runtime.js",
    "core/navigation.js",
    "atlas/other.js",
    "core/bootstrap.js",
    "settings/updater.js",
    "atlas/bases.js",
    "chat/conversations.js",
    "atlas/preview.js",
    "atlas/uniques.js",
    "atlas/search.js",
    "chat/markdown.js",
    "chat/messages.js",
    "chat/attachments.js",
    "chat/vision.js",
    "chat/send.js",
    "planner/state.js",
    "planner/allocation.js",
    "planner/render.js",
    "planner/interaction.js",
    "planner/sidebar.js",
    "planner/share.js",
    "planner/import.js",
    "atlas/ascendancy.js",
    "atlas/anoint.js",
    "atlas/timeless.js",
    "cards/controller.js",
    "cards/tooltips.js",
    "cards/library.js",
    "cards/model.js",
    "cards/detail.js",
    "cards/tree.js",
    "main.js",
)


def bundle(files):
    return b"\n".join((ROOT / name).read_bytes() for name in files)
