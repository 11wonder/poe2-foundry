(() => {
'use strict';
const M=window.P2FBuildModel, N=window.NinjaCodec, P=window.PobCodec, esc=escAttr;
const root=document.createElement('dialog');root.id='build-center';root.className='nj';
root.setAttribute('aria-label','构筑中心');
root.innerHTML=`<header class="nj-head"><button data-bc="close">← 卡片</button><div class="title"><h2>构筑库</h2></div><button data-bc="import">导入构筑</button><button class="strong" data-bc="new">＋ 新建构筑</button></header>
<div class="bc-body"><aside><h3>本地角色 <small id="bc-count"></small></h3><div id="bc-roles"></div><div class="bc-library"><button data-bc-menu="library" aria-expanded="false">角色库管理 <span aria-hidden="true">▾</span></button><button data-lab="setup">离线组件</button><button class="strong bc-engine-install" data-lab="install-engine" hidden>安装离线数据模拟引擎</button><button data-bc="recover" hidden>下载未保存副本</button><input type="file" id="bc-backup" accept=".json" hidden></div></aside><div class="nj-main">
<section class="nj-box" id="bc-import" hidden><div class="flex"><h3 class="fill">导入构筑</h3><button data-bc="hideImport">收起</button></div><p>将文件拖到这里，或粘贴忍者网 .build、PoB2 分享码 / XML、P2F 天赋 JSON。每次导入另存为新角色。</p>
<input hidden id="bc-file" type="file" accept=".build,.txt,.xml,.pob,.pob2,.json"><textarea id="bc-code" spellcheck="false" placeholder="也可以在此粘贴构筑代码、XML 或 JSON"></textarea><div class="flex"><button data-bc="file">选择文件</button><button class="strong" data-bc="parse">导入粘贴内容</button></div></section>
<p class="bc-risk" id="bc-rescue-notice" role="status" hidden></p><section id="bc-volumes" class="nj-box" hidden></section>
<div id="bc-summary"></div></div></div><div id="bc-actions-menu" class="bc-actions-menu" popover="auto" aria-label="构筑操作"></div><footer class="nj-foot" role="status"></footer>`;
const pane=document.getElementById('view-build');pane.append(root);
const draftBar=document.createElement('div');draftBar.id='bc-draft-bar';draftBar.hidden=true;
draftBar.innerHTML='<span>AI 草稿 · 未加入角色库</span><button data-bc="leave-draft">返回角色</button><button class="strong" data-bc="save-draft">另存角色</button>';
root.querySelector('header').after(draftBar);
const $=s=>root.querySelector(s),file=$('#bc-file'),code=$('#bc-code'),summary=$('#bc-summary');
$('#bc-backup').multiple=true;
let graph,index,ready,linked=null,busy=false,desk,resources;
let preview=null;
let source=null;
const current=()=>preview?.doc||source||M.load();
function leaveDraft(){
  if(!preview)return;
  preview=null;linked=null;BuildLab.cancel();render();say('已返回角色库。可从聊天卡片重新打开草稿。');
}
function previewDraft(session){
  if(!session.host.isConnected)return;
  CardLive.reset();
  const changed=preview!==session;
  source=null;preview=session;BuildLab.cancel();render();
  if(changed)$('.nj-main').scrollTop=0;
  say('正在编辑聊天草稿，未覆盖本地角色。');
  return CardLive.showRole();
}
const SHARE_PREF='p2f.build.chat-reference';
let share=false;
try{share=localStorage.getItem(SHARE_PREF)==='on'}catch{}
const menu=$('#bc-actions-menu');
let menuTrigger=null;
function closeMenu(restore=false){
  if(menu.matches(':popover-open'))menu.hidePopover();
  if(restore&&menuTrigger?.isConnected)menuTrigger.focus({preventScroll:true});
  menuTrigger?.setAttribute('aria-expanded','false');menuTrigger=null;
}
menu.addEventListener('toggle',e=>{if(e.newState==='closed'&&!menu.matches(':popover-open'))closeMenu()});
function showMenu(trigger){
  if(menuTrigger===trigger&&menu.matches(':popover-open')){closeMenu(true);return}
  closeMenu();
  const group=trigger.dataset.bcMenu;
  const role=M.list().find(r=>r.id===trigger.dataset.id),active=current();
  const item=(op,label,id='',cls='')=>'<button type="button" data-bc="'+op+'"'+(id?' data-id="'+esc(id)+'"':'')+' class="'+cls+'">'+label+'</button>';
  if(group==='role'&&role){
    menu.innerHTML='<small>'+esc(roleName(role))+'</small>'+item('rename','重命名',role.id)+item('duplicate','复制构筑',role.id)+
      (role.id===active?.id&&role.payload&&role.tree?'<button type="button" data-desk="history">版本历史</button>'+item('active',role.source==='passive-build'?'编辑天赋':'高级编辑',role.id):'')+
      '<hr>'+item('delete','删除构筑…',role.id,'bc-danger');
  }else if(group==='library')menu.innerHTML='<small>角色库管理</small>'+item('backup','备份角色库')+item('restore','恢复备份')+
    (BuildLibrary.status().rescue?'<hr>'+item('discard-recovery','清理未保存副本…','','bc-danger'):'');
  else if(group==='calculation'&&active?.source==='pob2')menu.innerHTML=BuildLab.options(active);
  else return;
  menuTrigger=trigger;trigger.setAttribute('aria-expanded','true');
  menu.showPopover({source:trigger});
  const box=trigger.getBoundingClientRect(),gap=6,pad=8;
  const width=menu.offsetWidth,height=menu.offsetHeight;
  const y=box.bottom+gap+height<=innerHeight-pad?box.bottom+gap:box.top-gap-height;
  menu.style.left=Math.max(pad,Math.min(box.right-width,innerWidth-width-pad))+'px';
  menu.style.top=Math.max(pad,Math.min(y,innerHeight-height-pad))+'px';
  menu.querySelector('button:not([disabled]),input:not([disabled])')?.focus({preventScroll:true});
}
root.addEventListener('scroll',e=>{if(menuTrigger&&!menu.contains(e.target))closeMenu()},true);
window.addEventListener('resize',()=>closeMenu());
root.addEventListener('close',()=>closeMenu());
const say=(msg,bad=false)=>{$('footer').textContent=msg;$('footer').classList.toggle('bad',bad);window.CardLive?.notice(msg,bad)};
async function catalog(){
  await BuildLibrary.ready;
  if(!ready)ready=Promise.all(['/api/passive_graph?lang=en','/assets/ninja-index.json','/api/passive_graph?lang=cn','/api/build/catalog','/assets/pob-items.json'].map(async url=>{
    const r=await fetch(url,{cache:'no-store'});if(!r.ok)throw Error('离线图鉴加载失败，请关闭构筑中心后重试。');return r.json();
  }).concat(BuildLab.status())).then(([en,ref,cn,gear,labels])=>{
    graph=en;index=ref;index.gear=labels;
    resources={graph,index,cn,gear,derive};
    BuildLibrary.project(derive);
    desk=window.BuildDesk({root,graph,cn,index,gear,roleName,kind,update,derive,openText,say,render,download,planner});
  }).catch(e=>{ready=null;throw e});
  await ready;
}
function derive(source,payload,filename,prior){
  let d;
  if(source==='pob2'&&prior)payload=P.invalidate(payload,true);
  if(source==='pob2')d=M.fromPob(P.parse(payload));
  else if(source==='ninja-build')d=M.fromNinja(N.parse(payload));
  else d=M.fromPassive(JSON.parse(payload.replace(/^\uFEFF/,'')));
  M.mapTree(d,graph,index);
  d.payload=payload;d.filename=filename;
  if(prior){d.id=prior.id;d.revision=prior.revision;d.alias=prior.alias;d.edited=true;d.cardSource=prior.cardSource}
  return d;
}
function update(role,payload){
  if(role?.id?.startsWith('source:')){
    if(!source||role.id!==source.id||role.payload!==source.payload)throw Error('原卡已切换，请重新选择。');
    const prior=source,next=derive('pob2',payload,role.filename,role);
    source=null;
    const groups=BuildLab.selected(prior);
    let saved;
    try{saved=BuildLibrary.fork(prior,next)}catch(error){source=prior;throw error}
    if(groups.length&&groups.every(g=>BuildLab.availableGroups(saved).some(s=>s.group===g&&s.gems[0]?.name===prior.skills[g-1]?.gems[0]?.name)))BuildLab.choose(saved,groups);
    return saved;
  }
  if(role?.id?.startsWith('draft:')){
    const d=preview?.doc;
    if(!d||role.id!==d.id||role.payload!==d.payload||role.revision!==d.revision)throw Error('草稿已切换，请重新打开编辑。');
    const next=derive('pob2',payload,role.filename,role);next.revision++;
    preview.change(next);preview.doc=next;BuildLab.cancel();render();say('已修改聊天草稿，尚未加入角色库。');return next;
  }
  const base=M.list().find(r=>r.id===role.id);
  if(!base||base.revision!==role.revision||base.payload!==role.payload)throw Error('此编辑基于旧构筑，请重新打开；原角色未更改。');
  const saved=M.save(derive(role.source,payload,role.filename,role));say('正在保存到本机…');return saved;
}
async function openCard(card,valid){
  await catalog();
  const {xml}=await P.decode(card.source_pob_code);
  if(!valid())return;
  const existing=M.list().find(r=>r.cardSource===card.id&&BuildLibrary.logFor(r).original.payload===xml);
  preview=null;source=null;linked=null;BuildLab.cancel();
  if(existing){if(M.load()?.id!==existing.id)M.activate(existing.id);return existing}
  source={...derive('pob2',xml,card.snapshot.character.name||'PoB2'),id:'source:'+card.id,revision:0,cardSource:card.id};
  return source;
}
async function openText(text,filename='',cardSource=null){
  if(busy)throw Error('导入中，请稍候');busy=true;
  try{
    if(!text.trim()||text.length>12*1024*1024)throw Error('请提供有效的构筑数据，最大 12 MiB。');
    if(/^https?:\/\//i.test(text.trim()))throw Error('此处需要构筑文件或 PoB2 分享码，不是网页地址。');
    await catalog();let source,payload=text;
    if(text.trimStart().startsWith('{')){
      const raw=JSON.parse(text.replace(/^\uFEFF/,''));source=raw.kind==='passive-build'?'passive-build':'ninja-build';
      if(source==='ninja-build')N.read(new TextEncoder().encode(text));
    }else{source='pob2';payload=(await P.decode(text)).xml}
    const candidate=derive(source,payload,filename);
    if(cardSource)candidate.cardSource=cardSource;
    source=null;
    const role=M.save(candidate);await BuildLibrary.flush();leaveDraft();
    $('.nj-main').scrollTop=0;
    code.value='';$('#bc-import').hidden=true;say('已保存至当前浏览器 · 请另存重要构筑作为备份。');return role;
  }finally{busy=false}
}
async function openFile(f){if(!f)return;if(f.size>12*1024*1024)throw Error('文件超过 12 MiB');return openText(new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(await f.arrayBuffer()),f.name)}
const roleName=d=>d.alias||d.metadata?.name||d.filename||index?.asc[d.character?.ascendancyId]||'未命名角色';
const kind=d=>({'ninja-build':'Ninja .build',pob2:'PoB2','passive-build':'P2F'})[d.source]||'Legacy';
function render(){
  const role=current(),roles=M.list();
  draftBar.hidden=!preview;
  if(preview)draftBar.querySelector('span').textContent='AI 草稿 · '+roleName(role)+' · 未加入角色库';
  BuildLab.engineButton(root);
  closeMenu();
  const {rescue,memoryOnly,compact,recoveryCount}=BuildLibrary.status();
  $('[data-bc="recover"]').hidden=!rescue;
  const notice=$('#bc-rescue-notice');notice.hidden=!rescue;
  notice.textContent=rescue?'有 '+recoveryCount+' 份未保存的构筑副本。'+(memoryOnly?'部分仅在本页内存，请立即下载，勿关闭或刷新。':compact?'空间不足，部分副本仅暂存当前内容，不含完整历史。请立即下载。':'已暂存在本浏览器，未写入角色库。请下载后用「恢复备份」导入。'):'';
  document.getElementById('bc-role-badge').textContent=role?(preview?'草稿 · ':'')+roleName(role)+(share?' · 聊天可引用':' · 不随聊天发送'):'';
  if(!desk){summary.textContent='正在读取本地装备、宝石与天赋图鉴…';return}
  if(linked && (linked.id!==role?.id || linked.rev!==role?.revision || linked.payload!==role?.payload))linked=null;
  if(window.CardLive?.active()){CardLive.refresh();return}
  desk.paint(role,roles,linked);
  if($('#bc-share')){$('#bc-share').checked=share;$('#bc-share').onchange=e=>{
    share=e.target.checked;try{localStorage.setItem(SHARE_PREF,share?'on':'off')}catch{}
    document.getElementById('bc-role-badge').textContent=roleName(role)+(share?' · 聊天可引用':' · 不随聊天发送');
  }}
}
function context(d){
  const observed=BuildLab.view(d),calculation=observed&&!observed.discrepancies?.length?observed:null;
  if(calculation)d={...d,statsSnapshot:calculation.baseline.stats};
  else if(observed?.discrepancies?.length)d={...d,statsSnapshot:{}};
  const t=d.tree;
  const items=d.equipment.items.map(x=>({id:x.id,name:x.name,base:x.base,lines:x.raw.split('\n').filter(s=>!/^\s*(Unique ID:|Source:|https?:)/i.test(s)).slice(0,40)}));
  return {summary:{source:d.source,revision:d.revision,...d.character,mainGroup:d.mainGroup,mainPoints:t.main.length,ascPoints:t.asc.length,anoint:t.anointName||t.anoint,anointSource:t.anointSource,quests:t.quests.length,skillGroups:d.skills.length,items:items.length,snapshotOnly:!calculation,engine:calculation?.version,verificationIssues:observed?.discrepancies?.slice(0,8),edited:!!d.edited,stats:Object.fromEntries(['Life','Mana','EnergyShield','Spirit','SpiritUnreserved','CombinedDPS','TotalDPS','TotalEHP','FireResist','ColdResist','LightningResist','ChaosResist'].filter(k=>k in d.statsSnapshot).map(k=>[k,d.statsSnapshot[k]]))},
    equipment:{items,slots:d.equipment.slots,sockets:d.equipment.sockets},skills:d.skills.map(s=>({...s,gems:s.gems.map(g=>({...g,name:g.name||index?.gems[g.id]?.[0]}))})),passives:{...t,notables:[...t.main,...t.asc].filter(id=>graph?.nodes[id]?.nb||graph?.nodes[id]?.ks).map(id=>graph.nodes[id].n)},stats:d.statsSnapshot};
}
function aiRequest(){
  if(!share)return {};
  const d=current();if(!d?.tree)return {};
  const current_build=context(d);
  if(d.tree.version&&d.tree.version!=='1_0')Object.assign(current_build.summary,{treeVersion:d.tree.version,mainPoints:null,ascPoints:null,treeMapping:'unavailable'});
  if(d.source==='pob2')current_build.summary.outputSkills=BuildLab.selected(d).map(group=>{
    const skill=d.skills.find(s=>s.group===group),row=BuildLab.skillDps(d,group);
    return {group,effect:skill.effect||1,skill:row.skill||skill.gems[0].name,damage:row.value,source:row.note||'PoB2',minionSkill:row.effect};
  });
  return {current_build};
}
function planner(d){return BuildTreeLink.plan(d)}
async function syncTree(d){
  BuildDraft.requireCurrentTree(d);
  if(!d.tree.classStart||!d.tree.classKey)throw Error('请先在角色设置中确认基础职业。');
  await ensureTreeLoaded();if(!TREE.loaded)throw Error('天赋图正在加载，请重试');
  const latest=current();
  if(latest?.id!==d.id||latest.revision!==d.revision||latest.payload!==d.payload)throw Error('构筑已变化，未切换规划器。请重新打开。');
  const before=treeBuildData(),next=planner(d);
  if(!applyTreeBuild(next))throw Error('现有数据库无法载入此职业');
  const actual=treeBuildData();
  if(!BuildTreeLink.same(actual,next)){applyTreeBuild(before);throw Error('图谱连线或武器套不兼容，已恢复原树，未修改角色。')}
  linked={id:d.id,rev:d.revision,payload:d.payload};root.close();switchLeftTab('tree');switchMobilePane('atlas');focusTreeClass();treeToast('已载入角色；修改后在构筑中心点击「写回当前角色」。');
}
function writeTree(d){
  BuildDraft.requireCurrentTree(d);
  if(!TREE.loaded||linked?.id!==d.id||linked.rev!==d.revision||linked.payload!==d.payload)throw Error('请重新载入当前角色的天赋树后再写回');
  const plan=treeBuildData(),t=d.tree;
  if(plan.class_start!==t.classStart||plan.ascendancy_start!==t.ascStart||(t.classKey&&plan.class_key!==t.classKey))throw Error('职业或升华已改变，请单独保存新方案。');
  const chosen=new Set([...plan.passives,...plan.ascendancy_passives,...plan.weapon_set_1,...plan.weapon_set_2,...plan.weapon_set_3]);
  if(BuildTreeLink.same(plan,planner(d))){say('天赋未变化，保留原始存档。');return d}
  let payload;
  if(d.source==='ninja-build'){
    if([1,2,3].some(n=>plan['weapon_set_'+n].length)||d.passives.some(p=>p.weapon_sets?.length)||Object.keys(plan.attr_choices).length||Object.keys(plan.jewel_radii).length)throw Error('当前忍者档无法无损写回这些规划器选项，请单独保存天赋方案。');
    const data=N.parse(d.payload), reverse=new Map(Object.entries(index.nodes).map(([id,n])=>[n[0],id]));
    if(plan.anoint)chosen.add(plan.anoint);
    const rows=(data.passives||[]).filter((n,i)=>{const p=d.passives[i];if(!['main','asc','anoint'].includes(p.kind))return true;return chosen.has(p.nodeId)});
    const existing=new Set(rows.map(n=>n.id));
    for(const id of chosen){const k=reverse.get(id);if(!k)throw Error('缺少游戏 ID：'+id);if(!existing.has(k))rows.push({id:k})}
    data.passives=rows;payload=N.dump(data);
  }else if(d.source==='pob2'){
    payload=BuildTreeLink.patchPob(d,plan);
    const check=derive('pob2',payload,d.filename);
    if(!BuildTreeLink.same(plan,planner(check)))throw Error('写回检查失败，未修改角色。请另存规划器方案。');
  }else payload=JSON.stringify({...JSON.parse(d.payload.trim()),...plan},null,2);
  const saved=update(d,payload);linked={id:saved.id,rev:saved.revision,payload:saved.payload};render();
}
function download(d){const a=document.createElement('a');a.href=URL.createObjectURL(new Blob([d.payload],{type:'application/octet-stream'}));a.download=roleName(d).replace(/[\\/:*?"<>|]/g,'_').slice(0,100)+'-copy.'+({pob2:'xml','ninja-build':'build','passive-build':'json'})[d.source];root.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(a.href),5000)}
function hideVolumes(){const panel=$('#bc-volumes');panel.replaceChildren();panel.hidden=true;document.getElementById('gallery-volumes')?.remove()}
root.addEventListener('close',hideVolumes);
function downloadBackup(parts,recovery){
  hideVolumes();
  const historyPart=i=>parts[i].startsWith('{"format":"p2f-history"');
  const stem=(recovery?'P2F-未保存副本-':'P2F-构筑库-')+new Date().toISOString().replace(/[:.]/g,'-');
  function save(i){
    const a=document.createElement('a');a.download=stem+(parts.length>1?'-'+String(i+1).padStart(3,'0')+'-of-'+parts.length:'')+(historyPart(i)?'-历史分卷':'')+'.json';
    a.href=URL.createObjectURL(new Blob([parts[i]],{type:'application/json'}));root.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(a.href),5000);
  }
  if(parts.length===1)return save(0);
  const gallery=!root.open&&document.querySelector('#view-bdcards .bd-import-bar');
  const panel=gallery?document.createElement('section'):$('#bc-volumes');panel.hidden=false;
  if(gallery){panel.id='gallery-volumes';gallery.after(panel);panel.scrollIntoView({block:'nearest'})}
  panel.innerHTML='<h3>分卷备份 · '+parts.length+' 份</h3><p>请逐一下载全部文件。普通卷可独立恢复，标有「历史分卷」的文件需要在恢复时一次选齐。</p><div class="bd-actions"></div>';
  const actions=panel.querySelector('div');
  parts.forEach((_,i)=>{const button=document.createElement('button');button.textContent='下载第 '+(i+1)+' 卷'+(historyPart(i)?' · 历史分卷':'');button.onclick=()=>save(i);actions.append(button)});
  const close=document.createElement('button');close.textContent='收起';close.onclick=hideVolumes;actions.append(close);
  $('.nj-main').scrollTop=0;
}
async function action(op,b){
  if(op==='close'){BD_CARDS.active=null;return switchLeftTab('bdcards')}if(op==='file')return file.click();
  if(op==='leave-draft')return leaveDraft();
  if(op==='save-draft')return preview?.save();
  if(op==='asc-atlas'){
    if(!await openBuildAscendancy(b.dataset.slug,root))throw Error('未找到对应的升华图鉴。');
    return;
  }
  if(op==='import'){$('#bc-import').hidden=false;$('.nj-main').scrollTop=0;code.focus();return}
  if(op==='hideImport'){$('#bc-import').hidden=true;return}
  if(op==='new'){await catalog();return desk.create()}
  if(op==='backup'||op==='recover'){
    await BuildLibrary.ready;
    if(op==='backup'&&BuildLibrary.status().pending)await BuildLibrary.flush();
    return downloadBackup(BuildLibrary.backupParts(op==='recover'),op==='recover');
  }
  if(op==='discard-recovery'){if(confirm('确认已备份或不再需要未保存的副本？将清理本页已发现的临时副本，已保存的角色不受影响。')){hideVolumes();BuildLibrary.clearRecovery()}return}
  if(op==='restore')return $('#bc-backup').click();
  if(op==='parse')return openText(code.value);
  if(op==='activate'){source=null;M.activate(b.dataset.id);leaveDraft();$('#bc-import').hidden=true;say('已切换角色。');return}
  if(preview&&['tree','back','active'].includes(op)){
    if(op==='tree')return syncTree(preview.doc);
    if(op==='back')return writeTree(preview.doc);
    return editPobRole(preview.doc);
  }
  await catalog();const d=b.dataset.id?M.list().find(r=>r.id===b.dataset.id):M.load();if(!d)throw Error('构筑不存在，请重新打开。');
  if(['undo','redo'].includes(op))return BuildLibrary.restore(d,op,derive);
  if(op==='rename'){const name=prompt('角色别名',roleName(d));if(name?.trim())M.save({...d,alias:name.trim()})}
  if(op==='duplicate')M.save({...d,id:null,revision:0,cardSource:null,alias:roleName(d)+' · 副本'});
  if(op==='delete')return desk.confirmDelete(d,async()=>{
    const latest=M.list().find(r=>r.id===d.id);
    if(!latest||latest.revision!==d.revision||latest.payload!==d.payload)throw Error('构筑已变化，请关闭并重新选择。');
    M.remove(d.id);await BuildLibrary.flush();
    say('已删除「'+roleName(d)+'」。磁盘原件未更改。');
  });
  if(op==='export')download(d);
  if(op==='active'){if(d.source==='pob2')await editPobRole(d);else if(d.source==='ninja-build')await editNinjaRole(d);else await syncTree(d)}
  if(op==='tree')await syncTree(d);if(op==='back')writeTree(d);
}
const fail=e=>say(e.message,true);
function hide(){closeMenu();if(root.open)root.close()}
async function open(f){
  if(!pane.classList.contains('active')){await switchLeftTab('build');if(!f)return}
  switchMobilePane('atlas');
  if(!root.open){const prior=document.activeElement;hideTooltip();root.show();if(prior?.closest('#pane-chat'))prior.focus({preventScroll:true})}
  try{render();await catalog();render();void BuildLab.refreshInstaller(root);if(f)await openFile(f)}catch(e){fail(e)}
}
file.onchange=async()=>{const f=file.files[0];file.value='';if(!f)return;try{await openFile(f);await CardLive.showRole()}catch(e){if(root.open)fail(e);else alert(e.message)}};
$('#bc-backup').onchange=async e=>{
  const files=Array.from(e.target.files);e.target.value='';if(!files.length)return;
  const gallery=!root.open;
  try{
    if(files.some(f=>f.size>128*1024*1024))throw Error('每个备份文件上限为 128 MiB。');
    if(!confirm('将恢复 '+files.length+' 个文件中的角色，作为独立副本加入，不覆盖现有角色。继续？'))return;
    await catalog();const parts=[];
    for(const f of files.sort((a,b)=>a.name.localeCompare(b.name,undefined,{numeric:true}))){
      parts.push(JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(await f.arrayBuffer())));
    }
    source=null;const n=BuildLibrary.importParts(parts,derive);await BuildLibrary.flush();leaveDraft();
    if(gallery)await ensureBdCardsLoaded(true);else say('已恢复 '+n+' 个角色副本。');
  }catch(error){if(gallery)alert(error.message);else fail(error)}
};
root.addEventListener('click',e=>{
  const trigger=e.target.closest('[data-bc-menu]');if(trigger){showMenu(trigger);return}
  if(menu.contains(e.target)&&e.target.closest('button'))closeMenu(true);
  const b=e.target.closest('[data-bc]');if(b)action(b.dataset.bc,b).catch(fail);
});
root.ondragover=e=>{if(e.dataTransfer.types.includes('Files'))e.preventDefault()};root.ondrop=e=>{if(e.dataTransfer.files.length){e.preventDefault();openFile(e.dataTransfer.files[0]).catch(fail)}};
root.onkeydown=e=>{
  if(e.key==='Escape'&&menu.matches(':popover-open')){e.preventDefault();closeMenu(true)}
  e.stopPropagation();
};
window.addEventListener('p2f-library-change',render);
window.addEventListener('p2f-library-error',e=>say(e.detail,true));
window.addEventListener('p2f-library-committed',()=>say('已保存到本机 · 版本历史可恢复，建议定期备份。'));
window.addEventListener('storage',e=>{if(e.key===M.storageKey){linked=null;render()}else if(e.key===SHARE_PREF){share=e.newValue==='on';render()}});
document.addEventListener('click',e=>{if(e.target.closest('[data-build-center-open]'))open()});
window.BuildCenter=Object.freeze({open,openCard,hide,current,previewDraft,leaveDraft,openText,update,aiRequest,context,planner,syncTree,writeTree,render,backup:()=>action('backup').catch(fail),resources:async()=>{await catalog();return resources},
  desk:()=>desk,release(){source=null;preview=null;BuildLab.cancel()},share:()=>share,
  setShare(value){share=value;try{localStorage.setItem(SHARE_PREF,value?'on':'off')}catch{}render()},
  linked:()=>linked,saveDraft:()=>preview?.save(),activate(id){source=null;preview=null;M.activate(id)},
  create:async()=>{await catalog();desk.create()},notify:say});
try{render()}catch(e){fail(e)}
})();
