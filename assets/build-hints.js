// Build-only, read-only presentation. The source lines and exported XML never change.
(() => {
  'use strict';
  const esc=escAttr;
  const lower=s=>String(s||'').trim().toLowerCase();
  const lookup=o=>new Map(Object.entries(o||{}).map(([k,v])=>[lower(k),v]));
  const text=s=>String(s||'').replace(/\{[^{}]*\}/g,'').trim();
  const affinityNames={
    Molten:'熔火',Glacial:'冰川',Fulmination:'雷霆',Entropy:'熵灭',Impact:'冲击',Leadership:'统御',Vitae:'生命',Anima:'灵魂',Resilience:'坚韧',Elusion:'规避',Aegis:'庇护',Menace:'威慑',Agility:'敏捷',Influence:'影响',Assault:'突击',Arcana:'奥术',Defiance:'抗争',Wasting:'衰败',Bewitchment:'蛊惑',Alacrity:'迅捷',
    Adjuration:'祈求',Anemia:'贫血',Arctic:'极寒',Bastion:'壁垒',Berserk:'狂暴',Boast:'夸耀',Bond:'羁绊',Charged:'充能',Conduction:'传导',Crushing:'粉碎',Dispersion:'扩散',Enhancement:'强化',Flow:'流动',Gelid:'严寒',Horde:'群聚',Hunger:'饥饿',Idolatry:'崇拜',Infernal:'炼狱',Initiative:'先机',Insulation:'隔绝',Lancing:'穿刺',Liturgy:'仪典',Marksman:'神射',Monument:'丰碑',Morale:'士气',Order:'秩序',Osteomancy:'骨术',Principle:'法则',Reaper:'收割',Root:'根基',Ruination:'毁灭',Sanguimancy:'血术',Satiety:'饱食',Scorching:'灼热',Siege:'围攻',Skulking:'潜伏',Slinger:'投射',Static:'静电',Subdual:'压制',Thirst:'渴求',Tumble:'翻滚',Vigour:'活力',Virulence:'剧毒',Viscera:'脏腑',Welling:'涌流'
  };
  const attributes={Quality:'品质','Item Level':'物品等级',LevelReq:'需求等级',Armour:'护甲',Evasion:'闪避值','Energy Shield':'能量护盾','Charm Slots':'护符栏位',Sockets:'插槽','Limited to':'数量限制'};
  const card=(type,title,lines=[],origin='',icon='')=>({type,title,lines,origin,icon});
  const baseKey=s=>lower(s).normalize('NFKC').replace(/\(?\d+(?:\.\d+)?(?:\s*[-—–]\s*\d+(?:\.\d+)?)?\)?/g,'#').replace(/\s+/g,'');
  function create(index,graph,cn,templates){
    const data=index.effects||{};
    const sockets=lookup(data.sockets),anoints=lookup(data.anoints),affinities=lookup(data.affinities);
    const terms=data.terms||{};
    const aliases=new Map(), skills=new Map(), nodes=new Map();
    for(const [slug,[name,description,names]] of Object.entries(terms)){
      if(/^怪物|^稀有怪物/.test(description)||slug.endsWith('_Resistant'))continue;
      for(const alias of [name,...names])if(/^[\u3400-\u9fff]{2,}$/.test(alias)&&!aliases.has(alias))aliases.set(alias,slug);
    }
    const matches=[...aliases].sort((a,b)=>b[0].length-a[0].length);
    for(const [id,row] of Object.entries(index.gems)){
      if(!row[2])continue;
      for(const key of [id,row[0],row[1],row[6]])if(key)skills.set(lower(key),row);
    }
    for(const [id,n] of Object.entries(graph.nodes))if(n.n&&cn.nodes[id])nodes.set(lower(n.n),cn.nodes[id]);
    const pairs=templates.concat((data.pairs||[]).map(([en,cn])=>({en,text:cn})));
    const ranges=new Map();
    for(const pair of templates){
      if(pair.category&&pair.side&&pair.en){
        const key=baseKey(pair.en);if(!ranges.has(key))ranges.set(key,[]);
        ranges.get(key).push(pair);
      }
      const left=pair.en.split(' / '),right=pair.text.split(' / ');
      if(left.length>1&&left.length===right.length)left.forEach((en,i)=>pairs.push({en,text:right[i]}));
    }
    const {translate}=BuildMods.create({mods:pairs});
    function glossary(line){
      const ids=new Set();
      if(/已腐化|被腐化/.test(line))ids.add('Corrupted_Items');
      if(/光环/.test(line))ids.add('Auras');
      if(/强度/.test(line))ids.add('Buff_Debuff_Magnitude');
      if(/亲和/.test(line))ids.add('Affinity_Modifier');
      if(/品质/.test(line))ids.add('Quality');
      if(/精魂/.test(line))ids.add('Spirit');
      if(/在场/.test(line))ids.add('Presence');
      if(/抗性/.test(line))ids.add('Resistances');
      for(const [alias,slug] of matches){
        if(ids.size>=2)break;
        if(line.includes(alias)&&!['Corruption','Affinity'].includes(slug))ids.add(slug);
      }
      return [...ids].slice(0,2).map(k=>terms[k]).filter(Boolean).map(([name,desc])=>name+' · '+desc);
    }
    function skill(id,name,level,quality){
      const row=skills.get(lower(id))||skills.get(lower(name));
      const title=row?.[1]||BuildLabels.human(String(name||id||'').split('/').pop())||'未收录技能';
      const details=[level?'等级 '+level:'',quality!=null?'品质 '+quality+'%':'',row?.[8]].filter(Boolean).join('　·　');
      const result=card(row?.[9]||'技能',title,[details,row?.[5]||'离线图鉴暂未提供此技能的说明。'].filter(Boolean),row?.[0],row?.[3]);
      result.slug=row?.[2];return result;
    }
    function describe(value,category=''){
      const line=text(value);
      let m=line.match(/^(?:Grants Skill:|Grants|获得技能[:：])\s*(?:Level\s+(\d+)\s+)?(.+)$/i);
      if(m&&skills.has(lower(m[2]))){
        const detail=skill('',m[2],m[1]);
        return {label:'获得技能：'+(m[1]?m[1]+' 级 ':'')+detail.title,detail};
      }
      m=line.match(/^Rune:\s*(.+)/i);
      if(m){
        const socket=sockets.get(lower(m[1])),name=socket?.[0]||m[1];
        const all=socket?.[1]||[], relevant=all.filter(([c])=>c.split('(')[0]===category);
        const effects=(relevant.length?relevant:all).map(([cat,s])=>cat.split('(')[0]+' · '+s);
        return {label:'镶嵌物：'+name,detail:card('镶嵌物',name,[...new Set(effects)].slice(0,6),m[1])};
      }
      m=line.match(/^Allocates\s+(.+)$/i);
      if(m){
        const entry=anoints.get(lower(m[1])),n=nodes.get(lower(m[1]));
        const name=entry?.[0]||n?.n?.match(/\(([^()]+)\)$/)?.[1]||m[1];
        const info=[...(entry?.[1]||n?.s||[])];if(entry?.[2])info.push('涂油配方 · '+entry[2]);
        return {label:'配置天赋：'+name,detail:card('涂油天赋',name,info,line)};
      }
      m=line.match(/^Grants\s+((?:Lesser|Moderate|Greater)\s+(\w+)\s+Affinity)$/i);
      if(m){
        const entry=affinities.get(lower(m[1]));
        if(entry){
          const name=entry[0]+'·'+(affinityNames[m[2]]||entry[1])+'亲和';
          const conditions=['匹配装备标签：'+entry[1],terms.Affinity_Modifier?.[1],...entry[2]].filter(Boolean);
          return {label:'获得'+name,detail:card('亲和词缀 · 名称为参考译名',name,conditions,m[1])};
        }
      }
      m=line.match(/^Grants (?:a |(\([\d—-]+\)) )?random (Lesser|Moderate|Greater) Affinity$/i);
      if(m){const grade={lesser:'低阶',moderate:'中阶',greater:'高阶'}[lower(m[2])];const label='获得'+(m[1]||'一条')+'随机'+grade+'亲和';return {label,detail:card('亲和词缀',label,glossary(label),line)}}
      m=line.match(/^([^:]+):\s*(.+)$/);
      if(m&&Object.hasOwn(attributes,m[1])){
        const name=attributes[m[1]],v=m[1]==='Sockets'?m[2].replace(/\bS\b/g,'符文插槽'):m[2];
        const label=name+'：'+v;
        return {label,detail:card('装备属性',label,glossary(name),line)};
      }
      const local=translate(line),label=local&&/[\u3400-\u9fff]/.test(local)?local:BuildLabels.mod(line)||line;
      const info=glossary(label);
      const pool=(ranges.get(baseKey(line))||[]).filter(r=>category&&r.category===category);
      if(pool.length){
        const rows=pool.filter(r=>baseNumber(r.en)===baseNumber(line));
        if(rows.length===1)info.unshift('图鉴匹配 · '+rows[0].category+' · '+rows[0].side+' · 物品等级 '+rows[0].level+' 起');
        else info.push('同类基础词缀 · '+[...new Set(pool.map(r=>r.side))].join(' / ')+' · '+pool.length+' 条记录');
      }
      if(!info.length&&label!==line)info.push('显示值按导入词缀保留，括号中的范围不代表实际掷值。');
      if(!info.length)info.push('本地词典暂无此条的完整解释。');
      return {label,detail:card(local?'图鉴词缀':'装备效果',label,info,label===line?'':line)};
    }
    function baseNumber(s){return (s.match(/\d+(?:\.\d+)?/g)||[]).join(' / ')}
    return {describe,skill};
  }

  // Keep the tooltip in the active dialog's top layer, not behind its backdrop.
  let target=null,tip=null,timer,serial=0;
  const cache=new Map();
  function hide(){
    serial++;clearTimeout(timer);
    target?.removeAttribute('aria-describedby');target=null;
    tip?.remove();tip=null;
  }
  function place(){
    if(!target?.isConnected||!tip)return hide();
    const r=target.getBoundingClientRect(),w=tip.offsetWidth,h=tip.offsetHeight;
    const panel=target.closest('.bd-inspector')?.getBoundingClientRect();
    const x=panel&&panel.left>w+20?panel.left-w-10:r.right+12+w<=innerWidth-10?r.right+12:r.left-12-w>=10?r.left-12-w:(innerWidth-w)/2;
    let y=r.top+(r.height-h)/2;
    if(x<r.right&&x+w>r.left)y=r.top>innerHeight-r.bottom?r.top-h-10:r.bottom+10;
    tip.style.left=Math.round(Math.max(8,Math.min(x,innerWidth-w-8)))+'px';
    tip.style.top=Math.round(Math.max(8,Math.min(y,innerHeight-h-8)))+'px';
  }
  function display(info){
    tip.innerHTML='<div class="bd-hint-top">'+(info.icon?'<img alt="" src="/skill-icons/'+encodeURIComponent(info.icon)+'">':'')+'<div><small>'+esc(info.type)+'</small><strong>'+esc(info.title)+'</strong></div></div>'+
      info.lines.map(s=>'<p>'+esc(s)+'</p>').join('')+(info.origin?'<footer>'+esc(info.origin)+'</footer>':'');
    place();
  }
  function show(owner){
    if(!owner.isConnected||!owner.closest('dialog[open]'))return;
    hide();target=owner;const stamp=serial;
    const info=JSON.parse(owner.dataset.bdHint);
    tip=document.createElement('div');tip.id='bd-hint';tip.setAttribute('role','tooltip');
    owner.setAttribute('aria-describedby',tip.id);owner.closest('dialog').append(tip);
    if(tip.showPopover){tip.setAttribute('popover','manual');tip.showPopover()}
    display(info);
    if(!info.slug)return;
    const slug=info.slug;
    if(!cache.has(slug))cache.set(slug,fetch('/api/skill/'+encodeURIComponent(slug)+'?lang=cn').then(r=>r.ok?r.json():null).catch(()=>{cache.delete(slug);return null}));
    cache.get(slug).then(row=>{
      if(!row||stamp!==serial||target!==owner)return;
      const extra=[...(row.explicit_mods||[]).slice(0,5),...(row.quality_mods||[]).slice(0,2).map(x=>'品质 · '+x),row.requirements].filter(Boolean);
      display({...info,lines:[...info.lines,...extra]});
    });
  }
  const anchor=e=>e.target.closest?.('[data-bd-hint]');
  document.addEventListener('pointerover',e=>{
    const a=anchor(e);if(!a||e.pointerType==='touch'||a.contains(e.relatedTarget)||target===a)return;
    hide();timer=setTimeout(()=>show(a),115);
  });
  document.addEventListener('pointerout',e=>{
    const a=anchor(e);if(!a||e.pointerType==='touch'||a.contains(e.relatedTarget))return;
    clearTimeout(timer);if(a===target&&!tip?.classList.contains('pinned'))hide();
  });
  document.addEventListener('focusin',e=>{const a=anchor(e);if(a?.matches(':focus-visible'))show(a)});
  document.addEventListener('focusout',e=>{if(anchor(e)===target&&!tip?.classList.contains('pinned'))hide()});
  document.addEventListener('pointerdown',e=>{if(!tip?.contains(e.target)&&anchor(e)!==target)hide()},true);
  document.addEventListener('click',e=>{
    const a=anchor(e);if(!a)return;
    if(a.closest('button, [data-desk]')){hide();return}
    if(a===target&&tip?.classList.contains('pinned'))return hide();
    show(a);if(tip)tip.classList.add('pinned');
  },true);
  document.addEventListener('keydown',e=>{
    if(e.key==='Escape'&&target){e.preventDefault();e.stopPropagation();hide()}
    else if(['Enter',' '].includes(e.key)&&anchor(e)?.getAttribute('role')==='button'){e.preventDefault();show(anchor(e))}
  },true);
  document.addEventListener('close',hide,true);
  document.addEventListener('scroll',e=>{
    if(target&&(e.target===document||e.target.contains?.(target)))hide();
  },true);
  window.addEventListener('resize',hide);
  window.addEventListener('blur',hide);
  function attrs(info,interactive=false){
    return ' data-bd-hint="'+esc(JSON.stringify(info))+'"'+(interactive?' role="button" tabindex="0"':'');
  }
  function line(row){return '<span class="bd-explain"'+attrs(row.detail,true)+'>'+esc(row.label)+'</span>'}
  window.BuildHints={create,attrs,line,hide};
})();
