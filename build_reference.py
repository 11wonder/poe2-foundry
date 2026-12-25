"""Read-only, locale-aware joins for the build editors. Do not send player files here."""
from functools import lru_cache
import hashlib
import json
import os
from pathlib import Path
import re
from collections import defaultdict
from pob_adapter import ENGINE as POB_ENGINE

ROOT = Path(__file__).resolve().parent
OUT = ROOT / 'output'

# Data-only reference from the user's PathOfBuilding-PoE2 0.26.0 installation.
# Never bundle this copyrighted game data or execute Lua. Hashes cover UTF-8
# text with BOM removed and newlines normalized to LF (CRLF copies are valid).
GEM_SOURCE_VERSION = '0.26.0'
GEM_SOURCE_SHA256 = 'd9c7d090de75bb19af9b77a2aaf2ad89e5de6c36653a6e8fac894710013b702b'
GEM_SOURCE_BYTES = 685089
GEM_GAME_ID_COUNT = 1245
GEM_MIN_GAME_IDS = 900
GEM_MAX_BYTES = 2 * 1024 * 1024
GEM_CACHE = ROOT / 'cache/ninja-gems-api.lua'
GEM_ENGINE = POB_ENGINE / 'src/Data/Gems.lua'


class GemSourceError(ValueError):
    """The optional gem reference is missing, unsupported or incomplete."""


def _canonical_gem_text(text):
    if not isinstance(text, str):
        raise GemSourceError('Gems.lua must be UTF-8 text')
    text = text.removeprefix('\ufeff').replace('\r\n', '\n').replace('\r', '\n')
    if '\x00' in text:
        raise GemSourceError('Gems.lua contains NUL bytes')
    if len(text.encode('utf8')) > GEM_MAX_BYTES:
        raise GemSourceError('Gems.lua exceeds the 2 MiB safety limit')
    return text


def _gem_tokens(text):
    """Restricted Lua lexer: literals only; calls/expressions are rejected."""
    token = re.compile(
        r'(?P<space>\s+|--\[\[.*?\]\]|--[^\n]*)'
        r'|(?P<string>"(?:\\.|[^"\\])*"|\'(?:\\.|[^\'\\])*\')'
        r'|(?P<number>-?\d+(?:\.\d+)?)'
        r'|(?P<name>[A-Za-z_]\w*)'
        r'|(?P<symbol>[{}\[\]=,;])', re.S)
    position = 0
    while position < len(text):
        match = token.match(text, position)
        if not match:
            raise GemSourceError(f'Unsupported Lua syntax near character {position}')
        position = match.end()
        kind = match.lastgroup
        if kind != 'space':
            yield kind, match.group()


def _lua_string(value):
    quote, body = value[0], value[1:-1]
    result, index = [], 0
    escapes = {'n': '\n', 'r': '\r', 't': '\t', '"': '"', "'": "'", '\\': '\\'}
    while index < len(body):
        char = body[index]
        if char != '\\':
            result.append(char)
            index += 1
            continue
        index += 1
        if index >= len(body) or body[index] not in escapes:
            raise GemSourceError('Unsupported Lua string escape')
        result.append(escapes[body[index]])
        index += 1
    return ''.join(result)


