/* Persistent source + derived BuildDocument. Only game IDs and the English graph join datasets. */
(() => {
  'use strict';
  const storageKey='p2f.build.library.v2';
  const get=(n,k)=>n?.getAttribute(k)||'';
  const many=(n,sel)=>Array.from(n?.querySelectorAll(sel)||[]);
  const ids=v=>String(v||'').split(',').map(s=>s.trim()).filter(Boolean);
  const num=s=>s!=='' && s!=null && Number.isFinite(+s)?Number(s):null;
  const english=s=>String(s||'').split('(')[0].trim();
  const parts=(root,tag,child,key)=>{
    const section=root.querySelector(tag), rows=many(section,':scope > '+child);
    return rows.find(x=>get(x,'id')===get(section,key))||rows[0]||section;
  };
  function activeSpec(doc){return many(doc,'Tree > Spec')[Number(get(doc.querySelector('Tree'),'activeSpec')||1)-1]||doc.querySelector('Tree > Spec')}
  function common(source,name,asc,cls,level){
    return {schemaVersion:2,source,metadata:{name,author:''},character:{classId:cls,ascendancyId:asc,level},
      passives:[],skills:[],equipment:{items:[],slots:[],sockets:[]},statsSnapshot:{},config:{inputs:[]},
      tree:{classKey:'',classStart:'',ascStart:'',main:[],asc:[],anoint:'',anointSource:'',quests:[],other:[],attributes:{},jewelRadii:{},warnings:[]}};
  }
  function fromNinja(data){
    const asc=data.ascendancy||'', d=common('ninja-build',data.name||'',asc,asc.replace(/\d+[a-z]*$/i,''),num(data.level));
    d.tree.classKey=data.class_key||data.class||d.character.classId;
    d.metadata.author=data.author||'';
    d.passives=(data.passives||[]).map(n=>({id:n.id,quest:n.id.startsWith('QuestFlagRewardPassive'),...(Array.isArray(n.weapon_sets)?{weapon_sets:[...n.weapon_sets]}:{})}));
    d.tree.quests=d.passives.filter(p=>p.quest).map(p=>p.id);
    d.skills=(data.skills||[]).map((g,i)=>({group:i+1,gems:[g,...(g.support_skills||[])].map(x=>({id:x.id,level:num(x.level),quality:num(x.quality)}))}));
    if(d.skills.length)d.mainGroup=1;
    return d;
  }
  function fromPob(doc){
    const b=doc.documentElement.querySelector(':scope > Build'),spec=activeSpec(doc),asc=get(spec,'ascendancyInternalId');
    const d=common('pob2',get(b,'name'),asc,get(b,'className'),num(get(b,'level')));
    d.character.ascendancyName=get(b,'ascendClassName');d.mainGroup=num(get(b,'mainSkillIndex')||get(b,'mainSocketGroup'))||1;
    // PoB2 defaults an unversioned Spec to its first supported tree, not the latest.
    d.tree.version=get(spec,'treeVersion')||'0_1';
    if(d.tree.version!=='1_0')d.tree.warnings.push('天赋树版本 '+d.tree.version+' 与工作台图谱 1_0 不同。请在 PoB2 转换并核对后再编辑天赋。');
    d.edited=get(b,'p2fStale')==='true';
    d.statsSnapshot=d.edited?{}:Object.fromEntries(many(b,'PlayerStat').map(n=>[get(n,'stat'),num(get(n,'value'))??get(n,'value')]));
    const itemSet=parts(doc,'Items','ItemSet','activeItemSet');
    d.equipment.weaponSet=num(get(itemSet,'weaponSet'))||(get(itemSet,'useSecondWeaponSet')==='true'?2:1);
    d.equipment.slots=many(itemSet,':scope > Slot').map(n=>({slot:get(n,'name'),itemId:get(n,'itemId')})).filter(x=>x.slot&&x.itemId&&x.itemId!=='0');
    d.equipment.sockets=many(spec,'Sockets > Socket').map(n=>({nodeId:get(n,'nodeId'),itemId:get(n,'itemId')})).filter(x=>x.nodeId&&x.itemId&&x.itemId!=='0');
    d.equipment.items=many(doc,'Items > Item').map(n=>{
      const raw=Array.from(n.childNodes).filter(x=>[3,4].includes(x.nodeType)).map(x=>x.textContent).join('').trim();
      const lines=raw.split(/\r?\n/).map(line=>line.trim()).filter(Boolean), rarity=lines.findIndex(line=>/^Rarity:\s*/i.test(line));
      const nameIndex=rarity<0?-1:rarity+1;
      const heading=(nameIndex>=0?lines[nameIndex]:'')||lines.find(line=>!/^Rarity:|^(?:Unique ID|ID):/i.test(line))||'';
      const candidate=lines[nameIndex+1]||'';
      const base=nameIndex>=0&&!/^(?:[-+{]|\d)|:/.test(candidate)?candidate:'';
      return {id:get(n,'id'),name:heading,base,raw};
    });
    const amulet=d.equipment.slots.find(x=>x.slot==='Amulet');
    const item=d.equipment.items.find(i=>i.id===amulet?.itemId);
    const enchant=item?.raw.match(/^\s*(?:\{[^}\n]+\})*Allocates\s+([^\n\r]+)$/im);
    if(enchant){d.tree.anointName=enchant[1].trim();d.tree.anointSource='amulet'}
    const weaponNodes=new Map();
    for(const group of [1,2,3])for(const id of ids(get(spec?.querySelector(':scope > WeaponSet'+group),'nodes'))){
      if(!weaponNodes.has(id))weaponNodes.set(id,[]);weaponNodes.get(id).push(group);
    }
    d.passives=ids(get(spec,'nodes')).map(id=>weaponNodes.has(id)?{id,weapon_sets:weaponNodes.get(id)}:{id});
    const overrides=spec?.querySelector('AttributeOverride');
    for(const a of ['str','dex','int']) for(const id of ids(get(overrides,a+'Nodes'))) d.tree.attributes[id]=a;
    const set=parts(doc,'Skills','SkillSet','activeSkillSet');
    d.skills=many(set,':scope > Skill').map((s,i)=>({group:i+1,slot:get(s,'slot'),effect:num(get(s,'mainActiveSkill')),enabled:get(s,'enabled')!=='false',includeInFullDPS:get(s,'includeInFullDPS')==='true',gems:many(s,':scope > Gem').map(g=>({id:get(g,'gemId'),name:get(g,'nameSpec')||get(g,'skillId'),level:num(get(g,'level')),quality:num(get(g,'quality')),enabled:get(g,'enabled')!=='false'}))}));
    const cfg=parts(doc,'Config','ConfigSet','activeConfigSet');
    d.config.inputs=many(cfg,':scope > Input').map(n=>{const type=['boolean','number','string'].find(k=>n.hasAttribute(k));return {name:get(n,'name'),type,value:type?get(n,type):''}});
    d.tree.quests=d.config.inputs.filter(x=>x.name.startsWith('quest')).map(x=>x.name+': '+x.value);
    return d;
  }
  function fromPassive(o){
    if(o.kind!=='passive-build'||!o.class_start||!Array.isArray(o.passives)||!Array.isArray(o.ascendancy_passives||[]))throw Error('无效的 P2F 天赋存档');
    const d=common('passive-build',o.name||'',o.ascendancy_id||'',o.class_key||(!String(o.class).includes('/')?english(o.class):''),null);
    d.tree.classKey=o.class_key||'';
    d.character.ascendancyName=english(o.ascendancy);d.tree.classStart=String(o.class_start);d.tree.ascStart=String(o.ascendancy_start||'');
    const weaponGroups=new Map();
    for(const [offset,key] of ['weapon_set_1','weapon_set_2','weapon_set_3'].entries()){
      if(!Array.isArray(o[key]))continue;
      for(const value of o[key]){
        const id=String(value||'').trim();if(!id)continue;
        const groups=weaponGroups.get(id)||[];const group=offset+1;
        if(!groups.includes(group))groups.push(group);
        weaponGroups.set(id,groups);
      }
    }
    const mainIds=[...new Set([...o.passives,...weaponGroups.keys()].map(id=>String(id).trim()).filter(Boolean))];
    d.passives=[...mainIds,...(o.ascendancy_passives||[])].map(id=>{
      const node={id:String(id)},groups=weaponGroups.get(node.id);
      if(groups)node.weapon_sets=[...groups];
      return node;
    });
    if(o.attr_choices&&typeof o.attr_choices==='object'){
      for(const [id,value] of Object.entries(o.attr_choices)){
        const attr=String(value||'').toLowerCase();
        if(id&&['str','dex','int'].includes(attr))d.tree.attributes[String(id)]=attr;
      }
    }
    if(o.jewel_radii&&typeof o.jewel_radii==='object'){
      for(const [id,value] of Object.entries(o.jewel_radii)){
        if(id&&value&&typeof value==='object')d.tree.jewelRadii[String(id)]={...value};
      }
    }
    if(o.anoint){d.tree.anoint=String(o.anoint);d.tree.anointSource='planner'}return d;
  }
  const nameIndexes=new WeakMap();
  function matchLocalGems(d,index){
    if(d.source!=='pob2'||!index?.gems)return;
    let names=nameIndexes.get(index.gems);
    if(!names){
      names=new Map();
      for(const [key,row] of Object.entries(index.gems)){
        if(!row[2])continue;
        for(const label of new Set([row[0],row[1],row[6]].filter(Boolean)))
          names.set(label,names.has(label)?null:key);
      }
      nameIndexes.set(index.gems,names);
    }
    for(const s of d.skills)for(const gem of s.gems){
      const key=names.get(gem.name);
      // This is local display/lookup metadata, not a game ID for XML or Ninja.
      if(!gem.id&&key)gem.catalogKey=key;
    }
  }
  function mapTree(d,graph,index){
    matchLocalGems(d,index);
    const t=d.tree,c=d.character,all=graph.nodes,groups=graph.class_groups,options=graph.class_options||[];
    const baseName=String(c.classId||'').split('(')[0].trim();
    const optionByAsc=options.find(o=>o.ascendancies?.some(a=>(c.ascendancyId&&a.id===c.ascendancyId)||(t.ascStart&&a.start===t.ascStart)||(c.ascendancyName&&a.name===c.ascendancyName)));
    const opt=optionByAsc||options.find(o=>o.key===t.classKey)||options.find(o=>o.key===baseName||String(o.name||'').split('(')[0].trim()===baseName)||null;
    const startCandidates=options.filter(o=>o.start===t.classStart);
    const cls=(opt&&groups.find(g=>g.start===opt.start))||groups.find(g=>g.start===t.classStart)||groups.find(g=>g.ascendancies?.some(a=>a.id===c.ascendancyId||a.name===c.ascendancyName))||groups.find(g=>g.names.includes(c.classId));
    if(!cls){t.warnings.push('职业起点未识别');t.other=d.passives.filter(p=>!p.quest).map(p=>p.id);return d}
    const selectedOpt=opt||options.find(o=>o.key===baseName&&o.start===cls.start)||(startCandidates.length===1?startCandidates[0]:null);
    const ascList=selectedOpt?.ascendancies||cls.ascendancies||[];
    const asc=ascList.find(a=>a.id===c.ascendancyId||a.name===c.ascendancyName||(t.ascStart&&a.start===t.ascStart));
    t.classKey=selectedOpt?.key||'';t.classStart=cls.start;t.ascStart=asc?.start||'';if(asc){c.ascendancyId=asc.id;c.ascendancyName=asc.name}
    if(selectedOpt)c.classId=selectedOpt.key;
    if(!selectedOpt&&startCandidates.length>1)t.warnings.push('此起点对应两个职业，请先在角色设置中选择基础职业。');
    if(baseName&&optionByAsc&&baseName!==optionByAsc.key)t.warnings.push('职业与升华不一致，已按升华匹配，请在角色设置中核对。');
    if(t.version&&t.version!=='1_0'){
      t.other=d.passives.map(p=>p.id);return d;
    }
    if(t.anointName){const found=Object.values(all).filter(n=>n.n===t.anointName);if(found.length===1)t.anoint=found[0].id;else t.warnings.push('未匹配项链涂油：'+t.anointName)}
    const allocated=new Set([t.classStart,t.ascStart].filter(Boolean));
    for(const p of d.passives){
      if(p.quest)continue;
      const id=d.source==='ninja-build'?index.nodes[p.id]?.[0]:p.id;
      if(!id||!Object.hasOwn(all,id)){t.other.push(p.id);continue}
      p.nodeId=id;const node=all[id];
      if(id===t.classStart||id===t.ascStart){p.kind='start';continue}
      if(node.asc&&node.asc!==asc?.name){t.other.push(p.id);continue}
      allocated.add(id);
    }
    const adj=new Map(Array.from(allocated,x=>[x,[]]));
    for(const [a,b] of graph.edges)if(allocated.has(a)&&allocated.has(b)){adj.get(a).push(b);adj.get(b).push(a)}
    const reached=new Set([t.classStart,t.ascStart].filter(Boolean));
    for(const id of reached)for(const next of adj.get(id)||[])if(all[id]?.asc===all[next]?.asc)reached.add(next);
    const orphan=[...allocated].filter(id=>!reached.has(id));
    if(d.source==='ninja-build'&&orphan.length===1&&all[orphan[0]].nb&&all[orphan[0]].a){
      t.anoint=orphan[0];t.anointName=all[t.anoint].n;t.anointSource='inferred';t.warnings.push('孤立核心天赋推测为涂油，请核对：'+t.anointName);
    }
    for(const p of d.passives){const id=p.nodeId;if(!id||p.kind==='start')continue;
      if(!reached.has(id)){if(id===t.anoint)p.kind='anoint';else t.other.push(p.id);continue}
      p.kind=all[id].asc?'asc':'main';if(!t[p.kind].includes(id))t[p.kind].push(id);
    }
    if(t.other.length)t.warnings.push('未映射或未连接记录原样保留：'+t.other.length);
    return d;
  }
  function read(){
    const raw=localStorage.getItem(storageKey);if(raw){const data=JSON.parse(raw);if(!Array.isArray(data.rows))throw Error('构筑库无法读取');return data}
    const rows=JSON.parse(localStorage.getItem('p2f_build_documents_v1')||'[]');
    return {active:localStorage.getItem('p2f_active_build_id_v1')||rows[0]?.id||'',rows};
  }
  function persist(data){
    try{localStorage.setItem(storageKey,JSON.stringify(data))}catch{throw Error('浏览器空间不足，未保存。请先导出副本。')}
    window.dispatchEvent(new CustomEvent('p2f-library-change'));
  }
  function save(doc){
    const data=read(),i=data.rows.findIndex(x=>x.id===doc.id);
    if(doc.id&&(i<0||data.rows[i].revision!==doc.revision))throw Error('该构筑已删除或已在别处修改，请重新打开');
    const value={...doc,id:doc.id||crypto.randomUUID(),revision:(doc.revision||0)+1,metadata:{...doc.metadata,updatedAt:new Date().toISOString()}};
    if(i<0)data.rows.unshift(value);else data.rows[i]=value;
    data.active=value.id;persist(data);return value;
  }
  function load(){const data=read();return data.rows.find(x=>x.id===data.active)||null}
  function list(){return read().rows}
  function activate(id){const data=read(),doc=data.rows.find(x=>x.id===id);if(!doc)throw Error('角色不存在');data.active=id;persist(data);return doc}
  function remove(id){const data=read();data.rows=data.rows.filter(x=>x.id!==id);if(id===data.active)data.active=data.rows[0]?.id||'';persist(data)}
  const lib=window.BuildLibrary||{save,load,list,remove,activate};
  window.P2FBuildModel=Object.freeze({fromNinja,fromPob,fromPassive,activeSpec,mapTree,storageKey,save:lib.save,load:lib.load,list:lib.list,remove:lib.remove,activate:lib.activate});
})();
