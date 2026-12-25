"""Rebuild the offline ID index. Run from the project root with the data-only
Gems.lua from https://github.com/PathOfBuildingCommunity/PathOfBuilding-PoE2/blob/dev/src/Data/Gems.lua
in cache/ninja-gems-api.lua (gem data (c) Grinding Gear Games). No Lua is executed.
"""
import json
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / 'output'

def lines(name):
    with (OUT / name).open(encoding='utf8') as f:
        yield from map(json.loads, f)

def norm(s):
    return re.sub('[^a-z0-9]', '', s.lower())

def build():
    raw = json.loads((OUT / 'passive_tree/raw_tree_tw_1.0.json').read_bytes())
    db = {x['id']: x for x in lines('passive_tree/poe2_passives.jsonl')}
    nodes, classes = {}, {}
    for key, entry in raw['nodes'].items():
        if not entry.get('id') or key not in db:
            continue
        row = db[key]
        asc = entry.get('ascendancyName', '')
        if entry.get('isAscendancyStart') and asc:
            classes[asc] = row.get('ascendancy') or row['name']
        nodes[entry['id']] = [key, row['name'], row['node_type'], row['stats'], asc,
                              round(row['x']), round(row['y']), row.get('neighbors', [])]
    skills = {}
    for row in lines('skills/poe2_skills.jsonl'):
        skills.setdefault(norm(row['english_name']), []).append(row)
    gems = {}
    lua = (ROOT / 'cache/ninja-gems-api.lua').read_text(encoding='utf8')
    for block in re.findall(r'\n\t\["[^"\n]+"\] = \{(.*?)\n\t\},', lua, re.S):
        fields = dict(re.findall(r'\n\t\t(\w+) = "([^"\n]+)"', block))
        identifier = fields.get('gameId')
        if not identifier or not identifier.startswith('Metadata/Items/'):
            continue
        name = fields['name']
        options = skills.get(norm(name), [])
        if len(options) > 1:
            options = [r for r in options if fields.get('grantedEffectId') in (r.get('level_effect') or {}).get('headers', [])]
        match = options[0] if len(options) == 1 else {}
        gems[identifier] = [name, match.get('name', ''), match.get('slug', ''),
                            (match.get('icon_file') or '').split('/')[-1],
                            fields.get('gemType') == 'Support' or '\n\t\t\tsupport = true' in block,
                            match.get('description', '')]
    if len(nodes) < 5000 or len(gems) < 900:
        raise ValueError('Incomplete source data')
    result = {'nodes': nodes, 'asc': classes, 'gems': gems, 'source': 'PathOfBuildingCommunity/PathOfBuilding-PoE2 src/Data/Gems.lua • Grinding Gear Games / P2F 0.2.1'}
    (ROOT / 'assets/ninja-index.json').write_text(json.dumps(result, ensure_ascii=False, separators=(',', ':')), encoding='utf8')
    print(len(nodes), 'passive nodes;', len(gems), 'gem IDs;', len(classes), 'ascendancies')

if __name__ == '__main__':
    build()
