/* Visual build workspace. IDs stay in the source document and the DOM data attributes. */
(() => {
'use strict';
const esc=escAttr, L=BuildLabels, D=BuildDraft;
const norm=s=>String(s||'').toLowerCase().replace(/[^a-z0-9]/g,'');
const zh=s=>String(s||'').match(/\(([^()]*[\u3400-\u9fff][^()]*)\)$/)?.[1]||s;
const slotName=s=>s.startsWith('socket:')?'天赋珠宝':L.slot(s);
const img=url=>url?'<img alt="" src="'+esc(url)+'">':'<span class="bd-cross">＋</span>';
const btn=(op,text,cls='',data='')=>'<button type="button" data-desk="'+op+'" class="'+cls+'" '+data+'>'+text+'</button>';
const roleMenu=(id,name,label,cls='')=>'<button type="button" data-bc-menu="role" data-id="'+id+'" aria-expanded="false" aria-label="管理构筑：'+name+'" class="'+cls+'">'+label+'</button>';
const opt=(value,text,selected=false)=>'<option value="'+esc(value)+'" '+(selected?'selected':'')+'>'+esc(text)+'</option>';
const count=(v,unit='')=>v==null?'—':Number.isFinite(+v)?Number(v).toLocaleString('zh-CN',{maximumFractionDigits:2})+unit:esc(v);
const lines=arr=>arr.filter(Boolean).map(x=>'<div>'+esc(x)+'</div>').join('');
const clean=s=>String(s||'').replace(/\{[^{}]*\}/g,'').trim();
const visible=s=>s&&!/^local .*hidden|^unique id:|^source:|^https?:|^[-=]{3,}/i.test(s);
const tabs={overview:'总览',equipment:'装备与珠宝',skills:'技能连线',passives:'天赋与任务',stats:'属性与配置',checks:'构筑检查',compare:'实算对比'};
const types={'Body Armour':['护甲'],Helmet:['头盔'],Gloves:['手套'],Boots:['鞋子'],Belt:['腰带'],Ring:['戒指'],Amulet:['项链'],Charm:['咒符'],Flask:['生命药剂','魔力药剂'],Jewel:['珠宝']};
function fits(s,x){
  const key=s.startsWith('socket:')?'Jewel':s.replace(/ (?:Swap|Set 3)$/,'').replace(/^(Ring|Charm|Flask) \d+$/,'$1');
  if(key==='Weapon 1')return ['单手武器','双手武器'].includes(x.group);
  if(key==='Weapon 2')return ['单手武器','副手'].includes(x.group);
  return !!types[key]?.includes(x.category);
}
function saveFile(name,text,ext){
  const a=document.createElement('a');a.href=URL.createObjectURL(new Blob([text],{type:'application/octet-stream'}));
  a.download=(name.replace(/[\\/:*?"<>|]/g,'_').slice(0,90)||'构筑')+'.'+ext;a.click();setTimeout(()=>URL.revokeObjectURL(a.href),10000);
}
function roll(line,ratio){
  return line.replace(/\((-?\d+(?:\.\d+)?)[—–](-?\d+(?:\.\d+)?)\)/g,(_,a,b)=>{
    const decimals=Math.max(a.split('.')[1]?.length||0,b.split('.')[1]?.length||0);
    return (+a+(+b-+a)*ratio).toFixed(decimals);
  });
}
function itemText(chosen,affixes,ratio,itemLevel=82){
  if(!Number.isInteger(itemLevel)||itemLevel<1||itemLevel>100)throw Error('物品等级应为 1–100。');
  if(!Number.isFinite(ratio)||ratio<0||ratio>1)throw Error('词缀取值无效。');
  if(chosen.unique&&affixes.length)throw Error('暗金不能添加普通前后缀。');
  const seen=new Set(),counts=new Map();
  for(const a of affixes){
    if(!a?.en||a.category!==chosen.modCategory||a.level>itemLevel)throw Error('词缀不存在、类别不符或物品等级不足。');
    counts.set(a.side,(counts.get(a.side)||0)+1);if(counts.get(a.side)>3)throw Error('同类词缀不能超过三条。');
    for(const f of a.families||[]){if(seen.has(f))throw Error('同族词缀互斥。');seen.add(f)}
  }
  const keep=s=>!/local .*hidden/i.test(s);
  const implicit=chosen.implicitEn.filter(keep),explicit=chosen.explicitEn.filter(keep);
  if(!chosen.en||!chosen.baseEn||(!explicit.length&&chosen.unique&&chosen.explicit.length))throw Error('没有完整英文数据，请使用物品原文。');
  return [chosen.unique?'Rarity: UNIQUE':affixes.length?'Rarity: RARE':'Rarity: NORMAL',
    ...(chosen.unique?[chosen.en]:affixes.length?['Foundry Draft']:[]),chosen.baseEn,'Item Level: '+itemLevel,'Implicits: '+implicit.length,
    ...[...implicit,...explicit,...affixes.map(a=>a.en)].map(x=>roll(x,ratio))].join('\n');
}
window.BuildItems=Object.freeze({fits,itemText});
window.BuildDesk=({root,graph,cn,index,gear,roleName,kind,update,derive,openText,say,render,download,planner})=>{
  const q=s=>root.querySelector(s),host=q('#bc-summary');
  const modal=document.createElement('dialog');modal.className='nj';modal.id='bd-picker';modal.setAttribute('aria-labelledby','bd-title');document.body.append(modal);
  const el=s=>modal.querySelector(s);
  const gems=Object.entries(index.gems).map(([id,r])=>({id,name:r[1]||r[0],en:r[0],slug:r[2],icon:r[3],support:r[4],detail:r[5],effect:r[6],tags:r[8],type:r[9]}));
  const byGem=new Map(gems.map(g=>[g.id,g])),byName=new Map(gems.flatMap(g=>[g.en,g.name,g.effect].filter(Boolean).map(k=>[k,g])));
  const templates=gear.mods.slice();
  for(const item of gear.items)for(const k of ['implicit','explicit']){
    const en=item[k+'En'];if(en.length!==item[k].length)continue;
    en.forEach((s,i)=>{if(visible(s)&&visible(item[k][i]))templates.push({en:s,text:item[k][i]})});
  }
  const H=BuildHints, hints=H.create(index,graph,cn,templates);
  H.current=hints;
  const effect=(line,category)=>H.line(hints.describe(line,category));
  const skillTip=g=>H.attrs(hints.skill(g?.id,g?.name,g?.level,g?.quality));
  const gearKeys=new Map(gear.items.map(x=>[(x.unique?'u':'b')+norm(x.en),x]));
  const gemRef=g=>byGem.get(g?.id)||byName.get(g?.name);
  const gemTitle=g=>gemRef(g)?.name||L.mod(String(g?.name||g?.id||'').split('/').pop().replace(/^(Support|Skill)Gem/,''))||'未识别宝石';
  const gemImg=g=>gemRef(g)?.icon?img('/skill-icons/'+encodeURIComponent(gemRef(g).icon)):'<span class="bd-cross">◇</span>';
  const classRef=d=>index.classes.find(c=>c.key===(d?.tree?.classKey||d?.character?.classId));
  const ascRef=d=>classRef(d)?.ascendancies.find(a=>a.id===d?.character?.ascendancyId);
  const portrait=d=>'/ascendancy-images/'+encodeURIComponent(index.art[d?.character?.ascendancyId]?.[0]||(classRef(d)?.key||'Witch')+'.webp');
  const classText=d=>[classRef(d)?.name,ascRef(d)?.name].filter(Boolean).join(' · ')||'职业待确认';
  const node=(d,id)=>{
    const base=cn.nodes[id],override=cn.class_options.find(c=>c.key===d.tree.classKey)?.overrides?.[id];
    return override?{...base,...override}:base;
  };
  const nodeTitle=(d,id)=>zh(node(d,id)?.n)||'未识别天赋';
  const slotNames=d=>[...new Set([...D.slots,...d.equipment.slots.map(x=>x.slot),...d.equipment.sockets.map(x=>'socket:'+x.nodeId),...d.tree.main.filter(id=>cn.nodes[id]?.jb||/珠宝/.test(cn.nodes[id]?.t)).map(id=>'socket:'+id)])];
  let current,tab='overview',slot='Weapon 1',draftAction;
  function refItem(it){
    if(!it)return null;
    const match=gearKeys.get('u'+norm(it.name))||gearKeys.get('b'+norm(it.base||it.name));
    if(match)return match;
    if(/^Rarity: MAGIC/i.test(it.raw))return gear.items.filter(x=>!x.unique&&x.en.length>5&&it.name.toLowerCase().includes(x.en.toLowerCase())).sort((a,b)=>b.en.length-a.en.length)[0];
  }
  function assigned(d,s){
    const id=s.startsWith('socket:')?d.equipment.sockets.find(x=>x.nodeId===s.slice(7))?.itemId:d.equipment.slots.find(x=>x.slot===s)?.itemId;
    return d.equipment.items.find(x=>x.id===id);
  }
  const itemName=it=>refItem(it)?.name||L.human(it?.name)||'未命名物品';
  function popup(title,body,onAction){
    window.AffixTip?.close();hideBdTooltip();
    H.hide();
    draftAction=onAction;
    modal.innerHTML='<header><h2 id="bd-title">'+esc(title)+'</h2>'+btn('dismiss','✕','','aria-label="关闭"')+'</header><div class="bd-dialog-body">'+body+'</div><div class="bd-error" role="alert"></div>';
    if(!modal.open){
      const inline=window.CardLive?.visible()&&innerWidth>960;
      modal.classList.toggle('live-picker',!!inline);
      if(inline){fitPicker();modal.show()}else modal.showModal();
    }
    el('input:not([type=hidden])')?.focus();
  }
  function fitPicker(){
    const rect=document.getElementById('view-bdcards').getBoundingClientRect();
    modal.style.setProperty('--live-width',Math.max(280,rect.width-20)+'px');
    modal.style.setProperty('--live-right',Math.max(10,innerWidth-rect.right+10)+'px');
  }
  new ResizeObserver(()=>{if(modal.open&&modal.classList.contains('live-picker'))fitPicker()}).observe(document.getElementById('view-bdcards'));
  document.addEventListener('keydown',e=>{if(e.key==='Escape'&&modal.open&&modal.classList.contains('live-picker')){e.stopImmediatePropagation();modal.close()}},true);
  modal.onkeydown=e=>e.stopPropagation();
  modal.onclick=async e=>{
    const b=e.target.closest('[data-desk]');if(!b)return;
    if(b.dataset.desk==='dismiss'){modal.close();return}
    try{el('.bd-error').textContent='';await draftAction(b.dataset.desk,b)}catch(error){el('.bd-error').textContent=error.message}
  };
  const actions=(label,extra='')=>'<div class="bd-actions">'+extra+btn('dismiss','取消')+btn('submit',esc(label),'strong')+'</div>';
  function store(d,payload){const saved=update(d,payload);modal.close();return saved}
  function profile(d,copy=false){
    const selected=classRef(d)||index.classes.find(c=>c.key==='Witch');
    const newRole=!d||copy;
    const hint=copy?'天赋和已识别的技能会复制到新 PoB2 草稿。原档保留；任务、未映射节点、涂油及分武器组分配不会自动转换。':newRole?'以 PoB2 草稿保存，可配置装备、技能和天赋。未选装备时不会虚构面板数值。':'改动只保存到当前角色。更换职业或升华会重置当前方案的天赋，请先导出备份。';
    popup(copy?'创建完整配装副本':d?'角色设置':'新建构筑',
      '<div class="bd-form"><label>构筑名称<input id="bd-name" maxlength="80" value="'+esc(d?(d.metadata.name||roleName(d))+(copy?' · 配装':''):'')+'" placeholder="例如：冰霜新星 · 开荒"></label>'+
      '<label>角色等级<input id="bd-level" type="number" min="1" max="100" value="'+esc(d?.character.level??(newRole?1:''))+'" '+(d?.source==='passive-build'&&!copy?'disabled':'')+'></label>'+
      '<label>基础职业<select id="bd-class" '+(copy&&classRef(d)?'disabled':'')+'>'+index.classes.map(c=>opt(c.key,c.name,c===selected)).join('')+'</select></label>'+
      '<label>升华<select id="bd-asc" '+(copy&&ascRef(d)?'disabled':'')+'></select></label></div><p class="bd-guide">'+hint+'</p>'+actions(newRole?'创建构筑':'保存修改'),async cmd=>{
        if(cmd!=='submit')return;
        const cls=index.classes.find(c=>c.key===el('#bd-class').value),asc=cls.ascendancies.find(a=>a.id===el('#bd-asc').value);
        const name=el('#bd-name').value.trim()||(asc?.name||cls.name)+' · 新构筑';
        const level=el('#bd-level').value===''&&!newRole?null:Number(el('#bd-level').value);
        if(level!==null&&(!Number.isInteger(level)||level<1||level>100))throw Error('角色等级应在 1 到 100 之间。');
        if(copy){const doc=PobCodec.parse(D.convert(d,cls,asc,index));doc.querySelector('Build').setAttribute('name',name);doc.querySelector('Build').setAttribute('level',level);await openText(PobCodec.serialize(doc),'')}
        else if(!d){await openText(D.create({name,level,cls,asc}), '')}
        else{
          if(d.source==='pob2'&&level===null)throw Error('请输入角色等级。');
          if((cls.key!==d.tree.classKey||(asc?.id||'')!==(d.character.ascendancyId||''))&&!confirm('本次将重置当前天赋方案，保留装备与技能。确定继续？'))return;
          store({...d,alias:''},D.profile(d,{name,level,cls,asc}));
        }
        modal.close();
        if(newRole&&(!root.open||copy))await CardLive.showRole();
      });
    const choose=()=>{const cls=index.classes.find(c=>c.key===el('#bd-class').value);el('#bd-asc').innerHTML=opt('','暂不升华')+cls.ascendancies.map(a=>opt(a.id,a.name,a.id===d?.character.ascendancyId)).join('')};
    el('#bd-class').onchange=choose;choose();
    el('#bd-name').onkeydown=e=>{if(e.key==='Enter'&&!e.isComposing)el('[data-desk=submit]').click()};
  }
  const head=(title,right='')=>'<div class="bd-section-head"><h3>'+title+'</h3>'+right+'</div>';
  const panel=(s,c='')=>'<section class="bd-panel '+c+'">'+s+'</section>';
  function history(d){
    const lib=BuildLibrary,h=lib.logFor(d);
    const rows=h.pins.map((v,i)=>'<div class="bd-stat"><span>'+esc(v.title)+'<small>　'+esc(new Date(v.at).toLocaleString())+'</small></span><div>'+btn('loadPin','恢复','','data-i="'+i+'"')+btn('dropPin','移除','','data-i="'+i+'"')+'</div></div>').join('');
    popup('版本历史 · '+roleName(d),'<p>本机保留最近 20 次修改，原始版本和命名快照另存。恢复后也可以撤销。</p><div class="bd-actions">'+btn('originalDoc','恢复原始版本')+btn('undo','撤销 · '+h.past.length,'',h.past.length?'':'disabled')+btn('redo','重做 · '+h.future.length,'',h.future.length?'':'disabled')+'</div><div class="bd-find"><input maxlength="80" id="bc-pin" placeholder="命名当前版本，例如：更换戒指前">'+btn('pin','保存快照','strong')+'</div>'+rows,(op,b)=>{
      if(op==='pin'){
        const name=el('#bc-pin').value.trim();if(!name)throw Error('请输入快照名称。');lib.pin(d,name);
      }else if(op==='dropPin'){if(!confirm('移除此命名版本？'))return;lib.dropPin(d,+b.dataset.i)}
      else lib.restore(d,op==='originalDoc'?'original':op,derive,+b.dataset.i);
      modal.close();
    });
  }
  function gearPanel(d){
    const grid=slotNames(d).map(s=>{
      const item=assigned(d,s),ref=refItem(item);
      return btn('slot','<span>'+img(ref?.icon)+'</span><small>'+esc(slotName(s))+'</small><b>'+(item?esc(itemName(item)):'未装备')+'</b>',
        'bd-item '+(item?'filled ':'')+(ref?.unique?'unique ':'')+(slot===s?'picked':''),'data-slot="'+esc(s)+'" title="'+esc(item?itemName(item):'选择'+slotName(s))+'"');
    });
    const inventory=d.equipment.items.filter(i=>!d.equipment.slots.some(x=>x.itemId===i.id)&&!d.equipment.sockets.some(x=>x.itemId===i.id));
    return head('装备与珠宝','<small>'+d.equipment.slots.length+' 件已穿戴 · '+inventory.length+' 件备用</small>')+
      '<div class="bd-gear-grid">'+grid.join('')+'</div>'+
      (inventory.length?'<details><summary>备用物品 · '+inventory.length+'</summary><div class="bd-chips">'+inventory.map(i=>btn('inventory',esc(itemName(i)),'','data-id="'+esc(i.id)+'"')).join('')+'</div></details>':'');
  }
  function itemPanel(d,it=assigned(d,slot),spare=false){
    const ref=refItem(it),rarity=it?.raw.match(/^Rarity:\s*(\w+)/i)?.[1];
    const name=it?itemName(it):'选择'+slotName(slot);
    const source=it?.raw.split(/\r?\n/).slice(2).map(clean).filter(line=>visible(line)&&line!==it.base)||[];
    const properties=source.filter(line=>/^(?:Item Level|LevelReq|Quality|Armour|Evasion|Energy Shield|Charm Slots|Rune|Sockets|Grants Skill|Limited to):/i.test(line));
    const detail=source.filter(line=>!/^[a-zA-Z ]+:/.test(line));
    const propertyHtml=properties.map(line=>effect(line,ref?.category)).join('')||lines([ref?.requirements&&'图鉴需求 · '+ref.requirements]);
    const detailHtml=detail.map(line=>'<div>'+effect(line,ref?.modCategory||ref?.category)+'</div>').join('');
    const quality=({RARE:'稀有',UNIQUE:'暗金',NORMAL:'普通',MAGIC:'魔法',RELIC:'遗珍'})[rarity]||'';
    return head(esc(spare?'备用物品':slotName(slot)),'<small>'+quality+'</small>')+
      '<div class="bd-detail '+(ref?.unique?'unique':'')+'"><div class="bd-art">'+(it?img(ref?.icon):'<span>◇</span>')+'</div><h2>'+esc(name)+'</h2><p>'+esc(ref?.unique?ref.base:it?.name&&it.name!==name?it.name:ref?.category||'')+'</p>'+
      (it?'<div class="bd-properties">'+propertyHtml+'</div><div class="bd-lines">'+(detailHtml||'未提供附加词缀')+'</div><details><summary>物品原文</summary><pre>'+esc(it.raw)+'</pre></details>':'<p>可从离线图鉴选择暗金或底材，搭配词缀。</p>')+'</div>'+
      '<div class="bd-actions">'+(spare?btn('useItem','装备到'+esc(slotName(slot)),'strong','data-id="'+esc(it.id)+'"'):(it?btn('unequip','卸下')+btn('custom','编辑词缀'):'')+btn('chooseItem',it?'更换装备':'选择装备','strong'))+'</div>';
  }
  function damagePanel(d){
    const groups=BuildLab.selected(d);
    if(d.source!=='pob2'||!groups.length)return '';
    const rows=groups.map(group=>{
      const g=d.skills.find(s=>s.group===group).gems[0],r=BuildLab.skillDps(d,group);
      const s=d.skills.find(x=>x.group===group);
      const label=r.skill?(byName.get(r.skill)?.name||r.skill):gemTitle(g)+(s.effect>1?' · 效果 '+s.effect:'');
      const detail=r.effect?' · 召唤物技能：'+r.effect+'（PoB2 原值，未乘数量）':'';
      return '<div title="'+esc('第 '+group+' 组 · '+label+detail)+'">'+gemImg(g)+'<span>'+esc(label)+'</span><b>'+ (r.value?count(r.value):esc(r.note))+'</b>'+(r.value&&r.note?'<small>'+esc(r.note)+'</small>':'')+'</div>';
    });
    return '<section class="bd-output-skills"><small>技能 DPS</small>'+rows.join('')+btn('dps-picker','选择技能 ▾','',BuildLab.isCalculating()?'disabled':'')+'</section>';
  }
  function pickDamage(d){
    const list=BuildLab.availableGroups(d),chosen=BuildLab.selected(d);
    const options=selected=>list.map(s=>{
      const effect=BuildLab.effects(d,s.group).find(e=>e.index===(s.effect||1));
      const label=effect?(byName.get(effect.name)?.name||effect.name):gemTitle(s.gems[0])+(s.effect>1?' · 效果 '+s.effect:'');
      return opt(s.group,'第 '+s.group+' 组 · '+label,s.group===selected);
    }).join('');
    popup('选择输出技能','<p>分别显示 1～2 个技能组的 DPS，不相加，也不更改 PoB2 主组。触发技能按该组当前的主动效果计算。</p><div class="bd-form"><label>输出技能 1<select id="bd-dps-a">'+options(chosen[0])+'</select></label><label>输出技能 2（可选）<select id="bd-dps-b"><option value="">不显示</option>'+options(chosen[1])+'</select></label></div>'+actions('保存选择'),cmd=>{
      if(cmd!=='submit')return;
      const groups=[+el('#bd-dps-a').value,+el('#bd-dps-b').value].filter(Boolean);
      BuildLab.choose(d,groups);modal.close();
      say('已选择显示技能，不影响主技能组和导出内容。');
    });
  }
  function skillPanel(d,full=false){
    const groups=d.skills.map((s,i)=>{
      const main=s.gems[0],row='data-group="'+i+'"';
      const effects=full&&d.source==='pob2'?BuildLab.effects(d,s.group):[];
      const index=s.effect||1,valid=effects.some(x=>x.index===index);
      const picker=effects.length&&(effects.length>1||!valid)?'<label>主动效果 <select data-active-effect="'+i+'">'+
        (!valid?'<option value="" disabled selected>原效果不可用，请选择</option>':'')+
        effects.map(x=>opt(x.index,byName.get(x.name)?.name||x.name,x.index===index)).join('')+'</select></label>':'';
      const meta=[s.slot?slotName(s.slot):'',main?.level?'等级 '+main.level:'',main?.quality?'品质 '+main.quality+'%':''].filter(Boolean).join(' · ');
      return '<section class="bd-skill '+(s.enabled===false?'disabled':'')+'"><div class="bd-skill-head">'+btn('gem',gemImg(main)+'<span><b>'+esc(gemTitle(main))+'</b><small>'+esc(meta)+'</small></span>','bd-main-gem',row+' data-gem="0"'+skillTip(main))+((d.mainGroup||1)===i+1?'<em>主技能组</em>':'')+'</div>'+
        '<div class="bd-links">'+s.gems.slice(1).map((g,j)=>btn('gem',gemImg(g)+'<span>'+esc(gemTitle(g))+'</span>',g.enabled===false?'off':'',row+' data-gem="'+(j+1)+'"'+skillTip(g))).join('')+btn('addSupport','＋ 辅助','',row)+'</div>'+
         (full?'<p>'+esc(gemRef(main)?.detail||'')+'</p><div class="bd-actions">'+picker+(d.source==='pob2'?'<label class="bd-include-dps"><input type="checkbox" data-dps-group="'+i+'" '+(s.includeInFullDPS?'checked':'')+'> 计入全技能 DPS</label>':'')+btn('primary','设为主组','',row)+btn('removeGroup','移除技能组','',row)+'</div>':'')+'</section>';
    });
    return head('技能连线 <small>'+d.skills.length+' 组</small>',btn('addSkill','＋ 添加技能'))+'<div id="bc-gems">'+(groups.join('')||'<p class="bd-guide">尚未添加技能。先选主动或增益宝石，再配置辅助连线。</p>')+'</div>';
  }
  const search=(placeholder,options)=>'<div class="bd-find"><input id="bd-query" placeholder="'+placeholder+'"><select id="bd-type">'+options+'</select></div>';
  function skills(d,i,j){
    const old=d.skills[i]?.gems[j],support=gemRef(old)?.support??j>0;
    let selected=old?.id||'',selection=gemRef(old);
    popup(support?'辅助宝石':'技能宝石',search('搜索中文名、英文名、标签或效果',opt('',support?'全部辅助':'主动与增益')+(support?'':opt('技能宝石','技能宝石')+opt('精神/增益宝石','精神 / 增益')))+
      '<div class="bd-picker-grid"><div id="bd-results"></div><div class="bd-choice"><div id="bd-describe"></div><div class="bd-form"><label>等级<input type="number" id="bd-gem-lv" min="1" max="100" value="'+esc(old?.level??1)+'"></label><label>品质 %<input type="number" id="bd-gem-q" min="0" max="100" value="'+esc(old?.quality??0)+'"></label></div>'+
      (d.source==='pob2'?'<label><input type="checkbox" id="bd-enabled" '+(old?.enabled===false?'':'checked')+'> 启用宝石</label>':'')+'<p>可自由搭配；实际适用性请在游戏或 PoB2 中确认。</p></div></div>'+
      actions('保存宝石',old&&support?btn('removeGem','移除辅助'):''),(cmd,b)=>{
        if(cmd==='pickGem'){selected=b.dataset.id;selection=byGem.get(selected);show();filter();return}
        if(cmd==='more'){limit+=80;filter();return}
        if(cmd==='removeGem')return store(d,D.skill(d,index,cmd,i,j));
        if(!selection&&!old)throw Error('请先选择一颗宝石。');
        const level=Number(el('#bd-gem-lv').value),quality=Number(el('#bd-gem-q').value);
        if(!Number.isInteger(level)||level<1||level>100||!Number.isInteger(quality)||quality<0||quality>100)throw Error('请检查等级与品质范围。');
        store(d,D.skill(d,index,'save',i,j,{id:selected,name:selection?.en||old?.name,level,quality,enabled:el('#bd-enabled')?.checked??true}));
      });
    function show(){el('#bd-describe').innerHTML=selection?'<div class="bd-feature">'+gemImg(selection)+'<strong>'+esc(selection.name)+'</strong></div><p>'+esc(selection.en)+'</p><p class="teal">'+esc(selection.tags)+'</p><div>'+esc(selection.detail)+'</div>':'<p>'+(old?esc(gemTitle(old)):'选择宝石以查看效果')+'</p>'}
    let limit=80;
    function filter(){const term=el('#bd-query').value.trim().toLowerCase(),type=el('#bd-type').value;
      const matches=gems.filter(g=>g.slug&&!!g.support===support&&(!type||type===g.type)&&(!g.id.startsWith('local:')||d.source==='pob2')&&[g.name,g.en,g.tags,g.detail].join(' ').toLowerCase().includes(term));
      if(term){
        const rank=g=>Math.min(...[g.name,g.en].map(v=>{const name=String(v||'').toLowerCase();return name===term?0:name.startsWith(term)?1:name.includes(term)?2:3}));
        matches.sort((a,b)=>rank(a)-rank(b));
      }
      el('#bd-results').innerHTML=matches.slice(0,limit).map(g=>btn('pickGem',gemImg(g)+'<span>'+esc(g.name)+'<small>'+esc(g.en)+'</small></span>',g.id===selected?'selected':'','data-id="'+esc(g.id)+'"'+skillTip(g))).join('')+(matches.length>limit?btn('more','加载更多'):'')||'<p>没有匹配的宝石。</p>'}
    el('#bd-query').oninput=el('#bd-type').onchange=()=>{limit=80;filter();el('#bd-results').scrollTop=0};show();filter();
  }
  function chooseItem(d){
    let chosen=null,affixes=[],limit=60;
    const list=gear.items.filter(x=>fits(slot,x)).sort((a,b)=>Number(b.unique)-Number(a.unique));
    popup('选择'+slotName(slot),search('搜索装备、底材、词缀或英文名',opt('','全部')+opt('u','暗金')+opt('b','普通与稀有'))+
      '<div class="bd-picker-grid"><div id="bd-results"></div><div class="bd-choice" id="bd-describe"><p>选择物品后查看详情。</p></div></div>'+
      actions('装备到'+slotName(slot),btn('custom','粘贴物品原文')+(assigned(d,slot)?btn('removeEquipped','卸下'):'')),(cmd,b)=>{
        if(cmd==='removeEquipped')return store(d,D.equip(d,slot));
        if(cmd==='custom')return custom(d);
        if(cmd==='more'){limit+=60;filter();return}
        if(cmd==='pickItem'){chosen=list[Number(b.dataset.i)];affixes=[];describe();filter();return}
        if(!chosen)throw Error('请先选择物品。');
        if(cmd==='removeAffix'){affixes.splice(Number(b.dataset.i),1);drawMods();return}
        if(cmd==='addAffix'){
          const a=gear.mods[Number(el('#bd-mod-list').value)];if(!a||a.category!==chosen.modCategory)throw Error('请先选择词缀。');
          if(affixes.filter(x=>x.side===a.side).length>=3)throw Error('同类词缀已达三条。');
          if(affixes.some(x=>x===a||(a.family&&a.family.split(' ').some(f=>x.family.split(' ').includes(f)))))throw Error('已选择同族词缀。');
          affixes.push(a);drawMods();return;
        }
        const ratio=Number(el('#bd-roll').value)/100;
        const raw=itemText(chosen,affixes,ratio,Number(el('#bd-ilvl').value));
        store(d,D.equip(d,slot,raw));
      });
    function drawMods(){
      const ratio=Number(el('#bd-roll').value)/100;
      el('#bd-roll-value').textContent=Math.round(ratio*100)+'%';
      el('#bd-rolled').innerHTML=[...chosen.implicit,...chosen.explicit].filter(s=>!/local .*hidden/i.test(s)).map(x=>'<div>'+effect(roll(x,ratio),chosen.category)+'</div>').join('')+affixes.map((a,i)=>btn('removeAffix',esc(a.side+' · '+roll(a.text,ratio))+' ×','','data-i="'+i+'"'+H.attrs(hints.describe(roll(a.text,ratio)).detail))).join('');
    }
    function describe(){
      const item=chosen;
      el('#bd-describe').innerHTML='<div class="bd-feature">'+img(item.icon)+'<strong>'+esc(item.name)+'</strong></div><p>'+esc(item.unique?item.base:item.category)+' · '+esc(item.en)+'</p><p>'+esc(item.requirements)+'</p><div class="bd-properties">'+lines(item.properties.filter(visible))+'</div>'+
        '<label>物品等级<input type="number" id="bd-ilvl" min="1" max="100" value="82"></label><label>词缀范围取值 <output id="bd-roll-value"></output><input type="range" id="bd-roll" min="0" max="100" value="50"></label><div class="bd-lines" id="bd-rolled"></div>'+
        (!item.unique&&item.modCategory?'<input id="bd-mod-q" placeholder="搜索前后缀，例如：生命"><select id="bd-mod-list"></select>'+btn('addAffix','＋ 添加词缀'):'')+'<p>图鉴模拟物品，非实装掉落。替换后旧装备保留在备用物品。</p>';
      el('#bd-roll').oninput=drawMods;drawMods();
      if(el('#bd-mod-q'))(el('#bd-mod-q').oninput=()=>{const term=el('#bd-mod-q').value.trim();el('#bd-mod-list').innerHTML=gear.mods.map((a,i)=>a.category===item.modCategory&&a.en&&a.text.includes(term)?opt(i,a.side+' · 物等 '+a.level+' · '+a.text):'').join('')||opt('-1','无匹配词缀')})();
    }
    function filter(){const term=el('#bd-query').value.toLowerCase().trim(),type=el('#bd-type').value;
      const matches=list.map((x,i)=>({x,i})).filter(({x})=>(!type||(type==='u')===x.unique)&&[x.name,x.en,x.base,x.category,...x.implicit,...x.explicit].join(' ').toLowerCase().includes(term));
      el('#bd-results').innerHTML=matches.slice(0,limit).map(({x,i})=>btn('pickItem',img(x.icon)+'<span>'+esc(x.name)+'<small>'+esc(x.unique?'暗金 · '+x.base:x.category)+'</small></span>',(x===chosen?'selected ':'')+(x.unique?'unique':''),'data-i="'+i+'"')).join('')+(matches.length>limit?btn('more','加载更多'):'')||'<p>没有匹配的物品。</p>';
    }
    el('#bd-query').oninput=el('#bd-type').onchange=()=>{limit=60;filter();el('#bd-results').scrollTop=0};filter();
  }
  function custom(d,focusLine){
    const it=assigned(d,slot);
    popup('编辑物品 · '+slotName(slot),'<p>修改数值后另存为新物品，原物品留在备用栏。自定值不代表游戏中可以获得。</p><div id="bd-values"></div><details '+(it?'':'open')+'><summary>高级 · PoB2 英文物品原文</summary><textarea id="bd-raw" rows="10" spellcheck="false" placeholder="Rarity: NORMAL&#10;Withered Wand">'+esc(it?.raw||'')+'</textarea></details>'+actions('保存并装备'),()=>store(d,D.equip(d,slot,el('#bd-raw').value.trim()||' ')));
    const raw=el('#bd-raw'),values=el('#bd-values');
    const numeric=/\d+(?:\.\d+)?/g;
    function draw(){
      const rows=raw.value.split('\n');values.innerHTML=rows.map((row,i)=>{
        const line=clean(row);if(i<2||!visible(line)||line===it?.base||/^[a-zA-Z ]+:/.test(line))return '';
        const nums=line.match(numeric)||[];
        return '<div class="bd-value-row">'+effect(line)+'<div>'+nums.map((v,j)=>'<input type="number" min="0" step="any" aria-label="第 '+(j+1)+' 个数值" data-line="'+i+'" data-num="'+j+'" value="'+v+'">').join('')+'</div></div>';
      }).join('');
    }
    values.oninput=e=>{
      const input=e.target;if(!input.matches('[data-num]')||!input.value||!input.validity.valid)return;
      const rows=raw.value.split('\n'),i=+input.dataset.line;let at=0;
      rows[i]=rows[i].replace(/\{[^{}]*\}|\d+(?:\.\d+)?/g,v=>v.startsWith('{')||at++!==+input.dataset.num?v:input.value);
      raw.value=rows.join('\n');input.closest('.bd-value-row').querySelector('span').outerHTML=effect(clean(rows[i]));
    };
    raw.oninput=draw;draw();
    if(focusLine){
      const rows=raw.value.split('\n');let zone=null,count=0;
      for(const [i,line] of rows.entries()){
        const start=line.trim().match(/^Implicits:\s*(\d+)/);if(start){zone=+start[1];continue}
        if(zone===null||!line.trim()||line.trim()==='Corrupted')continue;
        const implicit=zone-- > 0;
        if(clean(line).startsWith('Grants Skill:'))continue;
        const key=line.includes('{rune}')?'rune_mods':line.includes('{enchant}')?'enchants':implicit?'implicits':line.includes('{desecrated}')?'desecrated':'explicits';
        if(key===focusLine.field&&count++===focusLine.ordinal){const field=values.querySelector('input[data-line="'+i+'"]');field?.focus();field?.select();break}
      }
    }
  }
  function exportBuild(d){
    const pob=d.source==='pob2';
    popup('导出构筑','<p>原格式副本包含原文件中的全部资料，分享前请检查隐私。</p><div class="bd-export">'+btn('original','下载原格式副本 · '+(pob?'XML':d.source==='ninja-build'?'.build':'JSON'),'strong')+(pob?btn('code','生成 PoB2 分享码'):'')+(d.source!=='ninja-build'?btn('ninja','导出忍者网 .build · 仅天赋和技能'):'')+btn('tree','导出工作台天赋 JSON')+'</div><div id="bd-output"></div>',async (cmd,b)=>{
      if(cmd==='original')download(d);
      if(cmd==='tree'){D.checkTreeExport(d,true);saveFile(roleName(d),JSON.stringify(planner(d),null,2),'json')}
      if(cmd==='ninja')saveFile(roleName(d),D.toNinja(d,index),'build');
      if(cmd==='code'){
        const code=await PobCodec.encode(d.payload);
        el('#bd-output').innerHTML='<textarea readonly rows="5"></textarea><div class="bd-actions">'+btn('saveCode','下载代码')+btn('copyCode','复制代码','strong')+'</div>';
        el('#bd-output textarea').value=code;return;
      }
      if(cmd==='saveCode')saveFile(roleName(d),el('#bd-output textarea').value,'txt');
      if(cmd==='copyCode'){const area=el('#bd-output textarea');area.select();await navigator.clipboard.writeText(area.value);b.textContent='已复制';return}
      modal.close();
    });
  }
  function treePanel(d,full){
    const t=d.tree,known=[...t.asc,...t.main];
    if(t.version&&t.version!=='1_0')return '<h3>原版天赋树 · '+esc(t.version)+'</h3><p>当前工作台不按 1_0 图谱解释这些节点。可保留原档，使用对应版本的 PoB2 实算。</p>'+
      '<details><summary>原档节点 · '+d.passives.length+' 条</summary><pre>'+esc(t.other.join(', '))+'</pre></details>'+
      (full?'<h3>任务奖励 · '+t.quests.length+'</h3>'+lines(t.quests.map(x=>esc(L.config(x)))):'');
    const show=full?known:known.filter(k=>cn.nodes[k]?.ks||cn.nodes[k]?.nb||cn.nodes[k]?.asc).slice(0,12);
    const badges=show.map(id=>{const n=node(d,id);return '<span title="'+esc(n?.s?.join(' · '))+'">'+esc(nodeTitle(d,id))+(full?'<small>'+esc(n?.s?.join(' · '))+'</small>':'')+'</span>'});
    const atlas=ascRef(d)?.atlasSlug;
    const choices=full? t.asc.map(id=>node(d,id)).filter(n=>n?.choices?.length):[];
    const choiceList=choices.length?'<details class="bd-asc-choices"><summary>本方案已点节点的可选效果 · '+choices.length+' 项</summary><p>以下是图鉴选项，不代表已选择；同一节点的互斥效果不会累加到实算中。</p>'+choices.map(n=>'<section><b>'+esc(n.alias||zh(n.n))+'</b><ul>'+n.choices.map(c=>'<li>'+esc([c.warband,c.alias||c.skill||c.english_name,...(c.stats||[])].filter(Boolean).join(' · '))+'</li>').join('')+'</ul></section>').join('')+'</details>':'';
    return head('天赋 · '+t.main.length+' 点　升华 · '+t.asc.length+' 点','<div class="bd-actions">'+(atlas?'<button data-bc="asc-atlas" data-slug="'+esc(atlas)+'">查看升华图鉴 ↗</button>':'')+'<button data-bc="tree">打开天赋规划器 ↗</button></div>')+choiceList+
      (t.anoint?'<p>涂油 · '+esc(nodeTitle(d,t.anoint))+'</p>':'')+'<div class="bd-chips '+(full?'bd-node-list':'')+'">'+(badges.join('')||'<p>尚未分配关键天赋。</p>')+'</div>'+
      (full?'<h3>任务奖励 · '+t.quests.length+'</h3><div id="bc-quests" class="bd-chips">'+(t.quests.map(x=>'<span>'+esc(x.startsWith('QuestFlag')?L.quest(x):L.config(x))+'</span>').join('')||'<p>原档未提供任务记录。</p>')+'</div>'+(t.other.length?'<details><summary>'+t.other.length+' 条暂未映射的记录（已保留原文）</summary><pre>'+esc(t.other.join('\n'))+'</pre></details>':''):'');
  }
  function stats(d){
    const section=(title,rows)=>panel('<h3>'+title+'</h3>'+(rows.map(([name,v])=>'<div class="bd-stat"><span>'+esc(name)+'</span><b>'+esc(v)+'</b></div>').join('')||'<p>原档未提供。不会根据装备猜测数值。</p>'));
    const report=BuildLab.view(d);
    if(report?.discrepancies?.length)return panel('<h3>实算未通过核验</h3><p>本次属性不能作为当前构筑的可信结果。请检查上方核验提示。</p>'+btn('config','编辑当前配置'));
    return '<div class="bd-columns">'+section(report?'PoB2 实算':'面板快照',Object.entries(report?.baseline.stats||d.statsSnapshot).map(([k,v])=>[L.stat(k),v]))+panel(head('战斗配置',btn('config','编辑当前配置'))+(d.config.inputs.length?d.config.inputs.map(x=>'<div class="bd-stat"><span>'+esc(L.config(x.name))+'</span><b>'+esc(x.value==='true'?'是':x.value==='false'?'否':L.human(x.value))+'</b></div>').join(''):'<p>当前使用引擎默认配置。</p>'))+'</div>';
  }
  function configuration(d){
    const rows=d.config.inputs.map((x,i)=>x.type?'<label class="bd-stat"><span>'+esc(L.config(x.name))+'</span><input data-config-value="'+i+'" type="'+(x.type==='boolean'?'checkbox':x.type==='number'?'number':'text')+'" '+(x.type==='number'?'step="any"':'')+(x.type==='boolean'&&x.value==='true'?' checked':'')+' value="'+esc(x.value)+'"></label>':'').join('');
    const present=new Set(d.config.inputs.map(x=>x.name));
    const defaults=[!present.has('enemyLevel')?'<label class="bd-stat"><span>敌人等级</span><input data-new-config="enemyLevel" type="number" min="1" max="85" placeholder="引擎默认"></label>':'',
      !present.has('enemyIsBoss')?'<label class="bd-stat"><span>敌人类型</span><select data-new-config="enemyIsBoss"><option value="">引擎默认</option><option value="None">普通</option><option value="Boss">首领</option><option value="Pinnacle">巅峰首领</option><option value="Uber">超级巅峰首领</option></select></label>':''].join('');
    popup('编辑当前战斗配置','<p>只更改当前 PoB2 配置方案，保存会将面板标记为待计算。高级配置仍可在源 XML 编辑。</p>'+defaults+rows+actions('保存配置'),()=>{
      const changes=[...modal.querySelectorAll('[data-config-value]')].map(e=>{
        const index=Number(e.dataset.configValue),x=d.config.inputs[index];
        return {...x,index,value:x.type==='boolean'?String(e.checked):e.value};
      }).filter(x=>x.value!==d.config.inputs[x.index].value);
      for(const e of modal.querySelectorAll('[data-new-config]'))if(e.value){
        if(!e.checkValidity())throw Error('请填写 1–85 的敌人等级。');
        changes.push({name:e.dataset.newConfig,type:e.type==='number'?'number':'string',value:e.value});
      }
      if(changes.length)store(d,D.configure(d,changes));else modal.close();
    });
  }
  function confirmDelete(d,remove){
    popup('删除构筑？','<p>将从此浏览器删除 <strong>'+esc(roleName(d))+'</strong> 及其版本历史。不会删除磁盘上的原文件。</p><p>删除后只能通过已有备份恢复。</p><div class="bd-actions">'+btn('dismiss','取消','','autofocus')+btn('confirm-delete','删除构筑','bc-danger-solid')+'</div>',async (cmd,b)=>{
      if(cmd!=='confirm-delete'||b.disabled)return;
      b.disabled=true;
      try{
        await remove();
        if(b.isConnected){
          modal.close();
          (q('#bc-roles button.selected')||q('.nj-head [data-bc="new"]'))?.focus({preventScroll:true});
        }
      }finally{b.disabled=false}
    });
  }
  function paint(d,roles,linked){
    H.hide();
    q('#bc-count').textContent=roles.length;
    q('#bc-roles').innerHTML=roles.map(r=>{
      const selected=d?.id===r.id,id=esc(r.id),name=esc(roleName(r));
      return '<div class="bc-role'+(selected?' selected':'')+'"><button type="button" class="bc-role-select'+(selected?' selected':'')+'" data-bc="activate" data-id="'+id+'"'+(selected?' aria-current="true"':'')+'>'+img(portrait(r))+'<span><b>'+name+'</b><small>'+esc(ascRef(r)?.name||classRef(r)?.name||'待确认')+' · '+kind(r)+'</small></span></button>'+roleMenu(id,name,'⋯','bc-icon-button')+'</div>';
    }).join('')||'<p>还没有本地角色</p>';
    if(!d||!d.payload||!d.tree){
      current=null;host.innerHTML='<div class="bd-welcome"><small>POE 2　/　构筑工坊</small><h2>'+(d?'请重新导入旧版摘要':'从一个职业开始')+'</h2><p>选择下方职业开始配装，或用上方的「导入构筑」打开存档。</p></div><div class="bd-classes">'+index.classes.map(c=>btn('class',img('/ascendancy-images/'+c.key+'.webp')+'<b>'+esc(c.name)+'</b><small>'+(c.ascendancies.length?c.ascendancies.length+' 种升华':'基础职业')+'</small>','','data-key="'+c.key+'"')).join('')+'</div>';return;
    }
    if(current?.id!==d.id){tab='overview';slot='Weapon 1';q('.nj-main').scrollTop=0}
    current=d;
    const pob=d.source==='pob2',passive=d.source==='passive-build',t=d.tree;
    const available=Object.keys(tabs).filter(k=>pob||!['compare','stats'].includes(k));
    const art=index.art[d.character.ascendancyId]?.[1];
    const metrics=[['生命','Life'],['魔力','Mana'],['能量护盾','EnergyShield'],['精魂','Spirit']];
    const report=BuildLab.view(d),measures=report?.discrepancies?.length?{}:report?.baseline.stats||d.statsSnapshot,snapshot=Object.keys(measures).length>0;
    const issues=BuildLab.issuesFor(d,{graph,index,gear});
    const equipment=pob?gearPanel(d):'<h3>配装计划</h3><p>这份'+(passive?'天赋':'忍者网')+'方案未提供完整装备栏。创建 PoB2 副本后可选取装备和词缀，原档不变。</p>'+btn('convert','创建配装副本','strong');
    const skillsHtml=!passive?skillPanel(d,tab==='skills'):'<h3>技能连线</h3><p>天赋方案不含技能组。</p>'+btn('convert','创建完整副本');
    const overview='<div class="bd-columns"><div>'+panel(equipment)+panel(treePanel(d,false))+'</div>'+panel(skillsHtml,'bd-skill-panel')+'</div>';
    const legacy=t.version&&t.version!=='1_0';
    const numbers=snapshot?metrics.map(([name,k])=>[name,measures[k]]):[['主树点数',legacy?null:t.main.length],['升华点数',legacy?null:t.asc.length],['技能组',d.skills.length],['辅助宝石',d.skills.reduce((n,s)=>n+Math.max(0,s.gems.length-1),0)],['装备槽',pob?d.equipment.slots.length:null]];
    host.innerHTML='<section class="bd-banner" '+(art?'style="--bd-art:url(\'/ascendancy-images/'+encodeURIComponent(art)+'\')"':'')+'>'+
      '<div class="bd-profile">'+img(portrait(d))+'<div><small>'+esc(kind(d))+'　/　'+esc(classText(d))+(d.character.level?'　Lv. '+esc(d.character.level):'')+'</small><h2>'+esc(roleName(d))+'</h2></div></div>'+
      '<div class="bd-actions">'+btn('profile','角色设置')+btn('export','导出 ▾')+(d.id.startsWith('draft:')?'<button data-bc="active">高级编辑</button>':roleMenu(esc(d.id),esc(roleName(d)),'更多 ▾'))+'</div></section>'+
      '<div class="bd-summary">'+numbers.map(([name,v])=>'<div><small>'+name+'</small><b>'+count(v)+'</b></div>').join('')+
      (snapshot?'<div class="bd-res"><small>火 / 冰 / 电 / 混沌抗性</small><b>'+['Fire','Cold','Lightning','Chaos'].map(k=>'<span>'+count(measures[k+'Resist'],'%')+'</span>').join(' / ')+'</b></div>':'')+'</div>'+
      damagePanel(d)+BuildLab.bar(d)+
      t.warnings.map(s=>'<p class="bc-risk">'+esc(t.anointName&&t.anoint?s.replace(t.anointName,nodeTitle(d,t.anoint)):s)+'</p>').join('')+
      (linked?.id===d.id?'<div class="bd-linked">原生天赋树已关联此角色 <button class="strong" data-bc="back">写回当前角色</button></div>':'')+
      '<nav class="bd-tabs" aria-label="构筑视图">'+available.map(k=>btn('tab',tabs[k]+(k==='checks'&&issues.length?' <span class="bc-tab-count">'+issues.length+'</span>':''),tab===k?'selected':'','data-tab="'+k+'"'+(tab===k?' aria-current="true"':''))).join('')+'</nav>'+
      (tab==='overview'?overview:tab==='equipment'?'<div class="bd-columns">'+panel(equipment)+(pob?panel(itemPanel(d),'bd-inspector'):'')+'</div>':tab==='skills'?panel(skillsHtml):tab==='passives'?panel(treePanel(d,true)):tab==='stats'?stats(d):tab==='checks'?BuildLab.issueHtml(issues):'<div id="bc-compare"></div>')+
      '<div class="bd-bottom"><label><input type="checkbox" id="bc-share"> 聊天可引用当前角色（发送消息时提供给模型）</label></div>';
    if(tab==='compare')window.P2FCompare?.mount(q('#bc-compare'),d,cn,index);
  }
  function command(e){
    const b=e.target.closest('[data-desk]');if(!b)return;
    const cmd=b.dataset.desk,d=current,i=Number(b.dataset.group),j=Number(b.dataset.gem);
    try{
      if(cmd==='class'){profile(null);el('#bd-class').value=b.dataset.key;el('#bd-class').onchange();return}
      if(!d)return;
      if(cmd==='dps-picker')return pickDamage(d);
      if(cmd==='profile')return profile(d);
      if(cmd==='history')return history(d);
      if(cmd==='config')return configuration(d);
      if(cmd==='convert')return profile(d,true);
      if(cmd==='export')return exportBuild(d);
      if(cmd==='tab'||cmd==='slot'){
        tab=cmd==='slot'?'equipment':b.dataset.tab;if(cmd==='slot')slot=b.dataset.slot;
        render();if(cmd==='slot'&&!assigned(d,slot))chooseItem(d);else if(cmd==='slot'&&innerWidth<900)q('.bd-inspector')?.scrollIntoView({block:'start'});return;
      }
      if(cmd==='chooseItem')return chooseItem(d);
      if(cmd==='custom')return custom(d);
      if(cmd==='unequip')return update(d,D.equip(d,slot));
      if(cmd==='inventory'){tab='equipment';render();q('.bd-inspector').innerHTML=itemPanel(d,d.equipment.items.find(x=>x.id===b.dataset.id),true);return}
      if(cmd==='useItem'){
        const ref=refItem(d.equipment.items.find(x=>x.id===b.dataset.id));
        if(ref&&!fits(slot,ref))throw Error('该物品不适用于所选装备槽位。');
        return update(d,D.equip(d,slot,null,b.dataset.id));
      }
      if(cmd==='addSkill')return skills(d,d.skills.length,0);
      if(cmd==='gem')return skills(d,i,j);
      if(cmd==='addSupport')return skills(d,i,Math.max(1,d.skills[i].gems.length));
      if(cmd==='primary')return update(d,D.skill(d,index,'main',i));
      if(cmd==='removeGroup'&&confirm('移除整个技能组及其辅助宝石？'))update(d,D.skill(d,index,cmd,i));
    }catch(error){say(error.message,true)}
  }
  root.addEventListener('click',command);
  function toggle(e){
    if(e.target.matches('[data-active-effect]')&&current?.source==='pob2'){
      const i=Number(e.target.dataset.activeEffect),effect=Number(e.target.value),d=current;
      try{
        if(!BuildLab.effects(d,i+1).some(x=>x.index===effect))throw Error('效果列表已变化，请重新计算。');
        const groups=BuildLab.selected(d);
        const saved=update(d,D.skill(d,index,'activeEffect',i,0,{effect}));
        if(groups.includes(i+1))BuildLab.choose(saved,groups);
        say('已更改该组的主动效果。请重算以更新伤害与效果列表。');
      }catch(error){render();say(error.message,true)}
      return;
    }
    if(!e.target.matches('[data-dps-group]')||current?.source!=='pob2')return;
    try{update(current,D.skill(current,index,'fullDps',Number(e.target.dataset.dpsGroup),0,{enabled:e.target.checked}))}
    catch(error){say(error.message,true)}
  }
  root.addEventListener('change',toggle);
  BuildLab.bind(root,{graph,index,gear,popup,jump(x){
    if(x.tab==='profile')return profile(current);
    tab=x.tab==='stats'&&current.source!=='pob2'?'overview':x.tab;
    if(x.slot)slot=x.slot.replace(/^Jewel socket /,'socket:');render();
    const dest=x.group?q('[data-group="'+(+x.group-1)+'"]'):x.slot?q('.bd-inspector'):q('.bd-tabs');
    dest?.scrollIntoView({block:'nearest'});dest?.focus?.({preventScroll:true});
  }});
  const live=document.getElementById('view-bdcards');
  live.addEventListener('click',command);live.addEventListener('change',toggle);
  BuildLab.bind(live,{graph,index,gear,popup,jump:x=>say(x.message,true)});
  return {paint,confirmDelete,create:()=>profile(null),damagePanel,skillPanel,popup,
    select(d){current=d},
    gearAction(d,s,op,line){
      slot=s;
      if(op==='custom'&&assigned(d,s))return custom(d,line);
      if(op==='remove')return update(d,D.equip(d,s));
      return chooseItem(d);
    },
    compare(d){popup('实算对比','<div id="bc-live-compare"></div>',()=>{});window.P2FCompare.mount(el('#bc-live-compare'),d,cn,index)}
  };
};
})();
