const assert=require('node:assert/strict');
global.window={};require('../assets/build-tree-link.js');
const L=window.BuildTreeLink;
const xml='<?xml version="1.0" encoding="UTF-8"?>\n<PathOfBuilding2><Build name="Keep" className="Witch"/><Tree activeSpec="2"><Spec nodes="1,old"/><Spec nodes="1,2,10,11,12,99,unmapped" ascendancyInternalId="Witch1"><URL>https://example.invalid/keep</URL><WeaponSet1 nodes="11"/><AttributeOverride strNodes="10" dexNodes="99" custom="keep"/><Sockets><Socket nodeId="10" itemId="42"/></Sockets><MasteryEffects>keep</MasteryEffects></Spec></Tree><Notes>keep</Notes></PathOfBuilding2>';
function role(){return {source:'pob2',payload:xml,metadata:{name:'Role'},character:{classId:'Witch',ascendancyId:'Witch1',ascendancyName:'Infernalist'},tree:{classKey:'Witch',classStart:'1',ascStart:'2',main:['10','11','12'],asc:['3'],anoint:'4',attributes:{'10':'str'},jewelRadii:{'10':{size:'medium',color:'#123456',enabled:true}},other:['99']},passives:[{id:'10'},{id:'11',weapon_sets:[1]},{id:'12',weapon_sets:[2]},{id:'99'},{id:'3'}],equipment:{sockets:[{nodeId:'10',itemId:'42'}]}}}
const d=role(),p=L.plan(d);
assert.equal(p.app,'poe2-foundry');assert.equal(p.kind,'passive-build');assert.equal(p.version,1);
assert.equal(p.class_key,'Witch');assert.equal(p.class_start,'1');assert.equal(p.ascendancy_start,'2');assert.equal(p.ascendancy_id,'Witch1');
assert.deepEqual(p.passives,['10','99']);assert.deepEqual(p.ascendancy_passives,['3']);
assert.deepEqual(p.weapon_set_1,['11']);assert.deepEqual(p.weapon_set_2,['12']);assert.deepEqual(p.weapon_set_3,[]);
assert.deepEqual(p.attr_choices,{'10':'str'});assert.deepEqual(p.jewel_radii,{'10':{size:'medium',color:'#123456',enabled:true}});assert.equal(p.anoint,'4');
const reordered={...p,name:'ignored',passives:['99','10'],weapon_set_1:['11','11'],weapon_set_2:[],attr_choices:{},jewel_radii:{}};
assert.equal(L.same(p,reordered),false);
const same={...p,name:'ignored',passives:['99','10','10'],weapon_set_1:['11','11'],attr_choices:{'10':'STR'},jewel_radii:{'10':{size:'medium',color:'#123456',enabled:true}}};
assert.equal(L.same(p,same),true);
for(const change of [
 x=>x.passives.push('13'),x=>x.ascendancy_passives.push('14'),x=>x.weapon_set_1.push('15'),
 x=>x.attr_choices['10']='dex',x=>x.jewel_radii['10'].size='large',x=>x.anoint='5',
 x=>x.class_start='9',x=>x.ascendancy_start='8',x=>x.ascendancy='Stormweaver',
]){const next=structuredClone(p);change(next);assert.equal(L.same(p,next),false)}
const patched=L.patchPob(d,p);
assert.match(patched,/^<\?xml version="1\.0" encoding="UTF-8"\?>/);
assert.ok(patched.includes('<Spec nodes="1,old"/>'));
assert.ok(!patched.includes('nodes="1,2,10,11,12,99,unmapped"'));
assert.ok(patched.includes('nodes="1,2,10,99,3,11,12,unmapped"'));
assert.ok(patched.includes('<WeaponSet1 nodes="11"/>'));
assert.ok(patched.includes('<URL>https://example.invalid/keep</URL>'));
assert.ok(patched.includes('<AttributeOverride strNodes="10" dexNodes="" custom="keep" intNodes=""/>'));
assert.ok(patched.includes('<Sockets><Socket nodeId="10" itemId="42"/></Sockets>'));
assert.ok(patched.includes('<MasteryEffects>keep</MasteryEffects>'));
assert.ok(patched.includes('<Notes>keep</Notes>'));
const edited=structuredClone(p);edited.passives.push('13');edited.weapon_set_2=[];edited.weapon_set_3=['14'];edited.attr_choices['13']='dex';
const editedXml=L.patchPob(d,edited);
assert.ok(editedXml.includes('nodes="1,2,10,99,13,3,11,14,unmapped"'));
assert.ok(editedXml.includes('<WeaponSet3 nodes="14"/>'));
assert.ok(editedXml.includes('strNodes="10" dexNodes="13"'));
assert.throws(()=>L.patchPob(d,{...p,jewel_radii:{'10':{size:'large',color:'#123456',enabled:true}}}),/珠宝半径/);
let next=structuredClone(p);next.passives=next.passives.filter(id=>id!=='10');assert.throws(()=>L.patchPob(d,next),/拆掉已插珠宝/);
assert.throws(()=>L.patchPob(d,{...p,anoint:'5'}),/涂油/);
assert.throws(()=>L.patchPob(d,{...p,class_start:'9'}),/职业或升华/);
const selfClosing=role();selfClosing.payload=selfClosing.payload.replace('<AttributeOverride strNodes="10" dexNodes="99" custom="keep"/>','<AttributeOverride custom="keep"/>');
const selfClosingXml=L.patchPob(selfClosing,p);
assert.equal((selfClosingXml.match(/<AttributeOverride\b/g)||[]).length,1);
assert.ok(selfClosingXml.includes('custom="keep" strNodes="10"'));
let bad=role();bad.passives[1].weapon_sets=[9];assert.throws(()=>L.patchPob(bad,p),/未知武器分组/);
bad=role();bad.passives[1].weapon_sets=[1,2];assert.throws(()=>L.patchPob(bad,p),/多个武器组/);
console.log('PASS: tree link maps official fields, compares all allocations, and patches only the active PoB2 Spec safely');
