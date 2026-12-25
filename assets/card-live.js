// The visible card and all its controls refer to one revision. XML stays local.
(()=>{
'use strict';
const view=document.getElementById('view-bdcards'),q=s=>view.querySelector(s),H=BuildCenter,L=BuildLab,lib=BuildLibrary;
const slots={Weapon:'Weapon 1',Offhand:'Weapon 2',Weapon2:'Weapon 1 Swap',Offhand2:'Weapon 2 Swap',Helm:'Helmet',BodyArmour:'Body Armour',Ring:'Ring 1',Ring2:'Ring 2',Ring3:'Ring 3',Gloves:'Gloves',Boots:'Boots',Amulet:'Amulet',Belt:'Belt'};
let session=null,epoch=0,job=null;
const active=()=>!!session,visible=()=>active()&&view.classList.contains('active');
const ready=()=>visible()&&session.doc===H.current()&&!job;
function notice(text,bad=false){const n=q('.live-notice');if(n){n.textContent=text;n.dataset.tone=bad?'error':'success'}}
function reset(){++epoch;job?.abort();job=null;session=null;document.querySelector('#bd-picker.live-picker[open]')?.close();view.removeAttribute('aria-busy');view.classList.remove('live');document.getElementById('bc-role-badge').hidden=true}
function detach(){reset();H.release()}
function button(op,text,disabled=false){return '<button type="button" data-live="'+op+'" '+(disabled?'disabled':'')+'>'+text+'</button>'}
function controls(d){
  const fresh=d.id.startsWith('source:'),draft=d.id.startsWith('draft:'),h=lib.logFor(d);
  const head=q('.bd-topbar');if(!head)return;
  let actions=q('.live-actions');if(!actions){actions=document.createElement('div');actions.className='live-actions';head.append(actions)}
  const state=draft?'AI 草稿':fresh?'首次修改自动存为副本':lib.status().pending?'保存中…':'本机副本 · 自动保存';
  actions.innerHTML='<button data-desk="profile">角色设置</button><button data-desk="config">战斗配置</button>'+
    (draft?button('save','另存角色')+button('return','返回角色'):button('undo','撤销',!h.past.length)+button('redo','重做',!h.future.length)+'<button data-desk="history" '+(fresh?'disabled':'')+'>历史</button>')+
    '<button data-desk="export">导出</button>'+button('compare','对比')+button('setup','组件')+
    '<label><input type="checkbox" id="live-share" '+(H.share()?'checked':'')+'>聊天引用</label><span class="live-state">'+state+'</span>';
  const badge=document.getElementById('bc-role-badge');badge.hidden=!visible();badge.textContent=(draft?'草稿 · ':'')+(d.alias||d.metadata.name||session.card.snapshot.character.name||'当前构筑')+(H.share()?' · 聊天可引用':' · 不随聊天发送');
  const section=q('.live-lab');section.innerHTML=H.desk().damagePanel(d)+L.bar(d);
  const menu=section.querySelector('[data-bc-menu]');if(menu)menu.outerHTML=L.options(d).replace('<small>实算选项</small>','');
  if(H.linked()?.id===d.id)section.insertAdjacentHTML('beforeend',button('back','写回规划器加点'));
}
function verified(d){const report=L.view(d);return report&&!report.discrepancies?.length?report.baseline.stats:null}
function paint(s,d){
  const top=s.doc?view.scrollTop:0,old=s.doc?BD_CARDS.treeView:null,stats=verified(d);
  const snap={...s.snapshot,character:{...s.snapshot.character},stats:{...s.snapshot.stats}};
  snap.character.name=d.alias||d.metadata.name||snap.character.name||d.filename;
  if(d.edited||d.id.startsWith('draft:'))snap.source_label=d.id.startsWith('draft:')?'AI 草稿':'本机编辑副本';
  if(stats){
    const keys={life:'Life',energy_shield:'EnergyShield',mana:'Mana',spirit:'Spirit',strength:'Str',dexterity:'Dex',intelligence:'Int',armour:'Armour',evasion:'Evasion',fire_res:'FireResist',cold_res:'ColdResist',lightning_res:'LightningResist',chaos_res:'ChaosResist',ehp:'TotalEHP',dps:'CombinedDPS',block_chance:'BlockChance'};
    for(const [field,k] of Object.entries(keys))if(Number.isFinite(stats[k]))snap.stats[field]=Math.round(stats[k]*100)/100;
  }
  try{snap.tree_build=H.planner(d)}catch{/* Older trees remain viewable. */}
  const rec={...s.card,snapshot:snap};BD_CARDS.active=rec;
  view.classList.add('live');s.doc=d;s.stats=stats;H.desk().select(d);renderBdCardDetail(rec,true);
  q('.bd-hero').insertAdjacentHTML('afterend','<div class="live-lab"></div><div role="status" class="live-notice"></div>');
  controls(d);
  if(!stats&&!Object.keys(d.statsSnapshot).length){
    q('#bd-sec-stats .bd-stats-grid').innerHTML='<span class="bd-panel-hint">'+(q('.live-lab [data-lab="setup"]')?'安装离线引擎后即可计算。':'尚无当前数值，请点击「计算DPS」。')+'</span>';
    view.querySelectorAll('.bd-hero-attr .v').forEach(n=>n.textContent='—');
  }
  const skill=q('#bd-sec-skills');skill.innerHTML=H.desk().skillPanel(d,true);
  skill.querySelectorAll('.bd-skill').forEach(n=>n.classList.add('bd-skill-card'));
  skill.querySelectorAll('.bd-actions').forEach(n=>n.classList.add('live-gem-actions'));
  for(const el of view.querySelectorAll('[data-live-slot]')){
    const slot=el.dataset.liveSlot;el.tabIndex=0;el.setAttribute('role','button');el.setAttribute('aria-label','更换 '+BuildLabels.slot(slot));
    if(d.equipment.slots.some(x=>x.slot===slot)||slot.startsWith('socket:'))el.insertAdjacentHTML('beforeend','<button type="button" class="live-change" data-roll>词缀</button>');
  }
  const extras=[...BuildDraft.slots.filter(x=>/^(Charm|Flask)/.test(x)),...d.equipment.sockets.map(x=>'socket:'+x.nodeId)].filter(x=>!view.querySelector('[data-live-slot="'+CSS.escape(x)+'"]'));
  q('.bd-doll-stage').insertAdjacentHTML('afterend','<div class="live-extras">'+extras.map(x=>'<button class="bd-tb-btn" data-live-extra="'+escAttr(x)+'">'+escHtml(x.startsWith('socket:')?'珠宝 '+x.slice(7):BuildLabels.slot(x))+'</button>').join('')+'</div>');
  view.scrollTop=top;
  if(old)queueMicrotask(()=>{if(session!==s||s.doc!==d||!BD_CARDS.treeView)return;const tv=BD_CARDS.treeView;for(const k of ['scale','tx','ty','mode','showBg','selectedId'])tv[k]=old[k];bdSetTreeMode(tv.mode);drawBdStarMap()});
  if(lib.status().problem)notice(lib.status().problem,true);
  if(lib.status().rescue)q('.live-notice').insertAdjacentHTML('beforeend',button('recover','下载未保存副本'));
}
async function refresh(){
  const s=session;if(!s)return;
  const d=H.current();if(!d||d.source!=='pob2'){detach();BD_CARDS.active=null;await ensureBdCardsLoaded(true);return}
  if(s.doc===d&&s.lang===ACTIVE_LANG&&!job){if(verified(d)===s.stats)controls(d);else paint(s,d);return}
  if(s.next===d&&s.lang===ACTIVE_LANG&&job)return s.promise;
  job?.abort();const controller=new AbortController();job=controller;s.next=d;s.lang=ACTIVE_LANG;
  view.setAttribute('aria-busy','true');
  s.promise=(async()=>{
    try{
      if(!s.snapshot||s.payload!==d.payload||s.projectedLang!==s.lang){
        const resp=await fetch('/api/build/project',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({xml:d.payload,lang:s.lang==='us'?'en':'zh'}),signal:controller.signal});
        const data=await resp.json();if(!resp.ok)throw Error(data.error||'无法显示构筑');
        if(session!==s||job!==controller||H.current()!==d)return;
        s.snapshot=data.snapshot;s.payload=d.payload;s.projectedLang=s.lang;
      }
      paint(s,d);
    }catch(e){if(e.name!=='AbortError'&&session===s){s.doc=null;view.innerHTML='<div class="bd-shell"><button class="btn" data-live="retry">重试载入</button><button class="btn" onclick="ensureBdCardsLoaded(true)">返回列表</button><div class="live-notice" data-tone="error">'+escHtml(e.message)+'</div></div>'}}
    finally{if(job===controller){job=null;view.removeAttribute('aria-busy')}}
  })();return s.promise;
}
async function load(card){
  detach();const ticket=epoch;BD_CARDS.active=card;
  if(!card.source_pob_code){renderBdCardDetail(card);return}
  view.innerHTML='<div class="bd-shell">正在载入构筑…</div>';
  try{
    const d=await H.openCard(card,()=>ticket===epoch);if(ticket!==epoch||!d)return;
    const original=d.id.startsWith('source:');
    const ctx=await H.resources();if(ticket!==epoch)return;
    session={card,snapshot:original?card.snapshot:null,payload:original?d.payload:null,projectedLang:ACTIVE_LANG,graph:ctx.graph};
    await refresh();
  }catch(e){if(ticket===epoch){detach();renderBdCardDetail(card);q('.bd-shell').insertAdjacentHTML('afterbegin','<p>仅查看快照 · '+escHtml(e.message)+'</p>')}}
}
async function showRole(id){
  reset();const ticket=epoch;const ctx=await H.resources();if(ticket!==epoch)return;
  if(id)H.activate(id);
  const d=H.current();if(!d||d.source!=='pob2')return H.open();
  session={card:{snapshot:{character:{name:d.metadata.name||d.filename}}},graph:ctx.graph};BD_CARDS.weaponSet=d.equipment.weaponSet||1;
  ++bdViewRequest;ensureBdLumenAssets();switchMobilePane('atlas');
  await switchLeftTab('bdcards');
}
function changeNode(id,mode){
  if(!ready())return;
  const d=session.doc;
  try{if(mode==='diff')throw Error('请先选择要修改的武器套。');H.update(d,CardPassive.toggle(d,session.graph,id,mode))}
  catch(e){notice(e.message,true);treeToast(e.message)}
}
function edit(slot,op,line){if(!ready())return;AffixTip.close();H.desk().gearAction(session.doc,slot,op,line)}
view.addEventListener('keydown',e=>{if(e.target.matches('[data-live-slot]')&&['Enter',' '].includes(e.key)){e.preventDefault();e.target.click()}});
view.addEventListener('change',e=>{if(e.target.id==='live-share')H.setShare(e.target.checked)});
view.addEventListener('click',async e=>{
  if(!session)return;
  const el=e.target.closest('[data-live-slot],[data-live-extra]'),op=e.target.closest('[data-live]')?.dataset.live;
  if(op==='retry')return refresh();
  if(!ready())return;
  const d=session.doc;
  try{
    if(el){e.stopPropagation();return edit(el.dataset.liveSlot||el.dataset.liveExtra,e.target.closest('[data-roll]')?'custom':'choose')}
    if(op==='undo'||op==='redo')lib.restore(d,op,(await H.resources()).derive);
    if(op==='compare')H.desk().compare(d);
    if(op==='recover')document.querySelector('#build-center [data-bc=recover]').click();
    if(op==='setup')document.querySelector('#build-center [data-lab=setup]').click();
    if(op==='save')await H.saveDraft();
    if(op==='return'){detach();if(lib.load())await showRole();else await ensureBdCardsLoaded(true)}
    if(op==='tree')await H.syncTree(d);
    if(op==='back')H.writeTree(d);
  }catch(error){notice(error.message,true)}
});
window.addEventListener('p2f-library-committed',()=>{if(ready())controls(session.doc)});
function repaint(){if(!ready())return refresh();session.card.note=BD_CARDS.active.note;paint(session,session.doc)}
window.CardLive=Object.freeze({active,visible,ready,load,reset,detach,refresh,repaint,showRole,notice,changeNode,edit,slot:key=>slots[key]});
})();
