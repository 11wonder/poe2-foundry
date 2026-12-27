"""Local-only operations on a saved PoB2 card. No engine or model calls."""
from __future__ import annotations

import base64
import os
import re
import time
import xml.etree.ElementTree as ET
import zlib

import build_diagnosis as bd
import pob_card_fields
from pob_card_tree import apply_tree


def _resolve_gem(db, key, role):
    from pob_gem_catalog import resolve
    return resolve(db, key, role)


class Conflict(ValueError):
    pass


def _decode(code):
    xml = bd._try_decode_pob_xml(code)
    if not xml:
        raise ValueError('Cannot decode PoB2 source / 无法解码 PoB2 原档')
    try:
        root = ET.fromstring(xml, parser=ET.XMLParser(target=ET.TreeBuilder(insert_comments=True)))
    except ET.ParseError as exc:
        raise ValueError('Invalid PoB2 XML / 无效的 PoB2 XML') from exc
    if root.tag not in ('PathOfBuilding', 'PathOfBuilding2') or root.find('Build') is None:
        raise ValueError('Expected a PoB2 build / 需要有效的 PoB2 构筑')
    return xml, root


def _encode(root):
    build = root.find('Build')
    for child in list(build):
        if child.tag in ('PlayerStat', 'MinionStat', 'FullDPSSkill', 'Buffs'):
            build.remove(child)
    # Same marker as the original PR13 codec. It survives XML/code round trips.
    build.set('p2fStale', 'true')
    raw = ET.tostring(root, encoding='utf-8')
    if len(raw) > bd.MAX_POB_XML_BYTES:
        raise ValueError('Build exceeds 10 MiB / 构筑超过 10 MiB')
    return base64.urlsafe_b64encode(zlib.compress(raw)).decode('ascii')


def _state(work, root):
    state = pob_card_fields.fields(root)
    state['slots'] = [{'name': s['name'], 'filled': bool(s['item'].strip())} for s in state['slots']]
    return dict(state, revision=work['revision'],
                edited=work['current'] != work['original'],
                undo=len(work['past']), redo=len(work['future']))


def _entry(records, card_id):
    card = next((r for r in records if r['id'] == card_id), None)
    if not card:
        raise Conflict('Card removed. Reload the list. / 卡片已删除，请刷新列表。')
    return card


def _check(work, rev):
    if not work or work['revision'] != rev:
        raise Conflict('Card changed. Reopen it before editing. / 卡片已变化，请重新打开后再编辑。')


def _slot_item(root, name):
    for slot in pob_card_fields.fields(root)['slots']:
        if slot['name'] == name:
            return slot['item']
    raise ValueError('Unknown equipment slot / 装备栏位无效')


def _apply_gear(root, op):
    kind, slot = op['kind'], op.get('slot')
    write_kind = 'item'
    if kind == 'unequip' and set(op) == {'kind', 'slot'}:
        text = ''
    elif kind == 'equip' and set(op) == {'kind', 'slot', 'item', 'ilvl', 'roll', 'mods'}:
        from pob_item_catalog import make_item
        text = make_item(slot, op['item'], op['ilvl'], op['roll'], op['mods'])
        write_kind = 'replace_item'
    elif kind == 'equip_spare' and set(op) == {'kind', 'slot', 'item'}:
        item_id = op['item']
        if not isinstance(item_id, str) or item_id not in _compatible_spares(root, slot):
            raise ValueError('Spare item is unavailable for this slot / 此栏位不能装备该备用物品')
        pob_card_fields.re_equip(root, slot, item_id)
        return
    elif kind == 'item_values' and set(op) == {'kind', 'slot', 'quality', 'changes'}:
        from pob_item_values import edit
        raw = _slot_item(root, slot)
        if not raw:
            raise ValueError('Nothing is equipped in this slot / 该栏位未装备物品')
        text = edit(raw, op['quality'], op['changes'])
    else:
        raise ValueError('Invalid equipment operation / 装备操作无效')
    pob_card_fields.apply(root, {'kind': write_kind, 'slot': slot, 'item': text})


def _compatible_spares(root, slot):
    from pob_item_catalog import spare_fits
    items = {key: bd._parse_pob_item_text(element.text or '')
             for key, element in pob_card_fields.spares(root).items()}
    return {key: item for key, item in items.items() if spare_fits(slot, item)}


def _spare_view(root, slot, db):
    from pob_item_values import _localized_name
    items = _compatible_spares(root, slot)
    return [{
        'id': key,
        'name': _localized_name(db.uniques, item.get('name') or item['base_type']),
        'base': _localized_name(db.bases, item['base_type']),
        'rarity': item['rarity'].lower(),
    } for key, item in items.items()]


def _snapshot(card, code, db, edited):
    old = card['snapshot']
    snap = bd.parse_pob_code(code, source_label=old.get('source_label', 'PoB2'), source_key=old['source_key'])
    if 'squire_text' in old:
        snap['squire_text'] = old['squire_text']
    snap = bd.normalize_with_db(snap, db)
    for group in snap.get('skills', []):
        if isinstance(group.get('supported_by'), set):
            group['supported_by'] = None
    if edited:
        snap['stats'] = {}
        snap['stats_stale'] = True
    checks = [] if edited else bd.precheck_build(snap, lang=db.lang)
    card.update(snapshot=snap, checks=checks, updated_at=int(time.time()),
                prompt=bd.format_diagnosis_prompt(snap, checks, lang=db.lang))


