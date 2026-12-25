const assert = require('node:assert/strict');
global.window = {};
require('../assets/build-rules.js');
const {check} = window.BuildRules;

function fixture() {
  const gear = {
    helm: {slug:'helm',name:'测试头盔',base:'测试头盔底材',en:'Test Helm',category:'Helmet',group:'护甲',reqLevel:10,reqStr:10,reqDex:null,reqInt:null},
    sword: {slug:'sword',name:'测试剑',base:'测试剑底材',en:'Test Sword',category:'One Hand Sword',group:'单手武器',properties:'One Hand',reqLevel:10,reqStr:10,reqDex:10,reqInt:null},
    twohand: {slug:'twohand',name:'测试双手剑',base:'测试双手剑底材',en:'Test Greatsword',category:'Two Hand Sword',group:'双手武器',properties:'Two Hand',reqLevel:10,reqStr:20,reqDex:null,reqInt:null},
    quiver: {slug:'quiver',name:'测试箭袋',base:'测试箭袋底材',en:'Test Quiver',category:'箭袋',group:'副手',reqLevel:10,reqStr:null,reqDex:null,reqInt:null},
    shield: {slug:'shield',name:'测试盾',base:'测试盾底材',en:'Test Shield',category:'Shield',group:'副手',reqLevel:10,reqStr:null,reqDex:null,reqInt:null},
    fireball: {supportedBy:['fire-support'],supports:['spark'],requirements:''},
    spark: {supportedBy:['fire-support'],supports:['fireball'],requirements:''},
    'fire-support': {support:true,supportedBy:['fireball','spark'],supports:[],requirements:'Projectile'},
    'cold-support': {support:true,supportedBy:['fireball'],supports:[],requirements:'Cold'},
    ring: {slug:'ring',name:'命定测试戒指',base:'测试戒指底材',en:'Test Ring',category:'Ring',unique:true,reqLevel:1,reqStr:null,reqDex:null,reqInt:null},
  };
  const index = {
    gems: {
      fireball:['Fireball','火球','fireball','',false,'fireball'],
      spark:['Spark','火花','spark','',false,'spark'],
      'fire-support':['Fire Support','火焰辅助','fire-support','',true,'fire'],
      'cold-support':['Cold Support','冰冷辅助','cold-support','',true,'cold'],
    },
    nodes: {ninjaStart:['1']},
  };
  const graph = {
    points:{total:4,ascendancy:2},
    class_options:[{key:'Witch',start:'1',ascendancies:[{id:'Witch1',name:'Infernalist',start:'10'}]}],
    nodes:{'1':{n:'Start'},'10':{n:'Asc start',asc:'Infernalist'},'11':{n:'Small'},'12':{n:'Keystone',ks:1,asc:'Infernalist'},'13':{n:'Anoint',a:1},'14':{asc:'Lich'},'15':{n:'Remote'}},
    edges:[['1','11'],['10','12']],
  };
  const doc = {
    character:{level:20,classId:'Witch',ascendancyId:'Witch1'},
    mainGroup:1, statsSnapshot:{str:20,dex:15,int:10},
    equipment:{items:[
      {id:'h',name:'测试头盔',base:'Test Helm',catalogId:'helm',raw:'Rarity: Normal\nTest Helm'},
      {id:'w',name:'测试剑',base:'Test Sword',catalogId:'sword',raw:'Rarity: Normal\nTest Sword'},
    ],slots:[{slot:'Helmet',itemId:'h'},{slot:'Weapon 1',itemId:'w'}]},
    skills:[{group:1,enabled:true,gems:[{id:'fireball',enabled:true},{id:'fire-support',enabled:true}]}],
    passives:[{nodeId:'1',kind:'start'},{nodeId:'10',kind:'start'},{id:'n11',nodeId:'11',kind:'main'},{id:'n12',nodeId:'12',kind:'asc'},{id:'n13',nodeId:'13',kind:'anoint'}],
    tree:{classStart:'1',ascStart:'10',main:['11'],asc:['12'],anoint:'13',other:[],warnings:[]},
  };
  const result = {stats:{Level:20,Str:20,Dex:15,Int:10,Spirit:10,FireResist:75,ColdResist:60,LightningResist:80,ChaosResist:-5},warnings:[],skill:{mainSocketGroup:1}};
  return {doc,graph,index,gear:{items:Object.values(gear),skills:{fireball:gear.fireball,spark:gear.spark,'fire-support':gear['fire-support'],'cold-support':gear['cold-support']}},result};
}
const codes = rows => rows.map(r => r.code);
const has = (rows,code) => rows.some(r => r.code === code);
function frozen(value) {
  if (value && typeof value === 'object') {Object.values(value).forEach(frozen);Object.freeze(value);}
  return value;
}

