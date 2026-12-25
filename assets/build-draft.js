// Source-aware edits. Only touch the selected group, item set and tree; never rebuild imported PoB XML from its summary.
(() => {
  'use strict';
  const P=window.PobCodec, N=window.NinjaCodec, M=window.P2FBuildModel;
  const slots=['Weapon 1','Helmet','Weapon 2','Gloves','Body Armour','Boots','Ring 1','Amulet','Ring 2','Belt','Flask 1','Charm 1','Charm 2','Charm 3','Flask 2'];
  const classOrder=['','Witch','Ranger','Duelist','Shadow','Warrior','Sorceress','Huntress','Mercenary','Monk','Druid'];
  const classId=key=>{const id=classOrder.indexOf(key);return id>=5?id+1:id};
  const attr=(el,props)=>{for(const [k,v] of Object.entries(props))if(v==null)el.removeAttribute(k);else el.setAttribute(k,String(v));return el};
  const add=(parent,name,props={})=>attr(parent.appendChild(parent.ownerDocument.createElement(name)),props);
  const children=(el,tag)=>[...el.querySelectorAll(':scope > '+tag)];
  function section(doc,name){return doc.documentElement.querySelector(':scope > '+name)||add(doc.documentElement,name)}
  function active(doc,name,tag,key){
    const parent=section(doc,name), sets=children(parent,tag);
    if(!sets.length)return parent;
    return sets.find(x=>x.getAttribute('id')===parent.getAttribute(key))||sets[0];
  }
  function identify(doc,profile,reset){
    const {name,level,cls,asc}=profile;
    const build=section(doc,'Build'),spec=M.activeSpec(doc)||add(section(doc,'Tree'),'Spec',{treeVersion:'1_0'});
    const id=classId(cls.key);
    if(reset&&id<1)throw Error('当前 PoB2 版本不支持此职业，请选择已开放的职业。');
    if(reset&&asc&&!asc.start)throw Error('本地天赋图缺少此升华的起点，不能创建可验证的构筑。');
    attr(build,{name,level,className:cls.key,ascendClassName:asc?.en||'None',characterLevelAutoMode:'false'});
    if(reset){
      attr(spec,{classId:id,classInternalId:id,ascendClassId:asc?cls.ascendancies.indexOf(asc)+1:0,secondaryAscendClassId:null,
        ascendancyInternalId:asc?.id||null,nodes:[cls.start,asc?.start].filter(Boolean).join(','),masteryEffects:''});
      for(const n of spec.querySelectorAll('URL,AttributeOverride,Overrides,Sockets,WeaponSet1,WeaponSet2,WeaponSet3,WeaponSet'))n.remove();
      add(spec,'Sockets');
    }
  }
  function fresh(profile){
    const doc=P.parse('<PathOfBuilding2><Build targetVersion="0_1" viewMode="TREE" mainSocketGroup="1"/><Tree activeSpec="1"><Spec treeVersion="1_0"/></Tree><Items activeItemSet="1" weaponSet="1"><ItemSet id="1"/></Items><Skills activeSkillSet="1"><SkillSet id="1"/></Skills><Config activeConfigSet="1"><ConfigSet id="1"/></Config><Notes/></PathOfBuilding2>');
    identify(doc,profile,true);
    for(const name of slots)add(doc.querySelector('ItemSet'),'Slot',{name,itemId:0});
    return doc;
  }
  function profile(d,p){
    const reset=p.cls.key!==d.tree.classKey||(p.asc?.id||'')!==(d.character.ascendancyId||'');
    if(reset)requireCurrentTree(d);
    if(d.source==='pob2'){
      const doc=P.parse(d.payload);identify(doc,p,reset);return P.serialize(doc);
    }
    if(d.source==='passive-build'){
      const raw=JSON.parse(d.payload.trim());Object.assign(raw,{name:p.name,class:p.cls.key,class_key:p.cls.key,class_start:p.cls.start,ascendancy:p.asc?.en||'',ascendancy_id:p.asc?.id||'',ascendancy_start:p.asc?.start||''});
      if(reset)Object.assign(raw,{passives:[],ascendancy_passives:[],anoint:''});
      return JSON.stringify(raw,null,2);
    }
    const raw=N.parse(d.payload);raw.name=p.name;raw.ascendancy=p.asc?.id||p.cls.key;
    if(raw.class_key)raw.class_key=p.cls.key;
    if(raw.class)raw.class=p.cls.key;
    if(p.level!=null)raw.level=p.level;
    if(reset)raw.passives=(raw.passives||[]).filter(n=>n.id.startsWith('QuestFlagRewardPassive'));
    return N.dump(raw);
  }
  function gemAttrs(g,index){
    const [name,,,,,,effect,variant]=index.gems[g.id]||[g.name];
    if(!name)throw Error('无法确定宝石名称，请先核对原文件。');
    return {gemId:g.id&&!g.id.startsWith('local:')?g.id:null,nameSpec:name,skillId:effect||null,variantId:variant||null,
      level:g.level??1,quality:g.quality??0,enabled:g.enabled!==false,count:1};
  }
  function convert(d,cls,asc,index){
    const doc=fresh({name:d.alias||d.metadata.name||'配装副本',cls,asc,level:d.character.level||1});
    const spec=M.activeSpec(doc);spec.setAttribute('nodes',[cls.start,asc?.start,...d.tree.main,...d.tree.asc].filter(Boolean).join(','));
    for(const group of d.skills){
      const skill=add(doc.querySelector('SkillSet'),'Skill',{enabled:true,mainActiveSkill:1});
      for(const gem of group.gems)add(skill,'Gem',gemAttrs(gem,index));
    }
    return P.serialize(doc);
  }
  function skill(d,index,op,i,j,g){
    if(d.source==='ninja-build'){
      const data=N.parse(d.payload),groups=data.skills??=[];
      if(op==='removeGroup')groups.splice(i,1);
      else if(op==='removeGem')groups[i].support_skills.splice(j-1,1);
      else if(op==='main')groups.unshift(...groups.splice(i,1));
      else {
        const group=groups[i],row=j===0?group:group?.support_skills?.[j-1];
        if(g.id.startsWith('local:'))throw Error('该宝石缺少忍者网游戏标识，不能写入 .build。');
        const value={...row,id:g.id};
        for(const k of ['quality','level'])if(g[k]!=null)value[k]=g[k];
        if(!group)groups.push(value);
        else if(!j)groups[i]=value;
        else (group.support_skills??=[])[j-1]=value;
      }
      return N.dump(data);
    }
    const doc=P.parse(d.payload),build=section(doc,'Build'),set=active(doc,'Skills','SkillSet','activeSkillSet');
    const groups=children(set,'Skill');let group=groups[i];
    const primary=Number(build.getAttribute('mainSkillIndex')||build.getAttribute('mainSocketGroup'))||1;
    const setPrimary=n=>{build.setAttribute('mainSocketGroup',n);build.removeAttribute('mainSkillIndex');doc.querySelector('Calcs > Input[name="skill_number"]')?.setAttribute('number',n)};
    if(op==='activeEffect'){
      if(!group||!Number.isInteger(g.effect)||g.effect<1)throw Error('主动效果无效，请重新计算。');
      group.setAttribute('mainActiveSkill',String(g.effect));
    }else if(op==='fullDps'){
      if(!group)throw Error('技能组已变化，请重新打开。');
      group.setAttribute('includeInFullDPS',String(!!g.enabled));
    }else if(op==='main')setPrimary(i+1);
    else if(op==='removeGroup'){
      group.remove();setPrimary(primary===i+1?1:primary>i+1?primary-1:primary);
    }else if(op==='removeGem')children(group,'Gem')[j].remove();
    else{
      if(!group)group=add(set,'Skill',{enabled:true,mainActiveSkill:1});
      const old=children(group,'Gem')[j];
      if(old && (d.skills[i].gems[j].id||d.skills[i].gems[j].catalogKey||'')===g.id)attr(old,{level:g.level,quality:g.quality,enabled:g.enabled});
      else {const gem=add(group,'Gem',gemAttrs(g,index));if(old)old.replaceWith(gem);if(!j)group.setAttribute('mainActiveSkill','1')}
    }
    return P.serialize(doc);
  }
  function equip(d,slot,raw,existing){
    const doc=P.parse(d.payload),items=section(doc,'Items'),set=active(doc,'Items','ItemSet','activeItemSet');
    let dest;
    if(slot.startsWith('socket:')){
      const nodeId=slot.slice(7),spec=M.activeSpec(doc),sockets=spec.querySelector('Sockets')||add(spec,'Sockets');
      dest=children(sockets,'Socket').find(n=>n.getAttribute('nodeId')===nodeId)||add(sockets,'Socket',{nodeId});
    }else dest=children(set,'Slot').find(x=>x.getAttribute('name')===slot)||add(set,'Slot',{name:slot});
    let id=existing||'0';
    if(raw){
      if(!/^Rarity: (?:NORMAL|MAGIC|RARE|UNIQUE|RELIC)\s*\n\S/i.test(raw.trim()))throw Error('请保留物品的稀有度和名称。');
      const used=new Set(children(items,'Item').map(x=>x.getAttribute('id')));let next=1;while(used.has(String(next)))next++;
      id=String(next);add(items,'Item',{id}).textContent='\n'+raw.trim()+'\n';
    }
    dest.setAttribute('itemId',id);return P.serialize(doc);
  }
  function configure(d,entries){
    if(d.source!=='pob2'||!Array.isArray(entries)||entries.length>512)throw Error('配置格式无效。');
    const doc=P.parse(d.payload),cfg=active(doc,'Config','ConfigSet','activeConfigSet');
    for(const {index,name,type,value} of entries){
      if(!['boolean','number','string'].includes(type)||typeof name!=='string'||!name.trim()||name.length>100||typeof value!=='string'||value.length>500)throw Error('配置名称或值无效。');
      if(type==='boolean'&&!['true','false'].includes(value)||type==='number'&&(!value.trim()||!Number.isFinite(Number(value))))throw Error('配置值类型不匹配。');
      const inputs=children(cfg,'Input');
      const node=index==null?(inputs.find(n=>n.getAttribute('name')===name)||add(cfg,'Input',{name})):inputs[index];
      if(!node||node.getAttribute('name')!==name)throw Error('配置已变化，请重新打开。');
      for(const k of ['boolean','number','string'])if(k!==type)node.removeAttribute(k);
      node.setAttribute(type,value);
    }
    return P.serialize(doc);
  }
  function requireCurrentTree(d){
    if(d.tree.version&&d.tree.version!=='1_0')throw Error('天赋树版本不匹配。请使用原格式导出，或在 PoB2 中转换到 1_0 并核对后重新导入。');
  }
  function checkTreeExport(d,flat=false){
    requireCurrentTree(d);
    const t=d.tree,represented=new Set([t.classStart,t.ascStart,...t.main,...t.asc,t.anoint].filter(Boolean).map(String));
    if(t.other?.length||d.passives.some(p=>!p.quest&&!represented.has(String(p.nodeId||p.id))))
      throw Error('还有未映射或未连接的天赋，转换会丢失节点。请先核对天赋或下载原格式副本。');
    if(flat&&d.passives.some(p=>p.weapon_sets?.length))throw Error('工作台天赋 JSON 无法保留分武器组加点，请下载原格式副本。');
  }
  function toNinja(d,index){
    if(d.source==='ninja-build')return d.payload;
    checkTreeExport(d);
    if(d.skills.some(s=>s.enabled===false||s.gems.some(g=>g.enabled===false)))throw Error('忍者网格式无法保留已停用的技能或宝石，请下载原格式副本。');
    const byNode=new Map(Object.entries(index.nodes).map(([key,n])=>[n[0],key]));
    const passives=[...new Set([...d.tree.main,...d.tree.asc,d.tree.anoint].filter(Boolean))].map(n=>{
      if(!byNode.has(n))throw Error('部分天赋不支持忍者网格式，请改用原格式导出。');
      const sets=d.passives.find(p=>(p.nodeId||p.id)===n)?.weapon_sets;
      return {id:byNode.get(n),...(sets?.length?{weapon_sets:[...sets]}:{})};
    });
    const gem=g=>{
      const id=g.id||Object.keys(index.gems).find(k=>index.gems[k][0]===g.name);
      if(!id?.startsWith('Metadata/Items/'))throw Error('部分宝石没有匹配的游戏标识，请改用原格式导出。');
      return {id,...(g.level!=null?{level:g.level}:{}),...(g.quality!=null?{quality:g.quality}:{})};
    };
    const skills=d.skills.filter(s=>s.gems.length).map(s=>({...gem(s.gems[0]),support_skills:s.gems.slice(1).map(gem)}));
    const data={name:d.alias||d.metadata.name,ascendancy:d.character.ascendancyId||d.tree.classKey,passives,skills};
    N.validate(data);return N.dump(data);
  }
  window.BuildDraft=Object.freeze({slots,classId,profile,skill,equip,configure,convert,toNinja,checkTreeExport,requireCurrentTree,create:p=>P.serialize(fresh(p))});
})();
