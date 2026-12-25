"""Offline, atomic installer for the user's PoB2 v0.26.0 gem reference.

Only data is read: Lua is never executed and nothing is downloaded. A failed
validation leaves the existing cache untouched. Game data is not committed.
"""
from __future__ import annotations

import argparse
import json
import os
from pathlib import Path
import sys
import tempfile

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

import build_reference as reference


def install_gems_bytes(data: bytes) -> dict:
    """Validate and atomically install UTF-8 Gems.lua bytes; return gem_status().

    Accepts bytes only (not paths). Only the pinned, verified 0.26.0 source is
    accepted. No existing file is replaced until all checks have succeeded.
    """
    if not isinstance(data, bytes):
        raise TypeError('install_gems_bytes expects bytes, not a path or text')
    if len(data) > reference.GEM_MAX_BYTES + 4:
        raise reference.GemSourceError('Gems.lua exceeds the 2 MiB safety limit')
    try:
        text = data.decode('utf8')
    except UnicodeDecodeError as exc:
        raise reference.GemSourceError('Gems.lua must be UTF-8 (UTF-16 is not supported)') from exc
    verified = reference.validate_gem_source(text)
    canonical = reference._canonical_gem_text(text)
    target = reference.GEM_CACHE
    target.parent.mkdir(parents=True, exist_ok=True)
    temporary = None
    try:
        with tempfile.NamedTemporaryFile(
                mode='wb', dir=target.parent, prefix='.ninja-gems-api-',
                suffix='.tmp', delete=False) as stream:
            temporary = Path(stream.name)
            stream.write(canonical.encode('utf8'))
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(temporary, target)
        temporary = None
    finally:
        if temporary is not None:
            temporary.unlink(missing_ok=True)
    # reference() may already hold a tree/gem snapshot in a long-lived process.
    reference.reference.cache_clear()
    status = reference.gem_status()
    if status.get('source') != 'cache':
        # An explicit P2F_GEMS_FILE intentionally overrides the installed cache.
        status = {**status, 'source': 'cache', 'gameIds': verified['gameIds'],
                  'available': True}
    return status


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('source', nargs='?', help='local PathOfBuilding-PoE2 src/Data/Gems.lua')
    parser.add_argument('--version', default=reference.GEM_SOURCE_VERSION,
                        help='required source version (only 0.26.0 is verified)')
    parser.add_argument('--check', action='store_true', help='validate without writing')
    args = parser.parse_args(argv)
    if args.version != reference.GEM_SOURCE_VERSION:
        parser.error(f'only verified PathOfBuilding-PoE2 v{reference.GEM_SOURCE_VERSION} is supported')
    source = Path(args.source) if args.source else Path(
        os.environ.get('P2F_GEMS_FILE') or reference.GEM_ENGINE).expanduser()
    try:
        text = reference._read_gem_file(source)
        verified = reference.validate_gem_source(text)
        if args.check:
            print(json.dumps({**verified, 'installed': False}, ensure_ascii=False))
            return 0
        target = reference.GEM_CACHE.resolve()
        status = install_gems_bytes(text.encode('utf8'))
        print(json.dumps({**verified, 'source': status['source'], 'installed': True,
                          'output': str(target)}, ensure_ascii=False))
        return 0
    except (OSError, ValueError, TypeError) as exc:
        print(f'Gem installation failed: {exc}', file=sys.stderr)
        return 2


if __name__ == '__main__':
    raise SystemExit(main())
