(() => {
'use strict';
const C=window.NinjaCodec, esc=escAttr;
const root=document.createElement('dialog'), picker=document.createElement('dialog');
root.id='ninja-editor'; picker.id='ninja-pick'; root.className=picker.className='nj';
root.setAttribute('aria-label','忍者构筑编辑器'); picker.setAttribute('aria-label','选择或输入 ID');
root.innerHTML=`<header class="nj-head"><div class="title"><small>POE.NINJA / BUILD</small><h2 class="ell">构筑编辑器</h2></div>
<input type="file" hidden accept=".build,.json,application/json" id="nj-file"><button data-do="open">打开存档</button><button data-do="undo">撤销</button><button data-do="redo">重做</button><button class="strong" data-do="save">另存 .build</button><button data-do="close" aria-label="关闭编辑器">✕</button></header>
<nav class="nj-tabs"></nav><main class="nj-main"></main><footer class="nj-foot"><span class="fill" role="status" aria-live="polite"></span><span id="nj-state"></span></footer>`;
document.body.append(root,picker);
const $=s=>root.querySelector(s), main=$('main'), input=$('#nj-file'), status=$('[role=status]');
const action=(key,label,more='')=>`<button data-do="${key}" ${more}>${label}</button>`;
const count=a=>a?.length||0, skills=()=>model.skills||[], passives=()=>model.passives||[];
const supportCount=()=>skills().reduce((a,s)=>a+count(s.support_skills),0);
const quest=id=>id.startsWith('QuestFlagRewardPassive');
const plain=s=>String(s??'');
const readable=(value,fallback='')=>{const s=plain(value);if(!s)return fallback;try{return plain(window.BuildLabels?.human?.(s))||fallback||s}catch{return fallback||s}};
const questText=id=>{try{return plain(window.BuildLabels?.quest?.(id))||''}catch{return ''}};
const questNames={Tattoo1_:'刺青 1',Tattoo2:'刺青 2',Tattoo3:'刺青 3',SpiritDraught1Used:'精魂药剂 1',SpiritDraught2Used:'精魂药剂 2',NavaliCorpseActivated:'娜瓦莉遗体',ManorGargoyleUsed:'庄园石像鬼',Medallion:'徽章',CroneDropUsed:'老妪的掉落物',GemcrustSkullUsed:'宝石头骨',Act4Totem:'第四章图腾',JusticeScaleActive:'正义天平',SoulCoreConsumableUsed:'灵魂核心',KinarhaShrineActivated:'基纳拉神龛','WaterWheelVial-TitansHeadUsed':'水车药瓶 · 泰坦之首'};
const questLabel=id=>{const tag=id.replace(/^QuestFlagRewardPassive/,'');return questText(id)||(Object.hasOwn(questNames,tag)?questNames[tag]:readable(tag))||'任务奖励'};
let doc,model,filename='',baseline='',tab='overview',history=[],future=[],draft=null,selected=0,filter='',kind='',focusId='',camera=null,revision=0;
let nodes=new Map(),gems=new Map(),asc=new Map(),catalogPromise,byNumber=new Map();
function tell(s,error=false){status.textContent=s;status.classList.toggle('bad',error)}
function catalog(){
  if(!catalogPromise) catalogPromise=fetch('/assets/ninja-index.json',{cache:'no-store'}).then(r=>{if(!r.ok)throw Error('离线索引缺失');return r.json()}).then(data=>{
    nodes=new Map(Object.entries(data.nodes));gems=new Map(Object.entries(data.gems));asc=new Map(Object.entries(data.asc));
    byNumber=new Map([...nodes].map(([id,n])=>[n[0],id]));
  }).catch(()=>{catalogPromise=null;tell('图鉴索引加载失败。可继续使用原始 ID 编辑。',true)});
  return catalogPromise;
}
const dirty=()=>!!model && (C.dump(model)!==baseline || (draft!==null && draft!==C.dump(model)));
const idLine=id=>id?`<details class="advanced"><summary>原始 ID / 高级详情</summary><span class="mono" title="${esc(id)}">${esc(id)}</span></details>`:'';
const gemName=id=>readable(gems.get(id)?.[1]||gems.get(id)?.[0],'未识别技能');
const gemPic=id=>gems.get(id)?.[3]?`<img class="gem" loading="lazy" alt="" src="/skill-icons/${encodeURIComponent(gems.get(id)[3])}">`:'<span class="gem" aria-hidden="true">◇</span>';
const category=id=>quest(id)?'任务奖励':readable(nodes.get(id)?.[2],'未匹配');
const nodeName=id=>quest(id)?questLabel(id):readable(nodes.get(id)?.[1],'未识别天赋');
const ascName=id=>readable(Array.isArray(asc.get(id))?asc.get(id)[0]:asc.get(id));
const titleOf=id=>id?ascName(id)||'未识别升华（保留当前值）':'不指定升华（默认职业）';
const ascOptions=selectedId=>[...new Set([plain(selectedId),...asc.keys()].filter(Boolean))].map(id=>`<option value="${esc(id)}" ${id===selectedId?'selected':''}>${esc(titleOf(id))}</option>`).join('');
const nodeIds=()=>new Set(passives().map(p=>p.id));
function warnings(){
  const p=passives(), s=skills(), msgs=[];
  const unknown=p.filter(n=>!quest(n.id)&&!nodes.has(n.id)).length;
  const absent=s.flatMap(g=>[g,...(g.support_skills||[])]).filter(x=>!gems.has(x.id)).length;
  if(unknown||absent)msgs.push(`未匹配：${unknown} 条天赋、${absent} 个技能槽，原 ID 保留`);
  if(p.length!==nodeIds().size) msgs.push('存在重复天赋 ID');
  if(model.ascendancy&&!asc.has(model.ascendancy))msgs.push('升华 ID 不在当前索引');
  if(p.some(n=>nodes.get(n.id)?.[4] && nodes.get(n.id)[4]!==model.ascendancy))msgs.push('升华与部分已选节点不一致');
  if(s.some(g=>count(g.support_skills)>5))msgs.push('有技能超过 5 个辅助槽');
  return msgs.join('；');
}
function state(){
  $('h2').textContent=model?model.name||filename:'构筑编辑器';
  $('#nj-state').textContent=!model?'本机处理':dirty()?'● 尚未导出':'✓ 与打开或导出的版本一致';
  $('#nj-state').className=dirty()?'accent':'teal';
  $('[data-do=undo]').disabled=!history.length||draft!==null;
  $('[data-do=redo]').disabled=!future.length||draft!==null;
  $('[data-do=save]').disabled=!model;
}
function tabs(){
  $('nav').innerHTML=!model?'':[['overview','概览'],['skills','技能连线',skills().length],['passives','天赋与奖励',passives().length],['map','天赋图'],['raw','完整 JSON']].map(([k,name,n])=>action('tab',name+(n===undefined?'':'<em>'+n+'</em>'),`data-tab="${k}" class="${tab===k?'selected':''}"`)).join('');
  state();
}
function snapshot(){return {text:C.dump(model),selected,focusId}}
function commit(fn,redraw=true){
  const before=snapshot();
  try {fn();C.validate(model)} catch(e){model=C.parse(before.text);selected=before.selected;focusId=before.focusId;throw e}
  if(before.text!==C.dump(model)){
    history.push(before);future=[];revision++;
    let bytes=0;for(let i=history.length-1;i>=0;i--){bytes+=history[i].text.length;if((bytes>12000000||history.length-i>60)&&i<history.length-1){history.splice(0,i+1);break}}
    tell(warnings()||'修改仅在当前页面生效。另存后请保留下载的文件。');
  }
  if(redraw)render();else tabs();
}
function restore(from,to){if(!from.length||draft!==null)return;to.push(snapshot());const x=from.pop();model=C.parse(x.text);selected=x.selected;focusId=x.focusId;revision++;render();tell(warnings()||'已恢复上一份内容。')}
async function openFile(file){
  if(!file)return;
  const token=++revision;
  try{
    if(file.size>10*1024*1024)throw Error('文件超过 10 MB。');
    const candidate=C.read(new Uint8Array(await file.arrayBuffer()));
    await catalog();if(token!==revision)return;
    if(dirty()&&!confirm('当前修改还未导出，确定放弃并打开另一个文件？'))return;
    doc=candidate;model=doc.model;baseline=doc.baseline;filename=file.name;history=[];future=[];draft=null;selected=0;focusId='';camera=null;filter='';kind='';tab='overview';
    render();tell(warnings()||'已读取全部字段 · 原文件不会被自动改写。');
  }catch(e){tell('未打开文件：'+e.message,true)}
}
function applyDraft(){
  if(draft===null)return true;
  try{const next=C.parse(draft);draft=null;commit(()=>{model=next;selected=0;focusId='';camera=null});tell(warnings()||'JSON 已校验并应用。');return true}
  catch(e){tell('JSON 未应用：'+e.message,true);return false}
}
function download(){
  if(!model||!applyDraft())return;
  const output=C.encode(doc,model);
  const link=document.createElement('a');link.href=URL.createObjectURL(new Blob([output],{type:'application/octet-stream'}));
  link.download=(filename.replace(/\.(json|build)$/i,'').replace(/[\\/:*?"<>|]/g,'_')||'poe.ninja')+' - 编辑版.build';
  root.append(link);link.click();link.remove();setTimeout(()=>URL.revokeObjectURL(link.href),30000);
  baseline=C.dump(model);state();tell('已发起下载：'+link.download+' · '+(warnings()||'导出复核通过'));
}
function overview(){
  const ps=passives(), quests=ps.filter(x=>quest(x.id)).length, mapped=ps.filter(x=>nodes.has(x.id)).length;
  const extra=Object.keys(model).filter(k=>!['name','author','ascendancy','passives','skills'].includes(k));
  const metric=(t,n,title,detail)=>action('tab',`<strong>${n}</strong><span class="fill">${title}<small>${detail}</small></span><span>→</span>`,`class="metric" data-tab="${t}"`);
  const fields=[['name','构筑名'],['author','作者']].map(([k,label])=>`<label>${label}<input data-meta="${k}" value="${esc(model[k]??'')}" placeholder="原档未提供"></label>`).join('')+`<label>升华<select data-meta="ascendancy" title="保留原始升华 ID；未知值不会被替换"><option value="" ${model.ascendancy?'':'selected'}>不指定升华（默认职业）</option>${ascOptions(model.ascendancy)}</select></label>`;
  const metrics=metric('skills',skills().length,'技能组',`${supportCount()} 个辅助槽 · 按原档顺序排列`)+metric('passives',ps.length,'天赋记录',`${mapped} 个图谱节点 · ${quests} 个任务奖励 · ${ps.length-mapped-quests} 个其他 ID`)+metric('raw',Object.keys(model).length,'顶层字段',extra.length?'额外字段：'+esc(extra.join('、')):'查看或修改全部原始字段');
  main.innerHTML=`<div class="flex"><span class="tag">.build</span><b class="fill ell" title="${esc(filename)}">${esc(filename)}</b><button data-do="reset">还原原档</button></div>
    <div class="nj-grid"><section class="nj-box"><h3>构筑信息</h3>${fields}
     <div class="teal" id="nj-asc">${esc(titleOf(model.ascendancy))}</div><p>修改升华不会自动替换已选天赋。原始 ID 可在高级详情中查看。</p></section>
    <section class="nj-box"><h3>存档内容</h3>${metrics}</section></div>
    <div class="note">${esc(warnings())}</div><section class="nj-box"><h3>本地编辑说明</h3><p>只编辑文件实际携带的数据，不从文件名推算等级或装备。未匹配的字段和 ID 也会保留。图鉴标签仅用于辨认，不会替换原始 ID。</p><p>存档不上传。天赋图与工作台原有加点相互独立；保存前检查数据结构，不校验游戏内等级、路径和技能搭配规则。</p></section>`;
  main.querySelectorAll('[data-meta]').forEach(field=>field.oninput=()=>{
    commit(()=>model[field.dataset.meta]=field.value,false);$('#nj-asc').textContent=titleOf(model.ascendancy);$('.note').textContent=warnings();
  });
}
function tools(type,i,n){return `<span class="tools" data-kind="${type}" data-index="${i}"><button data-do="up" title="上移" ${i?'':'disabled'}>↑</button><button data-do="down" title="下移" ${i+1<n?'':'disabled'}>↓</button><button data-do="replace">更换</button><button data-do="delete">删除</button></span>`}
function skillView(){
  const arr=skills();selected=Math.max(0,Math.min(selected,arr.length-1));const cur=arr[selected],g=gems.get(cur?.id),supp=cur?.support_skills||[];
  const label=id=>'<b class="bd-explain"'+(BuildHints.current?BuildHints.attrs(BuildHints.current.skill(id,gemName(id))):'')+'>'+esc(gemName(id))+'</b>'+(gems.has(id)?'':' <small class="warn">未匹配</small>');
  const groups=arr.map((s,i)=>`<button data-do="select" data-index="${i}" class="slot ${i===selected?'selected':''}">${gemPic(s.id)}<div class="fill"><div class="ell">${label(s.id)}</div><small>${i+1} · ${count(s.support_skills)} 个辅助槽</small></div></button>`).join('');
  const supports=supp.map((s,i)=>`<div class="row"><span class="idx">${i+1}</span>${gemPic(s.id)}<div class="fill">${label(s.id)}${idLine(s.id)}</div>${tools('support',i,supp.length)}</div>`).join('')||'<p style="margin-top:14px">这组技能未配置辅助。</p>';
  const detail=!cur?'<p>新增一个技能组开始编辑。</p>':`<div class="nj-box"><div class="flex">${gemPic(cur.id)}<div class="fill">${label(cur.id)}</div>${tools('skill',selected,arr.length)}</div><div class="slotdesc">${esc(readable(g?.[5],''))}</div>${idLine(cur.id)}</div>
    <div class="bar"><h3 class="fill">辅助连线 · ${supp.length}</h3><button data-do="add-support">＋ 添加辅助</button></div>${supports}`;
  main.innerHTML=`<div class="bar"><span class="fill">${arr.length} 组技能 <span class="teal">/ ${supportCount()} 个辅助槽</span></span><button class="strong" data-do="add-skill">＋ 新增技能组</button></div><div class="split"><div class="list">${groups}</div><section class="detail">${detail}</section></div>`;
  $('.slot.selected')?.scrollIntoView({block:'nearest'});
}
function passiveView(){
  const options=['',...new Set(passives().map(x=>category(x.id)))].map(t=>`<option value="${esc(t)}" ${kind===t?'selected':''}>`+esc(t||'全部类别')+'</option>').join('');
  main.innerHTML=`<div class="bar"><input id="nj-query" placeholder="搜索天赋名、效果或 ID" value="${esc(filter)}"><select id="nj-kind">${options}</select><button data-do="add-node" class="strong">＋ 添加记录</button></div><p id="nj-total"></p><div id="nj-nodes" class="list"></div>`;
  if(!$('#nj-kind').value)kind='';
  function list(){let n=0;const arr=passives();
    $('#nj-nodes').innerHTML=arr.map(({id},i)=>{
      const type=category(id), text=nodes.get(id)?.[3]?.join(' · ')||'';
      if((kind&&type!==kind)||![id,nodeName(id),text,type].join(' ').toLowerCase().includes(filter.toLowerCase().trim()))return '';
      const jump=nodes.has(id)?action('locate','定位',`data-index="${i}"`):'';
      n++;return `<div class="row"><span class="idx">${i+1}</span><section class="fill"><b>${esc(nodeName(id))}</b> <span class="tag">${esc(type)}</span><p>${esc(text)}</p>${idLine(id)}</section>${jump}${tools('node',i,arr.length)}</div>`;
    }).join('')||'<p>没有匹配项。可切换分类或添加新的 ID。</p>';$('#nj-total').textContent=`显示 ${n} / ${arr.length} 条 · 顺序按原档，任务奖励单独标记`;
  }
  $('#nj-query').oninput=e=>{filter=e.target.value;list()};$('#nj-kind').onchange=e=>{kind=e.target.value;list()};list();
}
function rawView(){
  main.innerHTML=`<div class="bar"><p class="fill">编辑全部字段，包括未识别的数据。切换标签或导出前自动校验。</p><button data-do="discard">放弃文本修改</button><button data-do="apply" class="strong">校验并应用</button></div><textarea aria-label="完整 JSON" class="raw" spellcheck="false"></textarea>`;
  const ed=$('.raw');ed.value=draft??C.dump(model);ed.oninput=()=>{draft=ed.value;state();tell('文本修改待校验。')};
}
function render(){
  main.cleanup?.();main.cleanup=null;tabs();main.scrollTop=0;
  if(!model){main.innerHTML=`<div class="nj-empty"><svg class="crest" viewBox="0 0 64 64" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M32 3 58 18V46L32 61 6 46V18Z M32 14 47 31 32 50 17 31Z M6 18l11 13m30 0 11-13M32 3v11m0 36v11"/><circle cx="32" cy="31" r="5"/></svg><h2>打开忍者网构筑</h2><p>将 poe.ninja 下载的 .build 文件拖到这里<br>查看技能连线、天赋和任务奖励，修改后另存副本。</p><button data-do="open" class="strong">选择 .build 文件</button></div>`;tell('仅在本机解析，不会上传存档或改动原有规划器。');return}
  ({overview,skills:skillView,passives:passiveView,map:mapView,raw:rawView})[tab]();
}
function choose(type,current,done){
  const isNode=type==='node';
  const ids=isNode?[...new Set([...nodes.keys(),...passives().map(n=>n.id),...Object.keys(questNames).map(t=>'QuestFlagRewardPassive'+t)])]:[...gems.keys()].filter(id=>!id.startsWith('local:'));
  const title=isNode?'天赋或任务奖励':type==='support'?'辅助宝石':'技能组';
  const name=isNode?nodeName:gemName;
  const present=nodeIds();
  picker.innerHTML=`<div class="flex"><h3 class="fill">${title}</h3><button id="nj-cancel">取消</button></div><div class="bar"><input id="nj-search" autofocus placeholder="搜索名称、效果或原始 ID"><select id="nj-scope" aria-label="类别"></select></div><div class="pick-list"></div><details class="advanced"><summary>高级：直接输入原始 ID</summary><p>未知值会原样保留；请保留大小写、下划线和完整路径。</p><div class="bar"><input id="nj-custom" aria-label="原始 ID" spellcheck="false"><button id="nj-use" class="strong">使用此 ID</button></div></details>`;
  const search=picker.querySelector('#nj-search'), custom=picker.querySelector('#nj-custom'), list=picker.querySelector('.pick-list'),scope=picker.querySelector('select');
  custom.value=current||'';
  const choices=isNode?['全部','已点亮','小天赋','核心天赋','基石天赋','珠宝插槽','升华天赋','升华起点','任务奖励']:['全部','主技能','辅助'];
  choices.forEach(s=>scope.add(new Option(s,s))); if(type==='support')scope.value='辅助';
  function use(id){if(!id.trim()){custom.focus();return}picker.close();done(id)}
  function results(){
    const q=search.value.trim().toLowerCase();const seen=[];
    for(const id of ids){
      const gem=gems.get(id), n=nodes.get(id), group=isNode?category(id):gem?.[4]?'辅助':'主技能';
      if(scope.value!=='全部'&&(scope.value==='已点亮'?!present.has(id):group!==scope.value))continue;
      const desc=isNode?n?.[3]?.join(' · '):gem[0];
      if(q&&![id,name(id),desc,group,!isNode?gem[5]:n?.[0]].join(' ').toLowerCase().includes(q))continue;
      seen.push({id,group,desc});
    }
    const pageSize=80; list.replaceChildren();list.scrollTop=0;
    function page(start){
      for(const {id,group,desc} of seen.slice(start,start+pageSize)){
        const b=document.createElement('button');b.type='button';b.dataset.id=id;
        const icon=isNode?'':gemPic(id), badge=isNode&&present.has(id)?' · 已选':'';
        b.innerHTML=`${icon}<span class="fill"><b>${esc(name(id))}</b> <small class="teal">${esc(group+badge)} · ${esc(readable(desc,''))}</small></span>`;
        b.title=id;
        b.onclick=()=>use(id);list.append(b);
      }
      if(start+pageSize<seen.length){const more=document.createElement('button');more.textContent='继续显示 · 共 '+seen.length+' 项';more.onclick=()=>{more.remove();page(start+pageSize)};list.append(more)}
    }
    page(0); if(!seen.length)list.textContent='无匹配项。可切换类别或在下方输入原始 ID。';
  }
  search.oninput=scope.onchange=results;picker.querySelector('#nj-use').onclick=()=>use(custom.value);picker.querySelector('#nj-cancel').onclick=()=>picker.close();
  custom.onkeydown=e=>{if(e.key==='Enter')use(custom.value)};picker.showModal();results();search.focus();
}
function mapView(){
  const ids=nodeIds(), known=[...ids].filter(id=>nodes.has(id));
  if(!focusId||!nodes.has(focusId))focusId=known[0]||nodes.keys().next().value;
  if(!focusId){main.innerHTML='<p>图谱索引不可用。请使用天赋列表或 JSON 编辑。</p>';return}
  const around=new Set(known);for(const id of known)for(const num of nodes.get(id)[7])around.add(byNumber.get(num));
  main.innerHTML=`<div class="bar"><span class="fill">已标记 ${known.length} 个节点 · ${ids.size-known.length} 条非图谱记录保留</span><button data-do="find-map">查找节点</button><button data-do="fit">适应构筑</button></div><div class="mapview"><div class="map"><canvas style="position:absolute;inset:0;touch-action:none;width:100%;height:100%;cursor:grab"></canvas><aside><button data-do="plus">＋</button><button data-do="minus">−</button></aside><div class="legend">金色 已选　青色 相邻　滚轮缩放 / 拖动平移</div></div><section class="mapinfo"></section></div>`;
  const canvas=$('canvas'),ctx=canvas.getContext('2d');let hits=[],drag=null;
  const xy=id=>nodes.get(id).slice(5,7);
  const fit=()=>{const a=(known.length?known:[focusId]).map(xy), xs=a.map(x=>x[0]),ys=a.map(x=>x[1]), x=Math.min(...xs),y=Math.min(...ys),w=Math.max(...xs)-x,h=Math.max(...ys)-y;camera={x:x+w/2,y:y+h/2,z:Math.min((canvas.clientWidth-45)/Math.max(1300,w),(canvas.clientHeight-45)/Math.max(1300,h))}};
  function draw(){
    if(!canvas.isConnected)return;
    const w=canvas.clientWidth,h=canvas.clientHeight,r=Math.min(2,devicePixelRatio||1);if(!w||!h)return;
    if(!camera)fit();canvas.width=w*r;canvas.height=h*r;ctx.scale(r,r);hits=[];
    const px=n=>(n[5]-camera.x)*camera.z+w/2,py=n=>(n[6]-camera.y)*camera.z+h/2;
    const paths=[new Path2D(),new Path2D()];
    for(const [id,n] of nodes){const x=px(n),y=py(n);if(x< -20||y< -20||x>w+20||y>h+20)continue;
      hits.push({id,n,x,y,priority:id===focusId?3:ids.has(id)?2:around.has(id)?1:0});
      for(const num of n[7]){const other=byNumber.get(num),b=nodes.get(other);if(!b)continue;const p=paths[+(ids.has(id)&&ids.has(other))];p.moveTo(x,y);p.lineTo(px(b),py(b))}
    }
    ctx.strokeStyle='#303640';ctx.lineWidth=.85;ctx.stroke(paths[0]);ctx.strokeStyle='#bd9150';ctx.lineWidth=2;ctx.stroke(paths[1]);
    for(const {id,n,x,y} of hits.sort((a,b)=>a.priority-b.priority)){
      const on=ids.has(id),near=around.has(id),focus=id===focusId;
      const radius=Math.min(10,Math.max(1.7,camera.z*46))+(n[2]==='小天赋'?0:1.5)+(on?1.4:0);
      ctx.beginPath();ctx.arc(x,y,radius,0,Math.PI*2);ctx.fillStyle=on?'#e2b578':near?'#5ab3ac':'#47515c';ctx.fill();
      if(focus){ctx.strokeStyle='#fff';ctx.beginPath();ctx.arc(x,y,radius+4,0,Math.PI*2);ctx.stroke()}
    }
  }
  function info(){
    const n=nodes.get(focusId),adj=n[7].map(num=>byNumber.get(num)).filter(Boolean);
    const name=esc(nodeName(focusId)), label=ids.has(focusId)?'从构筑移除':'加入构筑';
    $('.mapinfo').innerHTML=`<div class="nj-box"><p>${esc(category(focusId))}</p><h3 class="accent">${name}</h3>${idLine(focusId)}<p>${esc(readable(n[3].join(' · '),''))}</p><button class="strong" data-do="toggle-node">${label}</button></div><h3>相邻节点</h3>`+adj.map(id=>action('neighbor',esc(nodeName(id))+'<small>'+esc(category(id))+'</small>',`class="slot ${ids.has(id)?'selected':''}" data-node="${esc(id)}" title="${esc(id)}"`)).join('');
  }
  const zoom=(ratio,x=canvas.clientWidth/2,y=canvas.clientHeight/2)=>{
    const z=Math.min(1.3,Math.max(.006,camera.z*ratio));camera.x+=(x-canvas.clientWidth/2)*(1/camera.z-1/z);camera.y+=(y-canvas.clientHeight/2)*(1/camera.z-1/z);camera.z=z;draw();
  };
  canvas.onwheel=e=>{e.preventDefault();zoom(e.deltaY<0?1.25:.8,e.offsetX,e.offsetY)};
  canvas.onpointerdown=e=>{canvas.setPointerCapture(e.pointerId);drag={x:e.offsetX,y:e.offsetY,cx:camera.x,cy:camera.y}};
  canvas.onpointermove=e=>{if(drag){camera.x=drag.cx+(drag.x-e.offsetX)/camera.z;camera.y=drag.cy+(drag.y-e.offsetY)/camera.z;draw()}};
  canvas.onpointercancel=()=>drag=null;
  canvas.onpointerup=e=>{if(drag&&Math.hypot(drag.x-e.offsetX,drag.y-e.offsetY)<5){let dist=14;for(const a of hits){const d=Math.hypot(a.x-e.offsetX,a.y-e.offsetY);if(d<dist){dist=d;focusId=a.id}}info();draw()}drag=null};
  $('[data-do=fit]').onclick=()=>{fit();draw()};$('[data-do=plus]').onclick=()=>zoom(1.45);$('[data-do=minus]').onclick=()=>zoom(1/1.45);
  const observer=new ResizeObserver(draw);observer.observe(canvas);main.cleanup=()=>observer.disconnect();info();draw();
}
function locate(id){const n=nodes.get(id);if(!n){tell('该记录没有图谱坐标。',true);return}focusId=id;camera={x:n[5],y:n[6],z:.17};tab='map';render()}
function operate(key,button){
  if(key==='open')return input.click();
  if(key==='close'){if(working)return saveBack();return root.close()}
  if(!model)return;
  const i=Number(button.dataset.index);
  switch(key){
    case 'tab': if(applyDraft()){tab=button.dataset.tab;render()}return;
    case 'apply':return applyDraft();
    case 'discard':draft=null;render();tell('已恢复已应用的 JSON。');return;
    case 'save':return download();
    case 'reset':if(confirm('恢复刚打开的文件内容？此操作可撤销。'))commit(()=>{model=C.parse(doc.baseline);selected=0;focusId='';camera=null;kind=filter=''});return;
    case 'undo':return restore(history,future);
    case 'redo':return restore(future,history);
    case 'select':selected=i;return render();
    case 'locate':return locate(passives()[i].id);
    case 'neighbor':return locate(button.dataset.node);
    case 'find-map':return choose('node','',locate);
    case 'toggle-node':return commit(()=>{const index=passives().findIndex(p=>p.id===focusId);if(index>=0)model.passives.splice(index,1);else (model.passives??=[]).push({id:focusId})});
    case 'add-node':return choose('node','',id=>commit(()=>{(model.passives??=[]).push({id});filter=id;kind=''}));
    case 'add-skill':return choose('skill','',id=>commit(()=>{(model.skills??=[]).push({id});selected=skills().length-1}));
    case 'add-support':return choose('support','',id=>commit(()=>(model.skills[selected].support_skills??=[]).push({id})));
  }
  const bar=button.closest('.tools');if(!bar)return;
  const type=bar.dataset.kind,pos=Number(bar.dataset.index),arr=type==='node'?model.passives:type==='skill'?model.skills:model.skills[selected].support_skills;
  const scroll=$('#nj-nodes')?.scrollTop||0;
  if(key==='replace')return choose(type,arr[pos].id,id=>{commit(()=>{arr[pos].id=id;if(type==='node'){kind='';filter=id}})});
  if(key==='delete'&&type==='skill'&&count(arr[pos].support_skills)&&!confirm('这会一起移除本组辅助连线，确定删除？'))return;
  commit(()=>{
    if(key==='delete')arr.splice(pos,1);
    else{const next=pos+(key==='up'?-1:1);if(next<0||next>=arr.length)return;[arr[pos],arr[next]]=[arr[next],arr[pos]];if(type==='skill')selected=next}
  });
  if($('#nj-nodes'))$('#nj-nodes').scrollTop=scroll;
}
root.addEventListener('click',e=>{const b=e.target.closest('button[data-do]');if(b)try{operate(b.dataset.do,b)}catch(err){tell(err.message,true)}});
root.addEventListener('keydown',e=>e.stopPropagation());picker.addEventListener('keydown',e=>e.stopPropagation());
input.onchange=()=>{const file=input.files[0];input.value='';openFile(file)};
for(const name of ['dragover','drop'])root.addEventListener(name,e=>{if(!e.dataTransfer.types.includes('Files'))return;e.preventDefault();main.classList.toggle('drag',name==='dragover');if(name==='drop')openFile(e.dataTransfer.files[0])});
root.ondragleave=e=>{if(!root.contains(e.relatedTarget))main.classList.remove('drag')};
window.addEventListener('beforeunload',e=>{if(dirty()){e.preventDefault();e.returnValue=''}});
let working=null;
function saveBack(){
  if(!applyDraft())return;
  try{
    const source=C.encode(doc,model);
    if(source!==working.payload)window.BuildCenter.update(working,source);
    baseline=C.dump(model);working=null;root.close();
  }catch(e){tell(e.message,true)}
}
root.oncancel=e=>{if(working){e.preventDefault();saveBack()}};
root.addEventListener('drop',e=>{if(working){e.preventDefault();e.stopImmediatePropagation();tell('请回构筑中心导入其他角色。',true)}},true);
window.openNinjaBuild=async file=>window.BuildCenter.open(file);
window.editNinjaRole=async role=>{
  await catalog();doc=C.read(new TextEncoder().encode(role.payload));working=role;
  model=doc.model;baseline=doc.baseline;filename=role.filename;history=[];future=[];draft=null;
  selected=0;focusId='';camera=null;filter='';kind='';tab='overview';revision++;
  $('[data-do=open]').hidden=true;$('[data-do=close]').textContent='保存并返回';
  root.showModal();render();tell('保存并返回会更新当前角色，不会修改原文件。');
};
root.onclose=()=>{main.cleanup?.();main.cleanup=null};
document.addEventListener('click',e=>{if(e.target.closest('[data-ninja-open]'))window.openNinjaBuild()});
})();
