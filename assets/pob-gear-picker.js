/* Card editing uses the atlas and numeric fields; the PoB source stays server-side. */
window.PobGearPicker = function (dialog, body, submit, {data, selected, en, slotName, request, save}) {
  const t = (cn, us) => en ? us : cn;
  const el = (tag, text, cls) => Object.assign(document.createElement(tag), {textContent:text || '', className:cls || ''});
  const control = (where, label, tag) => {
    const row = el('label', label), input = el(tag);
    row.append(input); where.append(row); return input;
  };
  const addButton = (where, text, click, cls='btn') => {
    const button = el('button', text, cls); button.type='button'; button.onclick=click; where.append(button); return button;
  };
  const alert = dialog.querySelector('[role=alert]');
  const slot = control(body, t(zhLabel('装备栏位', '裝備欄位'),'Equipment slot'), 'select');
  for (const {name,filled} of data.slots) slot.add(new Option(slotName(name) + (filled ? '' : ' —'), name));
  slot.value = selected || data.slots.find(s => s.filled)?.name || data.slots[0].name;
  const pane = el('div', '', 'pce-gear'), actions = el('div', '', 'pce-gear-actions');
  body.append(pane, actions);
  let generation=0, plan=null;
  const reset = () => {
    ++generation; plan=null; submit.disabled=true; submit.hidden=true; pane.replaceChildren(); actions.replaceChildren(); alert.textContent='';
    return generation;
  };
  function title(where, item, icon) {
    const head=el('header','','pce-item-title');
    head.dataset.rarity=item.rarity.toLowerCase();
    if (/^\/(?:unique|base)-images\/[^/?#]+$/.test(icon || '')) {
      const img=el('img'); img.src=icon; img.alt=''; head.append(img);
    }
    const caption=el('div'); caption.append(el('strong', item.name || item.base));
    if(item.base && item.name!==item.base) caption.append(el('small',item.base));
    head.append(caption); where.append(head);
  }
  function showSpares(where, items, name) {
    if(!items?.length) return;
    const group=el('section','','pce-spares');
    group.append(el('small',t(zhLabel('备用物品', '備用物品'),'Spare items'),'pce-gear-meta'));
    const list=el('div','','pce-spare-list');
    for(const item of items) {
      const button=addButton(list,'',async()=>{
        button.disabled=true;alert.textContent='';
        try{await save({kind:'equip_spare',slot:name,item:item.id});}
        catch(err){error(err);}
        finally{if(button.isConnected)button.disabled=false;}
      },'pce-spare');
      title(button,item,item.icon);
    }
    group.append(list);where.append(group);
  }
  function num(where,label,value,min,max,step) {
    const n=control(where,label,'input'); n.type='number'; n.value=value; n.min=min; n.max=max; n.step=step; n.required=true; return n;
  }
  function error(err) {alert.textContent=err.message;}
  async function current() {
    const epoch=reset(), name=slot.value;
    pane.textContent=t(zhLabel('正在读取装备…', '正在讀取裝備…'),'Loading equipment…');
    try {
      const {item,spares}=await request('gear',{slot:name});
      if(epoch!==generation || !dialog.isConnected) return;
      pane.replaceChildren();
      addButton(actions,item?t(zhLabel('更换装备', '更換裝備'),'Replace item'):t(zhLabel('选择装备', '選擇裝備'),'Choose item'),choose);
      if(!item){pane.textContent=t(zhLabel('此栏位未装备', '此欄位未裝備'),'Nothing equipped in this slot');showSpares(pane,spares,name);return;}
      title(pane,item,item.icon);
      const stats=el('p',`${t(zhLabel('物品等级', '物品等級'),'Item level')} ${item.ilvl || '—'} · ${t('插槽','Sockets')} ${item.sockets_total}`,'pce-gear-meta');
      if(item.corrupted) stats.append(el('span',t(' · 已腐化',' · Corrupted'),'pce-corrupted'));
      pane.append(stats);
      if(item.socketed_runes?.length) pane.append(el('p',item.socketed_runes.join(' · '),'pce-gear-meta'));
      const quality=num(pane,t(zhLabel('品质 %', '品質 %'),'Quality %'),item.quality ?? 0,0,100,1);
      const inputs=[];
      const groupNames={granted_skills:t(zhLabel('获得技能', '獲得技能'),'Granted skills'),rune_mods:t(zhLabel('镶嵌物', '鑲嵌物'),'Socketed effects'),implicits:t(zhLabel('固有词缀', '固有詞綴'),'Implicits'),enchants:t('附魔','Enchants'),desecrated:t(zhLabel('亵渎词缀', '褻瀆詞綴'),'Desecrated'),explicits:t(zhLabel('显式词缀', '顯式詞綴'),'Explicits')};
      for(const field of Object.keys(groupNames)){
        const rows=item.mods.filter(mod=>mod.field===field);
        if(!rows.length) continue;
        const group=el('section','','pce-mod-group');group.dataset.field=field;
        group.append(el('small',groupNames[field],'pce-gear-meta'));
        for(const mod of rows) {
          const row=el('div','','pce-mod-row');row.append(el('span',mod.text));
          if(mod.fields.length){
            const values=el('div','','pce-mod-values');
            const controls=mod.fields.map((f,i)=>{
              const input=el('input');input.type='number';input.required=true;input.value=f.value;input.step=f.step||'any';
              if(f.step){input.min=f.min;input.max=f.max;input.title=`${f.min}–${f.max}`;}
              input.setAttribute('aria-label',`${mod.text} · ${i+1}`);values.append(input);return input;
            });
            row.append(values);inputs.push({mod,controls});
          }
          group.append(row);
        }
        pane.append(group);
      }
      plan=()=>({kind:'item_values',slot:name,quality:quality.valueAsNumber===(item.quality??0)?null:quality.valueAsNumber,
        changes:inputs.map(({mod,controls})=>({id:mod.id,values:controls.map(x=>x.valueAsNumber),fields:mod.fields}))
          .filter(x=>x.values.some((v,i)=>v!==x.fields[i].value)).map(({id,values})=>({id,values}))});
      submit.hidden=false;submit.disabled=false;
      addButton(actions,t(zhLabel('卸下装备', '卸下裝備'),'Unequip'),()=>save({kind:'unequip',slot:name}));
      showSpares(pane,spares,name);
    }catch(err){if(epoch===generation){pane.replaceChildren();error(err);}}
  }
  function choose() {
    const epoch=reset(), name=slot.value;
    addButton(actions,t(zhLabel('返回当前装备', '返回當前裝備'),'Back to equipped item'),current);
    const filters=el('div','','pce-filters');pane.append(filters);
    const query=control(filters,t(zhLabel('搜索装备、底材或词缀', '搜尋裝備、底材或詞綴'),'Search items, bases or modifiers'),'input');query.maxLength=100;
    const kind=control(filters,t(zhLabel('品质', '品質'),'Rarity'),'select');
    for(const [key,v] of [['all',t('全部','All')],['unique',t('暗金','Unique')],['base',t('底材','Base')]])kind.add(new Option(v,key));
    const grid=el('div','','pce-picker-grid'), results=el('div','','pce-picker-results'), detail=el('div','','pce-picker-preview');
    detail.textContent=t(zhLabel('选择物品后查看详情', '選擇物品後檢視詳情'),'Select an item to preview it');grid.append(results,detail);pane.append(grid);
    let page=0, preview=0, timer=0;
    async function search(offset=0){
      const ticket=++page;if(!offset)results.textContent=t(zhLabel('搜索中…', '搜尋中…'),'Searching…');
      try{
        const {items,more}=await request('gear_search',{slot:name,query:query.value,rarity:kind.value,offset});
        if(epoch!==generation||ticket!==page)return;
        if(!offset)results.replaceChildren();else results.querySelector('.pce-more')?.remove();
        if(!items.length&&!offset)results.textContent=t(zhLabel('没有匹配的物品', '沒有匹配的物品'),'No matching items');
        for(const item of items){
          const button=addButton(results,'',()=>{
            results.querySelector('.selected')?.classList.remove('selected');button.classList.add('selected');show(item);
          },'pce-result');title(button,item,item.icon);
        }
        if(more)addButton(results,t(zhLabel('加载更多', '載入更多'),'Load more'),()=>search(offset+items.length),'btn pce-more');
      }catch(err){if(epoch===generation&&ticket===page){results.replaceChildren();error(err);}}
    }
    function show(item){
      const version=++preview;detail.replaceChildren();title(detail,item,item.icon);
      if(item.requirements)detail.append(el('p',item.requirements,'pce-gear-meta'));
      for(const line of item.description)detail.append(el('div',line,'pce-atlas-line'));
      const ilvl=num(detail,t(zhLabel('物品等级', '物品等級'),'Item level'),82,1,100,1);
      const range=control(detail,t(zhLabel('词缀范围取值', '詞綴範圍取值'),'Modifier roll'),'input');range.type='range';range.min=0;range.max=100;range.value=50;
      const rollout=el('span','50%','pce-gear-meta');range.after(rollout);range.oninput=()=>{rollout.textContent=range.value+'%';};
      const mods=new Map();
      if(item.rarity!=='unique'){
        const q=control(detail,t(zhLabel('搜索前后缀', '搜尋前字尾'),'Search affixes'),'input');q.maxLength=100;
        const choices=control(detail,t(zhLabel('匹配词缀', '匹配詞綴'),'Matching affixes'),'select');
        const added=el('div','','pce-picks');
        let modSeq=0, choicesById=new Map();
        async function affixes(offset=0){
          const ticket=++modSeq;
          try{
            const {items,more}=await request('gear_modifiers',{slot:name,item:item.id,query:q.value,offset});
            if(epoch!==generation||version!==preview||ticket!==modSeq)return;
            if(!offset){choices.replaceChildren();choicesById=new Map();}
            else if(choices.options.at(-1)?.value==='more') choices.remove(choices.length-1);
            for(const m of items){choicesById.set(m.id,m);choices.add(new Option(`${side(m)} · ${t('物等','iLvl')} ${m.level} · ${m.text}`,m.id));}
            if(more)choices.add(new Option(t(zhLabel('加载更多…', '載入更多…'),'Load more…'),'more'));
            if(!choices.length)choices.add(new Option(t(zhLabel('无匹配词缀', '無匹配詞綴'),'No matching affixes'),''));
            choices.onchange=()=>{if(choices.value==='more')affixes(offset+items.length);};
          }catch(err){if(epoch===generation&&version===preview&&ticket===modSeq)error(err);}
        }
        const side=m=>m.side==='prefix'?t(zhLabel('前缀', '字首'),'Prefix'):t(zhLabel('后缀', '字尾'),'Suffix');
        const draw=()=>{added.replaceChildren();for(const m of mods.values())addButton(added,`${side(m)} · ${m.text} ×`,()=>{mods.delete(m.id);draw();});};
        addButton(detail,t(zhLabel('＋ 添加词缀', '＋ 新增詞綴'),'＋ Add affix'),()=>{const m=choicesById.get(choices.value);if(m){mods.set(m.id,m);draw();}});
        detail.append(added);q.oninput=()=>affixes();affixes();
      }
      plan=()=>({kind:'equip',slot:name,item:item.id,ilvl:ilvl.valueAsNumber,roll:range.valueAsNumber,mods:[...mods.keys()]});
      submit.hidden=false;submit.disabled=false;
    }
    query.type='search'; query.oninput=()=>{++page;clearTimeout(timer);timer=setTimeout(()=>search(),160);};kind.onchange=()=>search();search();
  }
  slot.onchange=current;
  current();
  return () => plan?.();
};
