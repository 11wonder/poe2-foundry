const assert=require('node:assert/strict');
const vm=require('node:vm');
const fs=require('node:fs');
const path=require('node:path');
const xml='<?xml version="1.0" encoding="UTF-8"?>\n<PathOfBuilding2><Build name="Fixture" className="Witch" level="94"/><Tree><Spec nodes="1,2" ascendancyInternalId="Witch1"/></Tree><Items><ItemSet id="1"><Slot name="Weapon 1" itemId="1"/></ItemSet><Item id="1">\nRarity: RARE\nFixture Wand\nProphecy Wand\n</Item></Items><Skills><SkillSet id="1"><Skill slot="5" mainActiveSkill="1"><Gem gemId="spell" level="20"/><Gem gemId="support" level="19"/></Skill></SkillSet></Skills></PathOfBuilding2>';
class XMLSerializer {serializeToString(doc){return doc.text}}
class DOMParser {parseFromString(text){return {text,documentElement:{tagName:text.match(/<([A-Za-z0-9]+)[ >]/)?.[1],querySelector(sel){return sel===':scope > Build'?{}:null}},querySelector(sel){if(sel==='parsererror')return null;if(sel===':scope > Build')return {tagName:'Build'};return null},getElementsByTagName(){return [{},{}]}}}}
const context={window:{CompressionStream:globalThis.CompressionStream,DecompressionStream:globalThis.DecompressionStream},TextEncoder,TextDecoder,Blob,CompressionStream:globalThis.CompressionStream,DecompressionStream:globalThis.DecompressionStream,DOMParser,XMLSerializer,atob,btoa};
vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../assets/pob-codec.js'),'utf8'),context);
const C=context.window.PobCodec;
(async()=>{
  assert.equal(C.parse(xml).documentElement.tagName,'PathOfBuilding2');
  const code=await C.encode(xml),decoded=await C.decode(code);
  assert.equal(decoded.xml,xml);assert.match(code,/^[A-Za-z0-9_-]+={0,2}$/);
  assert.equal((await C.decode(xml)).xml,xml);
  await assert.rejects(()=>C.decode('https://pobb.in/abc'));
  assert.throws(()=>C.parse('<PathOfBuilding2/>'));
  assert.throws(()=>C.parse('<!DOCTYPE x><PathOfBuilding2><Build/></PathOfBuilding2>'));
  assert.equal(C.serialize(C.parse(xml)).includes('<PathOfBuilding2>'),true);
  assert.equal(typeof C.invalidate,'function');
  assert.equal(C.invalidate(xml),xml);
  console.log('PASS: PoB2 parse validation, stale-snapshot no-op, and deflate/Base64 code XML round-trip');
})().catch(e=>{console.error(e);process.exitCode=1});
