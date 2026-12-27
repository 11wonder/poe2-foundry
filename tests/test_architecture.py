import base64
import copy
import json
import shutil
import subprocess
import unittest
import zlib

import build_diagnosis as bd
from build_model import Build
from game_data import Catalog, registry, same_modifier
from frontend import SCRIPTS, STYLES, bundle
from equipment_data import records
import web_ui


class ArchitectureTests(unittest.TestCase):
    def test_unique_cross_language_names_and_icons(self):
        for lang, prefix in (("zh", "en/"), ("en", "")):
            data = registry(web_ui.get_db(lang))
            for source in records(prefix + "uniques/poe2_uniques.jsonl"):
                with self.subTest(lang=lang, slug=source["slug"]):
                    item = {"name": source["name"], "base_type": source["base_type"]}
                    self.assertIsNotNone(data.identify_unique(item))
                    self.assertEqual(item["db_slug"], source["slug"])

    def test_ambiguous_alias_requires_id(self):
        self.assertIsNone(registry(web_ui.get_db("zh")).identify_unique({"name": "夜临"}))
        table = Catalog("skills", [{"name": "Same", "slug": "A"}, {"name": "Same", "slug": "B"}])
        self.assertIsNone(table.resolve("Same"))
        self.assertEqual(table.resolve("Same", "B")["slug"], "B")
        self.assertFalse(same_modifier({"level": 1}, {"level": 2}))

    def test_weapon_skill_internal_id(self):
        db = registry(web_ui.get_db("zh"))
        for ident, slug in [("ShieldBlockPlayer", "Raise_Shield"), ("ParryPlayer", "Parry")]:
            self.assertEqual(db.skill({"skill_id":ident,"name":ident,"role":"active"})["slug"],slug)
            self.assertIsNone(db.skill({"skill_id":ident,"name":ident,"role":"support"}))

    def test_elemental_discharge_roles(self):
        import build_diagnosis as bd
        for lang in ("zh", "en"):
            db = web_ui.get_db(lang)
            name = "Elemental Discharge"
            card = {"snapshot":{"source":"pob","skills":[
                {"name":name, "level":18, "skill_source":"item",
                 "supports":[{"name":name, "is_support":True}]}]}}
            group = bd.localize_build_record(card, db)["snapshot"]["skills"][0]
            for row, slug in [(group, "Elemental_Discharge"),
                              (group["supports"][0], "SupportGemElementalDischarge")]:
                self.assertEqual(row["db_slug"], slug)
                self.assertEqual(row["db_name"], "元素解放" if lang == "zh" else name)
                self.assertEqual(row["icon"], "/skill-icons/" + slug + ".webp")
                self.assertTrue(row["hover"])
            self.assertIsNone(registry(db).skill({"name":name}))

    def test_schema_keeps_unknown_fields_and_role(self):
        for source in ("ninja_build", "wegame", "pob"):
            raw = {"source": source, "opaque": {"keep": True}, "skills": [
                {"name": "Main", "supports": [{"name": "Spark", "is_support": False, "level": 17},
                                              {"name": "Chain", "is_support": True}]}]}
            build = Build.read(raw)
            self.assertEqual([g.role for g in build.skill_groups[0].socketed_gems], ["active", "support"])
            self.assertEqual(build.project()["opaque"], {"keep": True})
            self.assertEqual(Build.read(json.loads(json.dumps(raw))).project(), raw)

    def test_existing_pob_card_recovers_missing_gem(self):
        xml = b"""<PathOfBuilding2><Build level="90"/><Items/><Skills>
        <Skill source="Item:9"><Gem nameSpec="Main"/><Gem nameSpec="Spark" level="17"/>
        <Gem nameSpec="Chain" skillId="SupportChain"/></Skill></Skills></PathOfBuilding2>"""
        code = base64.urlsafe_b64encode(zlib.compress(xml)).decode()
        old = {"skills": [{"name": "Main", "supports": [{"name": "Chain"}]}]}
        view = copy.deepcopy(old)
        bd._restore_skill_metadata(view, code)
        group = Build.read(view).skill_groups[0]
        self.assertEqual(group.source, "item")
        self.assertEqual([g.role for g in group.socketed_gems], ["active", "support"])
        self.assertEqual(len(old["skills"][0]["supports"]), 1)

    @unittest.skipUnless(shutil.which("node"), "Node required")
    def test_client_bundle_and_roles(self):
        subprocess.run(["node", "--check"], input=bundle(SCRIPTS), check=True)
        self.assertIn(b"#bd-asc-art", bundle(STYLES))
        script = bundle(["cards/model.js"]) + b"""
const assert = require('node:assert/strict');
const [group] = cardSkillGroups({skills:[{skill_source:'item',supports:[{is_support:false},{role:'support'}]}]});
assert.equal(cardSkillOrigin(group,true),'Item skill');
const effect={skill_source:'generated',name:'EnemyExplode',unnamed:true};
assert.equal(pobEffect(effect,true),'Enemy explosion');
assert.equal(pobEffect({...effect,name:'ThornsPlayer'},true),'Thorns');
assert.equal(pobEffect({...effect,source_slot:'Weapon2'}),'');
assert.equal(pobEffect({...effect,supports:[{}]}),'');
assert.equal(cardSkillGroups({skills:[effect,{...group,group_index:8} ]})[0].group_index,8);
for(const slot of ['Weapon','Offhand','Weapon2','Offhand2','Weapon3','Offhand3']){
  const label=cardSkillOrigin({...group,source_slot:slot},true);
  assert.ok(label.includes('hand'));
  assert.ok(label.endsWith('I'.repeat(Number(slot.at(-1))||1)));
}
assert.equal(cardGemCount(group,true),'1 Active \\u00b7 1 Support');
"""
        subprocess.run(["node"], input=script, check=True)