def parse_gem_source(text):
    """Parse data-only PoB2 Gems.lua without evaluating Lua.

    Returns ``(gameId, name, grantedEffectId, variantId, support)`` tuples.
    This is a structural preview API for manual import UIs. Installation must
    additionally call ``validate_gem_source`` to enforce the pinned version,
    digest, byte length and exact record count. Invalid input raises
    ``GemSourceError``; it never writes a file.
    """
    text = _canonical_gem_text(text)
    tokens = list(_gem_tokens(text))
    cursor = 0
    repeated_entries = []
    pending_repeated_key = None

    def take(expected=None):
        nonlocal cursor
        if cursor >= len(tokens):
            raise GemSourceError('Unexpected end of Gems.lua')
        kind, value = tokens[cursor]
        cursor += 1
        if expected is not None and value != expected:
            raise GemSourceError(f'Expected {expected!r}, found {value!r}')
        return kind, value

    def table(depth=0):
        nonlocal pending_repeated_key
        if depth > 5:
            raise GemSourceError('Gems.lua nesting is too deep')
        take('{')
        result = {}
        while True:
            kind, value = take()
            if kind == 'symbol' and value == '}':
                return result
            if kind == 'symbol' and value == '[':
                key_kind, key_value = take()
                if key_kind != 'string':
                    raise GemSourceError('Only literal string table keys are supported')
                key = _lua_string(key_value)
                take(']')
            elif kind == 'number':
                key = int(value)
            else:
                key = _lua_string(value) if kind == 'string' else value
                if kind not in ('string', 'name'):
                    raise GemSourceError(f'Only literal table keys are supported, found {value!r}')
            if key in result and depth == 0:
                # PoB aliases one metadata key to several distinct game IDs.
                pending_repeated_key = key
            elif key in result:
                raise GemSourceError(f'Duplicate Lua table key: {key}')
            if kind in ('string', 'number') and cursor < len(tokens) and tokens[cursor][1] in (',', '}'):
                # Nested positional literal arrays are data, not executable Lua.
                value = _lua_string(value) if kind == 'string' else float(value) if '.' in value else int(value)
                result.setdefault('__array', []).append(value)
                pending_repeated_key = None
            else:
                take('=')
                value = literal(depth + 1)
                if pending_repeated_key == key:
                    repeated_entries.append((key, value))
                    pending_repeated_key = None
                else:
                    result[key] = value
            kind, value = take()
            if kind == 'symbol' and value in (',', ';'):
                continue
            if kind == 'symbol' and value == '}':
                return result
            raise GemSourceError('Expected a comma or closing brace')

    def literal(depth):
        nonlocal cursor
        kind, value = take()
        if kind == 'string':
            return _lua_string(value)
        if kind == 'number':
            return float(value) if '.' in value else int(value)
        if kind == 'name' and value in ('true', 'false'):
            return value == 'true'
        if kind == 'symbol' and value == '{':
            cursor -= 1
            return table(depth)
        raise GemSourceError('Gems.lua contains executable or unsupported Lua')

    if not tokens or tokens[0] != ('name', 'return'):
        raise GemSourceError('Gems.lua must return a literal table')
    take('return')
    rows = table()
    take(';') if cursor < len(tokens) and tokens[cursor][1] == ';' else None
    if cursor != len(tokens):
        raise GemSourceError('Unexpected content after the gem table')
    parsed, seen = [], set()
    entries = list(rows.items()) + repeated_entries
    for key, fields in entries:
        if not isinstance(fields, dict):
            raise GemSourceError('Each gem entry must be a table')
        game_id, name = fields.get('gameId'), fields.get('name')
        if not isinstance(game_id, str) or not game_id.startswith('Metadata/Items/'):
            if game_id is None:
                raise GemSourceError(f'Missing gameId for {key}')
            # Upstream 0.26.0 has two Metadata/items typos. Never invent or
            # case-correct an ID; these catalog-only gems keep local: IDs.
            continue
        if game_id in seen:
            raise GemSourceError(f'Duplicate gem gameId: {game_id}')
        if not isinstance(name, str) or not name.strip():
            raise GemSourceError(f'Missing gem name for {key}')
        effect, variant = fields.get('grantedEffectId', ''), fields.get('variantId', '')
        if not isinstance(effect, str) or not isinstance(variant, str):
            raise GemSourceError(f'Invalid gem identifiers for {key}')
        seen.add(game_id)
        parsed.append((game_id, name, effect, variant,
                       fields.get('gemType') == 'Support' or fields.get('support') is True))
    if len(parsed) < GEM_MIN_GAME_IDS:
        raise GemSourceError(f'Incomplete Gems.lua: {len(parsed)} gem IDs (minimum {GEM_MIN_GAME_IDS})')
    return parsed


def validate_gem_source(text):
    """Return verified provenance for the supported v0.26.0 reference."""
    canonical = _canonical_gem_text(text)
    encoded = canonical.encode('utf8')
    digest = hashlib.sha256(encoded).hexdigest()
    rows = parse_gem_source(canonical)
    if len(encoded) != GEM_SOURCE_BYTES or len(rows) != GEM_GAME_ID_COUNT or digest != GEM_SOURCE_SHA256:
        raise GemSourceError(
            'Unsupported or incomplete gem source: expected PathOfBuilding-PoE2 '
            f'v{GEM_SOURCE_VERSION}, {GEM_SOURCE_BYTES} UTF-8 bytes, '
            f'{GEM_GAME_ID_COUNT} gems, SHA256 {GEM_SOURCE_SHA256}; '
            f'got {len(encoded)} bytes, {len(rows)} gems, SHA256 {digest}')
    return {'version': GEM_SOURCE_VERSION, 'sha256': digest,
            'byteLength': len(encoded), 'gameIds': len(rows)}


def _read_gem_file(path):
    try:
        if path.stat().st_size > GEM_MAX_BYTES + 4:
            raise GemSourceError('Gems.lua exceeds the 2 MiB safety limit')
        with path.open('rb') as stream:
            raw = stream.read(GEM_MAX_BYTES + 5)
    except OSError as exc:
        raise GemSourceError(f'Cannot read gem source {path}: {exc}') from exc
    if len(raw) > GEM_MAX_BYTES + 4:
        raise GemSourceError('Gems.lua exceeds the 2 MiB safety limit')
    try:
        text = raw.decode('utf8')
    except UnicodeDecodeError as exc:
        raise GemSourceError('Gems.lua must be UTF-8 (UTF-16 is not supported)') from exc
    validate_gem_source(text)
    return text


