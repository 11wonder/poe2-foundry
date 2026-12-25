"""One isolated PoB2 calculation per document. Only JSON crosses the process boundary."""
import json
import math
import sys
import xml.etree.ElementTree as ET
from pathlib import Path
import time

sys.path.insert(0, str(Path(__file__).resolve().parent))
from engine import Engine, clean_xml


def config_key(xml):
    """Conservatively compare the active inputs and conditions.

    PoB2 reads top-level legacy options into config set 1. Keep them distinct
    from explicit sets because element order can affect which value is loaded.
    """
    config = ET.fromstring(xml).find('Config')
    if config is None:
        return ((), (), ())
    sets = config.findall('ConfigSet')
    selected = config.get('activeConfigSet') or '1'
    active = next((s for s in sets if s.get('id') == selected), None)
    def rows(parent):
        if parent is None:
            return ()
        return tuple((n.tag, tuple(sorted(n.attrib.items())), n.text or '')
                     for n in parent if n.tag != 'ConfigSet')
    legacy = rows(config) if selected == '1' else ()
    order = tuple('set' if n.tag == 'ConfigSet' else 'legacy' for n in config
                  if n is active or (selected == '1' and n.tag != 'ConfigSet'))
    return (legacy, rows(active), order)


def requested_effect_matches(xml, row):
    root = ET.fromstring(xml)
    build, skills = root.find('Build'), root.find('Skills')
    if skills is None:
        return True
    sets = skills.findall('SkillSet')
    if sets:
        active = skills.get('activeSkillSet') or '1'
        skills = next((s for s in sets if s.get('id') == active), sets[0])
    groups = skills.findall('Skill')
    if not groups:
        return True  # Empty drafts can still calculate life and defences.
    group = int(build.get('mainSkillIndex') or build.get('mainSocketGroup') or 1)
    if not 1 <= group <= len(groups) or group != row.get('group'):
        return False
    wanted = int(groups[group-1].get('mainActiveSkill') or 1)
    return wanted == row.get('activeEffectIndex') if row.get('skillLinked') else wanted == 1


def skill_key(row):
    if not row.get('skill') or row.get('skillLinked') is False or row.get('requestedEffectMatched') is False:
        return None
    minion = row.get('minion') or {}
    return (row.get('skillId'), row['skill'], row.get('group'), row.get('activeEffectIndex'),
            minion.get('skillId'), minion.get('skill'))


def compare(body):
    base = body['buildXml']
    candidate = body.get('candidateXml')
    clean_xml(base)
    if candidate is not None:
        clean_xml(candidate)
    start = time.monotonic()
    engine = Engine()
    try:
        first = engine.calculate(base)
        first['requestedEffectMatched'] = requested_effect_matches(base, first)
        result = dict(engine='Path of Building 2', version='0.26.0', lua=engine.lua,
                      revision=body.get('revision'), baseline=first, snapshot=False)
        if candidate is not None:
            second = engine.calculate(candidate)
            second['requestedEffectMatched'] = requested_effect_matches(candidate, second)
            result['candidate'] = second
            result['delta'] = {k: second['stats'][k] - v for k,v in first['stats'].items() if k in second['stats']}
            result['sameSkill'] = skill_key(first) is not None and skill_key(first) == skill_key(second)
            result['sameConfig'] = config_key(base) == config_key(candidate)
            result['sameCharacterConditions'] = all(first.get(k) == second.get(k)
                                                     for k in ('classId', 'ascendClassId', 'level', 'treeVersion'))
            if body.get('addedNode') and str(body['addedNode']) not in second['allocated']:
                raise ValueError('PoB2 did not allocate the requested node')
            if body.get('gemSlot') and second['gems'].get(body['gemSlot']) != body.get('gemId'):
                raise ValueError('PoB2 did not resolve this support in the requested slot')
        if body.get('verify') is True:
            if candidate is not None:
                raise ValueError('Round-trip verification requires a single build')
            saved = engine.reserialize()
            reopened = engine.calculate(saved)
            changed = [key for key in sorted(first['stats'].keys() | reopened['stats'].keys())
                       if key not in first['stats'] or key not in reopened['stats']
                       or not math.isclose(first['stats'][key], reopened['stats'][key], rel_tol=1e-8, abs_tol=1e-6)]
            if not math.isclose((first.get('minion') or {}).get('combinedDPS', 0),
                                (reopened.get('minion') or {}).get('combinedDPS', 0), rel_tol=1e-8, abs_tol=1e-6):
                changed.append('Minion.CombinedDPS')
            result['verification'] = {
                'requestedEffectMatched': first['requestedEffectMatched'],
                'roundTrip': first['requestedEffectMatched'] and not changed and skill_key(first) == skill_key(reopened) and all(first.get(key) == reopened.get(key) for key in
                                 ('skill', 'group', 'weaponSet', 'level', 'treeVersion', 'classId', 'ascendClassId', 'gems', 'equipped','allocated','enabled','nodeModes','socketed','points')),
                'allocated': sorted(first['allocated']), 'gems': first['gems'],
                'changedStats': changed,
                'reserializedBytes': len(saved.encode('utf8')),
                'reloadedSkill': reopened.get('skill'), 'reloadedStats': reopened['stats'],
            }
        for row in (first, result.get('candidate')):
            if row:
                row.pop('allocated'); row.pop('gems'); row['warnings'] = row['warnings'] or []
        result['elapsed']=round(time.monotonic()-start,3)
        return result
    finally:
        engine.close()


if __name__=='__main__':
    try:
        raw=sys.stdin.buffer.read(20*1024*1024+1)
        if len(raw)>20*1024*1024: raise ValueError('Input too large')
        answer=compare(json.loads(raw))
    except (ValueError, RuntimeError, KeyError, TypeError, OSError, AttributeError) as exc:
        answer={'error':str(exc)[:350]}
    sys.stdout.buffer.write(json.dumps(answer, allow_nan=False).encode('utf8'))
