"""Offline Chrome integration: source decoding, game-ID maps and stored-role round trips."""
from __future__ import annotations

import base64
import contextlib
import json
import os
import shutil
import subprocess
import tempfile
import threading
import time
import unittest
from unittest.mock import patch
import urllib.request
import zlib
from pathlib import Path

try:
    import websocket
except ImportError:  # pragma: no cover - environment-dependent
    websocket = None

ROOT = Path(__file__).resolve().parents[1]
CHROME = Path(os.environ.get('P2F_TEST_BROWSER') or shutil.which('google-chrome') or shutil.which('chromium')
              or shutil.which('chrome') or r"C:\Program Files\Google\Chrome\Application\chrome.exe")


@contextlib.contextmanager
def chrome_profile():
    """Python 3.9-compatible profile cleanup after the Chrome process exits."""
    profile = tempfile.mkdtemp(prefix="p2f-chrome-test-")
    try:
        yield profile
    finally:
        shutil.rmtree(profile, ignore_errors=True)


@unittest.skipUnless(websocket and CHROME.exists(), "Chrome + websocket-client required for browser integration test")
class BuildImportBrowserTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        import web_ui
        import build_diagnosis
        store=tempfile.TemporaryDirectory()
        cls.addClassCleanup(store.cleanup)
        isolated=patch.multiple(build_diagnosis,SAVED_BUILDS_PATH=Path(store.name)/'cards.json',PLANNER_TREE_STATE_PATH=Path(store.name)/'tree.json',_LIVE_PLANNER_TREE=None)
        isolated.start();cls.addClassCleanup(isolated.stop)
        cls.web_ui = web_ui
        cls._old_log = web_ui.Handler.log_message
        web_ui.Handler.log_message = lambda *args, **kwargs: None
        cls.server, _ = web_ui.create_http_server(0, host="127.0.0.1", max_attempts=1)
        cls.port = cls.server.server_port
        cls.thread = threading.Thread(target=cls.server.serve_forever, daemon=True)
        cls.thread.start()
        from build_reference import reference
        from build_catalog import item_index
        cls.index = reference()
        cls.unique = item_index()

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()
        cls.server.server_close()
        cls.thread.join(timeout=5)
        cls.web_ui.Handler.log_message = cls._old_log

    def test_ninja_and_pob2_import_mapping_storage_and_export(self):
        with urllib.request.urlopen(f'http://127.0.0.1:{self.port}/api/update_status', timeout=5) as response:
            self.assertEqual(response.status,200)
        with urllib.request.urlopen(f"http://127.0.0.1:{self.port}/api/passive_graph?lang=en", timeout=20) as response:
            graph = json.load(response)
        witch = next(g for g in graph["class_groups"] if any(a.get("id") == "Witch1" for a in g.get("ascendancies", [])))
        start = witch["start"]
        neighbor = next(b if a == start else a for a, b in graph["edges"] if a == start or b == start
                        if not graph["nodes"].get(b if a == start else a, {}).get("asc"))
        reverse = {row[0]: api_id for api_id, row in self.index["nodes"].items()}
        self.assertIn(start, reverse)
        self.assertIn(neighbor, reverse)
        gem_id, gem_row = next((key, row) for key, row in self.index["gems"].items() if row[4] is False)
        support_id, support_row = next((key, row) for key, row in self.index["gems"].items() if row[4] is True)
        ninja = {
            "name": "Fixture Ninja", "author": "test", "ascendancy": "Sorceress1", "class_key":"Sorceress",
            "passives": [{"id": reverse[start], "weapon_sets": [1, 2]}, {"id": reverse[neighbor]}],
            "skills": [{"id": gem_id, "level": 20, "support_skills": [{"id": support_id, "level": 20}]}],
        }
        ninja_text = json.dumps(ninja, ensure_ascii=False)
        item_name = next(iter(self.unique["bases"].values()))[0]
        xml = f'''<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding2><Build name="Fixture PoB" className="Witch" ascendClassName="Infernalist" level="94" mainSocketGroup="2"/>
<Tree activeSpec="2"><Spec ascendancyInternalId="Other1" nodes="999"/><Spec treeVersion="1_0" ascendancyInternalId="Witch1" nodes="{start},{neighbor}"/></Tree>
<Items activeItemSet="1"><ItemSet id="1"><Slot name="Weapon 1" itemId="1"/><Slot name="Weapon 1 Swap" itemId="0"/><Slot name="Weapon 2"/><Slot name="Ring 1" itemId="2"/></ItemSet>
<Item id="1">\nRarity: RARE\nFixture Wand\n{item_name}\n\n--------\n+3 to Level of all Spell Skills</Item><Item id="2">\nRarity: NORMAL\nFixture Ring\n{item_name}</Item></Items>
<Skills activeSkillSet="1"><SkillSet id="1"><Skill slot="2" mainActiveSkill="1"><Gem gemId="{gem_id}" nameSpec="Fixture Spell" level="20"/><Gem gemId="{support_id}" nameSpec="Fixture Support" level="19"/></Skill>
<Skill slot="5" mainActiveSkill="3"><Gem gemId="{gem_id}" nameSpec="Fixture Alternate" level="21"/></Skill></SkillSet></Skills>
</PathOfBuilding2>'''
        xml_b64 = base64.b64encode(xml.encode()).decode()
        expected_ninja = ninja_text
        with chrome_profile() as profile:
            chrome = subprocess.Popen([str(CHROME), "--headless=new", "--no-first-run", "--no-default-browser-check",
                                       "--remote-debugging-port=0", "--window-size=1440,1000",
                                       "--user-data-dir=" + profile, "about:blank"],
                                      stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
            ws = None
            try:
                active_port = Path(profile) / "DevToolsActivePort"
                for _ in range(120):
                    if active_port.exists():
                        break
                    time.sleep(.05)
                else:
                    self.fail("Chrome DevTools did not start")
                port = int(active_port.read_text().splitlines()[0])
                with urllib.request.urlopen(f"http://127.0.0.1:{port}/json/list", timeout=5) as response:
                    page = next(x for x in json.load(response) if x.get("type") == "page")
                ws = websocket.create_connection(page["webSocketDebuggerUrl"], suppress_origin=True, timeout=15)
                seq = 0
                script_requests = {}

                def call(method, **params):
                    nonlocal seq
                    seq += 1
                    ws.send(json.dumps({"id": seq, "method": method, "params": params}))
                    while True:
                        message = json.loads(ws.recv())
                        event=message.get('method');event_data=message.get('params',{})
                        if event=='Network.requestWillBeSent' and event_data.get('type')=='Script':
                            path=urllib.parse.urlsplit(event_data['request']['url']).path
                            if path.startswith('/assets/'):script_requests[event_data['requestId']]=path
                        if event=='Network.loadingFailed' and event_data['requestId'] in script_requests and not event_data.get('canceled'):
                            self.fail('Script load failed: '+script_requests[event_data['requestId']]+' '+event_data.get('errorText',''))
                        if message.get('method')=='Page.javascriptDialogOpening' and message['params']['type']=='beforeunload':
                            # Accept the unsaved-work warning only in this isolated test profile.
                            ws.send(json.dumps({'id':9000000,'method':'Page.handleJavaScriptDialog','params':{'accept':True}}))
                        if message.get("method") == "Runtime.exceptionThrown":
                            self.fail("Browser exception: " + json.dumps(message["params"]["exceptionDetails"], ensure_ascii=False))
                        if message.get("id") == seq:
                            self.assertNotIn("error", message, message)
                            return message.get("result", {})

                def js(expression):
                    result = call("Runtime.evaluate", expression=expression, awaitPromise=True,
                                  returnByValue=True, userGesture=True)
                    self.assertNotIn("exceptionDetails", result, result)
                    return result["result"].get("value")

                call("Runtime.enable")
                call("Page.enable")
                call("Network.enable")
                call("Network.setBlockedURLs", urls=["https://*", "*/api/update_check*", "*/api/chat*", "*/api/vision/*"])
                call("Page.navigate", url=f"http://127.0.0.1:{self.port}/")
                for _ in range(1000):
                    startup=js('window.p2fStartup')
                    if startup=='failed':
                        self.fail(js('document.querySelector("#p2f-start-error")?.textContent'))
                    if startup=='ready':
                        break
                    time.sleep(.05)
                else:
                    self.fail("Build Center assets failed to initialize: "+str(js('JSON.stringify({ready:document.readyState,center:typeof BuildCenter,model:typeof P2FBuildModel,scripts:[...document.scripts].map(x=>[x.src,x.readyState]),resources:performance.getEntriesByType("resource").filter(x=>x.name.includes("/assets/")).map(x=>x.name)})')))
                self.assertTrue(js('typeof PobCodec==="object" && typeof NinjaCodec==="object" && typeof BuildLab==="object" && typeof BuildAgent==="object"'))
                js("window.confirm=()=>true")
                sample=(ROOT/'examples/ritualist-94.txt').read_text('utf8').strip()
                from tests.test_build_affixes import STAFF_CODE
                js('switchLeftTab("bdcards");ensureBdCardsLoaded(true)')
                js('document.getElementById("bd-import-input").value='+json.dumps(STAFF_CODE)+';importNewBdCard()')
                js('''window.staffSlot=document.querySelector('.bd-slot[onmouseenter]');staffSlot.scrollIntoView({block:'center'});
                    staffSlot.dispatchEvent(new MouseEvent('mouseenter',{clientX:946,clientY:480}));''')
                self.assertEqual(js('Array.from(document.querySelectorAll("#affix-tip .at-row"),e=>e.dataset.tier).filter(Boolean)'),['R','R','T2','T3','T3','T1','T2','C'])
                self.assertTrue(js('''(async()=>{
                    const b=document.querySelector('#affix-tip .at-grant');
                    b.dispatchEvent(new PointerEvent('pointerover',{bubbles:true}));
                    const tip=document.querySelector('#affix-source');
                    await tip.querySelector('.at-gem img').decode();
                    if(!tip.innerText.includes('308 – 462')||!tip.innerText.includes('Lv.18'))return false;
                    b.click();return AffixTip.pinned()&&!tip.hidden;
                })()'''))
                if os.getenv('P2F_AFFIX_CAPTURE')=='1':
                    (ROOT/'cache').mkdir(exist_ok=True)
                    (ROOT/'cache'/'granted-skill.png').write_bytes(base64.b64decode(call('Page.captureScreenshot',format='png')['data']))
                self.assertTrue(js('''(async()=>{
                  const icons=[...document.querySelectorAll('#affix-tip .at-icon img')];
                  await Promise.all(icons.map(i=>i.decode()));
                  const btn=document.querySelector('#affix-tip .explicits .at-icon');btn.click();
                  const image=document.querySelector('#affix-source img');if(image)await image.decode();
                  return document.querySelectorAll('#affix-tip .at-icon').length>=6 && AffixTip.pinned() && document.getElementById('affix-source').innerText.includes('Greater Essence of the Infinite');
                })()'''))
                if os.getenv('P2F_AFFIX_CAPTURE')=='1':
                    (ROOT/'cache').mkdir(exist_ok=True)
                    (ROOT/'cache'/'affix-review.png').write_bytes(base64.b64decode(call('Page.captureScreenshot',format='png')['data']))
                self.assertTrue(js('''(()=>{
                  const tip=document.querySelector('#affix-tip'),info=document.querySelector('#affix-source');
                  tip.querySelector('[data-tier="C"] .at-icon').click();
                  if(!info.innerText.includes('Transcendent Alloy')||tip.querySelectorAll('[data-tier="C"] i.max').length!==2)return false;
                  tip.querySelector('[data-tier="T3"] .at-tier').click();
                  if(!info.innerText.includes('50%'))return false;
                  document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape'}));
                  if(!info.hidden||tip.hidden)return false;
                  document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape'}));
                  return tip.hidden;
                })()'''))
                js('''document.querySelectorAll('.bd-slot[onmouseenter]')[1].dispatchEvent(new MouseEvent('mouseenter',{clientX:1050,clientY:400}))''')
                header=js('document.querySelector("#affix-tip").innerText')
                for entry in ('Kraken Horn','先祖冠冕','头盔','+20%','497','115'):self.assertIn(entry,header)
                if os.getenv('P2F_AFFIX_CAPTURE')=='1':
                    (ROOT/'cache'/'helmet-stats.png').write_bytes(base64.b64decode(call('Page.captureScreenshot',format='png')['data']))
                self.assertEqual(js('P2FBuildModel.list().length'),0)
                js('''document.querySelector('#affix-tip .explicits .live-roll').click()''')
                self.assertTrue(js('document.querySelector("#bd-picker").open&&!!document.querySelector("#bd-raw")'))
                self.assertTrue(js('''(()=>{elInput.focus();return !document.querySelector('#bd-picker').matches(':modal')&&document.activeElement===elInput})()'''))
                js('''document.querySelector('#bd-picker').close();document.querySelector('.bd-slot[data-live-slot="Helmet"]').click()''')
                self.assertTrue(js('document.querySelector("#bd-picker").open&&!!document.querySelector("#bd-query")'))
                js('''(async()=>{
                    const q=s=>document.querySelector(s);
                    q('#bd-picker').close();AffixTip.close();
                    q('[data-live-slot="Helmet"] [data-roll]').click();
                    const field=q('#bd-values input');field.value='31';field.dispatchEvent(new Event('input',{bubbles:true}));
                    q('#bd-picker [data-desk=submit]').click();await BuildLibrary.flush();await CardLive.refresh();
                })()''')
                self.assertTrue(js('''CardLive.ready()&&BD_CARDS.active.snapshot.items.find(i=>i.slot==='Helm').explicits.some(x=>x.includes('31%'))'''))
                js('''(async()=>{const id=BuildCenter.current().id;await ensureBdCardsLoaded(true);P2FBuildModel.remove(id);await BuildLibrary.flush()})()''')
                js('switchLeftTab("bdcards");ensureBdCardsLoaded(true)')
                js('document.getElementById("bd-import-input").value='+json.dumps(sample)+';importNewBdCard()')
                self.assertTrue(js('CardLive.ready()&&!document.querySelector("#bd-edit-source")'),js('document.querySelector("#view-bdcards").innerText.slice(0,500)'))
                self.assertEqual(js('P2FBuildModel.list().length'),0)
                if os.getenv('P2F_AFFIX_CAPTURE')=='1':
                    (ROOT/'cache'/'live-card.png').write_bytes(base64.b64decode(call('Page.captureScreenshot',format='png')['data']))
                self.assertEqual(js('BuildCenter.current().character.level'),94)
                self.assertTrue(js('!document.querySelector("#live-share").checked&&!BuildCenter.aiRequest().current_build'))
                js('document.querySelector("#live-share").click()')
                self.assertTrue(js('''(async()=>{
                    const q=s=>document.querySelector(s),calc=q('.live-lab [data-lab=calc]');
                    const old=window.confirm;let prompts=0;window.confirm=()=>{prompts++;return false};
                    try{
                      if(calc){
                        if(calc.textContent!=='计算DPS')return false;
                        calc.click();
                        while(BuildLab.isCalculating())await new Promise(r=>setTimeout(r,60));
                        return !prompts&&!!BuildLab.view(BuildCenter.current());
                      }
                      q('.live-lab [data-lab=setup]').click();
                      for(let i=0;i<60&&!q('#bl-install-state');i++)await new Promise(r=>setTimeout(r,50));
                      const ok=!prompts&&q('#bd-picker').open&&!!q('#bl-install-state');q('#bd-picker').close();return ok;
                    }finally{window.confirm=old}
                })()'''),js('document.querySelector(".live-lab")?.innerText'))
                self.assertTrue(js('document.querySelector("#view-bdcards").classList.contains("live") && !document.querySelector("#build-center").open'))
                js('''window.originalCard=BD_CARDS.active;document.querySelector('.live-actions [data-desk=profile]').click();
                  document.querySelector('#bd-level').value='93';document.querySelector('#bd-picker [data-desk=submit]').click();CardLive.refresh()''')
                self.assertEqual(js('BD_CARDS.active.snapshot.character.level'),93,js('[BuildCenter.current()?.character.level,document.querySelector("#view-bdcards").innerText.slice(0,360),document.querySelector("#bd-picker .bd-error")?.innerText]'))
                self.assertTrue(js('BuildCenter.aiRequest().current_build.summary.level===93&&originalCard.snapshot.character.level===94'))
                js('''document.querySelector('[data-live=undo]').click();Promise.resolve().then(()=>BuildLibrary.flush()).then(()=>CardLive.refresh())''')
                self.assertEqual(js('BuildCenter.current().character.level'),94)
                js('openSavedBdCard(originalCard.id)')
                self.assertTrue(js('''(async()=>{
                    const q=s=>document.querySelector(s),before=BuildCenter.current();
                    const gem=q('#bd-sec-skills [data-desk=gem]'),group=Number(gem.dataset.group);
                    gem.click();q('#bd-gem-lv').value='9';q('#bd-picker [data-desk=submit]').click();
                    await BuildLibrary.flush();await CardLive.refresh();
                    if(BuildCenter.current().skills[group].gems[0].level!==9)return false;
                    q('[data-live=undo]').click();await BuildCenter.resources();await BuildLibrary.flush();await CardLive.refresh();
                    return CardLive.ready()&&BuildCenter.current().payload===before.payload;
                })()'''))
                self.assertEqual(js('P2FBuildModel.list().length'),1)
                js('''(async()=>{
                  const m=P2FBuildModel,role=m.load(),ctx=await BuildCenter.resources();
                  m.save({...role,alias:'编辑副本'});await BuildLibrary.flush();
                  BuildLibrary.restore(m.load(),'undo',ctx.derive);await BuildLibrary.flush();
                  window.sourceWork=m.load().id;
                  await ensureBdCardsLoaded(true);
                })()''')
                self.assertTrue(js('document.querySelector(".bd-card-item [data-open-work]")?.dataset.openWork===sourceWork'))
                js('document.querySelector("[data-open-work]").click()')
                js('CardLive.refresh()')
                self.assertTrue(js('CardLive.visible()&&BuildCenter.current().id===sourceWork'))
                js('''(async()=>{
                  await ensureBdCardsLoaded(true);
                  const input=document.getElementById('bc-backup'), transfer=new DataTransfer();
                  transfer.items.add(new File([BuildLibrary.backup()],'legacy-library.json',{type:'application/json'}));
                  input.files=transfer.files;await input.onchange({target:input});await BuildLibrary.flush();
                  await switchLeftTab('bdcards');
                })()''')
                self.assertTrue(js('document.querySelectorAll(".bc-independents [data-open-work]").length===1&&P2FBuildModel.list().length===2&&P2FBuildModel.load().id!==sourceWork'))
                js('P2FBuildModel.remove(P2FBuildModel.load().id);BuildLibrary.flush()')
                js('P2FBuildModel.remove(P2FBuildModel.load().id);BuildLibrary.flush()')
                ninja_json = json.dumps(ninja_text)
                role = js(f'BuildCenter.openText({ninja_json},"fixture.build").then(d=>({{id:d.id,source:d.source}}))')
                self.assertEqual(role["source"], "ninja-build")
                state = js("JSON.stringify((()=>{BuildCenter.render();const d=P2FBuildModel.load();return {name:d.metadata.name,asc:d.character.ascendancyId,main:d.tree.main,weapon:d.passives[0].weapon_sets,gems:d.skills[0].gems.map(g=>g.id),rendered:document.querySelector('#bc-gems').textContent,payload:d.payload}})())")
                state = json.loads(state)
                self.assertEqual(state["asc"], "Sorceress1")
                self.assertEqual(js('BuildCenter.planner(P2FBuildModel.load()).class_key'), 'Sorceress')
                self.assertIn(neighbor, state["main"])
                self.assertEqual(state["weapon"], [1, 2])
                self.assertEqual(state["gems"], [gem_id, support_id])
                self.assertIn(gem_row[1] or gem_row[0], state["rendered"])
                self.assertIn(support_row[1] or support_row[0], state["rendered"])
                self.assertNotIn('Metadata/', state["rendered"])
                self.assertEqual(state["payload"], expected_ninja)
                class_roundtrip = js('(async()=>{switchLeftTab("tree");for(let i=0;i<200&&!TREE.loaded;i++)await new Promise(r=>setTimeout(r,25));if(!TREE.loaded)throw Error("tree graph timeout");const d=P2FBuildModel.load(),p=BuildCenter.planner(d);if(!applyTreeBuild(p))throw Error("tree apply failed");const q=treeBuildData();return [p.class_key,q.class_key,q.ascendancy_id]})()')
                self.assertEqual(class_roundtrip, ["Sorceress", "Sorceress", "Sorceress1"])
                updated = js('(()=>{const d=P2FBuildModel.load();const edited={...NinjaCodec.parse(d.payload),name:"Edited Ninja"};return JSON.parse(NinjaCodec.encode(NinjaCodec.read(new TextEncoder().encode(d.payload)),edited))})()')
                self.assertEqual(updated["name"], "Edited Ninja")
                self.assertEqual(updated["passives"][0]["weapon_sets"], [1, 2])
                self.assertEqual(updated["passives"][0]["id"], reverse[start])
                js('BuildCenter.update(P2FBuildModel.load(),'+json.dumps(json.dumps(updated,ensure_ascii=False))+');BuildCenter.render();P2FBuildModel.activate(P2FBuildModel.load().id);void editNinjaRole(P2FBuildModel.load())')
                for _ in range(100):
                    if js('document.querySelector("#ninja-editor")?.open'):break
                    time.sleep(.02)
                self.assertEqual(js('document.querySelector("#nj-nodes")?.textContent.includes("keystone") || P2FBuildModel.load().payload.includes("Edited Ninja")'), True)
                js('document.querySelector("#ninja-editor [data-do=close]").click()')
                self.assertEqual(js('P2FBuildModel.load().payload.includes("Edited Ninja")'), True)

                code = zlib.compress(xml.encode())
                b64url = base64.urlsafe_b64encode(code).decode().rstrip("=")
                pob = js(f'BuildCenter.openText({json.dumps(b64url)},"fixture.pob2").then(d=>({{id:d.id,source:d.source}}))')
                self.assertEqual(pob["source"], "pob2")
                self.assertTrue(js('''(async()=>{
                    const d=P2FBuildModel.load(),ctx=await BuildCenter.resources();
                    for(const tag of ['treeVersion="0_5"','']){
                        const xml=d.payload.replace('treeVersion="1_0"',tag);
                        const old=ctx.derive('pob2',xml,'legacy.xml');
                        if(old.tree.version!==(tag?'0_5':'0_1')||old.tree.main.length||old.tree.other.length!==2)return false;
                        try{await BuildCenter.syncTree(old);return false}catch(e){if(!e.message.includes('版本不匹配'))throw e}
                        try{BuildDraft.toNinja(old,ctx.index);return false}catch(e){if(!e.message.includes('版本不匹配'))throw e}
                        if(old.payload!==xml)return false;
                    }
                    return d.tree.version==='1_0' && d.payload===P2FBuildModel.load().payload;
                })()'''))
                state = json.loads(js("JSON.stringify((()=>{const d=P2FBuildModel.load();return {asc:d.character.ascendancyId,class:d.character.classId,main:d.tree.main,slots:d.equipment.slots,items:d.equipment.items,groups:d.skills.map(s=>s.group),mainGroup:d.mainGroup,gemNames:d.skills.map(s=>s.gems.map(g=>g.name))}})())"))
                self.assertEqual(state["asc"], "Witch1")
                self.assertEqual(state["class"], "Witch")
                self.assertEqual(js('BuildCenter.planner(P2FBuildModel.load()).class_key'), 'Witch')
                self.assertIn(neighbor, state["main"])
                self.assertEqual(state["mainGroup"], 2)
                self.assertEqual(state["groups"], [1, 2])
                self.assertEqual(state["mainGroup"], state["groups"][1])
                self.assertEqual([s["slot"] for s in state["slots"]], ["Weapon 1", "Ring 1"])
                self.assertEqual(len(state["items"]), 2)
                self.assertEqual(state["items"][0]["name"], "Fixture Wand")
                self.assertEqual(state["items"][0]["base"], item_name)
                self.assertEqual(state["items"][1]["base"], item_name)
                self.assertTrue(all(name for group in state["gemNames"] for name in group))
                round_trip = js("PobCodec.encode(P2FBuildModel.load().payload).then(code=>PobCodec.decode(code)).then(x=>x.xml.includes('<PathOfBuilding2') && P2FBuildModel.load().payload.includes('activeSpec=\\\"2\\\"'))")
                self.assertTrue(round_trip)
                js('const d=P2FBuildModel.load();editPobRole(d)')
                js('document.querySelector("#pj-level").value="95";document.querySelector("#pj-level").dispatchEvent(new Event("change"))')
                js('document.querySelector("#pob-editor [data-op=close]").click()')
                self.assertEqual(js('P2FBuildModel.load().character.level'), 95)
                pob_reopened = js('PobCodec.decode(P2FBuildModel.load().payload).then(d=>PobCodec.parse(d.xml).querySelector("Build").getAttribute("level"))')
                self.assertEqual(pob_reopened, '95')
                # The active-plan edit must not rebuild inactive XML or change unknown fields.
                js('''(async()=>{const role=P2FBuildModel.load(),xml=PobCodec.parse(role.payload);
                    const cfg=new DOMParser().parseFromString('<Config activeConfigSet="2"><ConfigSet id="1"><Input name="enemyLevel" number="70"/></ConfigSet><ConfigSet id="2"><Input name="enemyLevel" number="80"/></ConfigSet></Config>','application/xml');
                    xml.documentElement.append(xml.importNode(cfg.documentElement,true));
                    const spec=P2FBuildModel.activeSpec(xml),set=xml.createElement('WeaponSet2');
                    set.setAttribute('nodes',role.tree.main[0]);spec.append(set);
                    BuildCenter.update(role,PobCodec.serialize(xml));await BuildLibrary.flush()})()''')
                self.assertTrue(js('P2FBuildModel.load().passives.some(p=>p.weapon_sets?.[0]===2)'))
                js('''(async()=>{const role=P2FBuildModel.load();const next=BuildDraft.configure(role,[{name:'enemyLevel',type:'number',value:'82',index:0}]);
                    BuildCenter.update(role,next);await BuildLibrary.flush()})()''')
                self.assertEqual(js('Array.from(PobCodec.parse(P2FBuildModel.load().payload).querySelectorAll("Config Input"),n=>n.getAttribute("number"))'),['70','82'])
                self.assertTrue(js('''(async()=>{const d=P2FBuildModel.load();await BuildCenter.syncTree(d);
                    const saved=BuildCenter.writeTree(d);return saved.payload===d.payload && saved.revision===d.revision})()'''))
                self.assertTrue(js('''(async()=>{const d=P2FBuildModel.load(),id=d.tree.main[0];
                    if(!TREE.set2.has(id)||TREE.alloc.has(id))return false;
                    TREE.set2.delete(id);TREE.set1.add(id);BuildCenter.writeTree(d);await BuildLibrary.flush();
                    const next=P2FBuildModel.load();return next.passives.some(p=>p.id===id&&p.weapon_sets?.[0]===1) &&
                      PobCodec.parse(next.payload).querySelector('Spec').getAttribute('nodes')==='999'})()'''))
                # Exercise the visible workspace rather than going through a model-only shortcut.
                js('''window.q=s=>document.querySelector(s);
                    window.click=s=>{const b=q(s);if(!b)throw Error(s);b.click()};
                    window.cmd=k=>click('[data-desk="'+k+'"]');
                    window.fill=(s,v)=>{const e=q(s);e.value=v;for(const event of ['input','change'])e.dispatchEvent(new Event(event,{bubbles:true}))};
                    window.saved=()=>P2FBuildModel.load();BuildCenter.open()''')
                def wait_for(expr):
                    for _ in range(430):
                        if js(expr):
                            return
                        time.sleep(.025)
                    self.fail(expr + ': ' + str(js('[q(".bd-error")?.textContent,q("#build-center footer").textContent,q("#chat-scroll").lastElementChild?.innerText.slice(-300)]')))

                # v0.2.8: opening an atlas from the build dialog is read-only, and Escape returns focus.
                js('window.atlasSource=saved().payload;click(`[data-tab="passives"]`);q(`[data-bc="asc-atlas"]`).focus();click(`[data-bc="asc-atlas"]`)')
                wait_for('q("#asc-overlay").classList.contains("show") && !!q(".asc-node")')
                self.assertTrue(js('!q("#build-center").open && saved().payload===atlasSource'))
                self.assertEqual(js('q("#asc-book select").value'), 'Infernalist')
                js('openAscDetail("Master_at_Arms")')
                self.assertEqual(js('q("#asc-bands").querySelectorAll("button").length'), 3)
                js('q("#asc-bands button:last-child").click()')
                self.assertTrue(js('ascBand===q("#asc-bands button:last-child").textContent'))
                js('openAscDetail("Abyssal_Lich")')
                self.assertTrue(js('!!q(".asc-node") && saved().payload===atlasSource'))
                self.assertEqual(js('BuildCenter.resources().then(r=>r.index.classes.find(c=>c.key==="Witch").ascendancies.find(a=>a.id==="Witch3b").start)'), '')
                js('document.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true}))')
                self.assertTrue(js('q("#build-center").open && !q("#asc-overlay").classList.contains("show") && document.activeElement?.dataset.bc==="asc-atlas" && saved().payload===atlasSource'))
                self.assertEqual(sum(len(node['choices']) for node in graph['nodes'].values() if node.get('choices')), 47)

                # Exercise the upstream three layers with a synthetic item and an offline skill response.
                js('''q('#build-center').close();
                    const keyword='冰缓地面';
                    HOVER_KEYWORDS={...HOVER_KEYWORDS,[keyword]:{name:keyword,description:'本地预览测试'}};
                    showUniquePreview({name:'合成暗金',explicit_mods:['获得技能：冰霜新星'],granted_skills:[{slug:'Ice_Nova',name:'冰霜新星'}]},
                        {clientX:240,clientY:180,altKey:true},'u:test-preview');
                    q('#hover-tooltip [data-preview-skill]').dispatchEvent(new MouseEvent('mouseover',{bubbles:true}));''')
                wait_for('!!previewPanels[1]?.querySelector(`[data-kw="冰缓地面"]`)')
                js('previewPanels[1].querySelector(`[data-kw="冰缓地面"]`).dispatchEvent(new MouseEvent("mouseover",{bubbles:true}))')
                wait_for('previewPanels.length===3 && previewPanels[2].textContent.includes("本地预览测试")')
                js('q("#hover-tooltip").dispatchEvent(new MouseEvent("click",{bubbles:true,altKey:true}));document.dispatchEvent(new KeyboardEvent("keyup",{key:"Alt",bubbles:true}))')
                self.assertTrue(js('previewMode==="pinned" && previewPanels.length===3'))
                js('document.dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true}))')
                self.assertTrue(js('previewMode==="hover" && previewPanels.length===1'))
                js('''showUniquePreview({name:'背景预览'}, {clientX:240,clientY:180,altKey:true},'u:test-preview');
                    q('#hover-tooltip').dispatchEvent(new MouseEvent('click',{bubbles:true,altKey:true}));BuildCenter.open()''')
                self.assertTrue(js('q("#build-center").open && previewMode==="hover" && previewPanels.length===1'))

                js('click("[data-bc=new]")')
                wait_for('!!q("#bd-class")')
                js('fill("#bd-name","离线测试");fill("#bd-class","Sorceress");fill("#bd-asc","Sorceress1");fill("#bd-level",90);cmd("submit")')
                wait_for('saved().metadata.name==="离线测试"')
                self.assertEqual(js('[saved().tree.classKey,saved().character.level]'), ['Sorceress',90])
                js('cmd("addSkill");fill("#bd-query","冰霜新星");cmd("pickGem");fill("#bd-gem-lv",20);cmd("submit")')
                js('cmd("addSupport");fill("#bd-query","精准破坏");cmd("pickGem");cmd("submit")')
                self.assertEqual(js('saved().skills[0].gems.map(g=>g.name)'), ['Ice Nova','Controlled Destruction'])
                js('cmd("addSkill");fill("#bd-query","火球")')
                self.assertEqual(js('q("#bd-results small").textContent'),'Fireball')
                js('cmd("pickGem");fill("#bd-gem-lv",18);cmd("submit")')
                js('window.beforeDps=saved().payload;cmd("dps-picker");fill("#bd-dps-b",2);cmd("submit")')
                self.assertEqual(js('BuildLab.selected(saved())'),[1,2])
                self.assertEqual(js('document.querySelectorAll(".bd-output-skills>div").length'),2)
                if js('BuildLab.status().then(s=>s.engine.available)'):
                    js('BuildLab.calculate(saved())')
                    self.assertTrue(js('BuildLab.skillDps(saved(),1).value>0 && BuildLab.skillDps(saved(),2).value>0'),js('BuildLab.view(saved())?.groupDamage'))
                    self.assertEqual(js('BuildLab.view(saved()).baseline.group'),1)
                    self.assertEqual(js('BuildCenter.aiRequest().current_build.summary.outputSkills.map(x=>x.group)'),[1,2])
                    js('''(async()=>{
                        const d=saved();window.targetHost=document.body.appendChild(document.createElement('section'));
                        window.targetDraft=await BuildAgent.compile({name:'双技能副本',objective:'CombinedDPS'},d,[1,2]);
                        await BuildAgent.card(targetHost,targetDraft);
                        const target=targetHost.querySelector('[data-ba-target]');target.value='2';target.dispatchEvent(new Event('change',{bubbles:true}));
                        targetHost.querySelector('[data-ba=compute]').click();
                    })()''')
                    wait_for('!!targetHost.querySelector("[data-ba=save]")')
                    self.assertIn('Fireball',js('targetHost.textContent'))
                    self.assertTrue(js('targetHost.querySelector("[data-ba-target]").value==="2" && PobCodec.parse(targetDraft.xml).querySelector("Build").getAttribute("mainSocketGroup")==="1"'))
                    js('targetHost.remove()')
                self.assertTrue(js('saved().payload===beforeDps && saved().mainGroup===1'))
                self.assertTrue(js('''BuildCenter.resources().then(({index})=>{
                    const d=saved(),bad={...d,passives:[...d.passives,{id:'7855'}],tree:{...d.tree,other:['7855']}};
                    try{BuildDraft.toNinja(bad,index);return false}catch(e){return e.message.includes('丢失节点')}
                })'''))
                js('click(`[data-slot="Weapon 1"]`);fill("#bd-query","邪恶之翎");cmd("pickItem");cmd("submit")')
                js('click(`[data-slot="Ring 1"]`);fill("#bd-type","b");cmd("pickItem");fill("#bd-mod-q","生命上限");cmd("addAffix");cmd("submit")')
                self.assertEqual(js('saved().equipment.items.length'),2)
                self.assertIn('maximum Life', js('saved().equipment.items[1].raw'))
                # A comparison must not edit another slot or inactive set bound to the same template.
                self.assertTrue(js('''(async()=>{
                    const ctx=await BuildCenter.resources(),source=saved(),xml=PobCodec.parse(source.payload);
                    const items=xml.querySelector('Items'),one=items.querySelector('ItemSet'),two=one.cloneNode(true);
                    two.setAttribute('id','2');items.append(two);items.setAttribute('activeItemSet','2');
                    const ring=(set,n)=>set.querySelector(`Slot[name="Ring ${n}"]`),original=ring(one,1).getAttribute('itemId');
                    ring(two,2).setAttribute('itemId',original);
                    const d=ctx.derive('pob2',PobCodec.serialize(xml),'compare.xml'),host=document.createElement('div');
                    P2FCompare.mount(host,d,ctx.cn,ctx.index);
                    const get=s=>host.querySelector(s),mode=get('#cmp-mode');mode.value='gear';mode.onchange();
                    const slot=get('#cmp-slot');slot.value='Ring 1';slot.onchange();get('#cmp-item').value+='\\n+123 to maximum Life';
                    let body;const originalFetch=window.fetch;
                    try{
                        window.fetch=async(url,opts)=>{body=JSON.parse(opts.body);return new Response('{}')};
                        await get('#cmp-start').onclick();
                    }finally{window.fetch=originalFetch}
                    const copy=PobCodec.parse(body.candidateXml),[a,b]=copy.querySelectorAll('ItemSet'),id=ring(b,1).getAttribute('itemId');
                    return id!==original && ring(a,1).getAttribute('itemId')===original && ring(b,2).getAttribute('itemId')===original &&
                      copy.querySelector(`Item[id="${id}"]`).textContent.includes('+123 to maximum Life') &&
                      !copy.querySelector(`Item[id="${original}"]`).textContent.includes('+123 to maximum Life') && saved().payload===source.payload;
                })()'''))
                js('cmd("custom");fill("#bd-values input",17);cmd("submit")')
                self.assertIn('17', js('saved().equipment.items.at(-1).raw'))
                self.assertEqual(js('saved().equipment.items.length'),3)
                js('cmd("unequip")')
                self.assertEqual(js('saved().equipment.slots.length'),1)
                js('click(`[data-desk=inventory][data-id="3"]`);cmd("useItem")')
                self.assertEqual(js('saved().equipment.slots.length'),2)
                self.assertNotIn('Metadata/',js('q("#bc-summary").innerText'))
                js('BuildCenter.syncTree(saved())')
                self.assertTrue(js('''(()=>{const d=saved();
                    try{BuildCenter.writeTree({...d,payload:d.payload+' '});return false}
                    catch(e){return e.message.includes('重新载入')&&saved().payload===d.payload}})()'''))
                js('TREE.alloc.add('+json.dumps(neighbor)+');treeOnBuildChanged();BuildCenter.writeTree(saved())')
                self.assertEqual(js('saved().tree.main'), [neighbor])
                if any(k.startswith('Metadata/') for k in self.index['gems']):
                    ninja_export=js('fetch("/assets/ninja-index.json").then(r=>r.json()).then(idx=>BuildDraft.toNinja(saved(),idx))')
                    self.assertEqual(json.loads(ninja_export)['passives'][0]['id'],reverse[neighbor])
                else:
                    self.assertTrue(js('BuildCenter.resources().then(({index})=>{try{BuildDraft.toNinja(saved(),index)}catch(e){return e.message.includes("标识")}})'))
                js('BuildCenter.syncTree(saved())');js('setTreeClass("Witch",false)')
                self.assertTrue(js('(()=>{try{BuildCenter.writeTree(saved());return false}catch(e){return /职业/.test(e.message)}})()'))
                js('BuildCenter.open()');js('cmd("export");cmd("code")')
                wait_for('!!q("#bd-output textarea")')
                js('window.previous=saved();window.exported=q("#bd-output textarea").value;cmd("dismiss");BuildCenter.openText(exported).then(()=>true)')
                self.assertTrue(js('saved().id!==previous.id && saved().payload===previous.payload'))
                self.assertEqual(js('saved().tree.main'), [neighbor])
                self.assertEqual(js('saved().equipment.slots.length'),2)
                self.assertEqual(js('saved().skills[0].gems.length'),2)
                js('''const transfer=new DataTransfer();transfer.items.add(new File([previous.payload],"copy.xml"));
                    q('#bc-file').files=transfer.files;q('#bc-file').dispatchEvent(new Event('change'));''')
                wait_for('saved().filename==="copy.xml"')
                self.assertTrue(js('saved().payload===previous.payload'))
                js('BuildLibrary.flush()')
                call('Page.reload',ignoreCache=True)
                for _ in range(180):
                    if js('window.p2fStartup==="ready" && typeof window.previous==="undefined"'):
                        break
                    time.sleep(.025)
                js('BuildCenter.open()')
                self.assertEqual(js('P2FBuildModel.load().metadata.name'),'离线测试')
                self.assertIn('冰霜新星',js('document.querySelector("#bc-gems").innerText'))
                # Regression: the equipment card lives in a modal, above the page's original tooltip.
                js('window.q=s=>document.querySelector(s);window.beforeHints=P2FBuildModel.load().payload')
                def hover(selector):
                    xy=js('''(async()=>{const e=q('''+json.dumps(selector)+''');e.scrollIntoView({block:'center',behavior:'instant'});
                        await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
                        const r=e.getBoundingClientRect();return [r.x+r.width/2,r.y+r.height/2]})()''')
                    self.assertTrue(js('document.elementFromPoint('+str(xy[0])+','+str(xy[1])+').closest("[data-bd-hint]")===q('+json.dumps(selector)+')'),selector)
                    call('Input.dispatchMouseEvent',type='mouseMoved',x=xy[0],y=xy[1])
                    wait_for('!!q("#bd-hint")')
                hover('.bd-main-gem')
                self.assertIn('冰霜新星',js('q("#bd-hint").innerText'))
                call('Input.dispatchMouseEvent',type='mouseMoved',x=1,y=1)
                wait_for('!q("#bd-hint")')
                hover('.bd-links button[data-gem]')
                self.assertIn('精准破坏',js('q("#bd-hint").innerText'))
                js('q(`[data-slot="Weapon 1"]`).click()')
                self.assertTrue(js('P2FBuildModel.load().payload===beforeHints'))
                raw = '''Rarity: RARE
Fixture
Chronal Sceptre
Rune: Idol of the Martyr
Grants Skill: Level 20 Transience
Aura Skills have 25% increased Magnitudes
(45-50)% increased Spirit
Aura Skills have (15-20)% increased Magnitudes
Grants Lesser Agility Affinity
Grants Moderate Alacrity Affinity
Corrupted
Allocates Multitasking
20% to Maximum Quality'''
                js('''const payload=BuildDraft.equip(P2FBuildModel.load(),"Weapon 1",'''+json.dumps(raw)+''');
                    BuildCenter.update(P2FBuildModel.load(),payload);window.expected=payload;
                    window.hintLine=s=>[...document.querySelectorAll('.bd-inspector .bd-explain')].find(e=>e.textContent.includes(s))''')
                readable=js('q(".bd-inspector").innerText')
                for part in ['殉道者之雕像','20 级 刹那','光环技能的强度提高 25%', '(45-50)%', '精魂',
                             '光环技能的强度提高 (15-20)%','低阶·敏捷亲和','中阶·迅捷亲和',
                             '已腐化','多管齐下','品质上限 +20%']:
                    self.assertIn(part, readable)
                for part in ['Grants ', 'Allocates ', 'increased ', 'Magnitudes','Transience','Corrupted']:
                    self.assertNotIn(part,readable)
                hover('.bd-properties .bd-explain:nth-child(2)')
                wait_for('q("#bd-hint")?.innerText.includes("光环使冷却回复速度提高")')
                self.assertIn('等级 20',js('q("#bd-hint").innerText'))
                for name, expected in [('殉道者','光环技能的强度提高'),('多管齐下','涂油配方'),('迅捷亲和','击中造成的伤害提高 10%'),('已腐化','瓦尔宝珠'),('精魂','保留')]:
                    js('hintLine('+json.dumps(name)+').click()')
                    self.assertIn(expected,js('q("#bd-hint").innerText'))
                    self.assertTrue(js('(()=>{const r=q("#bd-hint").getBoundingClientRect();return r.left>=0&&r.right<=innerWidth&&r.bottom<=innerHeight&&r.top>=0})()'))
                call('Input.dispatchKeyEvent',type='keyDown',key='Escape',code='Escape',windowsVirtualKeyCode=27)
                self.assertTrue(js('!q("#bd-hint")&&q("#build-center").open&&P2FBuildModel.load().payload===expected'))
                # Verify the journal, original payload recovery and snapshot invalidation in a real DOM.
                js('window.confirm=()=>true;window.M=P2FBuildModel;window.C=BuildCenter;window.lib=BuildLibrary;')
                js('C.resources().then(r=>{window.ctx=r})')
                js('''window.sourceXml=M.load().payload.replace('p2fStale="true"','');
                    const testDoc=PobCodec.parse(sourceXml);const b=testDoc.querySelector('Build');
                    for(const tag of ['PlayerStat','MinionStat','Buffs']){const s=testDoc.createElement(tag);s.setAttribute('stat','Life');s.setAttribute('value','777777');b.append(s)}
                    window.original=PobCodec.serialize(testDoc);C.openText(original,'snapshot.xml').then(()=>true)''')
                self.assertEqual(js('M.load().statsSnapshot.Life'),777777)
                js('lib.pin(M.load(),"原版");C.update(M.load(),M.load().payload.replace(`level="90"`,`level="89"`));lib.flush()')
                self.assertTrue(js('!M.load().payload.includes("777777")&&M.load().edited&&M.load().statsSnapshot.Life==null'))
                js('window.changedXML=M.load().payload;lib.restore(M.load(),"undo",ctx.derive);lib.flush()')
                self.assertTrue(js('M.load().payload===original'))
                js('lib.restore(M.load(),"redo",ctx.derive);lib.flush()')
                self.assertTrue(js('M.load().payload===changedXML'))
                js('window.backup=lib.backup();window.size=M.list().length;lib.importBackup(backup,ctx.derive);lib.flush()')
                self.assertTrue(js('M.list().length===size*2 && M.load().payload===changedXML && lib.logFor(M.load()).pins.length===1'))
                js('lib.restore(M.load(),"original",ctx.derive);lib.flush()')
                self.assertTrue(js('M.load().payload===original'))
                self.assertTrue(js('(()=>{try{lib.importBackup(`{"format":"p2f-library","version":1,"roles":[{}]}`,ctx.derive)}catch{return M.list().length===size*2}})()'))
                # No real provider calls: mock both API clients. Exercise the actual /api/chat route.
                calls=[]
                feedback=[]
                def fake(*args,**kwargs):
                    calls.append(1)
                    messages=args[3]
                    if '实算后的单次修正' in messages[0]['content']:
                        feedback.append(messages)
                        plan={'name':'反馈修正','skills':[{'active':'Ice Nova','level':2 if len(feedback)==1 else 1,'replaceGroup':1}]}
                        return {'choices':[{'message':{'role':'assistant','tool_calls':[{'id':'feedback','type':'function','function':{'name':'submit_build','arguments':json.dumps(plan)}}]}}]}
                    if '基于已授权角色建立副本' in messages[0]['content']:
                        plan={'name':'独立修改草稿','skills':[{'active':'Ice Nova','level':3,'replaceGroup':1}]}
                        return {'choices':[{'message':{'role':'assistant','tool_calls':[{'id':'edit','type':'function','function':{'name':'submit_build','arguments':json.dumps(plan)}}]}}]}
                    plan={'name':'冰霜测试','classKey':'Sorceress','ascendancy':'Sorceress1','level':8,
                          'skills':[{'active':'Ice Nova','level':1}], 'targets':[neighbor],
                          'gear':[{'slot':'Weapon 1','item':'Withered Wand'}],
                          'alternatives':[{'skills':[{'active':'Ice Nova','level':2,'replaceGroup':1}]}]}
                    fn={'name':'submit_build','arguments':json.dumps(plan)} if len(calls)>1 else {'name':'build_lookup','arguments':'{"kind":"skill","text":"Ice Nova"}'}
                    return {'choices':[{'message':{'role':'assistant','content':'','tool_calls':[{'id':'demo','type':'function','function':fn}]}}]}
                call('Network.setBlockedURLs',urls=['https://*','*/api/update_check*','*/api/vision/*'])
                with patch('web_ui.call_chat_api',side_effect=fake),patch('multi_agent.call_chat_api',side_effect=fake):
                    js('''q('#build-center').close();window.before=M.load().id;elKey.value='dummy';elUrl.value='http://127.0.0.1:1';elModel.value='fixture';
                        if(q('#ba-mode').value!=='auto')throw Error('expected automatic build routing');elInput.value='创建冰霜构筑';sendChat()''')
                    self.assertEqual(len(calls),2)
                    self.assertTrue(js('''(()=>{
                        elInput.focus();return CardLive.ready() &&
                            !q('#build-center').open&&document.activeElement===elInput &&
                            C.current().id.startsWith('draft:')&&M.load().id===before&&C.aiRequest().current_build.summary.level===8;
                    })()'''))
                    self.assertTrue(js('!!q(".ba-card [data-ba=save]")&&M.load().id===before'),js('q("#chat-scroll").innerText.slice(-400)'))
                    self.assertIn('冰霜新星',js('q(".ba-card").textContent'))
                    self.assertTrue(js('''(()=>{const history=localStorage.getItem(CONV_STORAGE_KEY);
                        return history.includes('buildDraftId')&&!history.includes('<PathOfBuilding2')})()'''))
                    from pob_adapter import status
                    engine_ready=status()['available']
                    if engine_ready:
                        js('q("[data-ba=compute]").click()')
                        wait_for('!!q("[data-ba=save]")')
                        self.assertIn('选用此候选',js('q(".ba-card").innerText'))
                        self.assertTrue(js('M.load().id===before'))
                        self.assertEqual(len(calls),2)
                        js('q("[data-ba=reset]").click();q("[data-ba=refine]").click()')
                        for _ in range(600):
                            if js('!!q("[data-ba=save]")'):break
                            time.sleep(.05)
                        self.assertEqual(len(feedback),2,js('q(".ba-card").innerText'))
                        self.assertIn('选用此候选',js('q(".ba-card").innerText'))
                        self.assertIn('未优于当前方案',js('q(".ba-card").innerText'))
                        self.assertIn('previousTrial',str(feedback[1]))
                        self.assertIn('CombinedDPS',str(feedback[0]))
                        self.assertNotIn('<PathOfBuilding2',str(feedback))
                        self.assertTrue(js('M.load().id===before'))
                        js('renderActiveConvMessages()')
                        wait_for('!!q(".ba-card [data-ba=reset]")')
                    js('q("[data-ba=save]").click()')
                    wait_for('CardLive.ready()&&M.load().id!==before&&C.current().id===M.load().id')
                    self.assertTrue(js('M.load().tree.classKey==="Sorceress"&&M.load().tree.main.length===1&&M.load().equipment.slots.length===1'))
                    self.assertEqual(js('PobCodec.parse(M.load().payload).querySelector("Spec").getAttribute("classInternalId")'),'7')
                    js('''(async()=>{
                      const id=C.current().tree.main[0];CardLive.changeNode(id,'all');await lib.flush();await CardLive.refresh();
                    })()''')
                    self.assertEqual(js('C.current().tree.main.length'),0,js('q(".live-notice")?.textContent'))
                    js('''(async()=>{q('[data-live=undo]').click();await C.resources();await lib.flush();await CardLive.refresh()})()''')
                    self.assertEqual(js('C.current().tree.main.length'),1)
                    js('lib.flush()')
                    js('q(`.live-actions [data-desk="config"]`).click();q(`[data-new-config="enemyIsBoss"]`).value="Boss";q(`#bd-picker [data-desk="submit"]`).click();CardLive.refresh()')
                    self.assertTrue(js('M.load().config.inputs.some(x=>x.name==="enemyIsBoss"&&x.value==="Boss")'))
                    if engine_ready:
                        self.assertEqual(js('M.load().skills[0].gems[0].level'),2)
                        js('BuildLab.calculate(M.load(),true)')
                        self.assertTrue(js('BuildLab.view(M.load())?.verification.roundTrip'))
                        self.assertEqual(js('BuildLab.view(M.load()).discrepancies'),[])
                        self.assertEqual(js('BuildLab.view(M.load()).baseline.classId'),7)
                        self.assertTrue(js('BuildLab.view(M.load()).baseline.stats.CombinedDPS>0'))
                        self.assertTrue(js('''(async()=>{
                            q('#bd-sec-skills [data-dps-group="0"]').click();await lib.flush();
                            const d=M.load();if(!d.skills[0].includeInFullDPS)return false;
                            const xml=PobCodec.parse(d.payload),spec=P2FBuildModel.activeSpec(xml);
                            spec.setAttribute('nodes',spec.getAttribute('nodes')+',7855,9654');
                            const result=await BuildLab.simulate(PobCodec.serialize(xml),d.revision,{verify:true});
                            const issues=BuildLab.verify({...d,passives:[...d.passives,{id:'7855'},{id:'9654'}]},result);
                            return result.baseline.stats.FullDPS>0 && issues.some(s=>s.includes('2 个原档天赋')) &&
                              !M.load().passives.some(p=>p.id==='7855');
                        })()'''))
                        self.assertTrue(js('''(async()=>{
                            const original=M.load(),code=await PobCodec.encode(original.payload),reopened=await PobCodec.decode(code);
                            const result=await BuildLab.simulate(reopened.xml,original.revision,{verify:true});
                            return reopened.xml===original.payload&&result.verification.roundTrip&&BuildLab.verify(original,result).length===0;
                        })()'''))
                        js('BuildLab.calculate(M.load(),true)')
                        self.assertFalse(js('C.context(M.load()).summary.snapshotOnly'))
                        js('C.update(M.load(),M.load().payload.replace(`level="8"`,`level="9"`));lib.flush()')
                        self.assertTrue(js('!BuildLab.view(M.load())&&C.context(M.load()).summary.snapshotOnly'))
                    prior_count=len(calls)
                    js('CardLive.refresh()')
                    self.assertTrue(js('q("#live-share").checked && !!C.aiRequest().current_build'))
                    js('''window.editSource=M.load();q('#live-share').click();C.render();q('#ba-mode').value='edit';elInput.value='提升技能等级';sendChat()''')
                    self.assertTrue(js('!C.aiRequest().current_build && localStorage.getItem("p2f.build.chat-reference")==="off"'))
                    self.assertEqual(len(calls),prior_count)
                    self.assertIn('聊天引用',js('q("#chat-scroll").lastElementChild.innerText'))
                    js('''q('#live-share').click();q('#ba-mode').value='auto';elInput.value='帮我改好这套BD，提升技能等级';sendChat()''')
                    wait_for('Array.from(document.querySelectorAll(".ba-card")).some(c=>c.textContent.includes("独立修改草稿"))')
                    self.assertEqual(len(calls),prior_count+1)
                    self.assertTrue(js('M.load().id===editSource.id && M.load().payload===editSource.payload'))
                    js('''q('.live-actions [data-desk="profile"]').click();q('#bd-level').value='36';q('#bd-picker [data-desk="submit"]').click();
                        switchLeftTab('tree');switchLeftTab('bdcards')''')
                    js('elInput.focus()')
                    self.assertTrue(js('''C.current().character.level===36&&C.aiRequest().current_build.summary.level===36&&
                      M.load().payload===editSource.payload&&document.activeElement===elInput'''))
                    js('q(`[data-live="return"]`).click()')
                    wait_for('CardLive.ready()&&!C.current().id.startsWith("draft:")')
                    self.assertTrue(js('C.current().id===editSource.id&&M.load().payload===editSource.payload'))
                    js('CardLive.detach();C.open()')

                # Simulate a fresh Windows client; no external download is executed.
                state={'canInstall':True,'installed':False,'running':False,'done':False,'status':'','reason':''}
                def start_install():
                    state.update(running=True,status='正在校验所需文件…')
                    return dict(state)
                with patch('build_http.pob_install_status',side_effect=lambda:dict(state)),patch('build_http.start_pob_install',side_effect=start_install) as start:
                    js('C.open()')
                    wait_for('!q(`[data-lab="install-engine"]`).hidden')
                    js('q(`[data-lab="install-engine"]`).click()')
                    wait_for('!!q("#bl-install-state")')
                    start.assert_not_called()
                    js('window.confirm=()=>false;q(`[data-desk="install-engine"]`).click()')
                    start.assert_not_called()
                    js('window.confirm=()=>true;q(`[data-desk="install-engine"]`).click()')
                    wait_for('q("#bl-install-state")?.textContent.includes("正在校验")')
                    self.assertTrue(js('q(`[data-desk="install-engine"]`).disabled'))
                    state.update(running=False, done=True)
                    wait_for('q("#bl-install-state")?.textContent.includes("重新启动")')
                    start.assert_called_once()
                    self.assertTrue(js('M.load().payload===editSource.payload'))
                js('q(`#bd-picker [data-desk="dismiss"]`).click()')
                js('q(`[data-bc-menu="library"]`).click()')
                self.assertTrue(js('q("#bc-actions-menu").matches(":popover-open") && !!q(`#bc-actions-menu [data-bc="backup"]`)'))
                js('q("#bc-actions-menu button").dispatchEvent(new KeyboardEvent("keydown",{key:"Escape",bubbles:true,cancelable:true}))')
                self.assertTrue(js('!q("#bc-actions-menu").matches(":popover-open") && q("#build-center").open && document.activeElement.dataset.bcMenu==="library"'))
                js('''window.deleteTarget=M.list().find(r=>r.id!==M.load().id);window.keepRole=M.load();window.rowCount=M.list().length;
                    Array.from(document.querySelectorAll('#bc-roles [data-bc-menu="role"]')).find(b=>b.dataset.id===deleteTarget.id).click();
                    q(`#bc-actions-menu [data-bc="delete"]`).click()''')
                wait_for('q("#bd-picker").open && !!q(`[data-desk="confirm-delete"]`)')
                self.assertTrue(js('q("#bd-picker p strong").textContent===(deleteTarget.alias||deleteTarget.metadata.name||deleteTarget.filename)'))
                self.assertTrue(js('document.activeElement.dataset.desk==="dismiss"'))
                js('q(`#bd-picker [data-desk="dismiss"]`).click()')
                self.assertTrue(js('M.list().length===rowCount && M.load().id===keepRole.id'))
                js('''Array.from(document.querySelectorAll('#bc-roles [data-bc-menu="role"]')).find(b=>b.dataset.id===deleteTarget.id).click();q(`#bc-actions-menu [data-bc="delete"]`).click()''')
                wait_for('q("#bd-picker").open && !!q(`[data-desk="confirm-delete"]`)')
                js('q(`[data-desk="confirm-delete"]`).click()')
                wait_for('!q("#bd-picker").open && M.list().length===rowCount-1')
                self.assertTrue(js('M.load().id===keepRole.id && M.load().payload===keepRole.payload && !M.list().some(r=>r.id===deleteTarget.id)'))
                self.assertEqual(js('typeof createDesktopShortcut'), 'function')
                if engine_ready:
                    from tests.test_engine_damage import multi_skill_xml
                    src = multi_skill_xml(['Cast on Critical', 'Fireball'], 99)
                    js('C.openText('+json.dumps(src)+',"trigger.xml").then(()=>BuildLab.calculate(M.load(),true))')
                    self.assertTrue(js('BuildLab.view(M.load()).discrepancies.length>0 && !BuildLab.skillDps(M.load(),1).value'))
                    js('q(`[data-tab="skills"]`).click()')
                    self.assertEqual(js('q("[data-active-effect]").value'),'')
                    js('''const picker=q('[data-active-effect]');picker.value='2';picker.dispatchEvent(new Event('change',{bubbles:true}));lib.flush()''')
                    self.assertTrue(js('M.load().skills[0].effect===2 && !BuildLab.view(M.load())'))
                    js('BuildLab.calculate(M.load(),true)')
                    self.assertTrue(js('BuildLab.skillDps(M.load(),1).value>0 && BuildLab.skillDps(M.load(),1).skill==="Fireball"'),js('BuildLab.view(M.load())?.discrepancies'))
                call('Emulation.setDeviceMetricsOverride',width=390,height=780,deviceScaleFactor=1,mobile=False)
                js('''q(`#bc-roles [data-bc-menu="role"]`).click()''')
                self.assertTrue(js('''(()=>{const r=q('#bc-actions-menu').getBoundingClientRect();return r.left>=0&&r.right<=innerWidth&&r.bottom<=innerHeight&&r.top>=0})()'''))
                # Real browser storage; inject a failed put, then reload and check the separate rescue path.
                self.assertTrue(js('''(async()=>{
                    await lib.flush();const put=IDBObjectStore.prototype.put,old=M.load();
                    IDBObjectStore.prototype.put=function(...args){
                        if(this.name==='library')throw new DOMException('simulated quota','QuotaExceededError');
                        return put.apply(this,args);
                    };
                    try{M.save({...old,alias:'仅恢复副本'});await lib.flush();return false}
                    catch{return lib.status().rescue&&!lib.status().memoryOnly&&M.load().alias===old.alias}
                    finally{IDBObjectStore.prototype.put=put}
                })()'''))
                call('Page.reload',ignoreCache=True)
                for _ in range(400):
                    if js('window.p2fStartup==="ready" && typeof window.editSource==="undefined"'):
                        break
                    time.sleep(.025)
                self.assertTrue(js('''(async()=>{
                    await BuildLibrary.ready;await BuildCenter.open();
                    const r=JSON.parse(BuildLibrary.recoveryBackup()).roles[0];
                    return r?.current.alias==='仅恢复副本'&&P2FBuildModel.load().alias!=='仅恢复副本'&&
                       !document.querySelector('#bc-rescue-notice').hidden&&!document.querySelector('[data-bc=recover]').hidden;
                })()'''))
                self.assertTrue(js('''(async()=>{
                    const {derive}=await BuildCenter.resources();
                    BuildLibrary.importBackup(BuildLibrary.recoveryBackup(),derive);await BuildLibrary.flush();
                    BuildLibrary.clearRecovery();
                    return P2FBuildModel.load().alias==='仅恢复副本'&&!BuildLibrary.status().rescue&&document.querySelector('#bc-rescue-notice').hidden;
                })()'''))
            finally:
                if ws:
                    ws.close()
                chrome.terminate()
                chrome.wait(timeout=5)
