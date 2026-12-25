// A/B comparisons only touch a cloned document. Never substitute saved PlayerStat values.
(() => {
  'use strict';
  const M=window.P2FBuildModel, P=window.PobCodec, esc=escAttr;
  const attr=(n,k)=>n?.getAttribute(k)||'';
  const option=(id,title)=>'<option value="'+esc(id)+'">'+esc(title)+'</option>';
  function active(doc,section,tag,key){
    const parent=doc.querySelector(section), entries=Array.from(parent?.querySelectorAll(':scope > '+tag)||[]);
    return entries.find(n=>attr(n,'id')===attr(parent,key))||entries[0]||parent;
  }
  const statNames={TotalDPS:'主技能 DPS',CombinedDPS:'综合 DPS',TotalEHP:'有效生命池',Life:'生命',Mana:'魔力',EnergyShield:'能量护盾',Spirit:'精魂',Armour:'护甲',Evasion:'闪避',CritChance:'暴击率 %',Speed:'速度',FireResist:'火抗 %',ColdResist:'冰抗 %',LightningResist:'电抗 %',ChaosResist:'混沌抗性 %'};
  const format=x=>Number.isFinite(x)?x.toLocaleString('en-US',{maximumFractionDigits:2}):'—';
  const labels=window.BuildLabels||{};
  const readable=(method,value,fallback='')=>{try{return String(labels[method]?.(value)||fallback)||fallback}catch{return fallback}};
  const levelNames={NORMAL:'普通',MAGIC:'魔法',RARE:'稀有',UNIQUE:'传说'};
  const levelLabel=value=>levelNames[String(value||'').toUpperCase()]||readable('human',value,value);
  const slotNames={'Weapon 1':'主手','Weapon 2':'副手',Helmet:'头盔','Body Armour':'胸甲',Gloves:'手套',Boots:'靴子',Belt:'腰带',Amulet:'项链','Ring 1':'戒指 Ⅰ','Ring 2':'戒指 Ⅱ','Flask 1':'药剂 Ⅰ','Flask 2':'药剂 Ⅱ','Charm 1':'护符 Ⅰ','Charm 2':'护符 Ⅱ','Charm 3':'护符 Ⅲ'};
  const normalized=value=>String(value||'').toLowerCase().replace(/[^a-z0-9]/g,'');
  const gearName=(raw='')=>{
    const lines=String(raw).split(/\r?\n/).map(line=>line.trim()),name=lines[1]||'',base=lines[2]?.includes(':')?'':lines[2]||'';
    const rarity=levelLabel(lines[0]?.replace(/^Rarity:\s*/i,'')),gear=gearIndex;
    const match=rarity==='传说'?gear?.uniques?.[normalized(name)]:gear?.bases?.[normalized(base||name)];
    return readable('human',match?.[0]||base||name,match?.[0]||base||name);
  };
  let gearIndex,displayIndex;
  const skillLabel=(value,id)=>{
    const gem=displayIndex?.gems?.[id];
    if(gem?.[1])return gem[1];
    const raw=String(value||'');
    const entry=Object.values(displayIndex?.gems||{}).find(g=>g?.[0]===raw||g?.[1]===raw||g?.[2]===raw);
    return entry?.[1]||readable('human',raw,raw);
  };
  function show(out,r){
    const a=r.baseline,b=r.candidate;
    const meta=[r.engine,r.version,skillLabel(a.skill),'树 '+a.treeVersion,'耗时 '+format(r.elapsed)+' 秒'].filter(part=>part&&part!=='耗时 — 秒').join(' · ');
    const warnings=[...(a.warnings||[]),...(b?.warnings||[])];
    if(b&&!r.sameSkill)warnings.unshift('主效果改变：'+skillLabel(a.skill)+' → '+skillLabel(b.skill)+'，不可直接比较 DPS。');
    if(b&&r.sameConfig===false)warnings.unshift('两份构筑的战斗配置不同，不显示收益差值。');
    if(b&&r.sameCharacterConditions===false)warnings.unshift('角色等级、职业、升华或天赋树版本不同，不显示收益差值。');
    out.innerHTML='<h3>'+esc(meta)+'</h3><p class="bc-risk">'+esc(warnings.join(' / '))+'</p><table><thead><tr><th>指标</th><th>原构筑</th><th>候选</th><th>差值</th><th>变化</th></tr></thead><tbody>'+Object.entries(statNames).map(([k,label])=>{
      const x=a.stats[k],y=b?.stats[k],delta=r.sameConfig===false||r.sameCharacterConditions===false||(!r.sameSkill&&/DPS/.test(k))?null:r.delta?.[k],ratio=x&&Number.isFinite(delta)?format(delta/Math.abs(x)*100)+'%':'—';
      return '<tr><td>'+label+'</td><td>'+format(x)+'</td><td>'+format(y)+'</td><td class="'+(delta>0?'bc-good':delta<0?'bc-risk':'')+'">'+(delta>0?'+':'')+format(delta)+'</td><td>'+ratio+'</td></tr>';
    }).join('')+'</tbody></table>';
  }
  function mount(host,d,graph,index){
    if(!host||d.source!=='pob2'||!graph||!index)return;
    gearIndex=index.gear;displayIndex=index;
    host.className='nj-box';host.innerHTML=`<h3>本地实算 · PoB2</h3><p>只对比副本，不覆盖角色。使用当前技能与战斗配置，忽略存档面板。仅计算可信来源的本机存档。</p>
    <div class="flex"><select id="cmp-mode" aria-label="比较类型"><option value="base">基准重算</option><option value="gear">更换装备</option><option value="node">相邻天赋 +1</option><option value="support">替换辅助</option><option value="role">另一份已保存 PoB2</option></select></div>
    <div id="cmp-fields"></div><div class="flex"><button class="strong" id="cmp-start">开始实算</button><small>仅请求本地引擎，不调用 AI</small></div><div id="cmp-output" aria-live="polite"></div>`;
    const $=s=>host.querySelector(s), mode=$('#cmp-mode'),fields=$('#cmp-fields'),out=$('#cmp-output'),button=$('#cmp-start');
    const supports=Object.entries(index.gems).filter(([,v])=>v[4]);
    const equipped=d.equipment.slots.filter(s=>s.itemId!=='0');
    const name=id=>index.gems[id]?.[0]||id;
    const gemLabel=id=>index.gems[id]?.[1]||skillLabel(name(id),id);
    const slotLabel=slot=>slotNames[slot]||readable('slot',slot,slot);
    const equippedName=itemId=>{const item=d.equipment.items.find(x=>x.id===itemId);return gearName(item?.raw)||item?.name||itemId};
    const occupied=new Set([d.tree.classStart,d.tree.ascStart,...d.tree.main,...d.tree.asc,d.tree.anoint]);
    const nearby=new Set();for(const [x,y] of graph.edges){if(occupied.has(x)&&x!==d.tree.anoint&&!occupied.has(y))nearby.add(y);if(occupied.has(y)&&y!==d.tree.anoint&&!occupied.has(x))nearby.add(x)}
    const neighbors=[...nearby].filter(x=>{const n=graph.nodes[x];return n&&!n.asc&&!/start|mastery/i.test(n.t)&&n.n});
    function options(){
      fields.replaceChildren();out.replaceChildren();button.disabled=false;
      if(mode.value==='gear'){
        fields.innerHTML='<label>位置<select id="cmp-slot">'+equipped.map(s=>option(s.slot,slotLabel(s.slot)+' · '+equippedName(s.itemId))).join('')+'</select></label><label>候选物品（PoB 英文物品文本，留空模拟卸下）<textarea id="cmp-item" spellcheck="false"></textarea></label><p>替换后需复核装备需求、授予技能与规则。不会自动换掉其他部位。</p>';
        const slot=$('#cmp-slot');if(!slot.value){button.disabled=true;return}
        (slot.onchange=()=>{const id=equipped.find(s=>s.slot===slot.value).itemId;$('#cmp-item').value=d.equipment.items.find(i=>i.id===id)?.raw||''})();
      }else if(mode.value==='node'){
        if(d.tree.version&&d.tree.version!=='1_0'){
          fields.textContent='旧版天赋树不能用 1_0 图谱模拟加点，请先在 PoB2 中转换版本。';button.disabled=true;return;
        }
        fields.innerHTML='<label>增加 1 点（模拟，不自动退点）<select id="cmp-node">'+neighbors.map(id=>{const node=graph.nodes[id];return option(id,readable('human',node.n,node.n)+' · '+node.s.map(s=>readable('mod',s,readable('stat',s,readable('human',s,s)))).join(' / '))}).join('')+'</select></label>';
        button.disabled=!neighbors.length;
      }else if(mode.value==='support'){
        const list=d.skills.flatMap(s=>s.gems.map((g,i)=>({s,g,i}))).filter(x=>x.i>0&&index.gems[x.g.id]?.[4]);
        fields.innerHTML='<label>原辅助<select id="cmp-old">'+list.map(({s,g,i})=>option(s.group+':'+(i+1),skillLabel(s.gems[0].name,s.gems[0].id)+' → '+gemLabel(g.id))).join('')+'</select></label><label>候选辅助（等级 1，品质 0）<select id="cmp-new">'+supports.sort((a,b)=>a[1][1].localeCompare(b[1][1],'zh-CN')).map(([id,v])=>option(id,gemLabel(id))).join('')+'</select></label><p>支持类型按索引筛选，未必适配该技能。请核对主效果和引擎提示。</p>';
        const first=list.find(x=>x.s.group===d.mainGroup);if(first)$('#cmp-old').value=first.s.group+':'+(first.i+1);button.disabled=!list.length;
      }else if(mode.value==='role'){
        const others=M.list().filter(r=>r.id!==d.id&&r.payload&&r.source==='pob2');
        fields.innerHTML='<select id="cmp-other">'+others.map(r=>option(r.id,r.alias||r.metadata?.name||r.filename||readable('human',r.character.ascendancyName,r.character.ascendancyName)||'未命名构筑')).join('')+'</select><p>对比完整方案，技能、配置、等级均可能不同。</p>';button.disabled=!others.length;
      }
    }
    function payload(){
      const body={buildXml:d.payload,revision:d.revision};if(mode.value==='base')return body;
      if(mode.value==='role'){body.candidateXml=M.list().find(x=>x.id===$('#cmp-other').value).payload;return body}
      const doc=P.parse(d.payload);
      if(mode.value==='node'){
        BuildDraft.requireCurrentTree(d);
        const spec=M.activeSpec(doc),id=$('#cmp-node').value;body.addedNode=id;spec.setAttribute('nodes',[attr(spec,'nodes'),id].filter(Boolean).join(','));spec.querySelector('URL')?.remove();
      }else if(mode.value==='gear'){
        const section=active(doc,'Items','ItemSet','activeItemSet');const slot=Array.from(section.querySelectorAll('Slot')).find(x=>attr(x,'name')===$('#cmp-slot').value);
        const text=$('#cmp-item').value.trim();if(!text)slot.setAttribute('itemId','0');
        else{
          if(!/^Rarity: *\S+\s*\n\S/i.test(text))throw Error('请提供含 Rarity 和名称的 PoB 英文物品文本。');
          const items=Array.from(doc.querySelectorAll('Items > Item'));
          const original=items.find(x=>attr(x,'id')===attr(slot,'itemId'));
          if(!original)throw Error('没有当前物品');
          // One template may be used by both rings or several ItemSets. Repoint
          // only this slot, not every reference in the comparison document.
          const item=original.cloneNode(true),used=new Set(items.map(x=>attr(x,'id')));
          let id=1;while(used.has(String(id)))id++;
          item.setAttribute('id',String(id));slot.setAttribute('itemId',String(id));
          original.after(item);
          const lines=item.textContent.trim().split('\n');if(lines[1]!==text.split('\n')[1])item.querySelectorAll('ModRange').forEach(n=>n.remove());
          for(const node of Array.from(item.childNodes))if([3,4].includes(node.nodeType))node.remove();
          item.insertBefore(doc.createTextNode('\n'+text+'\n'),item.firstChild);
        }
      }else if(mode.value==='support'){
        const section=active(doc,'Skills','SkillSet','activeSkillSet');body.gemSlot=$('#cmp-old').value;body.gemId=$('#cmp-new').value;
        const [i,j]=body.gemSlot.split(':').map(Number);const gem=section.querySelectorAll(':scope > Skill')[i-1].querySelectorAll(':scope > Gem')[j-1];
        if(attr(gem,'gemId')===body.gemId)throw Error('请选择不同的辅助宝石。');
        const replacement=doc.createElement('Gem');for(const [k,v] of Object.entries({gemId:body.gemId,nameSpec:name(body.gemId),level:'1',quality:'0',enabled:'true',count:'1',enableGlobal1:'true',enableGlobal2:'true'}))replacement.setAttribute(k,v);
        gem.replaceWith(replacement);
      }
      body.candidateXml=P.serialize(doc);return body;
    }
    mode.onchange=options;options();
    fields.oninput=()=>out.replaceChildren();
    button.onclick=async()=>{
      const controls=Array.from(host.querySelectorAll('button,select,textarea'));
      try{
        const body=payload();controls.forEach(el=>el.disabled=true);out.textContent='PoB2 正在计算…';
        const r=await fetch('/api/build/compare',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
        const result=await r.json();if(!r.ok||result.error)throw Error(result.error||r.statusText);
        const cur=BuildCenter.current();if(cur?.id!==d.id||cur.payload!==d.payload||result.revision!==cur.revision||!host.isConnected)return;
        show(out,result);
      }catch(e){out.textContent='计算失败：'+e.message}finally{controls.forEach(el=>el.disabled=false)}
    };
  }
  window.P2FCompare=Object.freeze({mount});
})();
