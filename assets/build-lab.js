/* A computation belongs to one immutable revision; never persist results as imported snapshots. */
(() => {
  'use strict';
  const M=window.P2FBuildModel,esc=escAttr;
  let environment=null,loaded,request=0,autoFor=null,timer,controller;
  const results=new Map(),failures=new Map();
  const key=d=>[d.id,d.revision,environment?.engine?.version].join(':');
  const current=()=>window.BuildCenter?.current?.()||M.load();
  const active=d=>{const r=current();return r?.id===d.id&&r.revision===d.revision&&r.payload===d.payload};
  const failure=d=>{const entry=d&&failures.get(key(d));return entry?.payload===d?.payload?entry?.message:undefined};
  const view=d=>{const entry=d&&results.get(key(d));return entry?.payload===d?.payload&&!failure(d)?entry?.report:undefined};
  const contextKey=d=>JSON.stringify([d.character?.level,d.tree?.classKey,d.character?.ascendancyId,d.config?.inputs]);
  function status(refresh=false){
    if(!loaded||refresh)loaded=fetch('/api/build/status',{cache:'no-store'}).then(r=>{if(!r.ok)throw Error();return r.json()}).catch(()=>({engine:{available:false,missing:['本机服务未响应']},gems:{available:false}})).then(v=>environment=v);
    return loaded;
  }
  function cancel(){++request;clearTimeout(timer);controller?.abort();controller=null}
  async function simulate(xml,revision,options={}){
    const {engine}=await status();
    if(!engine.available)throw Error('计算引擎不可用：'+engine.missing.join('、'));
    const body={buildXml:xml,revision,verify:!!options.verify};
    if(options.candidate)body.candidateXml=options.candidate;
    const r=await fetch('/api/build/compare',{method:'POST',body:JSON.stringify(body),headers:{'Content-Type':'application/json'},signal:options.signal});
    const data=await r.json();
    if(!r.ok||data.error)throw Error(data.error||'计算请求失败');
    if(data.snapshot!==false||data.revision!==revision||data.version!==engine.version||!data.baseline?.stats||!Number.isFinite(data.baseline.stats.Life))throw Error('实算结果版本不匹配或没有有效数值。');
    return data;
  }
  function verify(d,computed){
    const v=computed.verification,r=computed.baseline;if(!v)return ['当前引擎没有提供往返验证结果'];
    const missing=[];
    if(!v.roundTrip)missing.push('PoB2 再导出后运行状态不一致');
    const expected=BuildDraft.classId(d.tree.classKey);
    if(expected>0&&r.classId!==expected)missing.push('引擎职业与当前方案不符');
    if(d.mainGroup&&r.group!==d.mainGroup)missing.push('主组未被正确识别');
    if(d.tree.version&&d.tree.version!==r.treeVersion)missing.push('引擎实际加载的天赋树版本与原档不同');
    if(r.requestedEffectMatched===false||v.requestedEffectMatched===false)missing.push('PoB2 已回退到其他主动效果，请在技能连线中重新选择。');
    const loadedNodes=new Set(v.allocated.map(String));
    const sourceNodes=d.source==='pob2'?(d.passives||[]).map(p=>p.id).filter(Boolean):[];
    const missed=[...new Set([...d.tree.main,...d.tree.asc,...sourceNodes].map(String))].filter(id=>!loadedNodes.has(id));
    if(missed.length)missing.push('当前 PoB2 未载入 '+missed.length+' 个原档天赋（'+missed.slice(0,5).join('、')+(missed.length>5?'…':'')+'）');
    for(const s of d.skills)for(const [j,g] of s.gems.entries())if(g.id&&v.gems[s.group+':'+(j+1)]!==g.id)missing.push('未识别第 '+s.group+' 组的第 '+(j+1)+' 颗宝石');
    for(const p of d.passives)if(p.weapon_sets?.length&&r.nodeModes&&(p.weapon_sets.length!==1||p.weapon_sets[0]!==r.nodeModes[p.id]))missing.push('武器组天赋不一致：'+p.id);
    for(const s of d.equipment.sockets)if(r.socketed&&r.socketed[s.nodeId]!==s.itemId)missing.push('珠宝插槽未生效：'+s.nodeId);
    for(const s of d.equipment.slots){
      if(/Flask|Charm/.test(s.slot))continue;
      if(/^Weapon [12]/.test(s.slot)&&!BuildRules.activeSlot(s.slot,r.weaponSet||d.equipment.weaponSet||1))continue;
      if(r.equipped[s.slot.replace(/ (?:Swap|Set 3)$/,'')]!==s.itemId)missing.push('未生效装备：'+BuildLabels.slot(s.slot));
    }
    return missing;
  }
  // Display choices belong to this browser, never to the exported XML or AI baseline.
  const picks=new Map();
  const pickKey=d=>'p2f.dps.v1.'+d.id;
  const identity=s=>JSON.stringify([s.slot||'',s.effect||1,s.gems[0]?.id||s.gems[0]?.name]);
  function effects(d,group){
    const rows=view(d)?.baseline.effects?.[group];
    return Array.isArray(rows)?rows.filter(x=>Number.isInteger(x.index)&&x.index>0&&x.name):[];
  }
  function availableGroups(d){
    return (d.skills||[]).filter(s=>s.enabled!==false&&s.gems[0]&&s.gems[0].enabled!==false);
  }
  function selected(d){
    const list=availableGroups(d),key=pickKey(d);
    let saved=picks.get(key);
    if(!saved)try{saved=JSON.parse(localStorage.getItem(key))}catch{}
    const found=[];
    if(Array.isArray(saved))for(const choice of saved.slice(0,2)){
      const matches=list.filter(s=>identity(s)===choice?.identity);
      const row=matches.find(s=>s.group===choice.group)||(matches.length===1?matches[0]:null);
      if(row&&!found.includes(row.group))found.push(row.group);
    }
    if(found.length)return found;
    const fallback=list.find(s=>s.group===d.mainGroup)||list.find(s=>s.includeInFullDPS)||list[0];
    return fallback?[fallback.group]:[];
  }
  function choose(d,groups){
    if(controller)throw Error('请等待当前实算结束后再选择技能。');
    if(!active(d)||!groups.length||groups.length>2||new Set(groups).size!==groups.length)throw Error('请选择 1～2 个不同的技能组。');
    const list=availableGroups(d);
    const choices=groups.map(group=>{
      const row=list.find(s=>s.group===group);if(!row)throw Error('请选择已启用的技能。');
      return {group,identity:identity(row)};
    });
    try{localStorage.setItem(pickKey(d),JSON.stringify(choices));picks.delete(pickKey(d))}catch{picks.set(pickKey(d),choices)}
    BuildCenter.render();
    if(autoFor===d.id&&!controller){clearTimeout(timer);timer=setTimeout(()=>calculate(d),250)}
  }
  function skillDps(d,group){
    if(controller&&active(d))return {note:'计算中…'};
    if(failure(d))return {note:'计算失败'};
    const report=view(d);
    if(report?.discrepancies?.length)return {note:'核验未通过'};
    const row=report?.groupDamage?.[group];
    if(row)return row;
    if(!report&&group===d.mainGroup&&(d.skills.find(s=>s.group===group)?.effect||1)===1&&Number.isFinite(d.statsSnapshot?.CombinedDPS)&&d.statsSnapshot.CombinedDPS>0)return {value:d.statsSnapshot.CombinedDPS,note:'快照'};
    return {note:controller?'计算中…':'待计算'};
  }
  function damageRow(row,group){
    if(row?.requestedEffectMatched===false)return {note:'主动效果已变化'};
    if(row?.group!==group||!row.skill||row.skillLinked===false||(!row.skillLinked&&['Default Attack','Punch'].includes(row.skill)))return {note:'未识别技能'};
    const value=row.stats.CombinedDPS;
    const minion=row.minion;
    if(!(value>0)&&Number.isFinite(minion?.combinedDPS)&&minion.combinedDPS>0)
      return {value:minion.combinedDPS,skill:row.skill,note:'召唤物',effect:minion.skill};
    return Number.isFinite(value)&&value>0?{value,skill:row.skill}:{skill:row.skill,note:'无有效 DPS'};
  }
  function forGroup(d,group){
    if(group===d.mainGroup)return d;
    if(!availableGroups(d).some(s=>s.group===group))throw Error('目标输出组未启用或已不存在。');
    const doc=PobCodec.parse(d.payload),build=doc.querySelector('Build');
    build.removeAttribute('mainSkillIndex');build.setAttribute('mainSocketGroup',String(group));
    doc.querySelector('Calcs > Input[name="skill_number"]')?.setAttribute('number',String(group));
    return {...d,mainGroup:group,payload:PobCodec.serialize(doc)};
  }
  async function calculate(d,verifyExport=false){
    if(!active(d)||d.source!=='pob2')return;
    cancel();const seq=request;controller=new AbortController();const signal=controller.signal;
    BuildCenter.render();
    try{
      const data=await simulate(d.payload,d.revision,{verify:verifyExport,signal});
      if(seq!==request||!active(d))return;
      const cached=results.get(key(d)),previous=cached?.payload===d.payload?cached.report:null,groupDamage={};
      if(data.baseline.group!==d.mainGroup)throw Error('PoB2 未载入指定主技能组，请检查技能连线。');
      groupDamage[d.mainGroup]=damageRow(data.baseline,d.mainGroup);
      for(const group of selected(d)){
        if(group===d.mainGroup)continue;
        try{
          const extra=await simulate(forGroup(d,group).payload,d.revision,{signal});
          groupDamage[group]=damageRow(extra.baseline,group);
        }catch{groupDamage[group]={note:'计算失败'}}
        if(seq!==request||!active(d))return;
      }
      // A recalculation without a round trip cannot clear a known fidelity failure.
      const discrepancies=verifyExport?verify(d,data):[...(previous?.discrepancies||[])];
      if(!verifyExport&&data.baseline.requestedEffectMatched===false&&!discrepancies.length)discrepancies.push('PoB2 已回退到其他主动效果，请在技能连线中重新选择。');
      failures.delete(key(d));
      results.set(key(d),{payload:d.payload,report:{...data,groupDamage,contextKey:contextKey(d),verification:data.verification||previous?.verification,
        discrepancies,time:new Date().toLocaleTimeString()}});
      if(results.size>30)results.delete(results.keys().next().value);
    }catch(e){if(seq===request&&active(d)){
      failures.set(key(d),{payload:d.payload,message:e.message||'本地实算失败'});
      if(failures.size>30)failures.delete(failures.keys().next().value);
    }}
    finally{if(seq===request){controller=null;BuildCenter.render()}}
  }
  function changed(e){
    cancel();const d=current();
    if(e.detail?.external||e.detail?.failed||d?.id!==autoFor){autoFor=null;return}
    if(autoFor&&d?.source==='pob2'&&!view(d))timer=setTimeout(()=>calculate(d),1100);
  }
  window.addEventListener('p2f-library-change',changed);
  function issuesFor(d,ctx,result){
    if(result===undefined){
      const report=view(d);
      result=report&&!report.discrepancies?.length?{...report.baseline,allocated:report.verification?.allocated}:null;
    }
    const issues=BuildRules.check(d,{...ctx,result});
    if(!result&&view(d)?.discrepancies?.length)issues.unshift({severity:'error',code:'FIDELITY_FAILED',tab:'stats',message:'当前实算未通过核验，未采用这次属性。请检查技能组、天赋和装备。'});
    if(d.source==='pob2'&&!d.tree.classKey)issues.push({severity:'error',code:'NO_CLASS',tab:'profile',message:'请确认当前职业。'});
    for(const s of d.skills){
      if(s.gems.length>6)issues.push({severity:'error',code:'SUPPORT_COUNT',message:'第 '+s.group+' 组超过 6 颗宝石。',tab:'skills',group:s.group});
    }
    for(const attr of ['Str','Dex','Int']){
      const stats=result?.stats;
      if(stats&&stats['Req'+attr]>stats[attr])issues.push({severity:'error',code:'MISSING_'+attr,tab:'stats',message:BuildLabels.stat(attr)+'不足：需要 '+stats['Req'+attr]+'，当前 '+stats[attr]});
    }
    if(result?.group&&d.mainGroup&&result.group!==d.mainGroup)issues.push({severity:'error',code:'GROUP',tab:'skills',message:'PoB2 实算选择了其他技能组。'});
    if(d.source==='pob2'&&d.equipment.slots.length)issues.push({severity:'unknown',code:'UNVERIFIED_MODS',tab:'equipment',message:'手填词缀、特殊遗产和条件镶嵌物不能完全验证；请核对游戏限制。'});
    return issues;
  }
  const button=(id,label,disabled=false)=>'<button data-lab="'+id+'" '+(disabled?'disabled':'')+'>'+label+'</button>';
  const fmt=v=>Number.isFinite(v)?v.toLocaleString('zh-CN',{maximumFractionDigits:2}):'—';
  function bar(d){
    const real=view(d),error=failure(d);
    const engine=environment?.engine,pob=d.source==='pob2',enabled=!!engine?.available;
    const source=controller?'计算中…':real?.discrepancies?.length?'PoB2 有输出，但当前方案未通过保真核验':real?'本机实算 · '+real.time:!pob?'未含完整配装':d.edited?'已修改 · 待计算':Object.keys(d.statsSnapshot).length?'来自导入快照':'待计算';
    const version=enabled?'PoB2 '+engine.version:'引擎未就绪';
    const state=real?.discrepancies?.length?'兼容性待核对：'+real.discrepancies.slice(0,4).join('；'):real?.verification?'已通过本机 PoB2 再导出与重载检查':'';
    let changes='';
    if(real&&!real.discrepancies?.length){
      const prior=[...results.entries()].reverse().find(([k,v])=>k.startsWith(d.id+':')&&k!==key(d)&&!v.report.discrepancies?.length)?.[1].report;
      if(prior){
        const a=prior.baseline,b=real.baseline;
        const deltas=prior.contextKey!==real.contextKey?['战斗配置或角色条件已变化，不直接比较数值。']:['TotalEHP','Life','EnergyShield','Mana','SpiritUnreserved','FireResist','ColdResist','LightningResist','ChaosResist'].map(k=>{
          const diff=b.stats[k]-a.stats[k];return Number.isFinite(diff)&&diff!==0?BuildLabels.stat(k)+' '+(diff>0?'+':'')+fmt(diff):'';
        }).filter(Boolean);
        changes='<p>较上次实算 · '+esc(deltas.join('　')||'关键指标未变')+'</p>';
      }
    }
    return '<div class="bl-strip"><div class="bl-summary"><span>'+esc(source)+'</span>'+(pob?'<small>'+esc(version)+'</small>':'')+(autoFor===d.id?'<small>自动重算</small>':'')+'</div>'+
      (!pob?'':!enabled?button('setup','安装离线引擎'):button('calc',controller?'计算中…':'计算DPS',!!controller)+'<button data-bc-menu="calculation" aria-expanded="false">实算选项 <span aria-hidden="true">▾</span></button>')+
      '</div>'+changes+(error?'<p class="bc-risk">计算失败：'+esc(error)+'。已保留构筑。</p>':'')+(state?'<p class="bd-guide">'+esc(state)+'</p>':'');
  }
  function options(d){
    const enabled=!!environment?.engine?.available;
    return '<small>实算选项</small>'+button('verify','验证导出',!enabled||!!controller)+
      '<label><input type="checkbox" data-auto '+(autoFor===d.id?'checked':'')+(!enabled?' disabled':'')+'> 自动重算</label>';
  }
  function issueHtml(issues){
    return '<section class="bd-panel bl-report"><h3>构筑检查</h3><p>点击条目定位。仅检查离线资料和实算可确定的规则，不等于游戏内认证。</p>'+issues.map((x,i)=>'<button data-issue="'+i+'" class="bl-'+x.severity+'"><b>'+({error:'错误',warning:'提醒',unknown:'待核验'})[x.severity]+'</b><span>'+esc(x.message)+'</span><small>查看 →</small></button>').join('')+'</section>';
  }
  function bind(root,ctx){
    root.addEventListener('click',e=>{
      const op=e.target.closest('[data-lab]')?.dataset.lab,i=e.target.closest('[data-issue]')?.dataset.issue;
      const d=current();if(!op&&i==null)return;
      if(i!=null){const x=issuesFor(d,ctx)[+i];if(x)ctx.jump(x);return}
      if(op==='issues')return ctx.jump({tab:'checks'});
      if(op==='setup'||op==='install-engine')return setup(ctx).catch(()=>{});
      if(d&&(op==='calc'||op==='verify'))calculate(d,op==='verify');
    });
    root.addEventListener('change',e=>{
      if(!e.target.matches('[data-auto]'))return;
      if(e.target.checked){const d=current();autoFor=d.id;calculate(d)}
      else{e.target.checked=false;autoFor=null;cancel();BuildCenter.render()}
    });
  }
  const startLabel='安装离线数据模拟引擎';
  function engineButton(root, installer=environment?.installer){
    const b=root.querySelector('[data-lab="install-engine"]');
    if(!b)return;
    b.hidden=!installer||installer.installed||!(installer.canInstall||installer.running||installer.done);
    b.textContent=installer?.running?'查看引擎安装进度':installer?.done?'引擎已安装 · 等待重启':startLabel;
  }
  async function readTask(){
    const r=await fetch('/api/build/install-pob2',{cache:'no-store'}),i=await r.json();
    if(!r.ok)throw Error(i.error||'无法读取安装状态。');return i;
  }
  async function refreshInstaller(root){
    try{const i=await readTask();if(environment)environment.installer=i;engineButton(root,i)}catch{}
  }
  async function setup(ctx){
    const {engine,gems,installer}=await status(true);
    const root=document.getElementById('build-center');
    if(!root?.open&&!window.CardLive?.visible())return;
    engineButton(root,installer);
    const info=engine.available?'PoB2 '+engine.version+' · 本地桥接已就绪':'PoB2 v0.26.0 · 尚未就绪';
    let state, action, monitor=false;
    function paint(i){
      if(!state?.isConnected)return;
      if(environment)environment.installer=i;
      const done=i.done&&!i.installed;
      state.textContent=i.installed?'可以使用本地实算。':done?'安装与实算自检通过。请停止并重新启动工作台服务；只刷新网页不会重新加载引擎。':
        i.error||i.status||i.reason||'等待确认安装。';
      state.classList.toggle('is-error',!!i.error&&!i.running&&!done);
      action.disabled=i.running||done||i.installed||!i.canInstall;
      action.hidden=i.installed;
      action.textContent=i.running?'正在安装…':done?'等待重启':i.error?'重试安装':startLabel;
      engineButton(root,i);
    }
    const online=installer||{canInstall:false,error:'此工作台服务尚未提供网页安装入口。请重启新版工作台，或使用 install-pob2.bat。'};
    const isOpen=()=>state?.isConnected&&state.closest('dialog')?.open;
    async function watch(){
      if(monitor)return;monitor=true;
      try{
        while(isOpen()){
          const i=await readTask();paint(i);
          if(!i.running)break;
          await new Promise(resolve=>setTimeout(resolve,850));
        }
      }catch{
        if(isOpen()){
          state.textContent='暂时无法读取进度。安装可能仍在后台运行，重新打开此窗口可查询。';
          action.disabled=true;
        }
      }finally{monitor=false}
    }
    ctx.popup('离线组件', '<h3>'+esc(info)+'</h3><p>Windows x64 可在此安装固定版本。需联网下载（源码归档可能达数百 MB），校验并实算自检后才启用。不覆盖现有 PoB2，也不会改变角色库。</p><div id="bl-install-state" role="status" aria-live="polite"></div><div class="bd-actions"><button class="strong" data-desk="install-engine">'+startLabel+'</button></div><p>下载不顺畅？可在工作台目录运行 <code>install-pob2.bat</code>，或使用 <code>python tools/install_pob2.py --archive &quot;官方源码 ZIP 路径&quot;</code> 离线安装。</p><h3>游戏宝石映射 · '+(gems.gameIds??0)+' 个 ID</h3><p>已匹配中文目录 '+(gems.mapped??0)+' 项。可单独导入固定版本的 Gems.lua；只安装宝石 ID，不启用实算。</p><input id="bl-gems" type="file" accept=".lua"><div class="bd-actions"><button data-desk="install-gems">校验并安装宝石映射</button></div>',async cmd=>{
      if(cmd==='install-engine'){
        if(action.disabled||!confirm('确认联网安装 PoB2 v0.26.0？将优先尝试本机配置的镜像，失败后尝试 GitHub。下载期间可关闭此窗口，任务会在工作台服务中继续。'))return;
        action.disabled=true;state.textContent='正在启动安装任务…';
        try{
          const r=await fetch('/api/build/install-pob2',{method:'POST',headers:{'Content-Type':'application/json'},body:'{"confirm":true}'}),data=await r.json();
          if(!r.ok)throw Error(data.error||'无法启动安装任务。');
          if(isOpen())paint({...online,...data});
          await watch();
        }catch(e){if(isOpen()){state.textContent=e.message;action.disabled=false}}
      }else if(cmd==='install-gems'){
        const file=document.querySelector('#bl-gems').files[0];if(!file||file.size>2097152)throw Error('请选择不超过 2 MiB 的原版 Gems.lua。');
        const r=await fetch('/api/build/install-gems',{method:'POST',body:file,headers:{'Content-Type':'application/octet-stream'}}),result=await r.json();
        if(!r.ok||!result.available)throw Error(result.error||'安装失败');
        document.querySelector('#bl-gems').parentNode.textContent='宝石映射已安装。请保存操作后刷新工作台。';
      }
    });
    state=document.querySelector('#bl-install-state');
    action=state.closest('dialog').querySelector('[data-desk="install-engine"]');
    paint(online);
    if(online.running)void watch();
  }
  window.BuildLab={status,view,bar,options,issueHtml,issuesFor,bind,simulate,calculate,cancel,verify,engineButton,refreshInstaller,availableGroups,selected,choose,skillDps,effects,forGroup,damageRow,isCalculating:()=>!!controller};
})();
