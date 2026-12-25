// A model proposes whitelisted catalogue operations. Only the local UI constructs or saves XML.
(() => {
  'use strict';
  const D=BuildDraft,P=PobCodec,H=BuildCenter,L=BuildLab,esc=escAttr;
  const metrics=['CombinedDPS','TotalEHP','Life','Mana','EnergyShield','FireResist','ColdResist','LightningResist','ChaosResist','SpiritUnreserved'];
  const mode=document.querySelector('#ba-mode');
  mode.onchange=()=>{document.querySelector('#ba-help').textContent=mode.value==='auto'?'按对话判断，必要时额外请求模型一次':mode.value==='edit'?'基于当前角色生成副本，不改动原构筑':mode.value?'先预览，再保存 · 最多 6 轮模型请求':''};
  mode.onchange();
  // Keep large drafts out of the chat history's small synchronous storage quota.
  let draftDb;
  async function draftStore(id,value){
    if(!draftDb)draftDb=new Promise((resolve,reject)=>{
      const request=indexedDB.open('p2f.ai-build-drafts',1);
      request.onupgradeneeded=()=>request.result.createObjectStore('drafts');
      request.onsuccess=()=>resolve(request.result);
      request.onerror=()=>reject(request.error);
      request.onblocked=()=>reject(Error('构筑草稿库被占用'));
    }).catch(e=>{draftDb=null;throw e});
    const db=await draftDb;
    return new Promise((resolve,reject)=>{
      const tx=db.transaction('drafts',value===undefined?'readonly':'readwrite');
      const store=tx.objectStore('drafts'),request=value===undefined?store.get(id):value===null?store.delete(id):store.put(value,id);
      tx.oncomplete=()=>resolve(request.result);
      tx.onabort=()=>reject(tx.error||Error('草稿存储失败'));
    });
  }
  async function persist(draft){
    const id=crypto.randomUUID();await draftStore(id,draft);return id;
  }
  function discard(ids){return Promise.all(ids.filter(id=>typeof id==='string').map(id=>draftStore(id,null))).catch(()=>{})}
  function matchesGem(index,name,support){
    const candidates=Object.entries(index.gems).filter(([id,g])=>g[2]&&g[4]===support&&[g[0],g[1],g[2]].includes(name));
    if(!candidates.length||new Set(candidates.map(([,g])=>g[2])).size>1)throw Error('宝石未唯一匹配：'+name);
    const [id,g]=candidates[0];return {id,name:g[0],level:1,quality:0,enabled:true};
  }
  function apply(ctx,base,plan,alternative=false){
    const {index,gear,derive,graph}=ctx;
    const from=xml=>derive('pob2',P.invalidate(xml,true),'AI 构筑.xml');
    let doc=base;
    if(!doc){
      const cls=index.classes.find(c=>c.key===plan.classKey),asc=cls?.ascendancies.find(a=>a.id===plan.ascendancy);
      if(!cls||plan.ascendancy&&!asc)throw Error('职业与升华不匹配');
      doc=from(D.create({name:plan.name,level:plan.level,cls,asc}));
    }
    for(const entry of plan.gear||[]){
      const choices=gear.items.filter(x=>[x.name,x.slug,x.en].includes(entry.item));
      if(choices.length!==1||!D.slots.includes(entry.slot)||!BuildItems.fits(entry.slot,choices[0]))throw Error('装备与槽位不匹配：'+entry.item);
      const raw=BuildItems.itemText(choices[0],(entry.mods||[]).map(id=>gear.mods[id]),(entry.roll??50)/100,entry.itemLevel??82);
      doc=from(D.equip(doc,entry.slot,raw));
    }
    for(const s of plan.skills||[]){
      const i=s.replaceGroup?s.replaceGroup-1:doc.skills.length;
      if(i<0||i>doc.skills.length||s.replaceGroup&&!doc.skills[i])throw Error('找不到要替换的技能组');
      const old=doc.skills[i];
      const main={...matchesGem(index,s.active,false),level:s.level??old?.gems[0]?.level??1,quality:s.quality??old?.gems[0]?.quality??0};
      if(alternative&&(!s.replaceGroup||doc.skills[i]?.gems[0]?.name!==main.name))throw Error('候选方案不能变更主动技能');
      const supportIds=(s.supports||[]).map(name=>matchesGem(index,name,true));
      const retained=new Set(supportIds.map(g=>g.id));
      const isSupport=g=>index.gems[g.id||g.catalogKey]?.[4]===true;
      const keep=new Set();
      // Changing supports must not delete another active gem (or unknown imported data).
      if(old&&s.supports)for(let j=old.gems.length-1;j>=1;j--){
        const gem=old.gems[j];
        if(isSupport(gem)){
          const key=gem.id||gem.catalogKey;
          if(!retained.has(key)||keep.has(key))doc=from(D.skill(doc,index,'removeGem',i,j));
          else keep.add(key);
        }
      }
      doc=from(D.skill(doc,index,'save',i,0,main));
      for(const gem of supportIds)if(!keep.has(gem.id)){
        doc=from(D.skill(doc,index,'save',i,doc.skills[i].gems.length,gem));keep.add(gem.id);
      }
    }
    if(plan.mainGroup){if(!doc.skills[plan.mainGroup-1]||alternative&&plan.mainGroup!==doc.mainGroup)throw Error('候选主技能组无效');doc=from(D.skill(doc,index,'main',plan.mainGroup-1))}
    const xml=P.parse(doc.payload);
    if(plan.name)xml.querySelector('Build').setAttribute('name',plan.name);
    if(plan.targets?.length){
      D.requireCurrentTree(doc);
      const t=doc.tree;
      const spec=P2FBuildModel.activeSpec(xml);
      if([...spec.querySelectorAll(':scope > WeaponSet1, :scope > WeaponSet2, :scope > WeaponSet3')].some(n=>(n.getAttribute('nodes')||'').trim()))
        throw Error('草稿含分武器组天赋。为避免改错武器组，请在 PoB2 编辑天赋后重新导入。');
      const path=BuildPath.plan(graph,t.classKey,doc.character.ascendancyId,plan.targets,{main:t.main,asc:t.asc,mainBudget:graph.points.total,ascBudget:graph.points.ascendancy});
      if(path.unreachable.length)throw Error('天赋不可达、跨职业或超出预算：'+path.unreachable.join('、'));
      const ids=new Set([...(spec.getAttribute('nodes')||'').split(',').filter(Boolean),...path.added]);
      spec.setAttribute('nodes',[...ids].join(','));spec.querySelector('URL')?.remove();
    }
    return from(P.serialize(xml));
  }
  async function compile(plan,base=null,requestedGroups){
    const ctx=await H.resources();
    const current=base&&H.current();
    if(base&&(base.source!=='pob2'||base.id!==current?.id||base.revision!==current?.revision||base.payload!==current?.payload||!H.aiRequest().current_build))throw Error('角色版本或授权已变化，未应用修改。');
    const d=apply(ctx,base,plan),variants=[],notes=[];
    const outputs=base?(requestedGroups??L.selected(base)):[];
    if(base&&outputs.join()!==L.selected(base).join())throw Error('输出技能已切换，请重新发起优化。');
    if(base&&d.mainGroup!==base.mainGroup)throw Error('优化不能擅自切换原角色主组。');
    for(const group of outputs){
      const old=base.skills[group-1],next=d.skills[group-1];
      if(!old||!next||next.enabled===false||(old.effect||1)!==(next.effect||1)||old.gems[0].name!==next.gems[0]?.name)
        throw Error('优化计划更换了已选输出技能，请保留原技能后重试。');
    }
    for(const alt of (plan.alternatives||[]).slice(0,3)){
      try{const xml=apply(ctx,d,alt,true).payload;if(xml!==d.payload&&!variants.includes(xml))variants.push(xml)}catch(e){notes.push('已跳过候选：'+e.message)}
    }
    const draft={xml:d.payload,variants,minimum:plan.minimum||{},objective:plan.objective||'CombinedDPS',notes,outputs};
    if(JSON.stringify(draft).length>1600000)throw Error('草稿超出聊天存储上限，请精简方案。');
    return draft;
  }
  const describe=(ctx,d)=>[...d.skills.map(s=>s.gems.map(g=>ctx.index.gems[g.id||g.catalogKey]?.[1]||g.name).join(' → ')),...d.equipment.slots.map(s=>{
    const it=d.equipment.items.find(i=>i.id===s.itemId);
    const row=ctx.gear.items.find(x=>x.en===(it?.base||it?.name)&&!x.unique);
    return BuildLabels.slot(s.slot)+' · '+(ctx.gear.items.find(x=>x.unique&&x.en===it?.name)?.name||row?.name||it?.name||'未知物品');
  })];
  function rank(result,issues,objective,minimum){
    const stats=result.stats;
    const missed=Object.entries(minimum).filter(([key,v])=>!Number.isFinite(stats[key])||stats[key]<v);
    const blockers=issues.filter(x=>x.severity==='error');
    return {value:stats[objective],missed,eligible:!blockers.length&&!missed.length&&!result.warnings?.length&&Number.isFinite(stats[objective])};
  }
  // This is the only second-pass model boundary. No XML, item IDs, build notes or chat log.
  async function refine(ctx,d,report,objective,minimum,last,signal){
    const body={source:'pob2',revision:1,classKey:d.tree.classKey,ascendancy:d.character.ascendancyId,
      level:d.character.level,mainGroup:d.mainGroup,damageTarget:report.baseline.group,damageSkill:report.baseline.skill,
      damageMinion:report.baseline.minion,engine:report.version,stats:report.baseline.stats,
      damageOutput:L.damageRow(report.baseline,report.baseline.group),
      warnings:report.baseline.warnings?.slice(0,8),issues:L.issuesFor(L.forGroup(d,report.baseline.group),ctx,report.baseline).slice(0,12).map(x=>x.code)};
    const skills=d.skills.map(s=>({group:s.group,gems:s.gems.map(g=>({name:ctx.index.gems[g.id]?.[0]||g.name,level:g.level,quality:g.quality}))}));
    const equipment=d.equipment.slots.map(s=>{
      const item=d.equipment.items.find(i=>i.id===s.itemId);
      const known=ctx.gear.items.find(x=>x.unique?x.en===item?.name:x.en===(item?.base||item?.name));
      return {slot:s.slot,item:known?.en||null};
    });
    const details={summary:body,skills,equipment,passives:[...d.tree.main,...d.tree.asc]};
    const id='refine_'+crypto.randomUUID();
    const stop=()=>fetch('/api/chat_cancel',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({request_id:id})}).catch(()=>{});
    signal.addEventListener('abort',stop,{once:true});
    try{
      const res=await fetch('/api/chat',{method:'POST',signal,headers:{'Content-Type':'application/json'},body:JSON.stringify({
        build_mode:'refine',request_id:id,lang:ACTIVE_LANG,model:elModel.value.trim(),base_url:elUrl.value.trim(),
        auth_mode:ACTIVE_PROVIDER==='chatgpt_oauth'?'chatgpt_oauth':'api_key',api_key:ACTIVE_PROVIDER==='chatgpt_oauth'?SIWC_SENTINEL:elKey.value.trim(),
        current_build:details,messages:[{role:'user',content:'基于实算改进此副本，保持主技能和配置。目标：'+JSON.stringify({objective,minimum,previousTrial:last})}]
      })});
      const result=await res.json();
      if(!res.ok||!result.build_plan)throw Error(result.error||'未得到有效反馈方案。');
      return apply(ctx,d,result.build_plan,true);
    }finally{signal.removeEventListener('abort',stop)}
  }
  async function restoreCard(host,id){
    if(!host||typeof id!=='string')return;
    let draft;
    try{draft=await draftStore(id)}catch{/* allow the rest of the conversation to display */}
    if(!host.isConnected)return;
    if(draft)return card(host,draft,id);
    const notice=document.createElement('p');notice.textContent='本机找不到这份构筑草稿。若已另存，请到构筑中心打开。';host.append(notice);
  }
  async function card(host,draft,draftId,autoOpen=false){
    if(!host||!draft?.xml)return;
    const el=document.createElement('section');el.className='ba-card';el.textContent='载入构筑草稿…';host.append(el);
    try{
      const ctx=await H.resources(),read=xml=>ctx.derive('pob2',xml,'AI 构筑.xml');
      let base=read(draft.xml);
      const objective=metrics.includes(draft.objective)?draft.objective:'CombinedDPS';
      const minimum=Object.fromEntries(Object.entries(draft.minimum||{}).filter(([k,v])=>metrics.includes(k)&&Number.isFinite(v)));
      const targets=L.availableGroups(base).filter(s=>draft.outputs?.includes(s.group));
      const useDamage=objective==='CombinedDPS'||Object.hasOwn(minimum,'CombinedDPS');
      const targetGroup=useDamage&&targets.length?(targets.some(s=>s.group===draft.targetGroup)?draft.targetGroup:draft.outputs[0]):base.mainGroup;
      let focus=targetGroup;
      const evaluation=d=>L.forGroup(d,focus);
      function scoreInput(report){
        const row=report.baseline,damage=L.damageRow(row,focus);
        const stats={...row.stats};
        if(useDamage)stats.CombinedDPS=damage.value;
        return {...row,stats};
      }
      let chosen=draft.chosenXml?read(draft.chosenXml):base,report,run=null,logs=[],expanded=false;
      const session={host:el,doc:null,change(next){
        if(run)throw Error('正在优化这份草稿，请先停止实算再修改。');
        if(!el.isConnected)throw Error('对话已切换，请重新打开草稿。');
        chosen=base=next;report=null;logs=['已同步右侧修改，原备选方案不再适用。'];
        draft={...draft,xml:next.payload,chosenXml:null,variants:[],outputs:L.selected(next)};
        targets.splice(0,targets.length,...L.availableGroups(next).filter(s=>draft.outputs.includes(s.group)));
        if(!targets.some(s=>s.group===focus))focus=draft.outputs[0]||next.mainGroup;
        paint();void remember().then(()=>{if(el.isConnected)paint()});
      },async save(){
        if(run||!el.isConnected||session.saving)return;
        if(!confirm('保存为新的独立角色并打开编辑？现有角色不变。'))return;
        session.saving=true;
        try{
          const saved=await H.openText(chosen.payload,'AI 构筑.xml');
          if(useDamage&&targets.length)L.choose(saved,[focus,...targets.map(s=>s.group).filter(g=>g!==focus)]);
          await CardLive.showRole(saved.id);
        }finally{session.saving=false}
      }};
      function syncPreview(open=false){
        const showing=session.doc&&H.current()===session.doc;
        if(!open&&!showing)return;
        if(session.doc?.payload!==chosen.payload)session.doc={...chosen,id:'draft:'+(draftId||session.key||(session.key=crypto.randomUUID())),revision:(session.doc?.revision||0)+1};
        if(open)return H.previewDraft(session);
        H.render();
      }
      async function remember(){
        if(!draftId||!el.isConnected)return;
        try{await draftStore(draftId,{...draft,targetGroup:focus,chosenXml:chosen===base?null:chosen.payload})}
        catch{logs.push('无法保留选中的候选，请另存角色或导出分享码。')}
      }
      const btn=(k,label)=>'<button type="button" class="btn" data-ba="'+k+'">'+label+'</button>';
      function paint(){
        const d=chosen,issues=L.issuesFor(report?evaluation(d):d,ctx,report?.baseline),cls=ctx.index.classes.find(x=>x.key===d.tree.classKey);
        const values=report?scoreInput(report).stats:null;
        const summary=values?['CombinedDPS','TotalEHP','Life','EnergyShield','SpiritUnreserved'].filter(k=>Number.isFinite(values[k])).map(k=>BuildLabels.stat(k)+' '+values[k].toLocaleString('zh-CN',{maximumFractionDigits:2})).join('　'):'尚未计算 · 不引用存档面板';
        const body=describe(ctx,d).concat(d.tree.main.concat(d.tree.asc).map(id=>ctx.cn.nodes[id]?.n||id));
        const checks=issues.map(x=>({error:'错误',warning:'提醒',unknown:'待核验'})[x.severity]+' · '+x.message);
        const target=Object.entries(minimum).map(([k,v])=>BuildLabels.stat(k)+' ≥ '+v).join('，');
        el.innerHTML='<small>AI 构筑草稿　·　'+esc([cls?.name,ctx.index.asc[d.character.ascendancyId],d.character.level+' 级'].filter(Boolean).join(' / '))+'</small><h3>'+esc(d.metadata.name)+'</h3><div>'+d.equipment.slots.length+' 件装备　'+d.skills.length+' 组技能　'+d.tree.main.length+' 点天赋　'+d.tree.asc.length+' 点升华</div><p>'+esc(summary)+'</p><div>优化目标：'+esc(BuildLabels.stat(objective))+(target?'　约束：'+esc(target):'')+'</div><small>仅比较本机计算值；市价和游戏内可获得性未验证。</small><details '+(expanded?'open':'')+'><summary>构筑明细与检查 · '+issues.length+' 项</summary>'+body.concat(checks,draft.notes||[]).map(x=>'<div>'+esc(x)+'</div>').join('')+'</details><div role="status">'+logs.map(x=>'<p>'+esc(x)+'</p>').join('')+'</div><div class="ba-actions">'+(run?btn('stop','停止实算'):btn('compute','重算并优化')+btn('save','另存并打开编辑')+btn('export','导出分享码')+(chosen!==base?btn('reset','还原初稿'):''))+'</div>';
        if(useDamage&&targets.length){
          const hint=report?L.damageRow(report.baseline,focus):null;
          const selector=targets.map(s=>'<option value="'+s.group+'" '+(s.group===focus?'selected':'')+'>第 '+s.group+' 组 · '+esc(ctx.index.gems[s.gems[0].id||s.gems[0].catalogKey]?.[1]||s.gems[0].name||'输出技能')+'</option>').join('');
          el.querySelector('h3').insertAdjacentHTML('afterend','<label>优化输出 <select data-ba-target '+(run?'disabled':'')+'>'+selector+'</select></label> <small>'+esc([hint?.skill,hint?.note,hint?.effect].filter(Boolean).join(' · ')||'只比较选定组，不改变存档主组')+'</small>');
        }
        if(!run){
          el.querySelector('.ba-actions').insertAdjacentHTML('afterbegin',btn('preview','右侧编辑'));
          el.querySelector('.ba-actions').insertAdjacentHTML('beforeend',btn('refine','AI 根据实算再优化'));
          syncPreview();
        }
        el.querySelector('details').ontoggle=e=>{expanded=e.target.open};
      }
      el.onchange=async e=>{
        if(run||!e.target.matches('[data-ba-target]'))return;
        const group=Number(e.target.value);if(!targets.some(s=>s.group===group))return;
        focus=group;chosen=base;report=null;logs=['已切换输出目标，需重新实算。'];paint();await remember();
      };
      el.onclick=async e=>{
        const cmd=e.target.closest('[data-ba]')?.dataset.ba;if(!cmd)return;
        if(cmd==='stop'){run?.abort();return}
        if(run)return;
        let job;
        try{
          if(cmd==='reset'){chosen=base;report=null;logs=[];paint();await remember();return}
          if(cmd==='preview'){await syncPreview(true);return}
          if(cmd==='save'){await session.save();return}
          if(cmd==='export'){
            const code=await P.encode(chosen.payload),a=document.createElement('a');a.href=URL.createObjectURL(new Blob([code],{type:'text/plain'}));a.download='PoB2-构筑草稿.txt';a.click();setTimeout(()=>URL.revokeObjectURL(a.href),6000);return;
          }
          const feedback=cmd==='refine';
          if((!feedback&&cmd!=='compute')||run||!confirm(feedback?'将使用本地 PoB2，并向当前模型发送此草稿的职业、技能、装备名称、天赋、实算属性和警告。最多 2 次修正、合计最多 6 轮模型请求，可能产生费用。仅对可信草稿继续。':'只对可信来源的草稿启动本地 PoB2。最多验证 1 份初稿和 3 个备选，不调用模型、不覆盖角色。继续？'))return;
          run=job=new AbortController();const {signal}=run;logs=['正在验证初稿…'];paint();
          const start=feedback?chosen:base;
          const checkedStart=evaluation(start),first=await L.simulate(checkedStart.payload,1,{signal,verify:true});
          if(!el.isConnected||signal.aborted)return;
          const baseErrors=L.verify(checkedStart,first);
          if(baseErrors.length){report=null;logs=['初稿核验失败：'+baseErrors.slice(0,4).join('；')];return}
          const initialDamage=L.damageRow(first.baseline,focus);
          if(useDamage&&!initialDamage.value){report=null;logs=['目标技能没有可比较的正 DPS，未进行优化。请核对输出组与主动效果。'];return}
          let leader=rank(scoreInput(first),L.issuesFor(checkedStart,ctx,first.baseline),objective,minimum);
          chosen=start;report=first;logs=['初稿 · '+BuildLabels.stat(objective)+' '+(leader.value??'—')+(leader.missed.length?' · 未满足 '+leader.missed.length+' 项目标':'')];
          paint();
          let last=null;
          const trials=feedback?[null,null]:(draft.variants||[]).slice(0,3);
          for(const [i,xml] of trials.entries()){
            if(!el.isConnected||signal.aborted)return;
            if(feedback&&L.verify(evaluation(chosen),report).length){logs.push('暂不发送未通过保真核验的结果。请在 PoB2 核对并修复草稿。');break}
            if(feedback){logs.push('第 '+(i+1)+' 轮 · 正在根据本机实算请求 AI 修正…');paint()}
            const variant=feedback?await refine(ctx,chosen,report,objective,minimum,last,signal):read(xml);
            if(!el.isConnected||signal.aborted)return;
            const a=P.parse(variant.payload),b=P.parse(start.payload);
            if(a.querySelector('Config')?.outerHTML!==b.querySelector('Config')?.outerHTML||variant.mainGroup!==start.mainGroup||variant.character.level!==start.character.level||variant.tree.classKey!==start.tree.classKey||variant.character.ascendancyId!==start.character.ascendancyId){logs.push('职业、配置或主组变化，跳过比较。');continue}
            let next;
            const checked=evaluation(variant);
            try{next=await L.simulate(checked.payload,i+2,{signal,verify:true})}
            catch(error){if(signal.aborted)throw error;logs.push('候选 '+(i+1)+' · 实算失败：'+error.message);paint();continue}
            if(!el.isConnected||signal.aborted)return;
            const score=rank(scoreInput(next),L.issuesFor(checked,ctx,next.baseline),objective,minimum);
            let reason='未优于当前方案';
            if(L.verify(checked,next).length){
              reason='未通过往返核验';
              // Failed results are not evidence for the next model request.
              last={reason};logs.push('候选 '+(i+1)+' · '+reason);paint();continue;
            }
            else if(!first.baseline.skill||['skill','skillId','group','activeEffectIndex'].some(k=>first.baseline[k]!==next.baseline[k])||first.baseline.minion?.skillId!==next.baseline.minion?.skillId||useDamage&&initialDamage.note!==L.damageRow(next.baseline,focus).note){
              reason='主技能或召唤物效果不同';last={reason};logs.push('候选 '+(i+1)+' · '+reason);paint();continue;
            }
            else if(!score.eligible)reason='有引擎警告、规则错误或未达到约束';
            else if(!leader.eligible||score.value>leader.value){chosen=variant;leader=score;report=next;reason='选用此候选'}
            last={value:score.value,reason,missed:score.missed,stats:next.baseline.stats,warnings:next.baseline.warnings};
            logs.push('候选 '+(i+1)+' · '+(score.value??'—')+' · '+reason);paint();
          }
          logs.push(leader.eligible?'已完成实算筛选，请核对未验证的规则。':'未找到符合全部已知条件的候选，保留本轮起点。');
        }catch(error){logs.push(error.name==='AbortError'?'已停止，未写入角色库。':error.message);if(!job&&el.isConnected)paint()}
        finally{if(job&&run===job){await remember();run=null;if(el.isConnected)paint()}}
      };
      paint();
      if(autoOpen&&el.isConnected)await syncPreview(true);
    }catch(error){el.textContent='无法打开该草稿：'+error.message}
  }
  window.BuildAgent=Object.freeze({compile,card,persist,restoreCard,discard});
})();
