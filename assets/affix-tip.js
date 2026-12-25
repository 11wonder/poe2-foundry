// Independent of the gem/tree hover: craft details must remain reachable by pointer.
(() => {
  const tip=document.createElement('section'),detail=document.createElement('aside');
  tip.id='affix-tip';detail.id='affix-source';tip.hidden=detail.hidden=true;
  tip.setAttribute('role','dialog');detail.setAttribute('role','dialog');
  document.body.append(tip,detail);
  let anchor,locked=false,held=false,leaveTimer,detailTimer,english=false,buttons=[],active;
  const t=(cn,en)=>english?en:cn;
  const esc=v=>escHtml(String(v??''));
  const clamp=(v,cap)=>Math.max(6,Math.min(v,cap-6));
  function place(el,rect,dy=0){
    const w=el.offsetWidth,h=el.offsetHeight;
    let x=rect.left-w-5;
    if(x<6)x=rect.right+5;
    el.style.left=clamp(x,innerWidth-w)+'px';el.style.top=clamp(rect.top+dy,innerHeight-h)+'px';
  }
  function clearDetail(){clearTimeout(detailTimer);active?.classList.remove('viewing');active=null;detail.hidden=true;held=false}
  function close(){clearTimeout(leaveTimer);clearDetail();anchor=null;locked=false;tip.hidden=true;buttons=[]}
  function leave(){
    clearTimeout(leaveTimer);leaveTimer=setTimeout(()=>{
      if(!locked&&!tip.matches(':hover')&&!detail.matches(':hover')&&!anchor?.matches(':hover'))close();
    },280);
  }
  function pin(value){
    locked=value;const b=tip.querySelector('[data-pin]');if(!b)return;
    b.textContent=locked?t('已固定','Pinned'):t('固定','Pin');b.setAttribute('aria-pressed',String(locked));
  }
  const typeName=kind=>({R:t('镶嵌物','Socketable'),C:t('工艺词缀','Crafted'),D:t('亵渎','Desecrated'),V:t('腐化','Corruption')})[kind]||kind;
  const img=src=>src&&/^\/(?:assets|crafting-images|skill-icons)\/[\w.-]+$/.test(src)?`<img src="${escAttr(src)}" alt="">`:'';
  function action(data,body,label,cls){
    const n=buttons.push(data)-1;
    return `<button type="button" class="${cls}" aria-label="${escAttr(label)}" data-info="${n}">${body}</button>`;
  }
  function group(lines,meta,field){
    if(!lines?.length)return '';
    if(field==='granted_skills')return '<div class="at-block granted_skills">'+lines.map((line,i)=>{
      const gem=meta?.[i];
      return gem?action({gem},`${img(gem.icon)}<span>${esc(line)}</span>`,line,'at-grant'):`<div>${esc(line)}</div>`;
    }).join('')+'</div>';
    return `<div class="at-block ${field}">`+lines.map((line,i)=>{
      const m=meta?.[i];if(m?.group!=null&&m.group!==i)return '';
      const indices=m?.group==null?[i]:meta.flatMap((r,j)=>r?.group===i?[j]:[]);
      const rolls=indices.flatMap(j=>meta?.[j]?.rolls||[]);
      const tier=m?.tier||(field==='rune_mods'?'R':field==='desecrated'?'D':'');
      const editable=anchor?.dataset.liveSlot&&['explicits','desecrated','rune_mods','implicits','enchants'].includes(field);
      const txt=indices.map(j=>editable?'<button class="live-roll" data-affix-edit="'+field+'" data-ordinal="'+j+'" title="修改词缀">'+esc(lines[j])+'</button>':`<div>${esc(lines[j])}</div>`).join('');
      const bars=rolls.map(r=>`<i style="--roll:${r.pct}%" class="${r.pct===100?'max':''}"></i>`).join('');
      const label=m?`${typeName(tier)} · ${m.pattern}`:typeName(tier);
      const left=m?action({...m,rolls},`<b>${esc(tier)||'·'}</b>${bars}`,label,'at-tier'):`<span class="at-tier">${esc(tier)}</span>`;
      const sources=(m?.sources||[]).map(s=>action({source:s,mod:m},img(s.icon)||`<span>${esc(s.name?.slice(0,1))}</span>`,s.name,'at-icon')).join('');
      return `<div class="at-row" data-tier="${escAttr(tier)}">${left}<div class="at-lines">${txt}</div><div class="at-icons">${sources}</div></div>`;
    }).join('')+'</div>';
  }
  function inspect(button,persist=false){
    if(held&&!persist)return;
    clearDetail();clearTimeout(leaveTimer);active=button;button.classList.add('viewing');
    const entry=buttons[Number(button.dataset.info)];if(!entry)return;
    const s=entry.source,m=entry.mod||entry;
    const title=entry.gem?`${entry.gem.name} · Lv.${entry.gem.level}`:s?s.name:[typeName(m.tier),m.side,m.name].filter(Boolean).join(' · ');
    let body='';
    if(entry.gem){
      const gem=entry.gem,h=gem.hover;
      const stats=(h.lv_headers||[]).map((label,i)=>{
        if(!i||!h.lv_row?.[i]||/require|需求|力量|智慧|敏捷|^(str|dex|int)(ength|terity|elligence)?$/i.test(label))return '';
        const pattern=/\d+(?:\.\d+)?(?:\s*[-—–]\s*\d+(?:\.\d+)?)?/;
        const range=/\d\s*[-—–]\s*\d/.test(label);
        const raw=String(h.lv_row[i]);
        const value=range?raw.replace(/^(\d+(?:\.\d+)?),\s+(\d+(?:\.\d+)?)$/,'$1 – $2'):raw;
        const match=label.match(pattern);
        if(!match||pattern.test(label.slice(match.index+match[0].length)))return `<div>${esc(label)}：<b>${esc(value)}</b></div>`;
        return `<div>${esc(label.slice(0,match.index))} <b>${esc(value)}</b> ${esc(label.slice(match.index+match[0].length))}</div>`;
      }).join('');
      const props=(h.properties||[]).filter(line=>!/^\s*(等级|level)\s*[:：]/i.test(line));
      const mods=(h.explicit_mods||[]).filter(line=>!stats||!/[（(]\d+\s*[-—–]/.test(line));
      body=`<div class="at-gem">${img(gem.icon)}<div>${esc(h.tags.join(' · '))}</div></div>`+
        `<small>${props.map(esc).join(' · ')}</small><p>${esc(h.description)}</p>`+
        (stats?`<div class="at-effect">${stats}</div>`:'')+mods.map(line=>`<p>${esc(line)}</p>`).join('')+
        `<small>${t('装备授予 · 技能图鉴数值，未计角色加成','Item-granted · before character modifiers')}</small>`;
    }else if(s){
      body+=`<small>${s.confirmed?t('已镶嵌','Socketed'):t('可用来源 · 非制作记录','Possible source · not craft history')}</small>`;
      if(s.en&&s.en!==s.name)body+=`<div class="at-en">${esc(s.en)}</div>`;
      body+=`<p>${esc(s.category)}${s.level?' · '+t('词缀等级 ','Mod level ')+s.level:''}</p>`;
      body+=`<div class="at-effect">${s.effects.map(esc).join('<br>')}</div>`;
      const kind=s.type;
      const guide=kind==='essence'?t('将魔法物品升级为稀有物品，保证获得对应类型的词缀。','Upgrade a magic item to rare with a guaranteed modifier.'):
        kind==='perfect_essence'?t(s.description?.startsWith('Removes a random modifier')?'从稀有物品上移除一条随机词缀，再添加一条指定类型的词缀。':'特殊工艺词缀，按物品类别显示可获得的效果。','Special crafting modifier for this item class.'):
        kind==='desecrated'?t('用于亵渎此装备类别；揭示结果不保证出现这条词缀。','Desecrates this class; this outcome is not guaranteed.'):
        t('镶入对应类别的装备插槽后生效。','Socket into a compatible equipment slot.');
      body+=`<p>${esc(guide)}</p>`;
      if(s.description)body+=english||kind==='desecrated'?`<div class="at-desc">${esc(s.description)}</div>`:`<details class="at-desc"><summary>查看工艺原文与适用范围</summary>${esc(s.description)}</details>`;
      body+=img(s.icon);
    }else{
      body+=`<small>${t('本地词缀库匹配','Local database match')} · ${t('词缀等级','Mod level')} ${m.level}</small><div class="at-effect">${esc(m.pattern)}</div>`;
      for(const r of m.rolls)body+=`<p>${r.value}　<span>${r.low} – ${r.high}</span>　<b>${r.pct}%</b></p>`;
      if(!m.rolls.length)body+=`<p>${t('固定数值','Fixed value')}</p>`;
    }
    detail.innerHTML=`<header>${esc(title)}<button data-dismiss type="button" aria-label="${t('关闭','Close')}">×</button></header>${body}`;
    detail.hidden=false;detail.scrollTop=0;held=persist;if(persist)pin(true);
    const r=tip.getBoundingClientRect();place(detail,{left:r.left,right:r.right,top:button.getBoundingClientRect().top},-30);
  }
  function show(ev,item,en){
    if(locked)return;
    const target=ev.currentTarget||ev.target;
    if(target===anchor&&!tip.hidden){clearTimeout(leaveTimer);return}
    close();anchor=target;english=en;
    const rarity=String(item.rarity||'').toLowerCase(),name=(rarity==='rare'&&item.name)||item.db_name||item.name||item.base_type||'';
    const base=(en&&item.base_type_en)||item.base_type;
    const panel=item.panel||{},req=panel.requirements||[];
    const props=(panel.stats||[]).map(s=>{
      const note=s.origin==='base'?t('底材','Base'):s.origin==='estimate'?t('推算','Estimated'):'';
      return `<div>${esc(s.label)}：<b>${esc(s.value)}</b>${note?` <em>${note}</em>`:''}</div>`;
    }).join('');
    const text=`<div class="at-stats">${panel.category?`<div>${esc(panel.category)}</div>`:''}${props}${item.ilvl?`<div>${t('物品等级','Item level')}：<b>${esc(item.ilvl)}</b></div>`:''}</div>`+
      (req.length?`<div class="at-req">${req.every(r=>r.origin==='base')?t('底材需求','Base requirements'):t('需求','Requires')}：${req.map(r=>['等级','Level'].includes(r.label)?`${esc(r.label)} <b>${esc(r.value)}</b>`:`<b>${esc(r.value)}</b> ${esc(r.label)}`).join('　')}</div>`:'');
    const fields=['granted_skills','rune_mods','enchants','implicits','desecrated','explicits'];
    const blocks=fields.map(key=>group(item[key]||(key==='explicits'?item.mods:null),key==='granted_skills'?item.skill_details:item.affix_details?.[key],key)).join('');
    tip.dataset.rarity=rarity;tip.innerHTML=`<header><strong>${esc(name)}${base&&base!==name?`<br>${esc(base)}`:''}</strong><button data-pin type="button"></button><button data-close type="button" aria-label="${t('关闭','Close')}">×</button></header>${text}${blocks}${item.corrupted?`<p>${t('已腐化','Corrupted')}</p>`:''}<footer>${buttons.length?t('悬停查看详情 · 点击固定','Hover for details · click to pin'):''}${item.db_slug?`<button type="button" data-atlas>${t('查看暗金图鉴','Unique details')} ↗</button>`:''}</footer>`;
    tip.hidden=false;tip.scrollTop=0;pin(false);
    const rect=target.getBoundingClientRect();
    place(tip,rect,Math.min(0,rect.height/2-tip.offsetHeight/2));
    if(rect.left<tip.offsetWidth+10&&innerWidth-rect.right<tip.offsetWidth+10){
      const x=ev.clientX||rect.left;tip.style.left=clamp(x>innerWidth/2?x-tip.offsetWidth-10:x+10,innerWidth-tip.offsetWidth)+'px';
    }
    const atlas=tip.querySelector('[data-atlas]');if(atlas)atlas.onclick=()=>{close();bdJumpUnique(item.db_slug)};
  }
  tip.onpointerenter=detail.onpointerenter=()=>{clearTimeout(leaveTimer);clearTimeout(detailTimer)};
  tip.onpointerleave=detail.onpointerleave=leave;
  tip.onpointerover=tip.onfocusin=e=>{const b=e.target.closest('[data-info]');if(b){clearTimeout(detailTimer);if(active!==b)inspect(b)}};
  tip.onpointerout=e=>{if(!held&&e.target.closest('[data-info]')&&!active?.contains(e.relatedTarget))detailTimer=setTimeout(clearDetail,240)};
  tip.onclick=e=>{
    const edit=e.target.closest('[data-affix-edit]');
    if(edit&&anchor?.dataset.liveSlot){CardLive.edit(anchor.dataset.liveSlot,'custom',{field:edit.dataset.affixEdit,ordinal:Number(edit.dataset.ordinal)});return}
    const b=e.target.closest('[data-info]');
    if(b){if(held&&active===b)clearDetail();else inspect(b,true)}
    else if(e.target.closest('[data-pin]')){pin(!locked);if(!locked)clearDetail()}
    else if(e.target.closest('[data-close]'))close();
  };
  detail.onclick=e=>{if(e.target.closest('[data-dismiss]'))clearDetail()};
  document.addEventListener('pointerdown',e=>{if(!tip.hidden&&!tip.contains(e.target)&&!detail.contains(e.target)&&!anchor?.contains(e.target))close()},true);
  document.addEventListener('click',e=>{
    const slot=e.target.closest('[data-affix-item]');
    if(!slot||slot.dataset.liveSlot||slot.classList.contains('clickable'))return;
    const item=window.__BD_ITEMS_MAP?.[slot.dataset.affixItem];if(!item)return;
    if(anchor===slot&&locked){close();return}
    if(anchor!==slot)show({currentTarget:slot,clientX:e.clientX},item,ACTIVE_LANG==='us');
    pin(true);
  });
  document.addEventListener('keydown',e=>{if(e.key==='Escape'&&!tip.hidden){e.stopImmediatePropagation();if(!detail.hidden)clearDetail();else close()}},true);
  window.addEventListener('resize',close);
  window.AffixTip={show,leave,close,pinned:()=>locked};
})();