// A valid synthetic baseline must not be marked as passed; no snapshot masquerades as calculation.
{
  const f=fixture();
  assert.deepEqual(codes(check(f.doc,f)),['RESISTANCE_LOW','RESISTANCE_NEGATIVE']);
  const absent=check(f.doc,{...f,result:null});
  assert.ok(has(absent,'ENGINE_RESULT_MISSING'));
  assert.equal(absent.find(r=>r.code==='ENGINE_RESULT_MISSING').severity,'unknown');
}
// No writes or hidden temporary fields on frozen inputs.
{
  const f=frozen(fixture()), before=JSON.stringify(f);
  assert.ok(Array.isArray(check(f.doc,f)));
  assert.equal(JSON.stringify(f),before);
}
// Level/attribute requirements use catalog numbers, not strings or guessed names.
{
  const f=fixture(); f.doc.character.level=5; f.doc.statsSnapshot={str:0,dex:0,int:0};
  f.result.stats.Level=5; f.result.stats.Str=9;
  assert.ok(has(check(f.doc,f),'ITEM_LEVEL_REQUIREMENT'));
  assert.ok(has(check(f.doc,f),'ITEM_ATTRIBUTE_REQUIREMENT'));
  f.result.stats.Level=20; f.result.stats.Str=20;
  assert.ok(!has(check(f.doc,f),'ITEM_LEVEL_REQUIREMENT'));
  assert.ok(!has(check(f.doc,f),'ITEM_ATTRIBUTE_REQUIREMENT'));
  delete f.result.stats.Level; delete f.result.stats.Str; delete f.result.stats.Dex; delete f.doc.character.level;
  const rows=check(f.doc,f);
  assert.ok(has(rows,'CHARACTER_LEVEL_UNKNOWN'));
  assert.ok(has(rows,'ITEM_ATTRIBUTE_REQUIREMENT_UNKNOWN'));
}
// Two-hand + offhand is invalid; bow + quiver is allowed and shield remains valid.
{
  const f=fixture(); f.doc.equipment.items.push({id:'th',name:'测试双手剑',base:'Test Greatsword',catalogId:'twohand',raw:'Rarity: Normal\nTest Greatsword'});
  f.doc.equipment.slots.push({slot:'Weapon 2',itemId:'th'});
  assert.ok(has(check(f.doc,f),'TWO_HAND_OFFHAND'));
  f.doc.equipment.slots=[{slot:'Weapon 1',itemId:'w'},{slot:'Weapon 2',itemId:'th'}];
  f.doc.equipment.items[1]={id:'bow',name:'测试弓',base:'Test Bow',catalogId:'bow',raw:'Rarity: Normal\nTest Bow'};
  f.doc.equipment.items.push({id:'q',name:'测试箭袋',base:'Test Quiver',catalogId:'quiver',raw:'Rarity: Normal\nTest Quiver'});
  f.gear.items.push({slug:'bow',category:'弓类',group:'双手武器',properties:'Two Hand',reqLevel:10,reqStr:10,reqDex:10,reqInt:null});
  f.doc.equipment.slots=[{slot:'Weapon 1',itemId:'bow'},{slot:'Weapon 2',itemId:'q'}];
  assert.ok(!has(check(f.doc,f),'TWO_HAND_OFFHAND'));
  f.doc.equipment.slots[1]={slot:'Weapon 2',itemId:'th'};
  assert.ok(has(check(f.doc,f),'ITEM_SLOT_MISMATCH'));
}
// Missing references are errors, unresolved catalog entries are unknown, near names never match.
{
  const f=fixture(); f.doc.equipment.slots.push({slot:'Boots',itemId:'missing'});
  assert.ok(has(check(f.doc,f),'ITEM_REFERENCE_MISSING'));
  f.doc.equipment.items.push({id:'x',name:'Test Helmet Extra',base:'Test Helmet Extra',raw:'Rarity: Normal\nTest Helmet Extra'});
  f.doc.equipment.slots.push({slot:'Boots',itemId:'x'});
  assert.ok(has(check(f.doc,f),'ITEM_CATALOG_UNKNOWN'));
  assert.ok(!has(check(f.doc,f),'ITEM_SLOT_MISMATCH'));
}
// Duplicate slots, duplicate active supports, incompatible and inapplicable support groups.
{
  const f=fixture(); f.doc.equipment.slots.push({slot:'Helmet',itemId:'h'});
  assert.ok(has(check(f.doc,f),'SLOT_DUPLICATE'));
  f.doc.skills[0].gems.push({id:'fire-support'}); assert.ok(has(check(f.doc,f),'SUPPORT_DUPLICATE'));
  f.doc.skills[0].gems=[{id:'spark'},{id:'cold-support'}]; assert.ok(has(check(f.doc,f),'SUPPORT_APPLICABILITY_UNKNOWN'));
  f.gear.skills['cold-support'].supports=['fireball'];
  assert.equal(check(f.doc,f).find(r=>r.code==='SUPPORT_APPLICABILITY_UNKNOWN').severity,'unknown');
  f.gear.skills['cold-support'].supports.push('spark');
  assert.ok(!has(check(f.doc,f),'SUPPORT_APPLICABILITY_UNKNOWN'),'one explicit positive match overrides omission');
  f.doc.skills[0].gems=[{id:'fire-support'}]; assert.ok(has(check(f.doc,f),'SKILL_GROUP_NO_ACTIVE'));
  f.doc.skills.push({group:2,gems:[]}); assert.ok(has(check(f.doc,f),'SKILL_GROUP_NO_ACTIVE'));
}
// Disabled supports do not count; unknown gems cannot be silently accepted.
{
  const f=fixture(); f.doc.skills[0].gems.push({id:'unknown-gem',enabled:false});
  assert.ok(!has(check(f.doc,f),'GEM_UNKNOWN'));
  f.doc.skills[0].gems.push({id:'unknown-gem',enabled:true});
  assert.equal(check(f.doc,f).find(r=>r.code==='GEM_UNKNOWN').severity,'unknown');
}
// Passive budget, unknown nodes, disconnected paths, wrong ascendancy, main group.
{
  const f=fixture(); f.graph.points.total=3; f.doc.tree.main=['11','12','15','14','11','99','99','99'];
  f.doc.passives.push({nodeId:'99',kind:'main'},{nodeId:'15',kind:'main'},{nodeId:'14',kind:'asc'});
  f.doc.tree.other=['unmapped']; f.doc.mainGroup=3;
  const rows=check(f.doc,f);
  for(const code of ['PASSIVE_POINTS_EXCEEDED','PASSIVE_UNKNOWN','PASSIVE_DISCONNECTED','PASSIVE_WRONG_ASCENDANCY','MAIN_GROUP_INVALID']) assert.ok(has(rows,code),code);
  assert.equal(rows.find(r=>r.code==='PASSIVE_UNKNOWN').severity,'unknown');
  assert.equal(rows.filter(r=>r.code==='PASSIVE_UNKNOWN').length,1);
  f.doc.tree.asc=['12','11','14']; assert.ok(has(check(f.doc,f),'ASCENDANCY_POINTS_EXCEEDED'));
}

