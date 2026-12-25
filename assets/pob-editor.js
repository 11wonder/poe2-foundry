(() => {
'use strict';
const codec=window.PobCodec, esc=escAttr;
const dialog=document.createElement('dialog');dialog.id='pob-editor';dialog.className='nj';dialog.setAttribute('aria-label','PoB2 构筑工作台');
dialog.innerHTML=`<header class="nj-head"><div class="title"><small>PATH OF BUILDING / POE 2</small><h2 class="ell">导入构筑</h2></div><input type="file" hidden id="pj-file" accept=".txt,.xml,.pob,.pob2"><button data-op="import">导入</button><button data-op="undo">撤销</button><button data-op="redo">重做</button><button data-op="xml">另存 XML</button><button data-op="save">下载代码</button><button class="strong" data-op="copy">复制 PoB2</button><button data-op="close" aria-label="关闭">✕</button></header><nav class="nj-tabs"></nav><main class="nj-main"></main><footer class="nj-foot"><span class="fill" role="status"></span><span id="pj-mark"></span></footer>`;
document.body.append(dialog);
const $=s=>dialog.querySelector(s), main=$('main'), file=$('#pj-file');
let xml='',orig=null,doc,tab='import',draft=null,undo=[],redo=[],selected='',group=0,focus='',camera=null,index,gearIndex,lookup=new Map(),loadId=0,cleanup=()=>{},originName='';
const all=(s,parent=doc)=>Array.from(parent?.querySelectorAll(s)||[]);
const get=(n,k)=>n?.getAttribute(k)??'';
const build=()=>doc.querySelector('Build');
const active=(tag,child,key)=>{const section=doc.querySelector(tag),sets=all(':scope > '+child,section);return sets.find(s=>get(s,'id')===get(section,key))||sets[0]||section};
const spec=()=>{const t=doc.querySelector('Tree'),specs=all('Tree > Spec');return specs[Number(get(t,'activeSpec')||1)-1]||specs[0]};
const sockets=()=>all('Sockets > Socket',spec());
const groups=()=>all(':scope > Skill',active('Skills','SkillSet','activeSkillSet'));
const slots=()=>all(':scope > Slot',active('Items','ItemSet','activeItemSet'));
const nodeIds=()=>get(spec(),'nodes').split(',').map(s=>s.trim()).filter(Boolean);
const statList=()=>all('Build > PlayerStat');
// 展示层只接受纯文本；所有动态文本在写入 HTML 前统一转义。
const label=(method,value,fallback='')=>{const fn=window.BuildLabels?.[method];try{return String(fn?fn(value):fallback)||fallback}catch{return fallback}};
const classLabel=id=>index?.classes?.find(c=>c.key===id)?.name||index?.classes?.flatMap(c=>c.ascendancies).find(a=>a.en===id||a.id===id)?.name||(id==='None'?'未升华':label('human',id,id));
const rawClassTitle=()=>[get(build(),'className'),get(build(),'ascendClassName')].filter(Boolean).join(' / ');
const rarityLabels={NORMAL:'普通',MAGIC:'魔法',RARE:'稀有',UNIQUE:'传说'};
const rarityLabel=r=>rarityLabels[String(r||'').toUpperCase()]||r||'未知品质';
const title=()=>[classLabel(get(build(),'className')),classLabel(get(build(),'ascendClassName')),get(build(),'level')?'Lv. '+get(build(),'level'):''].filter(Boolean).join(' · ');
const button=(op,label,attrs='')=>`<button data-op="${op}" ${attrs}>${label}</button>`;
const key=s=>s.toLowerCase().replace(/[^a-z0-9]/g,'');
const status=(s,err=false)=>{const f=$('[role=status]');f.textContent=s;f.classList.toggle('bad',err)};
const changed=()=>!!orig&&(xml!==orig.xml||draft!==null);
const stale=()=>get(build(),'p2fStale')==='true';
const changeMark=()=>stale()?'已修改 · 旧面板已剔除，请在 PoB2 重算':changed()?'已修改 · 请在 PoB2 重算':'导入快照 · 非实时计算';
const indexOfGem=g=>index?.gems?.[get(g,'gemId')];
const gemName=g=>label('human',indexOfGem(g)?.[1]||get(g,'nameSpec')||get(g,'skillId'),indexOfGem(g)?.[1]||get(g,'nameSpec')||get(g,'skillId'))||'未命名';
const groupName=g=>get(g,'label')?label('human',get(g,'label'),get(g,'label')):gemName(g?.querySelector('Gem'));
const slotLabels={'Weapon 1':'主手','Weapon 2':'副手',Helmet:'头盔','Body Armour':'胸甲',Gloves:'手套',Boots:'靴子',Belt:'腰带',Amulet:'项链','Ring 1':'戒指 Ⅰ','Ring 2':'戒指 Ⅱ','Flask 1':'药剂 Ⅰ','Flask 2':'药剂 Ⅱ','Charm 1':'护符 Ⅰ','Charm 2':'护符 Ⅱ','Charm 3':'护符 Ⅲ'};
const slotLabel=s=>label('slot',s,Object.hasOwn(slotLabels,s)?slotLabels[s]:s);
const statNames={Life:'生命',LifeUnreserved:'可用生命',Mana:'魔力',ManaUnreserved:'可用魔力',Spirit:'精魂',SpiritUnreserved:'可用精魂',EnergyShield:'能量护盾',Armour:'护甲',Evasion:'闪避值',EvadeChance:'闪避率',EffectiveBlockChance:'格挡率',PhysicalDamageReduction:'物理减伤',Str:'力量',Dex:'敏捷',Int:'智慧',FireResist:'火焰抗性',ColdResist:'冰霜抗性',LightningResist:'闪电抗性',ChaosResist:'混沌抗性',TotalDPS:'主技能 DPS',CombinedDPS:'综合 DPS',FullDPS:'全技能 DPS',TotalEHP:'有效生命池',Speed:'施放 / 攻击速度',HitSpeed:'击中速率',CritChance:'暴击率',CritMultiplier:'暴击倍率',AverageHit:'平均击中伤害',IgniteDPS:'点燃 DPS',TotalDotDPS:'持续伤害 DPS',LifeRegenRecovery:'生命回复 / 秒',ManaRegenRecovery:'魔力回复 / 秒',PhysicalMaximumHitTaken:'物理最大承伤',FireMaximumHitTaken:'火焰最大承伤',ColdMaximumHitTaken:'冰霜最大承伤',LightningMaximumHitTaken:'闪电最大承伤',ChaosMaximumHitTaken:'混沌最大承伤'};
function nav(){
  const available=!!doc;
  const links=available?[['sheet','角色面板'],['items','装备与珠宝'],['skills','技能连线'],['tree','天赋树'],['stats','全部属性'],['config','配置'],['raw','源 XML']]:[];
  $('nav').innerHTML=links.map(([k,n])=>button('tab',n,`data-section="${k}" class="${tab===k?'selected':''}"`)).join('');
  $('h2').textContent=available?title():'导入构筑';$('h2').title=available?rawClassTitle():'';
  for(const k of ['xml','save','copy','undo','redo'])$('[data-op='+k+']').disabled=!available||(k==='undo'&&(!undo.length||draft!==null))||(k==='redo'&&(!redo.length||draft!==null));
  const mark=$('#pj-mark');mark.textContent=!available?'仅本机解析':changeMark();mark.className=changed()||stale()?'warn':'teal';
}
let working=null;
async function load(source,name='',role=null){
  const id=++loadId;status('正在本地解码…');
  try{
    const parsed=await codec.decode(source);
    if(!index||!gearIndex){try{
      [index,gearIndex]=await Promise.all(['ninja-index.json','pob-items.json'].map(async f=>{const r=await fetch('/assets/'+f);if(!r.ok)throw Error('index');return r.json()}));
      lookup=new Map(Object.entries(index.nodes).map(([id,n])=>[n[0],{id,n}]));
    }catch{index=null;gearIndex=null}}
    if(loadId!==id)return;
    if(changed()&&!confirm('打开另一份 PoB2 将替换当前编辑内容，继续？'))return status('已保留当前构筑。');
    working=role;orig=parsed;xml=orig.xml;doc=codec.parse(xml);originName=name;undo=[];redo=[];draft=null;selected='';focus='';camera=null;group=Math.max(0,Number(get(build(),'mainSocketGroup')||1)-1);tab='sheet';render();
    if(role){$('[data-op=import]').hidden=true;$('[data-op=close]').textContent='保存并返回';dialog.showModal()}
    status(index?(stale()?'导入成功 · 旧面板已剔除，请在 PoB2 重算。':'导入成功 · 数值来自文件内的 PlayerStat；不含实时模拟。'):'未载入离线索引，仍可查看原始数据。',!index);
  }catch(e){status(e.message,true)}
}
function setXml(text){
  const next=codec.parse(text);if(text!==xml){undo.push(xml);redo=[];if(undo.length>35||undo.reduce((a,b)=>a+b.length,0)>14000000)undo.shift();++loadId}
  xml=text;doc=next;draft=null;status(stale()?'已应用 · 旧面板已剔除，请在 PoB2 重算。':'已应用 · 面板仍为导入快照，导出后请用 PoB2 重新计算。');render();
}
function mutate(fn){try{fn();setXml(codec.serialize(doc))}catch(e){doc=codec.parse(xml);throw e}}
function step(from,to){if(!from.length||draft!==null)return;to.push(xml);xml=from.pop();doc=codec.parse(xml);++loadId;render();status('已切换编辑版本。')}
function invalidateCurrent(){
  const text=changed()?codec.invalidate(xml,true):xml;
  if(text!==xml)setXml(text);
  return xml;
}
function apply(){
  if(draft===null)return;
  if(tab==='items'){
    const it=equipment().catalogue.get(selected);
    if(!it?.text||!/^Rarity:\s*\S+\s*\n[^\n]+/i.test(draft.trim()))throw Error('请保留 Rarity: 稀有度以及物品名。');
    mutate(()=>{const old=it.text.textContent;it.text.textContent=old.match(/^\s*/)[0]+draft.trim()+old.match(/\s*$/)[0]});
  }else setXml(draft);
}
function importView(){main.innerHTML=`<div class="pj-centre"><section class="nj-box"><h2>导入 PoB2 构筑</h2><p>复制 poe.ninja 角色页「Path of Building」代码，或拖入 TXT / XML 文件。不会上传或调用 AI。</p><textarea id="pj-code" class="mono" spellcheck="false" placeholder="粘贴 eN… 开头的代码或 PathOfBuilding2 XML"></textarea><div class="flex"><button data-op="file">选择本地文件</button><span class="fill"></span><button data-op="decode" class="strong">解析构筑 →</button></div><p>来自绿色 Build Planner 按钮的 .build 文件请使用「忍者构筑」。</p></section></div>`}
function itemInfo(item){
  const text=Array.from(item.childNodes).find(n=>[3,4].includes(n.nodeType)&&n.textContent.trim());
  const raw=text?.textContent.trim()||'',lines=raw.split(/\r?\n/).map(l=>l.trim());
  const rarity=lines[0].replace(/^Rarity:\s*/i,'').toUpperCase(),name=lines[1]||'物品 #'+get(item,'id'),base=lines[2]?.includes(':')?'':lines[2]||'';
  let local=rarity==='UNIQUE'?gearIndex?.uniques[key(name)]:null;
  if(!local)local=gearIndex?.bases[key(base||name)];
  if(!local&&rarity==='MAGIC'&&gearIndex){const best=Object.keys(gearIndex.bases).filter(b=>b.length>=7&&key(name).includes(b)).sort((a,b)=>b.length-a.length)[0];local=gearIndex.bases[best]}
  const rawName=local?.[0]||base||name,nm=label('human',rawName,rawName),img=local?.[1];
  return {id:get(item,'id'),item,text,raw,rarity,name,base,nm,icon:img?`<img alt="" src="${esc(img)}">`:'<span>◇</span>'};
}
function equipment(){
  const catalogue=new Map(all('Items > Item').map(x=>[get(x,'id'),itemInfo(x)]));
  const equipped=[...slots(),...sockets()].map(el=>({el,id:get(el,'itemId'),label:slotLabel(get(el,'name'))||'珠宝插槽',rawLabel:get(el,'name')||get(el,'nodeId')}));
  return {catalogue,equipped};
}
function sheet(){
  const {catalogue,equipped}=equipment();const stats=new Map(statList().map(s=>[get(s,'stat'),get(s,'value')]));
  function fmt(k){if(!stats.has(k))return '—';const val=stats.get(k);if(!val||!Number.isFinite(+val))return esc(val);const mult=k==='CritMultiplier'?100:1;return (+val*mult).toLocaleString('en-US',{maximumFractionDigits:2})+(/Resist$|Chance$|CritMultiplier|PhysicalDamageReduction/.test(k)?'%':'')}
  const statLabel=k=>label('stat',k,statNames[k])||'未收录属性';
  const metric=k=>`<div title="原始字段：${esc(k)}"><small>${esc(statLabel(k))}</small><strong>${fmt(k)}</strong></div>`;
  const row=(k,label=statLabel(k))=>`<div class="pj-stat"><span>${esc(label)}</span><b title="原始字段：${esc(k)}；原始值：${esc(stats.get(k))}">${fmt(k)}</b></div>`;
  const positions={'Helmet':'1/3/2/4','Weapon 1':'1/1/4/2','Weapon 2':'1/5/4/6','Body Armour':'2/3/4/4','Gloves':'3/2/5/3','Boots':'3/4/5/5','Amulet':'1/4/2/5','Ring 1':'2/2/3/3','Ring 2':'2/4/3/5','Belt':'4/3/5/4','Flask 1':'5/1/6/2','Flask 2':'5/5/6/6','Charm 1':'5/2/6/3','Charm 2':'5/3/6/4','Charm 3':'5/4/6/5'};
  function tile(id,label,pos=''){
    const it=catalogue.get(id);const hint=it?[it.nm,it.name,it.raw.split('\n').filter(l=>!l.startsWith('Unique ID:')).slice(3).join('\n')].join('\n'):label;
    return button('item',(it?.icon||'')+'<small>'+esc(label)+'</small>',`class="pj-item" style="grid-area:${pos}" data-r="${esc(it?.rarity)}" data-id="${esc(id)}" title="${esc(hint)}" ${it?'':'disabled'}`);
  }
  const weaponSet=get(active('Items','ItemSet','activeItemSet'),'weaponSet')||get(doc.querySelector('Items'),'weaponSet')||'1';
  const tiles=Object.entries(positions).map(([k,pos])=>{const slot=k.startsWith('Weapon ')?k+(weaponSet==='2'?' Swap':weaponSet==='3'?' Set 3':''):k;const s=slots().find(x=>get(x,'name')===slot);return tile(get(s,'itemId'),slotLabel(k),pos)}).join('');
  const jewels=sockets().filter(s=>get(s,'itemId')!=='0').map(s=>tile(get(s,'itemId'),'珠宝插槽')).join('');
  const summary=['TotalDPS','CombinedDPS','TotalEHP','Life'].map(metric).join('');
  const activeGroup=groups()[Number(get(build(),'mainSocketGroup'))-1];
  const attr=['Str','Dex','Int'].map(fmt).join(' / '),res=['FireResist','ColdResist','LightningResist','ChaosResist'].map(fmt).join(' / ');
  const statsRows=['Life','EnergyShield','Mana','Spirit','Armour','Evasion','EffectiveBlockChance'].map(k=>row(k)).join('');
  const damage=['AverageHit','Speed','HitSpeed','CritChance','CritMultiplier','IgniteDPS'].map(k=>row(k)).join('');
  const used=equipped.filter(e=>catalogue.has(e.id)).length;
  const snapshotNote=stale()?'<p class="pj-msg">旧面板已剔除，以下数值需在 PoB2 重算后重新导入。</p>':'';
  main.innerHTML=`${snapshotNote}<div class="pj-summary">${summary}</div><div class="pj-columns"><section class="pj-panel"><div class="flex"><h3 class="fill">装备 · ${used} 个已关联槽位</h3><button data-op="tab" data-section="items">查看词缀 →</button></div><div class="pj-gear">${tiles}</div><p>珠宝 · 已装备的天赋插槽</p><div class="pj-jewels">${jewels}</div><div class="pj-meta"><label>角色等级<input type="number" min="1" max="100" value="${esc(get(build(),'level'))}" id="pj-level"></label><label>天赋记录<input readonly value="${nodeIds().length}"></label><label>技能组<input readonly value="${groups().length}"></label></div><details class="pj-orig"><summary>职业原始 ID</summary><p class="mono">${esc(rawClassTitle()||'未指定')}</p></details></section>
  <section class="pj-panel"><h3>${esc(classLabel(get(build(),'className'))||'未指定职业')} · ${esc(classLabel(get(build(),'ascendClassName'))||'未选择升华')}</h3><div class="pj-stat">力 / 敏 / 智<b>${attr}</b></div>${statsRows}<div class="pj-stat">火 / 冰 / 电 / 混沌<b class="teal">${res}</b></div><h3 title="${esc(rawClassTitle())}">主技能组 · ${esc(activeGroup?groupName(activeGroup):'—')}</h3>${damage}<p class="pj-msg">伤害对应 PoB 选中的主动效果，不一定是技能组的第一颗宝石。</p><button data-op="tab" data-section="stats">查看全部 ${stats.size} 项属性</button></section></div>`;
  $('#pj-level').onchange=e=>{const v=Number(e.target.value);if(!Number.isInteger(v)||v<1||v>100){status('角色等级应为 1–100。',true);e.target.value=get(build(),'level');return}mutate(()=>{build().setAttribute('level',v);build().setAttribute('characterLevelAutoMode','false')})};
}
function itemsView(){
  const {catalogue,equipped}=equipment(), rows=[...catalogue.values()];
  const refs=id=>equipped.filter(e=>e.id===id).map(e=>e.label).join(' / ')||'未装备';
  if(!catalogue.has(selected))selected=equipped.find(x=>catalogue.has(x.id))?.id||rows[0]?.id;
  const it=catalogue.get(selected);if(!it){main.innerHTML='<p>文件没有物品记录。</p>';return}
  const list=rows.map(x=>button('item',`<span class="pj-item gem" data-r="${esc(x.rarity)}">${x.icon}</span><span class="fill"><small>${esc(refs(x.id))}</small>${esc(x.nm)}</span>`,`class="slot ${selected===x.id?'selected':''}" data-id="${esc(x.id)}" title="${esc(x.name+' / '+x.id)}"`)).join('');
  const fields=equipped.map((e,i)=>`<option value="${i}" title="${esc(e.rawLabel)}">${esc(e.label)} · ${esc(catalogue.get(e.id)?.nm||'—')}</option>`).join('');
  const start=equipped.findIndex(e=>e.id===selected);
  const readable=it.raw.split(/\r?\n/).slice(2).map(line=>line.trim()).filter(line=>line&&line!==it.base&&!/^(?:Unique ID|Source|Implicits):|^[-=]+$/.test(line)).map(line=>BuildHints.current?BuildHints.line(BuildHints.current.describe(line)):esc(label('mod',line,line))).join('<br>');
  main.innerHTML=`<div class="pj-layout"><section><h3 class="pj-list-title">物品库 · ${rows.length}</h3>${list}</section><section class="pj-panel"><h3 title="${esc(it.name)}">${esc(it.nm)}</h3><p>${esc(label('human',it.base,it.base))}　${esc(rarityLabel(it.rarity))}</p><details class="pj-orig"><summary>可读词缀与高级详情</summary><div class="pj-readable">${readable||'<p>无词缀文本</p>'}</div><p class="mono">原始物品名：${esc(it.name)}<br>物品 ID：${esc(it.id)}<br>原始基底：${esc(it.base)}</p></details><div class="bar pj-controls"><select id="pj-slot" style="max-width:100%;flex:1">${fields}</select><button data-op="equip">装备至此槽</button><button data-op="unequip">清空此槽</button></div><p>PoB 原始物品文本 · 词缀、品质、符文等按原文编辑</p><textarea id="pj-itemtext" class="pj-text" spellcheck="false"></textarea><div class="flex"><button data-op="apply-item" class="strong">应用物品修改</button><button data-op="reset-text">放弃文本修改</button></div><p class="pj-msg">装备操作只改槽位引用，不会自动校验适用部位或重建装备授予的技能。物品内部 ModRange 节点保留；增删词缀后请在 PoB2 核对。</p></section></div>`;
  $('#pj-slot').selectedIndex=Math.max(0,start);const ed=$('#pj-itemtext');ed.value=it.raw;ed.oninput=()=>{draft=ed.value===it.raw?null:ed.value;nav();status('物品修改待应用。切换视图和导出时将自动应用。')};
  $('.slot.selected')?.scrollIntoView({block:'nearest'});
}
function skillView(){
  const arr=groups();if(!arr.length){main.textContent='此文件没有技能组。';return}
  if(!arr[group])group=0;
  const cur=arr[group], list=arr.map((s,i)=>{
    const mark=Number(get(build(),'mainSocketGroup'))===i+1?'主组 · ':'';
    return button('group',`<span>${i+1}</span><span class="fill">${esc(groupName(s))}<small>${mark}${all('Gem',s).length} 条宝石记录</small></span>`,`class="slot ${i===group?'selected':''}" data-i="${i}" title="${esc(get(s,'label')||get(s,'slot'))}"`)
  }).join('');
  const gs=all('Gem',cur), gemRows=gs.map((g,i)=>{
    const icon=indexOfGem(g)?.[3];const pic=icon?`<img class="gem" src="/skill-icons/${encodeURIComponent(icon)}" alt="">`:'<span class="gem">◇</span>';
    const corrupted=get(g,'corrupted')==='true'?' · 已腐化':'';
    const hint=BuildHints.current?BuildHints.attrs(BuildHints.current.skill(get(g,'gemId'),get(g,'nameSpec')||get(g,'skillId'),get(g,'level'),get(g,'quality')),true):'';
    return `<div class="pj-gemrow" data-i="${i}">${pic}<span class="bd-explain"${hint}>${esc(gemName(g))}<small>${corrupted||'　'}</small></span><label>等级<input data-field="level" type="number" min="1" max="100" value="${esc(get(g,'level'))}"></label><label>品质 %<input data-field="quality" type="number" min="0" max="100" value="${esc(get(g,'quality'))}"></label><label>启用 <input data-field="enabled" type="checkbox" ${get(g,'enabled')==='false'?'':'checked'}></label></div>`;
  }).join('');
  const gemDetails=gs.map(g=>`<li><b>${esc(gemName(g))}</b>：<span class="mono">${esc(get(g,'nameSpec')||get(g,'skillId'))} / ${esc(get(g,'gemId'))}</span></li>`).join('');
  main.innerHTML=`<div class="pj-layout"><section>${list}</section><section class="pj-panel"><div class="bar"><h3 class="fill" title="${esc(get(cur,'label'))}">${esc(groupName(cur))}</h3><button data-op="primary">设为主技能组</button></div><p>${esc(label('human',get(cur,'source'),get(cur,'source'))||'未记录来源')}</p><p>主动效果序号：${esc(get(cur,'mainActiveSkill')||'—')} · 序号不等于宝石位置</p>${gemRows}<details class="pj-orig"><summary>技能原始 ID 与来源</summary><p class="mono">技能组槽位：${esc(get(cur,'slot'))}<br>技能来源：${esc(get(cur,'source'))}</p><ul class="pj-readable">${gemDetails||'<li>无宝石记录</li>'}</ul></details><div class="pj-msg">技能来自装备或天赋时，等级可能由来源决定。修改后请在 PoB2 复核。</div></section></div>`;
  $('.slot.selected')?.scrollIntoView({block:'nearest'});
  main.querySelectorAll('[data-field]').forEach(el=>el.onchange=()=>{
    const gem=gs[Number(el.closest('[data-i]').dataset.i)];
    if(el.type==='number'&&(!el.value||!el.checkValidity())){el.value=get(gem,el.dataset.field);status('请输入有效的整数等级或品质。',true);return}
    mutate(()=>gem.setAttribute(el.dataset.field,el.type==='checkbox'?String(el.checked):el.value));
  });
}
function statsView(){
  const note=stale()?'<p class="pj-msg">旧面板已剔除，请在 PoB2 重算后重新导入。</p>':'';
  main.innerHTML=`<div class="bar"><strong>导入时的 ${statList().length} 项属性</strong><input placeholder="搜索中文名称" id="pj-search"></div>${note}<div class="pj-stats"></div>`;
  const search=$('#pj-search');(search.oninput=()=>{
    $('.pj-stats').innerHTML=statList().map(s=>{const k=get(s,'stat'),name=label('stat',k,statNames[k])||'未收录属性';
      if(!(k+name).toLowerCase().includes(search.value.toLowerCase()))return '';
      return `<div class="pj-stat" title="原始字段：${esc(k)}"><span>${esc(name)}</span><b>${esc(get(s,'value'))}</b></div>`}).join('');
  })();
}
function configView(){
  const entries=all(':scope > Input',active('Config','ConfigSet','activeConfigSet'));
  main.innerHTML='<h3>当前配置 · '+entries.length+' 项</h3><p>此处为实际 Input，默认占位值、备注与其他方案可在源 XML 查看。</p>'+entries.map((e,i)=>{
    const k=['boolean','number','string'].find(key=>e.hasAttribute(key));if(!k)return '';
    const value=get(e,k),field=k==='boolean'?`<input type="checkbox" ${value==='true'?'checked':''}>`:`<input type="${k==='number'?'number':'text'}" step="any" value="${esc(value)}">`;
    return `<label class="pj-config" data-i="${i}" data-key="${k}" title="原始配置：${esc(get(e,'name'))}"><span>${esc(label('config',get(e,'name'),get(e,'name')))}</span>${field}</label>`;
  }).join('');
  main.querySelectorAll('.pj-config input').forEach(el=>el.onchange=()=>{const {i,key}=el.parentElement.dataset;if(key==='number'&&!el.value){el.value=get(entries[i],key);return}mutate(()=>entries[i].setAttribute(key,key==='boolean'?String(el.checked):el.value))});
}
function treeView(){
  const version=get(spec(),'treeVersion')||'0_1';
  if(version!=='1_0'){
    main.innerHTML='<h3>原版天赋树 · '+esc(version)+'</h3><p>当前图谱版本不匹配，以下仅展示原始节点编号。</p><pre>'+esc(nodeIds().join(', '))+'</pre>';
    return;
  }
  const ids=[...new Set(nodeIds())], set=new Set(ids),known=ids.filter(id=>lookup.has(id)), socketsById=new Map(sockets().map(s=>[get(s,'nodeId'),get(s,'itemId')])), {catalogue}=equipment();
  const attrs=new Map();for(const e of all('AttributeOverride',spec()))for(const [k,name] of [['dexNodes','敏捷'],['strNodes','力量'],['intNodes','智慧']])for(const id of get(e,k).split(','))attrs.set(id,name);
  if(!set.has(focus))focus=known[0]||ids[0];
  main.innerHTML=`<div class="pj-tree"><div class="map"><canvas></canvas><aside><button id="pj-fit">适应构筑</button><button id="pj-in">＋</button><button id="pj-out">−</button></aside><div class="legend">${known.length} / ${ids.length} 条已定位 · 金色 已选 · 青色 珠宝 · 滚轮缩放</div></div><section class="mapinfo"><div id="pj-node" class="nj-box"></div><input id="pj-finder" placeholder="搜索已选天赋或效果"><div id="pj-results"></div></section></div>`;
  const name=id=>lookup.get(id)?.n[1]||label('quest',id,id), canvas=$('canvas'),ctx=canvas.getContext('2d');let hits=[],drag;
  const readableStats=id=>(lookup.get(id)?.n[3]||[]).map(s=>label('stat',s,s));
  function details(){const n=lookup.get(focus)?.n;const jewel=catalogue.get(socketsById.get(focus));$('#pj-node').innerHTML=`<h3>${esc(name(focus))}</h3><p>${esc(label('stat',n?.[2]||'',n?.[2]||'未收录天赋'))}　${esc(attrs.get(focus))}</p><p>${esc(readableStats(focus).join(' · '))}</p><details class="pj-orig"><summary>天赋原始编号与效果</summary><p class="mono">节点 ID：${esc(focus)}</p><p>${esc(n?.[3].join(' · '))}</p></details>`+(jewel?button('item',esc(jewel.nm),`data-id="${esc(jewel.id)}"`):'')}
  const finder=$('#pj-finder');(finder.oninput=()=>{$('#pj-results').innerHTML=ids.filter(id=>[id,name(id),readableStats(id).join(' '),attrs.get(id)].join(' ').toLowerCase().includes(finder.value.trim().toLowerCase())).map(id=>button('focus',esc(name(id)),`class="slot" data-id="${esc(id)}" title="节点 ID：${esc(id)}"`)).join('')})();
  function draw(){
    const w=canvas.clientWidth,h=canvas.clientHeight;if(!w||!h)return;
    const res=Math.min(2,devicePixelRatio||1);canvas.width=w*res;canvas.height=h*res;ctx.scale(res,res);
    if(!known.length)return;
    if(!camera){const xs=known.map(i=>lookup.get(i).n[5]),ys=known.map(i=>lookup.get(i).n[6]),x=Math.min(...xs),y=Math.min(...ys),dx=Math.max(...xs)-x,dy=Math.max(...ys)-y;camera={x:x+dx/2,y:y+dy/2,z:Math.min((w-60)/Math.max(dx,900),(h-96)/Math.max(dy,900))}}
    const xy=n=>[(n[5]-camera.x)*camera.z+w/2,(n[6]-camera.y)*camera.z+h/2];hits=[];
    const lines=[new Path2D(),new Path2D()];for(const [id,{n}] of lookup){const [x,y]=xy(n);if(x< -20||y< -20||x>w+20||y>h+20)continue;const on=set.has(id);hits.push({id,x,y,on});for(const num of n[7]){const other=lookup.get(num);if(!other)continue;const path=lines[+(on&&set.has(num))];path.moveTo(x,y);path.lineTo(...xy(other.n))}}
    ctx.strokeStyle='#303a44';ctx.lineWidth=.7;ctx.stroke(lines[0]);ctx.strokeStyle='#c59a50';ctx.lineWidth=2;ctx.stroke(lines[1]);
    hits.sort((a,b)=>Number(a.on)-Number(b.on));for(const {id,x,y,on} of hits){ctx.beginPath();ctx.arc(x,y,on?4:1.9,0,Math.PI*2);ctx.fillStyle=socketsById.has(id)?'#62ccbe':on?'#ebc47c':'#3c4956';ctx.fill();if(id===focus){ctx.beginPath();ctx.arc(x,y,9,0,Math.PI*2);ctx.strokeStyle='white';ctx.stroke()}}
  }
  $('#pj-results').onclick=e=>{const b=e.target.closest('button');if(!b)return;focus=b.dataset.id;const n=lookup.get(focus)?.n;if(n)camera={x:n[5],y:n[6],z:.15};draw();details()};
  function zoom(k){if(camera){camera.z=Math.max(.004,Math.min(1,camera.z*k));draw()}}
  $('#pj-in').onclick=()=>zoom(1.4);$('#pj-out').onclick=()=>zoom(1/1.4);$('#pj-fit').onclick=()=>{camera=null;draw()};
  canvas.onwheel=e=>{e.preventDefault();zoom(e.deltaY<0?1.2:1/1.2)};
  canvas.onpointerdown=e=>{if(!camera)return;canvas.setPointerCapture(e.pointerId);drag={x:e.offsetX,y:e.offsetY,cx:camera.x,cy:camera.y}};
  canvas.onpointermove=e=>{if(!drag)return;camera.x=drag.cx+(drag.x-e.offsetX)/camera.z;camera.y=drag.cy+(drag.y-e.offsetY)/camera.z;draw()};
  canvas.onpointerup=e=>{if(drag&&Math.hypot(drag.x-e.offsetX,drag.y-e.offsetY)<5){let dist=13;for(const a of hits){const d=Math.hypot(a.x-e.offsetX,a.y-e.offsetY);if(a.on&&d<dist){dist=d;focus=a.id}}draw();details()}drag=null};canvas.onpointercancel=()=>drag=null;
  const obs=new ResizeObserver(draw);obs.observe(canvas);cleanup=()=>obs.disconnect();draw();details();
}
function rawView(){
  main.innerHTML=`<div class="bar"><span class="fill">完整 PoB2 XML · 包括全部方案与额外配置</span><button data-op="reset-text">放弃文本修改</button><button class="strong" data-op="apply-xml">校验并应用</button></div><textarea class="raw" spellcheck="false" aria-label="完整 XML"></textarea>`;
  const ed=$('.raw');ed.value=xml;ed.oninput=()=>{draft=ed.value===xml?null:ed.value;nav();status('编辑源 XML 时请保持物品引用和天赋 URL 一致。')};
}
function render(){
  cleanup();cleanup=()=>{};nav();main.scrollTop=0;
  ({import:importView,sheet,items:itemsView,skills:skillView,stats:statsView,config:configView,tree:treeView,raw:rawView})[tab]();
}
async function save(mode){
  apply();const text=invalidateCurrent();
  const data=mode==='xml'?text:(text===orig.xml&&orig.code?orig.code:await codec.encode(text));
  if(mode==='copy'){
    try{await navigator.clipboard.writeText(data);status(stale()?'PoB2 代码已复制；旧面板已剔除，请在 PoB2 重算。':'PoB2 代码已复制。可在 Path of Building 2 中导入。');return}
    catch{status('无法访问剪贴板，已改为下载代码文件。')}
  }
  const a=document.createElement('a');a.download=(originName||title()||'PoB2').replace(/\.(xml|txt|pob2?)$/i,'').replace(/[\\/:*?"<>|]/g,'_').slice(0,125)+' - 导出.'+(mode==='xml'?'xml':'txt');
  a.href=URL.createObjectURL(new Blob([data],{type:'application/octet-stream'}));dialog.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(a.href),30000);
  status('已发起下载：'+a.download+(stale()?'。旧面板已剔除，导入后请重算。':'。请保留副本。'));
}
async function operate(b){
  const op=b.dataset.op;
  if(op==='close'){
    if(working){apply();const text=invalidateCurrent();if(text!==orig.xml)window.BuildCenter.update(working,text);orig={xml:text,code:''};working=null}
    dialog.close();return
  }
  if(op==='decode')return load($('#pj-code').value);
  if(op==='file')return file.click();
  if(op==='undo')return step(undo,redo);
  if(op==='redo')return step(redo,undo);
  if(op==='reset-text'){draft=null;render();status('已放弃未应用的文本修改。');return}
  if(['save','copy','xml'].includes(op))return save(op);
  if(op==='focus')return;
  const slotIndex=$('#pj-slot')?.selectedIndex;
  apply();
  if(op==='apply-item'||op==='apply-xml'){status(stale()?'已校验并应用 · 旧面板已剔除，请在 PoB2 重算。':'已校验并应用。面板数值需在 PoB2 重算。');return}
  if(op==='import'){tab='import';render();return}
  if(!doc)return;
  if(op==='tab'){tab=b.dataset.section;render()}
  if(op==='item'){selected=b.dataset.id;tab='items';render()}
  if(op==='group'){group=Number(b.dataset.i);render()}
  if(op==='primary')mutate(()=>{build().setAttribute('mainSocketGroup',group+1);doc.querySelector('Calcs > Input[name="skill_number"]')?.setAttribute('number',group+1)});
  if(op==='equip'||op==='unequip'){
    const slot=equipment().equipped[slotIndex];if(!slot)throw Error('当前没有可编辑的槽位。');
    mutate(()=>slot.el.setAttribute('itemId',op==='equip'?selected:'0'));
  }
}
async function openFile(f){
  if(!f)return;
  if(f.size>12*1024*1024)return status('文件超过 12 MiB。',true);
  try{await load(new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(await f.arrayBuffer()),f.name)}catch(e){status(e.message,true)}
}
file.onchange=()=>{const f=file.files[0];file.value='';openFile(f)};
dialog.onclick=e=>{const b=e.target.closest('button[data-op]');if(b)operate(b).catch(e=>status(e.message,true))};
dialog.onkeydown=e=>e.stopPropagation();dialog.ondragover=e=>{if(e.dataTransfer.types.includes('Files'))e.preventDefault()};
dialog.ondrop=e=>{if(e.dataTransfer.files.length){e.preventDefault();openFile(e.dataTransfer.files[0])}};
dialog.onclose=()=>{cleanup();cleanup=()=>{}};
dialog.oncancel=e=>{if(working){e.preventDefault();operate($('[data-op=close]')).catch(err=>status(err.message,true))}};
dialog.addEventListener('drop',e=>{if(working){e.preventDefault();e.stopImmediatePropagation();status('请回构筑中心导入其他角色。',true)}},true);
window.openPob2=()=>window.BuildCenter.open();
window.editPobRole=role=>load(role.payload,role.filename,role);
document.addEventListener('click',e=>{if(e.target.closest('[data-pob-open]'))window.openPob2()});
window.addEventListener('beforeunload',e=>{if(changed()){e.preventDefault();e.returnValue=''}});
})();