@bd._card_writer
def _write(card_id, revision, op, db):
    records = bd._load_saved_store()
    card = _entry(records, card_id)
    work = card.get('_pob')
    _check(work, revision)
    kind = op.get('kind')
    before = work['current']
    _, root = _decode(before)
    if kind in ('undo', 'redo', 'restore'):
        if set(op) != {'kind'}:
            raise ValueError('Invalid history action / 历史操作参数无效')
        stack = work['future' if kind == 'redo' else 'past']
        if kind != 'restore' and not stack:
            raise ValueError('No more history / 没有可用的历史版本')
        code = work['original'] if kind == 'restore' else stack.pop()
        _, root = _decode(code)
    else:
        prior = ET.tostring(root)
        if kind == 'tree' and set(op) == {'kind', 'plan'}:
            apply_tree(root, op['plan'], db)
        elif isinstance(kind, str) and kind in pob_card_fields.GEM_GROUP_OPERATIONS:
            pob_card_fields.apply_skill_group(root, op, lambda key, role: _resolve_gem(db, key, role))
        elif kind == 'gem_values' and set(op) == {'kind', 'changes'}:
            pob_card_fields.apply_gem_batch(root, op['changes'])
        elif kind in ('equip', 'unequip', 'item_values', 'equip_spare'):
            _apply_gear(root, op)
        elif kind == 'item':
            raise ValueError('Choose equipment from the atlas / 请从图鉴选择装备')
        else:
            pob_card_fields.apply(root, op)
        code = before if prior == ET.tostring(root) else _encode(root)
    if code == before:
        return _state(work, root)
    if kind not in ('undo', 'redo'):
        work['future'].clear()
    dest = work['future' if kind == 'undo' else 'past']
    dest.append(before)
    while len(dest) > 20 or sum(map(len, dest)) > 8 * 1024 * 1024:
        dest.pop(0)
    _snapshot(card, code, db, code != work['original'])
    work.update(current=code, revision=os.urandom(12).hex())
    result = _state(work, root)
    bd._write_saved_store(records)
    return result


def execute(body, db):
    if not isinstance(body, dict) or not re.fullmatch('[0-9a-f]{12}', str(body.get('id', ''))):
        raise ValueError('Invalid card ID / 卡片 ID 无效')
    card_id = body['id']
    action = body.get('action')
    if action == 'edit' and isinstance(body.get('op'), dict):
        return _write(card_id, body.get('revision'), body['op'], db)
    card = _entry(bd._load_saved_store(), card_id)
    work = card.get('_pob')
    if action == 'inspect':
        if not work:
            return {'readonly': True}
        return _state(work, _decode(work['current'])[1])
    if action == 'export':
        _check(work, body.get('revision'))
        code = work['current']
        return {'code': code, 'xml': _decode(code)[0]}
    if action == 'gem_search':
        from pob_gem_catalog import search
        _check(work, body.get('revision'))
        params = body.get('op')
        if not isinstance(params, dict):
            raise ValueError('Invalid search / 搜索参数无效')
        return search(db, params.get('query', ''), params.get('role'), params.get('offset', 0))
    if action == 'gear':
        from pob_item_values import project
        _check(work, body.get('revision'))
        params = body.get('op')
        if not isinstance(params, dict):
            raise ValueError('Invalid equipment slot / 装备栏位无效')
        slot = params.get('slot')
        _, root = _decode(work['current'])
        text = _slot_item(root, slot)
        spares = _spare_view(root, slot, db)
        if not text.strip():
            return {'item': None, 'spares': spares}
        item = project(text, db)
        display_slots = {'Weapon 1':'Weapon', 'Weapon 2':'Offhand', 'Weapon 1 Swap':'Weapon2',
                         'Weapon 2 Swap':'Offhand2', 'Weapon 1 Set 3':'Weapon3', 'Weapon 2 Set 3':'Offhand3',
                         'Helmet':'Helm', 'Body Armour':'BodyArmour', 'Ring 1':'Ring', 'Ring 2':'Ring2', 'Ring 3':'Ring3'}
        if not slot.startswith(('Flask ', 'Charm ')):
            display = next((entry for entry in card['snapshot'].get('items', [])
                            if entry.get('slot') == display_slots.get(slot, slot)), {})
            item['icon'] = display.get('icon', '')
        return {'item': item, 'spares': spares}
    if action in ('gear_search', 'gear_modifiers'):
        from pob_item_catalog import modifiers, search
        _check(work, body.get('revision'))
        params = body.get('op') or {}
        if not isinstance(params, dict):
            raise ValueError('Invalid search / 搜索参数无效')
        slot, query, offset = params.get('slot'), params.get('query', ''), params.get('offset', 0)
        if action == 'gear_modifiers':
            return modifiers(slot, params.get('item'), query, offset, db.lang)
        return search(slot, query, params.get('rarity', 'all'), offset, db.lang)
    raise ValueError('Invalid card action / 卡片操作无效')
