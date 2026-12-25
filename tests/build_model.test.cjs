const assert=require('node:assert/strict');
const memory=new Map();global.localStorage={getItem:k=>memory.get(k),setItem:(k,v)=>memory.set(k,v)};
global.window={dispatchEvent:()=>{}};require('../assets/build-model.js');const M=window.P2FBuildModel;
const saved=M.save(M.fromNinja({name:'A',ascendancy:'Witch1',passives:[{id:'QuestFlagRewardPassive1'},{id:'a'},{id:'b'},{id:'c'}],skills:[]}));
const graph={class_groups:[{start:'1',names:['Witch'],ascendancies:[{id:'Witch1',start:'2',name:'Infernalist'}]}],nodes:{'1':{},'2':{asc:'Infernalist'},'3':{asc:'Infernalist'},'4':{nb:1,a:'Oil',n:'Test'},'5':{}},edges:[['2','3'],['1','5']]};
const d=M.mapTree(saved,graph,{nodes:{a:['3'],b:['4'],c:['5']}});
assert.deepEqual(d.tree.asc,['3']);assert.deepEqual(d.tree.main,['5']);assert.equal(d.tree.anoint,'4');assert.equal(d.tree.anointSource,'inferred');assert.equal(d.tree.quests.length,1);
const other=M.save(M.fromPassive({kind:'passive-build',class_start:'1',passives:['5']}));
assert.equal(M.load().id,other.id);M.activate(saved.id);assert.equal(M.load().metadata.name,'A');assert.equal(M.list().length,2);
const v=M.save(d);assert.equal(v.revision,2);assert.throws(()=>M.save(d));assert.equal(M.list().length,2);
M.remove(saved.id);assert.equal(M.load().id,other.id);M.remove(other.id);assert.equal(M.load(),null);
console.log('PASS: roles, revisions, no resurrection, separate starts/quests/anoint and stable IDs');
const ninja=M.fromNinja({name:'Ninja',ascendancy:'Witch1',passives:[{id:'keystone',weapon_sets:[1,2]}],skills:[{id:'spell',support_skills:[{id:'support'}]}]});
assert.deepEqual(ninja.passives[0].weapon_sets,[1,2]);assert.deepEqual(ninja.skills[0].gems.map(x=>x.id),['spell','support']);
console.log('PASS: Ninja conversion preserves weapon-set allocation and support gems');
const classes={class_groups:[{start:'54447',names:['Witch','Sorceress'],ascendancies:[{id:'Witch1',name:'Infernalist',start:'101'},{id:'Sorceress1',name:'Stormweaver',start:'102'}]}],class_options:[{key:'Witch',name:'Witch',start:'54447',ascendancies:[{id:'Witch1',name:'Infernalist',start:'101'}],overrides:{}},{key:'Sorceress',name:'Sorceress',start:'54447',ascendancies:[{id:'Sorceress1',name:'Stormweaver',start:'102'}],overrides:{}}],nodes:{'54447':{},'101':{asc:'Infernalist'},'102':{asc:'Stormweaver'},'11':{},'12':{}} ,edges:[['54447','11'],['54447','12'],['101','12'],['102','11']]};
for(const [base,asc,ascName,ascStart,node] of [['Witch','Witch1','Infernalist','101','11'],['Sorceress','Sorceress1','Stormweaver','102','12']]){
 const role=M.fromPassive({kind:'passive-build',class:base,class_key:base,class_start:'54447',ascendancy_id:asc,ascendancy:ascName,ascendancy_start:ascStart,passives:[node],ascendancy_passives:[],anoint:''});
 M.mapTree(role,classes,{nodes:{}});assert.equal(role.tree.classKey,base);assert.equal(role.tree.ascStart,ascStart);assert.ok(role.tree.main.includes(node));
}
console.log('PASS: shared-start Witch/Sorceress identity and ascendancy mapping are preserved');

const official=M.fromPassive({kind:'passive-build',name:'Official schema',class:'Witch',class_key:'Witch',class_start:'1',ascendancy:'',ascendancy_start:'',passives:['11','13','14'],ascendancy_passives:[],weapon_set_1:['14','14'],weapon_set_2:['15'],weapon_set_3:['16'],attr_choices:{'11':'str','13':'DEX','12':'invalid'},jewel_radii:{'12':{size:'ring_small',color:'#123456',enabled:true}}});
assert.deepEqual(official.passives.find(p=>p.id==='14').weapon_sets,[1]);
assert.deepEqual(official.passives.find(p=>p.id==='15').weapon_sets,[2]);
assert.deepEqual(official.passives.find(p=>p.id==='16').weapon_sets,[3]);
assert.equal(official.passives.filter(p=>p.id==='14').length,1);
assert.deepEqual(official.tree.attributes,{'11':'str','13':'dex'});
assert.deepEqual(official.tree.jewelRadii,{'12':{size:'ring_small',color:'#123456',enabled:true}});
const officialGraph={class_groups:[{start:'1',names:['Witch'],ascendancies:[]}],class_options:[{key:'Witch',name:'Witch',start:'1',ascendancies:[]}],nodes:{'1':{},'11':{},'12':{},'13':{},'14':{},'15':{},'16':{}},edges:[['1','11'],['1','14'],['1','15'],['1','16']]};
M.mapTree(official,officialGraph,{nodes:{}});
for(const id of ['11','14','15','16'])assert.ok(official.tree.main.includes(id),'missing mapped main/weapon node '+id);
assert.ok(official.tree.other.includes('13'),'disconnected legal node must remain in tree.other');
assert.ok(official.passives.find(p=>p.id==='13'));
const foreignAsc=M.fromPassive({kind:'passive-build',class_start:'1',passives:[],ascendancy_passives:['2']});
M.mapTree(foreignAsc,graph,{nodes:{}});
assert.ok(foreignAsc.tree.other.includes('2'),'unmatched ascendancy node must not be discarded');
console.log('PASS: official P2F weapon sets, attributes, jewel radii and unmapped nodes are preserved');
