"""Offline HTTP integration for private PoB-card editing and exports."""
import base64
import http.client
import json
from pathlib import Path
import sys
import tempfile
import threading
import unittest
from unittest.mock import patch
import xml.etree.ElementTree as ET
import zlib

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
import agent_demo  # noqa: E402
import build_diagnosis as bd  # noqa: E402

XML = '<PathOfBuilding><Build level="92" className="Warrior" ascendClassName="Titan"/></PathOfBuilding>'
CODE = base64.urlsafe_b64encode(zlib.compress(XML.encode())).decode()


class CardEditHttpTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.TemporaryDirectory()
        cls.store = Path(cls.tmp.name) / 'userdata' / 'p2f.db'
        cls.patches = [patch.object(agent_demo, 'load_dotenv'), patch.object(agent_demo, 'SETTINGS_PATH', Path(cls.tmp.name) / 'settings.json'), patch.object(bd, 'SAVED_BUILDS_PATH', cls.store)]
        for item in cls.patches:
            item.start()
        import web_ui
        cls.ui = web_ui
        cls.old_log = web_ui.Handler.log_message
        web_ui.Handler.log_message = lambda *a, **k: None
        cls.servers = [web_ui.create_http_server(0)[0] for _ in range(2)]
        cls.threads = [threading.Thread(target=s.serve_forever, kwargs={'poll_interval': .02}, daemon=True) for s in cls.servers]
        for thread in cls.threads:
            thread.start()

    @classmethod
    def tearDownClass(cls):
        for server in cls.servers:
            server.shutdown()
            server.server_close()
        for thread in cls.threads:
            thread.join(2)
        cls.ui.Handler.log_message = cls.old_log
        for item in reversed(cls.patches):
            item.stop()
        cls.tmp.cleanup()

    def request(self, port, path, method='GET', body=None, origin=True):
        conn = http.client.HTTPConnection('127.0.0.1', port, timeout=15)
        headers = {'Content-Type': 'application/json'}
        if origin:
            headers['Origin'] = f'http://127.0.0.1:{port}'
        try:
            conn.request(method, path, json.dumps(body) if body is not None else None, headers)
            response = conn.getresponse()
            raw = response.read()
            return response.status, json.loads(raw) if raw else None
        finally:
            conn.close()

    def edit(self, port, revision, kind, **fields):
        return self.request(port, '/api/builds/editor', 'POST', {'id': self.card_id, 'revision': revision, 'action': 'edit', 'op': {'kind': kind, **fields}, 'lang': 'zh'})

    def test_batch_preview_rollback_and_undo(self):
        code = (ROOT / 'examples/ritualist-94.txt').read_text(encoding='utf8').strip()
        port = self.servers[0].server_port
        _, card = self.request(port, '/api/build/import', 'POST', {'input': code, 'lang': 'zh'})
        revision = card['edit_revision']
        self.card_id = card['id']

        def call(action, ops):
            return self.request(port, '/api/builds/editor', 'POST',
                dict(id=self.card_id, revision=revision, lang='zh', action=action,
                     op=dict(kind='batch', ops=ops)))

        ops = [dict(kind='level', level=95),
               dict(kind='item_values', slot='Weapon 1 Swap', quality=29, changes=[])]
        before = self.store.read_bytes()
        self.assertEqual(call('edit', ops + [dict(kind='level', level=200)])[0], 400)
        self.assertEqual(call('preview', [dict(kind='undo')])[0], 400)
        status, result = call('preview', ops)
        self.assertEqual(status, 200, result)
        self.assertEqual(len(result['changes']), 2)
        self.assertEqual(self.store.read_bytes(), before)
        status, result = call('edit', ops)
        self.assertEqual((status, result['level'], result['undo']), (200, 95, 1))
        self.assertEqual(call('edit', ops)[0], 409)
        status, restored = self.edit(port, result['revision'], 'undo')
        self.assertEqual((status, restored['level'], restored['edited']), (200, 94, False))

    def test_full_edit_lifecycle_and_privacy(self):
        port, other = [s.server_port for s in self.servers]
        status, imported = self.request(port, '/api/build/import', 'POST', {'input': CODE, 'lang': 'zh', 'save': True})
        self.assertEqual(status, 200, imported)
        self.card_id = imported['id']
        status, state = self.request(other, '/api/builds/editor', 'POST', {'id': self.card_id, 'action': 'inspect', 'lang': 'zh'})
        self.assertEqual((status, state['level'], state['edited']), (200, 92, False))
        initial = state['revision']
        status, edited = self.edit(port, initial, 'level', level=93)
        self.assertEqual((status, edited.get('level'), edited.get('edited'), edited.get('undo')), (200, 93, True, 1), edited)
        self.assertEqual(self.edit(other, initial, 'level', level=94)[0], 409)
        status, card = self.request(other, f'/api/builds/{self.card_id}')
        self.assertEqual((status, card['snapshot']['character']['level'], card['snapshot']['stats_stale']), (200, 93, True))
        status, stale = self.request(port, '/api/builds/editor', 'POST', {'id': self.card_id, 'revision': edited['revision'], 'action': 'export', 'lang': 'zh'})
        self.assertEqual(status, 200)
        self.assertIn('p2fStale="true"', stale['xml'])
        status, reimported = self.request(port, '/api/build/import', 'POST', {'input': stale['code'], 'lang': 'en', 'save': False})
        self.assertEqual(status, 200)
        self.assertTrue(reimported['snapshot']['stats_stale'])
        self.assertEqual(reimported['snapshot']['stats'], {})
        self.assertEqual(reimported['checks'], [])
        self.assertNotIn('Life 0', reimported['prompt'])
        recalculated = ET.fromstring(stale['xml'])
        ET.SubElement(recalculated.find('Build'), 'PlayerStat', {'stat': 'Life', 'value': '0'})
        recalc_code = base64.urlsafe_b64encode(zlib.compress(ET.tostring(recalculated))).decode()
        recalc = bd.parse_pob_code(recalc_code)
        self.assertFalse(recalc['stats_stale'])
        self.assertEqual(recalc['stats']['life'], 0)
        status, undone = self.edit(other, edited['revision'], 'undo')
        self.assertEqual((status, undone['level'], undone['redo']), (200, 92, 1))
        status, redone = self.edit(port, undone['revision'], 'redo')
        self.assertEqual((status, redone['level'], redone['edited']), (200, 93, True))
        status, restored = self.edit(other, redone['revision'], 'restore')
        self.assertEqual((status, restored['level'], restored['edited'], restored['redo']), (200, 92, False, 0))
        status, exported = self.request(port, '/api/builds/editor', 'POST', {'id': self.card_id, 'revision': restored['revision'], 'action': 'export', 'lang': 'zh'})
        self.assertEqual(status, 200)
        self.assertEqual(exported['xml'], XML)
        self.assertEqual(zlib.decompress(base64.urlsafe_b64decode(exported['code'])).decode(), XML)
        status, roundtrip = self.request(other, '/api/build/import', 'POST', {'input': exported['code'], 'lang': 'zh', 'save': True})
        self.assertEqual(status, 200, roundtrip)
        status, checked = self.request(port, '/api/builds/editor', 'POST', {'id': roundtrip['id'], 'action': 'inspect', 'lang': 'zh'})
        self.assertEqual((status, checked['level'], checked['edited']), (200, 92, False))
        self.card_id = roundtrip['id']

        # GET, gallery, and the real chat injection path must not expose source/history.
        _, listing = self.request(other, '/api/builds')
        captured = []
        def fake_chat(messages, *args, **kwargs):
            captured.extend(messages)
            return {'answer': 'offline'}
        with patch.object(self.ui, 'run_chat', side_effect=fake_chat):
            status, _ = self.request(port, '/api/chat', 'POST', {'messages': [{'role': 'user', 'content': 'inspect'}], 'attached_build_ids': [self.card_id], 'mode': 'single', 'api_key': 'synthetic', 'lang': 'zh'})
        self.assertEqual(status, 200)
        public = json.dumps([card, listing, captured])
        for private in (CODE, exported['code'], '"_pob"', '"past"', '"future"', '"original"'):
            self.assertNotIn(private, public)

        self.assertEqual(self.request(port, '/api/builds/editor', 'POST', origin=False)[0], 403)
        before = self.store.read_bytes()
        with patch.object(bd, '_write_saved_store', side_effect=OSError('synthetic disk failure')):
            self.assertEqual(self.edit(other, checked['revision'], 'level', level=95)[0], 503)
        self.assertEqual(self.store.read_bytes(), before)
        status, after = self.request(port, '/api/builds/editor', 'POST', {'id': self.card_id, 'revision': checked['revision'], 'action': 'export', 'lang': 'zh'})
        self.assertEqual((status, after['xml']), (200, XML))

    def test_equipment_uses_atlas_ids_and_numeric_fields_not_source_text(self):
        port = self.servers[0].server_port
        code = (ROOT / 'examples/ritualist-94.txt').read_text(encoding='utf-8').strip()
        _, card = self.request(port, '/api/build/import', 'POST', {'input': code, 'lang': 'zh'})
        self.card_id = card['id']
        revision = card['edit_revision']
        def call(action, **op):
            return self.request(port, '/api/builds/editor', 'POST',
                                dict(id=self.card_id, revision=revision, action=action, op=op, lang='zh'))
        slot = 'Weapon 1 Swap'
        for action in ('inspect', 'gear'):
            status, result = call(action, slot=slot)
            self.assertEqual(status, 200)
            self.assertNotRegex(json.dumps(result), r'Unique ID:|Rarity:|\{(?:tags|range):')
        self.assertEqual(result['item']['name'], '信仰之锤')
        self.assertEqual(self.edit(port, revision, 'item', slot=slot, item='Rarity: NORMAL\nTest')[0], 400)
        status, state = self.edit(port, revision, 'item_values', slot=slot, quality=29, changes=[])
        self.assertEqual(status, 200)
        revision = state['revision']
        self.assertEqual(call('gear', slot=slot)[1]['item']['quality'], 29)
        status, found = call('gear_search', slot=slot, query='伟岸巨锤', rarity='base')
        self.assertEqual(status, 200)
        self.assertTrue(found['items'])
        status, state = self.edit(port, revision, 'equip', slot=slot, item=found['items'][0]['id'], ilvl=82, roll=50, mods=[])
        self.assertEqual(status, 200)
        revision = state['revision']
        self.assertEqual(call('gear', slot=slot)[1]['item']['ilvl'], 82)
        status, info = call('gear', slot=slot)
        self.assertEqual(status, 200)
        old = next(row for row in info['spares'] if row['name'] == '信仰之锤')
        self.assertNotRegex(json.dumps(old), r'Unique ID:|Rarity:|\{(?:tags|range):')
        status, exported = call('export')
        self.assertEqual(status, 200)
        source = ET.fromstring(exported['xml'])
        old_item = next(node for node in source.findall('Items/Item') if node.get('id') == old['id'])
        self.assertIn('Quality: +29%', old_item.text.splitlines())
        self.assertIn('The Hammer of Faith', old_item.text)
        status, switched = self.edit(port, revision, 'equip_spare', slot=slot, item=old['id'])
        self.assertEqual(status, 200, switched)
        revision = switched['revision']
        self.assertEqual(call('gear', slot=slot)[1]['item']['quality'], 29)
        self.assertEqual(self.edit(port, revision, 'equip_spare', slot=slot, item=old['id'])[0], 400)
        status, state = self.edit(port, revision, 'unequip', slot=slot)
        self.assertEqual(status, 200)
        revision = state['revision']
        self.assertIsNone(call('gear', slot=slot)[1]['item'])

    def test_skill_group_catalog_replace_add_remove_primary_and_export(self):
        xml = '''<PathOfBuilding2><Build level="92" className="Witch" ascendClassName="Infernalist" mainSkillIndex="2"/>
          <Items activeItemSet="1"><ItemSet id="1"/></Items>
          <Skills activeSkillSet="1"><SkillSet id="1" title="Player">
            <Skill enabled="true" label="Player skills" mainActiveSkill="1" set1="true" set2="false" set3="true"><Gem gemId="Metadata/Items/Gems/SkillGemFireball" nameSpec="Fireball" level="20" quality="10"/></Skill>
            <Skill removed="true" source="Item" label="Generated removal marker"/>
            <Skill enabled="true" label="Second player group" mainActiveSkill="1"><Gem gemId="Metadata/Items/Gems/SkillGemTemporalChains" nameSpec="Temporal Chains" level="10"/></Skill>
            <Skill enabled="false" source="Item" label="Item granted"><Gem skillId="FakeItemSkill" nameSpec="Item skill"/></Skill>
            <Skill enabled="true" label="Squire links"><Gem skillId="SquireCompanionPlayer" nameSpec="Summon Squire" skillMinionItemSet="2"/><Gem skillId="CompanionActive" nameSpec="Companion skill"/><Gem skillId="SupportCompanion" nameSpec="Companion support"/></Skill>
          </SkillSet><SkillSet id="2" title="Inactive"><Skill enabled="true"><Gem gemId="Metadata/Items/Gems/SkillGemFireball" nameSpec="Fireball"/></Skill></SkillSet></Skills>
          <Calcs><Input name="skill_number" number="3"/></Calcs></PathOfBuilding2>'''
        code = base64.urlsafe_b64encode(zlib.compress(xml.encode())).decode()
        port = self.servers[0].server_port
        status, card = self.request(port, '/api/build/import', 'POST', {'input': code, 'lang': 'zh'})
        self.assertEqual(status, 200, card)
        self.card_id = card['id']; revision=card['edit_revision'];self._revision=revision
        original_squire=ET.fromstring(xml).find('./Skills/SkillSet/Skill[@label="Squire links"]')
        def call(action, **op):
            return self.request(port, '/api/builds/editor', 'POST',
                                dict(id=self.card_id, revision=self._revision, action=action, op=op, lang='zh'))
        status, info=call('inspect')
        self.assertEqual(status, 200)
        self.assertEqual([g['index'] for g in info['groups']], [0,1,2,3])
        self.assertTrue(info['groups'][1]['primary'])
        self.assertTrue(info['groups'][3]['protected'])
        self.assertEqual(self.edit(port,revision,'remove_group',group=3)[0],400)
        status, page=call('gem_search', query='Temporal Chains', role='active', offset=0)
        self.assertEqual(status, 200)
        temporal=next((row for row in page['items'] if row['english_name']=='Temporal Chains'),None)
        self.assertIsNotNone(temporal)
        status, preview = call('preview', kind='batch', ops=[
            dict(kind='replace_gem', group=0, gem=0, id='Temporal Chains',
                 level=18, quality=5, enabled=True)])
        self.assertEqual(status, 200, preview)
        self.assertIn('Temporal Chains', preview['changes'][0]['after'])
        status,state=self.edit(port,revision,'replace_gem',group=0,gem=0,id=temporal['id'],level=18,quality=5,enabled=True)
        self.assertEqual(status,200,state)
        revision=state['revision']
        self._revision=revision
        status,page=call('gem_search',query='Rapid Casting',role='support',offset=0)
        self.assertEqual(status,200)
        rapid=next(row for row in page['items'] if row['english_name']=='Rapid Casting I')
        status,state=self.edit(port,revision,'add_support',group=0,id=rapid['id'],level=18,quality=5,enabled=True)
        self.assertEqual(status,200,state);revision=state['revision'];self._revision=revision
        status,state=self.edit(port,revision,'remove_support',group=0,gem=1)
        self.assertEqual(status,200,state);revision=state['revision'];self._revision=revision
        status,actives=call('gem_search',query='Fireball',role='active',offset=0)
        self.assertEqual(status,200)
        new_active=next(row for row in actives['items'] if row['english_name']=='Fireball')
        status,after=self.request(port,'/api/builds/editor','POST',
            {'id':self.card_id,'revision':revision,'action':'edit','op':{'kind':'add_group','id':new_active['id'],'level':20,'quality':0,'enabled':True},'lang':'zh'})
        self.assertEqual(status,200,after);revision=after['revision'];self._revision=revision
        status,info=call('inspect');self.assertEqual(status,200)
        self.assertEqual([g['index'] for g in info['groups']], [0,1,2,3,4])
        self.assertTrue(info['groups'][1]['primary'])
        self.assertEqual(self.edit(port,revision,'remove_support',group=0,gem=0)[0],400)
        status,result=self.request(port,'/api/builds/editor','POST',
            {'id':self.card_id,'revision':revision,'action':'edit','op':{'kind':'primary_group','group':4},'lang':'zh'})
        self.assertEqual(status,200,result);revision=result['revision'];self._revision=revision
        status,result=self.request(port,'/api/builds/editor','POST',
            {'id':self.card_id,'revision':revision,'action':'edit','op':{'kind':'remove_group','group':1},'lang':'zh'})
        self.assertEqual(status,200,result);revision=result['revision'];self._revision=revision
        status,exported=self.request(port,'/api/builds/editor','POST',
            {'id':self.card_id,'revision':revision,'action':'export','lang':'zh'})
        self.assertEqual(status,200,exported)
        root=ET.fromstring(exported['xml'])
        active=root.find('Skills/SkillSet[@id="1"]')
        self.assertEqual(root.find('Skills/SkillSet[@id="2"]').find('Skill/Gem').get('nameSpec'),'Fireball')
        self.assertEqual(sum(1 for group in active.findall('Skill') if group.get('removed')!='true'),4)
        self.assertEqual(root.find('Calcs/Input').get('number'),'4')
        self.assertEqual(root.find('Build').get('mainSocketGroup'),'4')
        self.assertIsNone(root.find('Build').get('mainSkillIndex'))
        self.assertEqual(active.findall('Skill')[0].get('set2'),'false')
        self.assertEqual(sum(1 for g in active.findall('Skill') if g.get('removed')=='true'),1)
        self.assertEqual(ET.tostring(active.find('Skill[@label="Squire links"]')),ET.tostring(original_squire))
        status, reimport=self.request(port,'/api/build/import','POST',{'input':exported['code'],'save':False,'lang':'en'})
        self.assertEqual(status,200,reimport)
        self.assertEqual(next(g['name'] for g in reimport['snapshot']['skills'] if g['primary']),'Fireball')
