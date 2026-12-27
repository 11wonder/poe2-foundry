/* Manual and assistant changes share one revision-bound preview and commit. */
window.PobCardEdit = (() => {
  'use strict';
  const slots = {Weapon:'Weapon 1', Offhand:'Weapon 2', Weapon2:'Weapon 1 Swap', Offhand2:'Weapon 2 Swap',
    Weapon3:'Weapon 1 Set 3', Offhand3:'Weapon 2 Set 3', Helm:'Helmet', BodyArmour:'Body Armour',
    Ring:'Ring 1', Ring2:'Ring 2', Ring3:'Ring 3'};
  const zh = {'Weapon 1':'主手 I','Weapon 2':'副手 I','Weapon 1 Swap':'主手 II','Weapon 2 Swap':'副手 II',
    'Weapon 1 Set 3':'主手 III','Weapon 2 Set 3':'副手 III',Helmet:'头盔','Body Armour':'胸甲',
    Gloves:'手套',Boots:'鞋子',Amulet:'项链',Belt:'腰带'};
  function button(text, fn, style='') {
    const el = document.createElement('button');
    el.type='button'; el.className='bd-tb-btn '+style; el.textContent=text;
    el.onclick=e=>{e.stopPropagation(); fn();};
    return el;
  }
  function download(name, text) {
    const a=document.createElement('a');
    a.href=URL.createObjectURL(new Blob([text],{type:'text/plain;charset=utf-8'}));
    a.download=name; a.click(); setTimeout(()=>URL.revokeObjectURL(a.href),30000);
  }
  async function review(request, op, title, en, valid) {
    const preview = await request('preview',op);
    if (!valid()) return false;
    if (!preview.changed) throw Error(en?'No changes':'没有变化');
    if (!preview.changes.length) throw Error(en?'Unable to preview changes':'无法生成变更预览');
    const dialog=document.createElement('dialog');
    dialog.className='pce-dialog pce-review';
    const heading=document.createElement('h3');
    heading.textContent=(en?'Review changes · ':'确认修改 · ')+title;
    const body=document.createElement('section');
    for (const row of preview.changes) {
      const label=document.createElement('strong');
      label.textContent=row.field;
      body.append(label);
      for (const [prefix,value] of [['− ',row.before],['+ ',row.after]]) {
        const block=document.createElement('pre');
        block.textContent=prefix+(value||'—');
        block.style.color=prefix.startsWith('+')?'#9edeba':'#efa69e';
        body.append(block);
      }
    }
    const footer=document.createElement('footer');
    footer.append(button(en?'Cancel':'取消',()=>dialog.close('cancel')),
      button(en?'Apply changes':'确认应用',()=>dialog.close('apply'),'btn-primary'));
    dialog.append(heading,body,footer);
    document.body.append(dialog);
    const confirmed=await new Promise(resolve=>{
      dialog.onclose=()=>{dialog.remove();resolve(dialog.returnValue==='apply');};
      dialog.showModal();
    });
    if (!confirmed || !valid()) return false;
    await request('edit',op);
    return true;
  }

  async function suggestionContext(builds) {
    if (builds.length!==1) return null;
    const {id,name,note}=builds[0];
    const state=await editorCall(id,'inspect');
    if (!state.revision) return null;
    const prompt='If the user requests specific changes to this attached PoB, explain them and optionally append ONE fenced p2f-ops JSON array of 1-20 operations. Never claim to have saved changes. Use exact zero-based indices. Supported examples: '+
      JSON.stringify([{kind:'level',level:92},{kind:'gem',group:0,gem:0,level:20,quality:20,enabled:true},
        {kind:'replace_gem',group:0,gem:0,id:'exact gem name',level:20,quality:20,enabled:true},
        {kind:'equip',slot:'Belt',item:'Mageblood',ilvl:82,roll:50,mods:[]}])+
      '. Equipment item must be an atlas slug. Tree operation is {"kind":"tree","plan":FULL_PLANNER_OBJECT} only if a full poe2-foundry passive-build v1 plan is available. Never invent identifiers. Current groups: '+
      JSON.stringify(state.groups.map(g=>[g.index,g.gems.map(x=>[x.index,x.name,x.level,x.quality,x.enabled])]));
    return {id,revision:state.revision,title:(note||name||id)+' · '+id,prompt};
  }

  async function editorCall(id,action,revision,op) {
    const resp=await fetch('/api/builds/editor',{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({id,action,revision,op,lang:ACTIVE_LANG==='us'?'en':'zh'})});
    const data=await resp.json();
    if(!resp.ok) throw Error(data.error||resp.statusText);
    return data;
  }

  function offer(wrap,reply,context) {
    const match=context && /\x60{3}p2f-ops\s*([\s\S]*?)\x60{3}/i.exec(reply);
    if (!match || !wrap) return;
    let ops;
    try { ops=JSON.parse(match[1]); } catch { return; }
    if (!Array.isArray(ops)||!ops.length||ops.length>20) return;
    const {id,revision,title}=context;
    const en=ACTIVE_LANG==='us';
    const status=document.createElement('span');
    const btn=button((en?'Preview edits · ':'预览修改 · ')+title,async()=>{
      if (BD_CARDS.id && BD_CARDS.id!==id) {
        status.textContent=en?'Open the referenced card first.':'请先打开引用的角色卡片。';return;
      }
      const current=BD_CARDS.ticket();
      const valid=()=>current() && wrap.isConnected;
      btn.disabled=true;
      status.textContent='';
      try {
        const request=(a,o)=>editorCall(id,a,revision,o);
        if (!await review(request,{kind:'batch',ops},title,en,valid)) {btn.disabled=false;return;}
        status.textContent=en?'Saved. Undo on the card.':'已保存，可在卡片中整批撤销。';
        if (valid()) {
          if (BD_CARDS.id===id) await openSavedBdCard(id);
          else await ensureBdCardsLoaded(true);
        }
      } catch(e) {status.textContent=e.message;btn.disabled=false;}
    });
    wrap.append(btn,status);
  }


  async function mount(view, card, en, weaponSet) {
    if (!card.id || card.snapshot?.source!=='pob') return;
    const t=(cn,us)=>en?us:cn;
    const bar=document.createElement('div'); bar.className='pce-bar';
    const status=document.createElement('span'); status.role='status'; bar.append(status);
    view.querySelector('.bd-hero').after(bar);
    let data, busy=false;
    async function request(action, op) {
      const r=await fetch('/api/builds/editor',{method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({id:card.id,action,revision:data?.revision,op,lang:en?'en':'zh'})});
      const result=await r.json();
      if(!r.ok) throw new Error(result.error || `HTTP ${r.status}`);
      return result;
    }
    try { data=await request('inspect'); }
    catch(err){status.textContent=err.message;return;}
    if (!bar.isConnected) return;
    if (data.readonly) {
      status.textContent=t('这张旧卡没有 PoB2 原档。重新导入原导出码后即可编辑。','This card has no source. Reimport the original PoB2 code to edit it.');
      return;
    }
    if(data.revision!==card.edit_revision){status.textContent=t('卡片已变化，请重新打开。','Card changed. Reopen to refresh.');return;}
    const valid=()=>bar.isConnected && BD_CARDS.active===card && BD_CARDS.revision===data.revision;
    const confirmChange=op=>{
      const current=BD_CARDS.ticket();
      return review(request,op,card.note||card.snapshot.character?.name||card.id,en,()=>valid()&&current());
    };
    const hint=data.edited?t('已保存到本机 · 待重算','Saved locally · stats pending'):t('PoB2 · 原始版本','PoB2 · original');
    status.textContent=hint;
    async function change(op,dialog) {
      if(busy||!bar.isConnected) return;
      busy=true; status.textContent=t('正在保存…','Saving…');
      if(dialog) dialog.querySelector('button[type=submit]').disabled=true;
      try {
        if (!await confirmChange(op)) {
          status.textContent=hint;
          if(dialog?.open) dialog.querySelector('button[type=submit]').disabled=false;
          return;
        }
        dialog?.close();
        if(!valid()) return;
        status.textContent=t('已保存，正在刷新…','Saved. Refreshing…');
        const res=await fetch(apiUrl('/api/builds/'+card.id));
        if(!res.ok) throw new Error(t('已保存，请重新打开卡片。','Saved. Reopen this card.'));
        const next=await res.json();
        if(!valid()) return;
        const scroll=view.scrollTop;
        BD_CARDS.select(next); BD_CARDS.weaponSet=weaponSet;
        renderBdCardDetail(next); view.scrollTop=scroll;
      } catch(err) {
        status.textContent=err.message;
        if(dialog?.open){dialog.querySelector('[role=alert]').textContent=err.message;dialog.querySelector('button[type=submit]').disabled=false;}
      } finally { busy=false; }
    }
    async function saveSkills(op, dialog) {
      if(busy||!bar.isConnected) return;
      busy=true; status.textContent=t('正在保存…','Saving…');
      try {
        if (!await confirmChange(op)) {status.textContent=hint;return;}
        if(!valid()) return;
        const result=await fetch(apiUrl('/api/builds/'+card.id));
        if(!result.ok) throw new Error(t('已保存，请重新打开卡片。','Saved. Reopen this card.'));
        const next=await result.json();
        if(!valid()) return;
        const scroll=view.scrollTop;
        BD_CARDS.select(next);BD_CARDS.weaponSet=weaponSet;
        if(dialog?.open) dialog.close();
        renderBdCardDetail(next);view.scrollTop=scroll;
      }catch(err){
        const alert=dialog?.querySelector('[role=alert]');if(alert)alert.textContent=err.message;
        else status.textContent=err.message;
      }finally{busy=false;}
    }
    function openSkills(selected) {
      if(busy || !window.PobSkillPicker) return;
      hideBdTooltip(); window.AffixTip?.close();
      const dialog=document.createElement('dialog'); dialog.className='pce-dialog pce-skill-dialog';
      const form=document.createElement('form'), heading=document.createElement('h3'), body=document.createElement('section'), alert=document.createElement('p'), footer=document.createElement('footer');
      heading.textContent=en?'Skill groups':'技能组';alert.setAttribute('role','alert');
      const cancel=document.createElement('button');cancel.type='button';cancel.className='btn';cancel.textContent=en?'Close':'关闭';
      const submit=document.createElement('button');submit.type='submit';submit.className='btn btn-primary';submit.hidden=true;submit.textContent=en?'Save gem changes':'保存宝石修改';
      footer.append(cancel,submit);form.append(heading,body,alert,footer);dialog.append(form);
      let picker;
      const skillRequest=(action,op)=>request(action,op);
      const skillSave=async(op)=>saveSkills(op,dialog);
      dialog.onclose=()=>dialog.remove();cancel.onclick=()=>dialog.close();
       form.onsubmit=async e=>{e.preventDefault();try{const op=picker?.();if(op) await saveSkills(op,dialog);}catch(err){alert.textContent=err.message;}};
      document.body.append(dialog);dialog.showModal();
      picker=window.PobSkillPicker(dialog,body,submit,{data,selected,en,request:skillRequest,save:skillSave});
    }
    function open(kind, selected) {
      if(busy) return;
      hideBdTooltip(); window.AffixTip?.close();
      const dialog=document.createElement('dialog'); dialog.className='pce-dialog';
      const labels={level:t('角色等级','Character level'),item:t('装备与词缀','Equipment & modifiers'),tree:t('应用当前天赋规划','Apply current tree plan')};
      dialog.innerHTML=`<form><h3>${labels[kind]}</h3><section></section><p role="alert"></p><footer><button type="button" class="btn">${t('取消','Cancel')}</button><button type="submit" class="btn btn-primary">${t('保存到卡片','Save to card')}</button></footer></form>`;
      const form=dialog.querySelector('form'), body=form.querySelector('section');
      const field=(text,type)=>{
        const label=document.createElement('label');label.textContent=text;
        const input=document.createElement(type);label.append(input);body.append(label);return input;
      };
      const number=(name,value,min)=>{
        const el=field(name,'input');el.type='number';el.required=true;el.min=min;el.max=100;el.value=value;return el;
      };
      let operation;
      if(kind==='level') {
        const level=number(t('等级 · 1–100','Level · 1–100'),data.level,1);
        operation=()=>({kind,level:level.valueAsNumber});
      } else if(kind==='item') {
        dialog.classList.add('pce-gear-dialog');
        const slotName=name=>en?name:zh[name]||name.replace(/^Ring /,'戒指 ').replace(/^Charm /,'咒符 ').replace(/^Flask /,'药剂 ');
        operation=PobGearPicker(dialog, body, form.querySelector('button[type=submit]'), {
          data,selected,en,slotName,request,save:op=>change(op,dialog)
        });
      } else {
        if(!TREE.loaded){status.textContent=t('请先导入天赋树，在规划器中调整后返回卡片。','Load in Tree, adjust your plan and return here.');return;}
        const plan=treeBuildData();
        const names=[plan.name, plan.class, plan.ascendancy].filter(Boolean).join(' · ');
        const groups=['passives','ascendancy_passives','weapon_set_1','weapon_set_2','weapon_set_3'];
        const nodes=obj=>new Set(groups
          .flatMap(k=>obj[k]||[]).concat(obj.class_start,obj.ascendancy_start).filter(Boolean).map(String));
        const before=nodes(card.snapshot.tree_build||{}), after=nodes(plan);
        const removed=[...before].filter(id=>!after.has(id)),added=[...after].filter(id=>!before.has(id));
        body.textContent=names+`\n${before.size} → ${after.size}  (+${added.length} / −${removed.length})\n`+
          t('替换当前天赋方案，不校验路径连通性。请核对变动，规划器可能已移除未连接的点。','Replace this spec without validating paths. Check the changes: the planner may have pruned disconnected nodes.');
        let accept;
        if(removed.length){
          const info=document.createElement('p');
          info.textContent=t('规划器中缺少：','Missing in planner: ')+removed.map(id=>TREE.nodes[id]?.n||id).join(' · ');
          body.append(info);
          accept=field(t('移除上述节点（默认保留）','Remove these nodes (kept by default)'),'input');
          accept.type='checkbox';
        }
        operation=()=>{
          const next={...plan};
          if(accept && !accept.checked) for(const key of groups){
            const retained=(card.snapshot.tree_build[key]||[]).filter(id=>removed.includes(String(id)));
            next[key]=plan[key].concat(retained);
          }
          return {kind,plan:next};
        };
      }
      form.onsubmit=e=>{e.preventDefault();const op=operation();if(op) change(op,dialog);};
      form.querySelector('button').onclick=()=>dialog.close();
      dialog.onclose=()=>dialog.remove();document.body.append(dialog);dialog.showModal();
    }
    const action=(id,text,fn,disabled=false)=>{
      const b=button(text,fn);b.disabled=disabled;b.dataset.pce=id;bar.append(b);
    };
    action('level',t('等级','Level'),()=>open('level'));
    action('item',t('装备','Gear'),()=>open('item'));
    action('gem',t('技能组','Skill groups'),()=>openSkills(),false);
    action('tree',t('应用天赋规划','Apply tree'),()=>open('tree'));
    action('undo',t('撤销','Undo'),()=>change({kind:'undo'}),!data.undo);
    action('redo',t('重做','Redo'),()=>change({kind:'redo'}),!data.redo);
    action('restore',t('恢复原稿','Restore'),()=>{if(confirm(t('恢复导入原稿？可撤销。','Restore the original import? You can undo this.'))) change({kind:'restore'});},!data.edited);
    for(const format of ['code','xml']) action(format,format==='code'?t('复制 PoB2 码','Copy PoB2 code'):t('导出 XML','Export XML'),async()=>{
      try {
        const file=await request('export');
        if(format==='xml') download(`PoB2-${card.id}.xml`,file.xml);
        else {
          try {await navigator.clipboard.writeText(file.code);status.textContent=t('已复制 PoB2 导出码','PoB2 code copied');}
          catch {download(`PoB2-${card.id}.txt`,file.code);status.textContent=t('剪贴板不可用，已下载导出码','Clipboard unavailable. Code downloaded.');}
        }
      }catch(err){status.textContent=err.message;}
    });
    for(const slot of view.querySelectorAll('[data-pob-slot]')){
      const name=slots[slot.dataset.pobSlot]||slot.dataset.pobSlot;
      if(!data.slots.some(s=>s.name===name)) continue;
      const edit=button('✎',()=>open('item',name),'pce-field');
      edit.title=t('编辑 ','Edit ')+(en?name:zh[name]||name);edit.setAttribute('aria-label',edit.title);slot.closest('.bd-slot')?.append(edit);
    }
    const shown=data.groups.filter(g=>g.display.length);
    view.querySelectorAll('#bd-sec-skills .bd-skill-card').forEach((el,i)=>{
      const g=el.dataset.pobSkillGroup === '' ? shown[i] : data.groups.find(x=>x.index===Number(el.dataset.pobSkillGroup));
      if(!g?.display.length || g.protected) return;
      el.querySelector('.bd-skill-hd').append(button(t('编辑','Edit'),()=>openSkills(`${g.index}:${g.display[0]}`)));
    });
    view.querySelector('#bd-sec-skills .bd-panel-hd')?.append(button(t('管理技能组','Manage skill groups'),()=>openSkills()));
  }
  return {mount,offer,suggestionContext};
})();
