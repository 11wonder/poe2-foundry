const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
global.window={};require('../assets/ninja-codec.js');
const C=window.NinjaCodec;
const original='\ufeff{\r\n  "name": "A", "ascendancy":"Witch1", "author":"poe.ninja", "extra": {"long":999999999999999999999,"number":1.234567890123456789,"false":false,"nil":null}, "skills":[{"id":"Metadata/Items/Gem/Abc","level":3,"support_skills":[{"id":"custom","links":[1,2]}]},{"id":"Duplicate"},{"id":"Duplicate"}],"passives":[{"id":"node__","weapon_sets":[1,2]},{"id":"unknown"}]\r\n}\r\n';
const doc=C.read(Buffer.from(original));
assert.equal(C.encode(doc,doc.model),original);
doc.model.name='中文 · 新版';doc.model.skills[0].support_skills[0].id='new';doc.model.passives[0].id='node_2';
const encoded=C.encode(doc,doc.model);
assert(encoded.startsWith('\ufeff'));assert(encoded.endsWith('\r\n'));assert(encoded.includes('999999999999999999999'));assert(encoded.includes('1.234567890123456789'));
assert.equal(C.dump(C.parse(encoded)),C.dump(doc.model));
assert(!Object.hasOwn(C.parse(encoded).skills[1],'support_skills'));
for (const bad of ['{','null','[]','{}','{"skills":null}','{"skills":[{"id":"x","support_skills":[false]}]}','{"passives":[{"id":""}]}','{"name":"a","n\\u0061me":"b","skills":[]}','{"passives":["12345"]}'])assert.throws(()=>C.parse(bad));
assert.throws(()=>C.read(new Uint8Array([255,255])));
assert.equal(C.parse('{"skills":[],"text":"{\\\"a\\\":1}"}').skills.length,0);
console.log('PASS: UTF-8 BOM, CRLF, unknown fields, duplicates, high-precision numbers, optional arrays, malformed data');
if(process.argv[2]){
 const b=fs.readFileSync(process.argv[2]), file=C.read(b),m=file.model;
 assert(Buffer.from(C.encode(file,m)).equals(b));
 const index=JSON.parse(fs.readFileSync(path.join(__dirname,'../assets/ninja-index.json')));
 const skills=m.skills.flatMap(s=>[s,...s.support_skills||[]]);
 console.log('PASS: byte-identical sample,',m.passives.length,'records,',m.passives.filter(p=>index.nodes[p.id]).length,'mapped nodes,',skills.filter(s=>index.gems[s.id]?.[1]).length,'Chinese skill labels out of',skills.length);
}
