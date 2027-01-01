"""暗金授予技能的来源、离线链接与前端渲染回归测试。"""
from __future__ import annotations

import json
import re
import shutil
import subprocess
import unittest
from pathlib import Path

from scrape_poe2db_gems import add_item_skills
from scrape_poe2db_uniques import skill_refs

ROOT = Path(__file__).resolve().parent.parent


class GrantedSkillTests(unittest.TestCase):
    def test_card_links_keep_display_name_and_do_not_replace_gem_data(self):
        link = ('<a href="/cn/Burning_Effigy" class="gem_blue" data-hover="?s=abc">'
                '<span>燃烧</span>雕塑</a>')
        raw = link * 2 + '<a class="gemitem" data-hover="?s=def" href="/cn/Batwing_Brume">蝠翼迷雾</a>'
        self.assertEqual(skill_refs(raw), [
            {"name": "燃烧雕塑", "slug": "Burning_Effigy"},
            {"name": "蝠翼迷雾", "slug": "Batwing_Brume"},
        ])
        entries = {"Burning_Effigy": {"name": "燃烧密偶"}}
        add_item_skills(entries, raw, "cn")
        self.assertEqual(entries["Burning_Effigy"], {"name": "燃烧密偶"})
        self.assertEqual(entries["Batwing_Brume"]["hover_url"], "https://poe2db.tw/cn/hover?s=def")

    def test_all_grants_resolve_in_each_language(self):
        for root in (ROOT / "output", ROOT / "output/en"):
            skills = {s["slug"]: s for s in self.records(root, "skills")}
            for item in self.records(root, "uniques"):
                refs = item.get("granted_skills") or []
                for key, lines in item.items():
                    if not key.endswith("_mods"):
                        continue
                    for line in lines:
                        match = re.fullmatch(r"(?:获得技能|Grants Skill)[:：]\s*(?:(?:等级|Level)\s*\d+\s*)?(.+)", line)
                        if not match:
                            continue
                        with self.subTest(item=item["slug"], line=line):
                            slugs = {ref["slug"] for ref in refs if ref["name"] == match[1]}
                            self.assertEqual(len(slugs), 1)
                            slug = slugs.pop()
                            self.assertIn(slug, skills)
                            if item["slug"] == "Belmunds_Bane":
                                self.assertEqual(slug, "Batwing_Brume")

    @staticmethod
    def records(root, dataset):
        with (root / dataset / f"poe2_{dataset}.jsonl").open(encoding="utf-8") as f:
            yield from map(json.loads, f)

    @unittest.skipUnless(shutil.which("node"), "前端渲染测试需要 Node.js")
    def test_render_complete_names_only_once(self):
        from frontend import SCRIPTS, bundle
        html = bundle(SCRIPTS).decode("utf-8")
        # 执行页面中的纯渲染函数，不需要 DOM 或第三方 JS 依赖。
        js = "\n".join(re.search(rf"^function {name}\(.*?^}}", html, re.M | re.S)[0]
                       for name in ("escHtml", "escAttr", "termPattern", "previewTerms", "linkifyEntitiesInHtml", "renderMarkdown"))
        test = r"""
const assert = require("assert").strict;
let previewDictionary, previewPattern;
const SKILL_STOPWORDS = new Set(["闪电"]);
const HOVER_KEYWORDS = {迷雾:{name:"迷雾"}, 闪电:{name:"闪电"}, 暴击:{name:"暴击"}};
const short = {name:"迷雾",slug:"Mist"};
const skill = {name:"蝠翼迷雾",slug:"Batwing_Brume"};
const SKILL_INDEX = [short, skill, {name:"Batwing Brume",slug:skill.slug}];
for (const prefix of ["获得技能: 等级 14 ", "獲得技能：等級14 ", "获得技能："]) {
  const text = prefix + skill.name;
  assert.equal(previewTerms(text, [short]), prefix +
    '<span class="skill-hover" data-preview-skill="Batwing_Brume">蝠翼迷雾</span>');
  const detail = previewTerms(text, [short, skill, skill], "", true);
  assert.match(detail, /data-skill-slug="Batwing_Brume"[^>]*>蝠翼迷雾<\/span>$/);
  assert.equal((detail.match(/<span/g)||[]).length, 1);
}
assert.match(previewTerms("Grants Skill: Level 14 Batwing Brume"), /data-preview-skill="Batwing_Brume"/);
assert.equal(previewTerms("获得技能: 未知迷雾", [short]), "获得技能: 未知迷雾");
assert.match(previewTerms("闪电抗性", [{name:"闪电",slug:"Lightning_Bolt"}]), /data-kw="闪电"/);
const trigger = previewTerms("暴击时触发蝠翼迷雾和迷雾", [short, skill]);
assert.equal((trigger.match(/data-preview-skill=/g)||[]).length, 2);
assert.match(trigger, /data-kw="暴击"/);
const chat = linkifyEntitiesInHtml("<p>蝠翼迷雾与迷雾</p>", [], [short, skill]);
assert.equal((chat.match(/<a /g)||[]).length, 2);
assert.match(chat, />蝠翼迷雾<\/a>/);
const unique = { name:"怨毒之花", slug:"Spiteful_Floret" };
const poison = { name:"怨毒", slug:"Malice" };
for (const md of ["怨毒之花", "**怨毒之花**", "**怨毒**之花", "怨毒**之花**", "怨毒`之花`"]) {
  const matched = new Set();
  const out = renderMarkdown(md, [unique], [poison], [], [], matched);
  assert.deepEqual([...matched], ["怨毒之花"]);
  assert.equal((out.match(/<a /g)||[]).length, 1);
  assert.match(out, /unique-ref/);
  assert.equal(out.replace(/<[^>]+>/g, ""), "怨毒之花");
}
const overlap = renderMarkdown("甲怨毒之花与怨毒", [unique], [poison, { name:"甲怨", slug:"Other" }]);
assert.match(overlap, /甲<a class="unique-ref"/);
assert.equal((overlap.match(/skill-ref/g)||[]).length, 1);

// 引号内单一专有名词禁止被拆出半截子串加链，但完整匹配或并列项仍正常加链
const comrade = { id: "49153", name: "Comradery(同舟共济)", matchText: "同舟共济" };
const bro = { id: "17600", name: "Brother in Arms(战友)", matchText: "战友" };
const quotedMatched = new Set();
const quotedOut = renderMarkdown("那就是「同舟共济」，不是「同袍战友」。", [], [], [], [comrade, bro], quotedMatched);
assert.deepEqual([...quotedMatched], ["同舟共济"]);
assert.equal((quotedOut.match(/<a /g) || []).length, 1);
assert.match(quotedOut, /「<a class="passive-ref"[^>]*>同舟共济<\/a>」/);
assert.match(quotedOut, /不是「同袍战友」/);

const quotedList = renderMarkdown("「怨毒之花和怨毒」与「战友」", [unique], [poison], [], [bro]);
assert.equal((quotedList.match(/<a /g) || []).length, 3);
assert.match(quotedList, /「<a class="passive-ref"[^>]*>战友<\/a>」/);
"""
        subprocess.run(["node", "-"], input=js + test, text=True, check=True)