def _installed_gem_data():
    explicit = os.environ.get('P2F_GEMS_FILE', '').strip()
    if explicit:
        path = Path(explicit).expanduser()
        if not path.is_file():
            raise GemSourceError(f'P2F_GEMS_FILE does not exist: {path}')
        return 'env', _read_gem_file(path)
    for source, path in (('cache', GEM_CACHE), ('engine', GEM_ENGINE)):
        if path.is_file():
            try:
                return source, _read_gem_file(path)
            except GemSourceError:
                # An old/corrupt optional cache must not break local catalogs.
                continue
    return 'none', None


def records(path):
    with (OUT / path).open(encoding='utf8') as stream:
        for line in stream:
            if line.strip():
                yield json.loads(line)


def zh(value):
    match = re.search(r'\(([^()]*[\u3400-\u9fff][^()]*)\)$', value)
    return match[1] if match else value


def _effect_key(row):
    # The two languages differ in length/order. Only pair unambiguous rows.
    return (row['source_key'], row['category_slug'], tuple(row.get('mod_family') or []),
            row.get('level'), row.get('weight'), tuple(re.findall(r'\d+(?:\.\d+)?', row['text'])))


def effect_reference():
    """Additional read-only translations. These must not become craftable affixes."""
    pool = defaultdict(set)
    for row in records('poe2_mods.jsonl'):
        if row['source_key'] != 'normal':
            pool[_effect_key(row)].add((row['name'], row['category'], row['text']))
    pairs = set()
    sockets = defaultdict(lambda: defaultdict(set))
    legacy_sockets = defaultdict(lambda: defaultdict(set))
    for row in records('en/poe2_mods.jsonl'):
        if row['source_key'] == 'normal':
            continue
        candidates = pool.get(_effect_key(row))
        if not candidates or len(candidates) != 1:
            continue
        name, category, text = next(iter(candidates))
        source_key = row['source_key'].casefold()
        if row['name'] and name:
            # The 1.0.1 data splits socketables into dedicated source families.
            families = {'idol','rune','uniquerune','soulcore','abyssaleye','congealedmist'}
            target = sockets if source_key in families else legacy_sockets if source_key == 'socketable' else None
            if target is not None:
                target[row['name']][name].add((category, text))
        en_parts, cn_parts = row['text'].split(' / '), text.split(' / ')
        if len(en_parts) == len(cn_parts):
            for en, cn in zip(en_parts, cn_parts):
                if en and cn and re.search('[\u3400-\u9fff]', cn) and re.findall(r'\d+(?:\.\d+)?', en) == re.findall(r'\d+(?:\.\d+)?', cn):
                    pairs.add((en, cn))
    affinities = {}
    for unique in records('uniques/poe2_uniques.jsonl'):
        for line in unique.get('affinity_mods') or []:
            match = re.fullmatch(r'【([^】]+)】(.+? Affinity) \[标签: (.+?)\] — (.+)', line)
            if match:
                grade, english, tag, effects = match.groups()
                affinities[english] = [grade, tag, effects.split(' ｜ ')]
    merged_sockets = {**legacy_sockets, **sockets}
    return {
        'pairs': sorted(pairs),
        'sockets': {en: [name, sorted(rows)] for en, choices in merged_sockets.items() if len(choices) == 1
                    for name, rows in choices.items()},
        'affinities': affinities,
        'anoints': {a['english_name']: [a['name'], a.get('stats', []), a.get('recipe_str', '')]
                    for a in records('liquid_emotions/poe2_anoints.jsonl') if a.get('english_name')},
        'terms': {x['slug']: [x['name'], x['description'], x.get('aliases') or []]
                  for x in records('keywords/poe2_keywords.jsonl') if x.get('description') and x.get('slug')},
    }


def gem_ids():
    """Read verified optional gem IDs. No installation, network or Lua execution.

    P2F_GEMS_FILE takes precedence, then cache/ninja-gems-api.lua, then the
    read-only local engine, then the bundled legacy index for compatibility.
    Catalog-only local IDs are used when no optional reference is available.
    """
    source, text = _installed_gem_data()
    if text is not None:
        yield from parse_gem_source(text)
        return
    yield from _legacy_gem_ids()