{
  const f=fixture();f.doc.passives.push({id:'7855'},{id:'9654'});f.doc.tree.other=['7855','9654'];
  const issue=check(f.doc,f).find(r=>r.code==='PASSIVE_UNKNOWN');
  assert.equal(issue.severity,'unknown');assert.match(issue.message,/2 个天赋/);
  f.result.allocated=['7855'];assert.match(check(f.doc,f).find(r=>r.code==='PASSIVE_UNKNOWN').message,/1 个节点/);
}
// Raw graph shape is supported too, without treating raw ascendancy names as compact fields.
{
  const f=fixture();
  f.graph.nodes={'1':{name:'Start',neighbors:['11'],is_notable:false},'10':{name:'Asc',ascendancy:'Infernalist(狱火师)',neighbors:['12']},'11':{name:'Small',neighbors:['1','10']},'12':{name:'Keystone',ascendancy:'Infernalist(狱火师)',neighbors:['10'],is_keystone:true},'13':{name:'Anoint',is_anoint:true}};
  f.graph.edges=[]; f.doc.mainGroup=1;
  f.result.stats={Level:20,Str:20,Dex:15,Int:10,Spirit:0,FireResist:75,ColdResist:75,LightningResist:75,ChaosResist:75};
  assert.deepEqual(check(f.doc,f),[]);
}
// Unique duplication and exact Limited to count are evidence-based; snapshot stats never satisfy engine checks.
{
  const f=fixture(); f.doc.equipment.items.push({id:'r1',name:'Test Ring',base:'无关中文底材',raw:'Rarity: Unique\n命定\nTest Ring'});
  f.doc.equipment.items.push({id:'r2',name:'Test Ring',base:'无关中文底材',raw:'Rarity: Unique\n命定\nTest Ring'});
  f.doc.equipment.slots.push({slot:'Ring 1',itemId:'r1'},{slot:'Ring 2',itemId:'r2'});
  assert.ok(!has(check(f.doc,f),'ITEM_CATALOG_UNKNOWN'));
  assert.ok(!has(check(f.doc,f),'LIMITED_ITEM_COUNT'));
  f.doc.equipment.items.push({id:'r3',name:'Test Ring',base:'无关中文底材',raw:'Rarity: Unique\n命定\nTest Ring\nLimited to: 1'});
  f.doc.equipment.slots.push({slot:'Ring 3',itemId:'r3'});
  assert.ok(has(check(f.doc,f),'LIMITED_ITEM_COUNT'));
  delete f.result.stats; f.doc.statsSnapshot={Spirit:99,FireResist:75,ColdResist:75,LightningResist:75,ChaosResist:75};
  assert.ok(has(check(f.doc,f),'ENGINE_STATS_MISSING'));
}
// Engine warnings and skill/equipment issues preserve required routing and deterministic order.
{
  const f=fixture(); f.result.warnings=['engine warning']; f.doc.equipment.slots[0].itemId='absent';
  const a=check(f.doc,f), b=check(f.doc,f);
  assert.deepEqual(a,b);
  assert.equal(a.find(r=>r.code==='ITEM_REFERENCE_MISSING').tab,'equipment');
  assert.equal(a.find(r=>r.code==='ENGINE_WARNING').tab,'stats');
  for(const row of a) {
    assert.ok(['error','warning','unknown'].includes(row.severity));
    assert.ok(['equipment','skills','passives','stats','profile'].includes(row.tab));
    assert.equal(typeof row.code,'string'); assert.equal(typeof row.message,'string');
  }
}
// Review regressions: exact base identity, unreserved spirit, anointable nodes, ranged/swap exceptions and jewels.
{
  const f=fixture();
  delete f.doc.equipment.items[0].catalogId; delete f.doc.equipment.items[1].catalogId;
  assert.ok(!has(check(f.doc,f),'ITEM_CATALOG_UNKNOWN'));
  f.result.stats.Spirit=-50; f.result.stats.SpiritUnreserved=12;
  assert.ok(!has(check(f.doc,f),'SPIRIT_OVER_BUDGET'));
  f.result.stats.SpiritUnreserved=-1;
  assert.ok(has(check(f.doc,f),'SPIRIT_OVER_BUDGET'));
  f.graph.nodes['13'].asc='Infernalist'; f.graph.edges.push(['10','13']);
  f.doc.passives.find(p=>p.nodeId==='13').kind='main'; f.doc.tree.main.push('13'); delete f.doc.tree.anoint;
  assert.ok(!has(check(f.doc,f),'ANOINT_NOT_DECLARED'));
}
{
  const f=fixture();
  f.doc.equipment.items[1]={id:'bow',name:'Test Bow',base:'Test Bow',catalogId:'bow',raw:'Rarity: Normal\nTest Bow'};
  f.doc.equipment.items.push({id:'q',name:'Test Quiver',base:'Test Quiver',catalogId:'quiver',raw:'Rarity: Normal\nTest Quiver'});
  f.gear.items.push({slug:'bow',en:'Test Bow',category:'弓类',group:'双手武器',reqLevel:10,reqStr:null,reqDex:null,reqInt:null});
  f.doc.equipment.slots=[{slot:'Weapon 1',itemId:'bow'},{slot:'Weapon 2',itemId:'q'}];
  let rows=check(f.doc,f);
  assert.ok(!has(rows,'TWO_HAND_OFFHAND') && !has(rows,'WEAPON_COMPATIBILITY_UNKNOWN'));
  f.gear.items.at(-1).category='战弩';
  rows=check(f.doc,f);
  assert.ok(has(rows,'CROSSBOW_QUIVER_UNVERIFIED') && !has(rows,'TWO_HAND_OFFHAND'));
  f.doc.equipment.items.push({id:'th',name:'Test Greatsword',base:'Test Greatsword',catalogId:'twohand',raw:'Rarity: Unique\nTest Greatsword'});
  f.doc.equipment.items.push({id:'s',name:'Test Shield',base:'Test Shield',catalogId:'shield',raw:'Rarity: Normal\nTest Shield'});
  f.doc.equipment.items.push({id:'body',name:'Test Body',base:'Test Body',catalogId:'body',raw:"Rarity: Unique\nGiant's Blood\nTest Body"});
  f.gear.items.push({slug:'body',name:'Test Body',base:'测试护甲底材',en:'Test Body',category:'护甲',group:'护甲',reqLevel:1,reqStr:null,reqDex:null,reqInt:null});
  f.doc.equipment.slots=[{slot:'Weapon 1',itemId:'th'},{slot:'Weapon 2',itemId:'s'},{slot:'Body Armour',itemId:'body'}];
  assert.ok(has(check(f.doc,f),'TWO_HAND_EXCEPTION_UNVERIFIED'));
  f.doc.equipment.slots=[{slot:'Weapon 1 Swap',itemId:'th'},{slot:'Weapon 2 Swap',itemId:'s'}];
  assert.ok(!has(check(f.doc,f),'TWO_HAND_OFFHAND') && !has(check(f.doc,f),'TWO_HAND_EXCEPTION_UNVERIFIED'));
  f.result.weaponSet=2;
  assert.equal(check(f.doc,f).find(x=>x.code==='TWO_HAND_OFFHAND').slot,'Weapon 2 Swap');
  assert.ok(!has(check(f.doc,f),'TWO_HAND_EXCEPTION_UNVERIFIED'),'spare items do not grant exceptions');
  f.doc.equipment.weaponSet=2;f.result.weaponSet=1;
  assert.ok(!has(check(f.doc,f),'TWO_HAND_OFFHAND'),'skill-specific engine weapon set overrides XML default');
}
{
  const f=fixture(); f.gear.items.push({slug:'jewel',name:'测试珠宝',en:'Test Jewel',base:'测试珠宝底材',category:'珠宝',unique:true,reqLevel:1,reqStr:null,reqDex:null,reqInt:null});
  f.doc.equipment.items.push({id:'j',name:'Test Jewel',base:'测试珠宝底材',raw:'Rarity: Unique\nTest Jewel'});
  f.doc.equipment.sockets=[{nodeId:'a',itemId:'j'},{nodeId:'b',itemId:'j'}];
  const reused=check(f.doc,f).filter(row=>row.code==='ITEM_REFERENCE_REUSED');
  assert.equal(reused.length,1); assert.equal(reused[0].severity,'warning');
  f.doc.equipment.sockets=[{nodeId:'a',itemId:'missing'}];
  assert.ok(has(check(f.doc,f),'ITEM_REFERENCE_MISSING'));
}
// PoB2 slots reference reusable item-template IDs; shared IDs need a physical
// count warning, while explicit Limited to totals remain hard errors.
for (const rarity of ['RARE','MAGIC','UNIQUE']) {
  const f=fixture(); f.gear.items.push({slug:'jewel',name:'Test Jewel',en:'Test Jewel',category:'珠宝',unique:rarity==='UNIQUE',reqLevel:1});
  f.doc.equipment.items.push({id:'j',name:'Test Jewel',base:'Test Jewel',raw:'Rarity: '+rarity+'\nTest Jewel'});
  f.doc.equipment.sockets=[{nodeId:'a',itemId:'j'},{nodeId:'b',itemId:'j'}];
  const rows=check(f.doc,f),reused=rows.filter(row=>row.code==='ITEM_REFERENCE_REUSED');
  assert.equal(reused.length,1); assert.equal(reused[0].severity,'warning');
  assert.ok(!rows.some(row=>row.severity==='error'&&/DUPLICATE/.test(row.code)));
}
{
  const f=fixture(); f.doc.equipment.items.push({id:'r',name:'Test Ring',base:'Test Ring',catalogId:'ring',raw:'Rarity: Rare\nTest Ring'});
  f.doc.equipment.slots.push({slot:'Ring 1',itemId:'r'},{slot:'Ring 2',itemId:'r'});
  const rows=check(f.doc,f),reused=rows.filter(row=>row.code==='ITEM_REFERENCE_REUSED');
  assert.equal(reused.length,1); assert.equal(reused[0].severity,'warning');
}
{
  const f=fixture(); f.doc.equipment.slots=[{slot:'Weapon 1',itemId:'w'},{slot:'Weapon 1 Swap',itemId:'w'}];
  assert.ok(!has(check(f.doc,f),'ITEM_REFERENCE_REUSED'));
}
{
  const f=fixture(); f.doc.equipment.items.push({id:'r',name:'Test Ring',base:'Test Ring',catalogId:'ring',raw:'Rarity: Unique\nTest Ring\nLimited to: 1'});
  f.doc.equipment.slots.push({slot:'Ring 1',itemId:'r'},{slot:'Ring 2',itemId:'r'});
  const rows=check(f.doc,f);
  assert.ok(has(rows,'ITEM_REFERENCE_REUSED')); assert.ok(has(rows,'LIMITED_ITEM_COUNT'));
  assert.equal(rows.find(row=>row.code==='LIMITED_ITEM_COUNT').severity,'error');
}
console.log('PASS: pure BuildRules checks, exact references, support/tree/limits and real-result boundary');
