/* The editor sends one field change at a time. Never round-trip a rendered card. */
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
    const hint=data.edited?t('已保存到本机 · 待重算','Saved locally · stats pending'):t('PoB2 · 原始版本','PoB2 · original');
    status.textContent=hint;
    async function change(op,dialog) {
      if(busy||!bar.isConnected) return;
      busy=true; status.textContent=t('正在保存…','Saving…');
      if(dialog) dialog.querySelector('button[type=submit]').disabled=true;
      try {
        await request('edit', op);
        dialog?.close();
        if(!bar.isConnected) return;
        status.textContent=t('已保存，正在刷新…','Saved. Refreshing…');
        const res=await fetch(apiUrl('/api/builds/'+card.id));
        if(!res.ok) throw new Error(t('已保存，请重新打开卡片。','Saved. Reopen this card.'));
        const next=await res.json();
        if(!bar.isConnected) return;
        const scroll=view.scrollTop;
        BD_CARDS.active=next; BD_CARDS.weaponSet=weaponSet;
        renderBdCardDetail(next); view.scrollTop=scroll;
      } catch(err) {
        status.textContent=err.message;
        if(dialog?.open){dialog.querySelector('[role=alert]').textContent=err.message;dialog.querySelector('button[type=submit]').disabled=false;}
      } finally { busy=false; }
    }
    function open(kind, selected) {
      if(busy) return;
      hideBdTooltip(); window.AffixTip?.close();
      const dialog=document.createElement('dialog'); dialog.className='pce-dialog';
      const labels={level:t('角色等级','Character level'),gem:t('技能宝石','Skill gems'),item:t('装备与词缀','Equipment & modifiers'),tree:t('应用当前天赋规划','Apply current tree plan')};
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
        const slot=field(t('装备栏位','Equipment slot'),'select');
        const text=field(t('PoB2 物品文本（Rarity: …）· 清空即卸下','PoB2 item text (Rarity: …) · clear to unequip'),'textarea');
        text.spellcheck=false; text.maxLength=65536;
        for(const {name,item} of data.slots){
          const label=en?name:zh[name]||name.replace(/^Ring /,'戒指 ').replace(/^Charm /,'咒符 ').replace(/^Flask /,'药剂 ');
          slot.add(new Option(label+(item?'':' —'),name));
        }
        slot.value=selected || data.slots.find(x=>x.item)?.name || slot.options[0].value;
        slot.onchange=()=>{text.value=data.slots[slot.selectedIndex]?.item.trim()||'';};slot.onchange();
        operation=()=>({kind,slot:slot.value,item:text.value});
      } else if(kind==='gem') {
        const choice=field(t('技能组 / 宝石','Group / gem'),'select');
        const gems=[];
        for(const g of data.groups) for(const gem of g.gems){
          const key=`${g.index}:${gem.index}`;
          const disabled=g.enabled?'':t('（整组停用）',' (group disabled)');
          choice.add(new Option(`${g.index+1}.${gem.index+1}  ${g.label||''} · ${gem.name}${disabled}`,key));
          gems.push(gem);
        }
        if(selected) choice.value=selected;
        const level=number(t('宝石等级','Level'),1,1),quality=number(t('品质 %','Quality %'),0,0);
        const enabled=field(t('启用宝石','Enable gem'),'input');enabled.type='checkbox';
        choice.onchange=()=>{const g=gems[choice.selectedIndex];level.value=g.level;quality.value=g.quality;enabled.checked=g.enabled;};choice.onchange();
        operation=()=>{const [group,gem]=choice.value.split(':').map(Number);return {kind,group,gem,level:level.valueAsNumber,quality:quality.valueAsNumber,enabled:enabled.checked};};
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
      form.onsubmit=e=>{e.preventDefault();change(operation(),dialog);};
      form.querySelector('button').onclick=()=>dialog.close();
      dialog.onclose=()=>dialog.remove();document.body.append(dialog);dialog.showModal();
    }
    const action=(id,text,fn,disabled=false)=>{
      const b=button(text,fn);b.disabled=disabled;b.dataset.pce=id;bar.append(b);
    };
    action('level',t('等级','Level'),()=>open('level'));
    action('item',t('装备','Gear'),()=>open('item'));
    action('gem',t('宝石','Gems'),()=>open('gem'),!data.groups.some(g=>g.gems.length));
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
      edit.title=t('编辑 ','Edit ')+(en?name:zh[name]||name);edit.setAttribute('aria-label',edit.title);slot.append(edit);
    }
    const shown=data.groups.filter(g=>g.display.length);
    view.querySelectorAll('#bd-sec-skills .bd-skill-card').forEach((el,i)=>{
      const g=shown[i];if(!g) return;
      el.querySelector('.bd-skill-hd').append(button(t('编辑','Edit'),()=>open('gem',`${g.index}:${g.display[0]}`)));
    });
  }
  return {mount};
})();
