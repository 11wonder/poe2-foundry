import base64
import unittest
import zlib
from pathlib import Path
from build_affixes import details, ASSETS

STAFF='''<PathOfBuilding2><Build level="94" className="Witch"/><Items activeItemSet="1"><Item id="1">
Rarity: RARE
Golem Call
Reaping Staff
Item Level: 79
LevelReq: 62
Rune: Perfect Iron Rune
Rune: Hedgewitch Assandra's Rune of Wisdom
Implicits: 3
Grants Skill: Level 18 Reap
{rune}60% increased Spell Damage
{rune}+1 to Level of all Spell Skills
{desecrated}Gain 54% of Damage as Extra Fire Damage
+26 to Intelligence
75% more Spell Damage
+4 to Level of all Spell Skills
85% increased Mana Regeneration Rate
Gain 16% of Elemental Damage as Extra Cold Damage
47% increased Cast Speed
</Item><Item id="2">
Rarity: RARE
Kraken Horn
Ancestral Tiara
Energy Shield: 497
Item Level: 82
LevelReq: 80
Quality: 20
Implicits: 0
32% increased Energy Shield
+25 to maximum Mana
+71 to maximum Energy Shield
{desecrated}98% increased Energy Shield
+32 to Intelligence
+36% to Fire Resistance
15% increased Rarity of Items found
</Item><ItemSet id="1"><Slot name="Weapon 1" itemId="1"/><Slot name="Helmet" itemId="2"/></ItemSet></Items></PathOfBuilding2>'''
STAFF_CODE=base64.urlsafe_b64encode(zlib.compress(STAFF.encode())).decode()

class AffixTests(unittest.TestCase):
    def test_old_card_panel_and_estimate(self):
        from build_affixes import decorate
        from equipment_panel import panel,wegame_stats
        from build_diagnosis import parse_pob_code
        snap=parse_pob_code(STAFF_CODE)
        for item in snap['items']:item.pop('panel_values')
        rec=decorate({'source_pob_code':STAFF_CODE,'snapshot':snap},'zh')
        weapon,helm=rec['snapshot']['items']
        self.assertEqual([r['value'] for r in weapon['panel']['requirements']],[62,68])
        self.assertEqual(weapon['skill_details'][0]['level'],18)
        self.assertEqual([r['value'] for r in helm['panel']['requirements']],[80,115])
        self.assertEqual(helm['panel']['stats'][1],{'value':'497','label':'能量护盾','origin':'item'})
        del helm['panel_values']['Energy Shield']
        self.assertEqual(panel(helm)['stats'][1],{'value':497,'label':'能量护盾','origin':'estimate'})
        self.assertEqual(wegame_stats({'properties':[{'name':'品质','values':[['+20%',1]]},{'name':'能量护盾','values':[['497',1]]}]}),{'Quality':20,'Energy Shield':'497'})

    def test_staff_both_languages(self):
        import build_diagnosis as bd
        import web_ui
        for language in ('zh','en'):
            snap=bd.import_build_for_diagnosis(STAFF_CODE,web_ui.get_db(language),save=False)['snapshot']
            item=snap['items'][0];data=details(item,language=='en')
            rows=data['explicits']
            self.assertEqual([r and r['tier'] for r in rows],['T3','T3','T1','T2','C','C'],item['explicits'])
            self.assertEqual([r['pct'] for x in rows for r in x['rolls']],[50,89,71,100,100])
            self.assertEqual(rows[4]['group'],rows[5]['group'])
            self.assertEqual(rows[4]['sources'][0]['en'],'Transcendent Alloy')
            self.assertEqual(rows[0]['sources'][0]['en'],'Greater Essence of the Infinite')
            self.assertFalse(rows[0]['sources'][0]['confirmed'])
            self.assertEqual(data['desecrated'][0]['tier'],'T2')
            self.assertEqual([x['tier'] for x in data['rune_mods']],['R','R'])
            for r in data['rune_mods']:self.assertTrue(r['sources'][0]['confirmed'])
            for row in [*rows,*data['rune_mods']]:
                for s in row['sources']:
                    self.assertTrue(s['name'] and s['effects'])
                    if s['icon']:
                        self.assertTrue(s['icon'].startswith('/assets/'),s['name'])
                        self.assertTrue((ASSETS/Path(s['icon']).name).is_file())

    def test_unsupported_values_are_not_fabricated(self):
        item={'base_type':'收割长杖','ilvl':79,'explicits':['施法速度提高 47%','+999 智慧','没有此词缀']}
        self.assertEqual(details(item)['explicits'],[None,None,None])
        item['ilvl']=80
        self.assertEqual(details(item)['explicits'][0]['tier'],'T1')
        self.assertFalse(details({**item,'rarity':'Unique'}))
        self.assertFalse(details({**item,'base_type':'未知底材'}))