def _legacy_records():
    old = ROOT / 'assets/ninja-index.json'
    if not old.is_file():
        return []
    try:
        rows = json.loads(old.read_text('utf8')).get('gems', {})
    except (OSError, ValueError, AttributeError):
        return []
    if not isinstance(rows, dict):
        return []
    return [(key, row) for key, row in rows.items()
            if key.startswith('Metadata/Items/') and isinstance(row, list) and len(row) >= 5]


def _legacy_gem_ids():
    for key, row in _legacy_records():
        # Consume just the ID, name and support flag, never old stat data.
        yield key, row[0], '', '', bool(row[4])


def _match_gem(row, by_name):
    normalize = lambda text: re.sub('[^a-z0-9]', '', text.casefold())
    choices = by_name.get(normalize(row[1]), [])
    if len(choices) > 1:
        choices = [x for x in choices if row[2] in (x.get('level_effect') or {}).get('headers', [])]
    return choices[0] if len(choices) == 1 else None


def gem_status():
    """Small status payload for optional-data setup UIs (no passive tree load)."""
    status = {'source': 'none', 'gameIds': 0, 'mapped': 0, 'available': False}
    try:
        source, text = _installed_gem_data()
        if text is None:
            legacy = list(_legacy_gem_ids())
            if legacy:
                mapped = sum(bool(row[2]) for _, row in _legacy_records())
                status.update(source='legacy', gameIds=len({row[0] for row in legacy}),
                              mapped=mapped, available=True)
            return status
        rows = parse_gem_source(text)
        by_name = defaultdict(list)
        skills = OUT / 'skills/poe2_skills.jsonl'
        if skills.is_file():
            for row in records('skills/poe2_skills.jsonl'):
                name = re.sub('[^a-z0-9]', '', row['english_name'].casefold())
                by_name[name].append(row)
        status.update(source=source, gameIds=len({row[0] for row in rows}),
                      mapped=sum(_match_gem(row, by_name) is not None for row in rows),
                      available=bool(rows))
    except (GemSourceError, OSError, KeyError, ValueError, json.JSONDecodeError):
        # Setup UIs can render the unavailable state even with a bad explicit file.
        pass
    return status


@lru_cache(maxsize=1)
def reference():
    raw = json.loads((OUT / 'passive_tree/raw_tree_tw_1.0.json').read_bytes())['nodes']
    graph = json.loads((OUT / 'passive_tree/poe2_passive_graph.json').read_bytes())
    nodes = {}
    for key, n in graph['nodes'].items():
        data = raw.get(key, {})
        if data.get('id'):
            nodes[data['id']] = [key, zh(n['name']), n['node_type'], n.get('stats', []),
                                 data.get('ascendancyName', ''), round(n['x']), round(n['y']), n.get('neighbors', [])]
    portraits = {a['english_name']: a for a in records('ascendancies/poe2_ascendancies.jsonl')}
    classes, asc, art = [], {}, {}
    for option in graph['class_options']:
        key = option['key']
        row = {'key': key, 'name': zh(option['name']), 'start': option['start'], 'ascendancies': []}
        for a in option.get('ascendancies', []):
            eng = a['name'].split('(')[0].strip()
            asc[a['id']] = zh(a['name'])
            row['ascendancies'].append({**a, 'name': asc[a['id']], 'en': eng,
                                       'atlasSlug': portraits.get(eng, {}).get('slug', '')})
            if eng in portraits:
                art[a['id']] = [Path(portraits[eng].get(k) or '').name for k in ('icon_file', 'art_file')]
        classes.append(row)
    skills, by_name, gems = {}, {}, {}
    def normalize(text):
        return re.sub('[^a-z0-9]', '', text.casefold())
    for row in records('skills/poe2_skills.jsonl'):
        skills[row['slug']] = row
        by_name.setdefault(normalize(row['english_name']), []).append(row)
    mapped = set()
    def add(key, row, effect='', variant=''):
        icon = Path(row.get('icon_file') or '').name
        gems[key] = [row['english_name'], row['name'], row['slug'], icon, row['category'] == '辅助宝石',
                     row.get('description', ''), effect, variant, row.get('tags', ''), row['category']]
        mapped.add(row['slug'])
    try:
        external = list(gem_ids())
    except GemSourceError:
        external = []
    for key, name, effect, variant, support in external:
        match = _match_gem((key, name, effect, variant, support), by_name)
        if match:
            add(key, match, effect, variant)
        else:
            gems[key] = [name, '', '', '', support, '', effect, variant, '', '']
    for slug, row in skills.items():
        if slug not in mapped:
            # A catalog-only entry is usable by PoB name, not a made-up game ID.
            add('local:' + slug, row)
    return {'nodes': nodes, 'asc': asc, 'art': art, 'classes': classes, 'gems': gems,
            'effects': effect_reference()}
