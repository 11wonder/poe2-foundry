/* Pure, local build-rule checks. This module never computes damage or fabricates a PoB result. */
(() => {
  'use strict';
  const SLOTS = new Set(['Weapon 1','Weapon 2','Helmet','Amulet','Ring 1','Ring 2','Gloves','Boots','Belt','Flask 1','Flask 2','Charm 1','Charm 2','Charm 3','Weapon 1 Swap','Weapon 2 Swap','Trinket','Ring 3','Weapon 1 Set 3','Weapon 2 Set 3','Body Armour']);
  const PRIMARY_SLOTS = { 'Weapon 1':'weapon','Weapon 2':'offhand',Helmet:'helmet','Body Armour':'body',Gloves:'gloves',Boots:'boots',Belt:'belt',Amulet:'amulet','Ring 1':'ring','Ring 2':'ring','Ring 3':'ring','Flask 1':'flask','Flask 2':'flask','Charm 1':'charm','Charm 2':'charm','Charm 3':'charm' };
  const CATEGORY_SLOT = { helmet:'helmet','body armour':'body','gloves':'gloves','boots':'boots','belt':'belt','amulet':'amulet','ring':'ring','flask':'flask','charm':'charm',weapon:'weapon',shield:'offhand',quiver:'offhand','箭袋':'offhand' };
  Object.assign(CATEGORY_SLOT, {'头盔':'helmet','护甲':'body','手套':'gloves','鞋子':'boots','腰带':'belt','项链':'amulet','戒指':'ring','药剂':'flask','生命药剂':'flask','魔力药剂':'flask','咒符':'charm'});
  const STAT_KEYS = {str:['str','strength'],dex:['dex','dexterity'],int:['int','intelligence'],spirit:['spirit'],fire:['fireresist','fireresistance','resistfire'],cold:['coldresist','coldresistance','resistcold'],lightning:['lightningresist','lightningresistance','resistlightning'],chaos:['chaosresist','chaosresistance','resistchaos']};
  const number = value => typeof value === 'number' && Number.isFinite(value) ? value : null;
  const text = value => typeof value === 'string' ? value : '';
  const own = (o,k) => !!o && Object.prototype.hasOwnProperty.call(o,k);
  const english = value => text(value).split('(')[0].trim().toLowerCase();
  const normalized = value => text(value).trim().toLowerCase();
  const enabled = row => row?.enabled !== false;
  function activeSlot(slot,weaponSet=1){
    if(!/^Weapon [12](?: Swap| Set 3)?$/.test(slot))return true;
    return (slot.endsWith(' Swap')?2:slot.endsWith(' Set 3')?3:1)===weaponSet;
  }
  const isUnique = item => /^Rarity:\s*Unique\b/im.test(text(item?.raw));
  const itemSlot = g => {
    if (!g) return null;
    const group = normalized(g.group);
    return group === '单手武器' || group === '双手武器' ? 'weapon' : group === '副手' ? 'offhand' : CATEGORY_SLOT[normalized(g.category)] || null;
  };
  function resolveCatalog(item, catalogItems) {
    const catalog = text(item?.catalogId || item?.catalogSlug);
    if (catalog) return catalogItems.filter(g => g && (g.slug === catalog || g.en === catalog));
    if (isUnique(item)) return catalogItems.filter(g => g?.unique === true && normalized(g.en) === normalized(item.name));
    const base=text(item?.base)||text(item?.name);
    const exact=catalogItems.filter(g => g && g.unique !== true && base && (normalized(g.en) === normalized(base) || normalized(g.baseEn) === normalized(base)));
    // A magic item's only name line can include the affix text, e.g. a flask of Heat.
    if(exact.length||item?.base||!/^Rarity:\s*Magic\b/im.test(text(item?.raw)))return exact;
    const name=' '+normalized(item.name)+' ';
    const candidates=catalogItems.filter(g=>g&&!g.unique&&text(g.en).length>=6&&name.includes(' '+normalized(g.en)+' '));
    const length=Math.max(0,...candidates.map(g=>g.en.length));
    return candidates.filter(g=>g.en.length===length);
  }
  function stat(stats, keys) {
    if (!stats || typeof stats !== 'object') return null;
    const wanted = keys.map(normalized);
    const key = Object.keys(stats).find(k => wanted.includes(normalized(k)));
    return key == null ? null : number(stats[key]);
  }
  function add(issues, severity, code, message, tab, extra = {}) {
    const row = {severity,code,message,tab};
    if (extra.slot) row.slot = extra.slot;
    if (extra.group != null) row.group = extra.group;
    issues.push(row);
  }
  function graphNode(graph, id) { return graph?.nodes?.[id] || null; }
  function nodeView(graph, id) {
    const n = graphNode(graph,id);
    if (!n) return null;
    return {name:n.n ?? n.name ?? '', asc:n.asc ?? n.ascendancy ?? '', notable:n.nb != null ? !!n.nb : !!n.is_notable,
      keystone:n.ks != null ? !!n.ks : !!n.is_keystone, anoint:n.a != null ? !!n.a : !!n.is_anoint,
      neighbors:Array.isArray(n.neighbors) ? n.neighbors : []};
  }
  function adjacency(graph, ids) {
    const adj = new Map([...ids].map(id => [id,new Set()]));
    const connect = (a,b) => { if (adj.has(a) && adj.has(b)) {adj.get(a).add(b);adj.get(b).add(a);} };
    for (const [a,b] of graph?.edges || []) connect(String(a),String(b));
    for (const id of ids) for (const next of nodeView(graph,id)?.neighbors || []) connect(id,String(next));
    return adj;
  }
  function classOption(graph, doc) {
    const options = graph?.class_options || graph?.class_groups || [];
    const c = doc?.character || {}, t = doc?.tree || {};
    return options.find(o => o.ascendancies?.some(a => (c.ascendancyId && a.id === c.ascendancyId) || (t.ascStart && a.start === t.ascStart) || (c.ascendancyName && english(a.name) === english(c.ascendancyName))))
      || options.find(o => o.key === t.classKey || o.key === c.classId)
      || null;
  }
  function checkDocument(doc, issues) {
    if (!doc || typeof doc !== 'object' || Array.isArray(doc)) {
      add(issues,'error','DOCUMENT_INVALID','构筑文档缺失或不是对象。','profile'); return false;
    }
    return true;
  }
  function checkEquipment(doc, gear, result, issues) {
    const eq = doc.equipment || {}, items = Array.isArray(eq.items) ? eq.items : [], slots = Array.isArray(eq.slots) ? eq.slots : [];
    const byId = new Map();
    const catalogItems = Array.isArray(gear?.items) ? gear.items : Object.values(gear?.items || {});
    for (const item of items) {
      if (!item || typeof item !== 'object' || !text(item.id)) {add(issues,'error','ITEM_ID_MISSING','装备条目缺少 ID，无法核验槽位引用。','equipment'); continue;}
      if (byId.has(item.id)) add(issues,'error','ITEM_ID_DUPLICATE','装备 ID 重复：'+item.id,'equipment');
      byId.set(item.id,item);
    }
    const resolved = new Map();
    const weaponSet=result?.weaponSet||eq.weaponSet||1;
    for (const item of items) if (item?.id) resolved.set(item.id,resolveCatalog(item,catalogItems));
    const seenSlots = new Set();
    for (const entry of slots) {
      const slot = text(entry?.slot), id = text(entry?.itemId);
      if (!slot) {add(issues,'error','SLOT_NAME_MISSING','装备槽位缺少名称。','equipment'); continue;}
      if (seenSlots.has(slot)) add(issues,'error','SLOT_DUPLICATE','同一槽位出现多次：'+slot,'equipment',{slot});
      seenSlots.add(slot);
      if (!SLOTS.has(slot)) add(issues,'unknown','SLOT_UNKNOWN','本地目录未定义此槽位，未核验兼容性：'+slot,'equipment',{slot});
      if (!id) continue;
      const item = byId.get(id);
      if (!item) {add(issues,'error','ITEM_REFERENCE_MISSING','槽位引用的装备不存在：'+slot+' → '+id,'equipment',{slot}); continue;}
      if(!activeSlot(slot,weaponSet))continue;
      const candidates = resolved.get(id) || [];
      if (!candidates.length) add(issues,'unknown','ITEM_CATALOG_UNKNOWN','装备未精确匹配离线目录，需求与兼容性未核验：'+slot,'equipment',{slot});
      else if (candidates.length > 1) add(issues,'unknown','ITEM_CATALOG_AMBIGUOUS','装备匹配到多个目录项，未猜测：'+slot,'equipment',{slot});
      else {
        const baseSlot=slot.replace(/ (?:Swap|Set 3)$/,'');
        const g = candidates[0], expected = PRIMARY_SLOTS[baseSlot], actual = itemSlot(g);
        if (expected && actual && actual !== expected && !(baseSlot==='Weapon 2'&&g.group==='单手武器')) add(issues,'error','ITEM_SLOT_MISMATCH','物品类别与槽位不符：'+slot+' → '+(g.category||g.group),'equipment',{slot});
        else if (expected && !actual) add(issues,'unknown','ITEM_CATEGORY_UNKNOWN','目录未确认物品类别，无法核验槽位：'+slot,'equipment',{slot});
        checkRequirements(item,g,doc,result,issues,slot);
      }
    }
    // Only the active weapon pair is checked; swap/set-3 pairs are independent.
    const suffix=weaponSet===2?' Swap':weaponSet===3?' Set 3':'';
    const main = slots.find(s => s.slot === 'Weapon 1'+suffix), off = slots.find(s => s.slot === 'Weapon 2'+suffix);
    if (main && off) {
      const resolve = entry => {
        const candidates = resolved.get(entry.itemId) || [];
        return candidates.length === 1 ? candidates[0] : null;
      };
      const a = resolve(main), b = resolve(off);
      const twoHanded = g => !!g && normalized(g.group) === '双手武器';
      const bow = a?.category === '弓类', crossbow = a?.category === '战弩', quiver = b?.category === '箭袋';
      const giantsBlood = slots.filter(s=>activeSlot(s.slot,weaponSet)).map(s=>byId.get(s.itemId)).some(item => /^\s*Giant['’]s Blood\s*$/im.test(text(item?.raw)));
      if (twoHanded(b)) add(issues,'error','TWO_HAND_OFFHAND','副手槽不能装备双手武器。','equipment',{slot:off.slot});
      else if (twoHanded(a) && giantsBlood) add(issues,'unknown','TWO_HAND_EXCEPTION_UNVERIFIED','巨人之血等手持例外需由真实引擎确认，未断言通过。','equipment',{slot:off.slot});
      else if (twoHanded(a) && crossbow && quiver) add(issues,'unknown','CROSSBOW_QUIVER_UNVERIFIED','战弩与箭袋组合缺少明确目录规则，未断言通过。','equipment',{slot:off.slot});
      else if (twoHanded(a) && !(bow && quiver)) add(issues,'error','TWO_HAND_OFFHAND','双手武器不能与此副手同时装备。','equipment',{slot:off.slot});
      if ((a && !itemSlot(a)) || (b && !itemSlot(b))) add(issues,'unknown','WEAPON_COMPATIBILITY_UNKNOWN','武器或副手类别未确认，未核验组合兼容性。','equipment',{slot:off.slot});
    }
  }
  function checkRequirements(item, g, doc, result, issues, slot) {
    const stats = result?.stats;
    const engineLevel = stat(stats,['level','characterlevel']);
    const level = engineLevel ?? number(doc.character?.level), reqLevel = number(g.reqLevel);
    if (level == null) add(issues,'unknown','CHARACTER_LEVEL_UNKNOWN','角色等级未知，装备等级需求未核验：'+slot,'equipment',{slot});
    else if (reqLevel == null) add(issues,'unknown','ITEM_LEVEL_REQUIREMENT_UNKNOWN','目录未提供等级需求，未核验：'+slot,'equipment',{slot});
    else if (level < reqLevel) add(issues,'error','ITEM_LEVEL_REQUIREMENT','等级不足：'+slot+' 需要 '+reqLevel+' 级，当前 '+level+' 级。','equipment',{slot});
    for (const attr of ['Str','Dex','Int']) {
      const key = attr.toLowerCase(), req = number(g['req'+attr]), current = stat(stats,STAT_KEYS[key]);
      if (req == null) continue;
      if (current == null) add(issues,'unknown','ITEM_ATTRIBUTE_REQUIREMENT_UNKNOWN','缺少'+attr+'属性，装备需求未核验：'+slot,'equipment',{slot});
      else if (current < req) add(issues,'error','ITEM_ATTRIBUTE_REQUIREMENT',attr+'不足：'+slot+' 需要 '+req+'，当前 '+current+'。','equipment',{slot});
    }
  }
  function checkGem(index, id, issues, group) {
    if (!id) {add(issues,'unknown','GEM_ID_MISSING','宝石缺少 ID，适用性未核验。','skills',{group}); return null;}
    const g = index?.gems?.[id];
    if (!g) add(issues,'unknown','GEM_UNKNOWN','离线目录未收录宝石：'+id,'skills',{group});
    return g;
  }
  function checkSkills(doc, gear, index, issues) {
    const groups = Array.isArray(doc.skills) ? doc.skills : [];
    for (const s of groups) {
      if (!s || !Array.isArray(s.gems)) {add(issues,'error','SKILL_GROUP_INVALID','技能组结构无效。','skills',{group:s?.group}); continue;}
      if (!enabled(s)) continue;
      const active = s.gems.filter(enabled).map(g => ({g,ref:checkGem(index,g.id||g.catalogKey,issues,s.group)}));
      const actives = active.filter(x => x.ref && x.ref[4] !== true);
      const supports = active.filter(x => x.ref && x.ref[4] === true);
      if (!actives.length&&active.every(x=>x.ref)) add(issues,'error','SKILL_GROUP_NO_ACTIVE','技能组没有已启用的主动技能。','skills',{group:s.group});
      const used = new Set();
      for (const {g,ref} of supports) {
        const identity = g.id || text(ref[0]).toLowerCase();
        if (used.has(identity)) add(issues,'error','SUPPORT_DUPLICATE','同一技能组内辅助宝石重复：'+text(ref[0]||g.id),'skills',{group:s.group});
        used.add(identity);
        const skills = gear?.skills || {};
        const supportRow = ref[2] ? skills[ref[2]] : null;
        const supportSlug = ref[2] || g.id;
        const evidence = actives.map(x => {
          const activeRow = x.ref[2] ? skills[x.ref[2]] : null, activeSlug = x.ref[2] || x.g.id;
          const forward = supportRow?.supports, reverse = activeRow?.supportedBy;
          const permits = forward?.includes(activeSlug) || reverse?.includes(supportSlug);
          if (permits) return 'yes';
          return forward?.length && reverse?.length ? 'no' : 'unknown';
        });
        if(evidence.includes('yes'))continue;
        const label=text(ref[0]||g.id);
        add(issues,'unknown','SUPPORT_APPLICABILITY_UNKNOWN','第 '+s.group+' 组：离线目录未能核验「'+label+'」的辅助关系；触发和跨组辅助请以 PoB2 为准。','skills',{group:s.group});
      }
    }
  }
  function checkTree(doc, graph, index, issues, result) {
    const t = doc.tree || {}, all = graph?.nodes;
    if(t.version&&t.version!=='1_0'){
      add(issues,'unknown','TREE_VERSION_MISMATCH','原档天赋树 '+text(t.version)+' 与工作台图谱 1_0 不同，跳过跨版本连线及点数推断。','passives');return;
    }
    if (!all || typeof all !== 'object') {add(issues,'unknown','TREE_GRAPH_MISSING','缺少天赋图数据，连接与点数未核验。','passives'); return;}
    const passiveIds = (doc.passives || []).map(p => p.nodeId || (doc.source === 'ninja-build' ? index?.nodes?.[p.id]?.[0] : p.id)).filter(Boolean);
    const ids = new Set(passiveIds.filter(id => own(all,id)));
    const absent=[...new Set((doc.passives||[]).filter(p=>!p.quest).map(p=>doc.source==='ninja-build'?(p.nodeId||index?.nodes?.[p.id]?.[0]||p.id):(p.nodeId||p.id)).filter(id=>id&&!own(all,id)))];
    if(absent.length){
      const allocated=Array.isArray(result?.allocated)?new Set(result.allocated.map(String)):null;
      const unresolved=allocated?absent.filter(id=>!allocated.has(String(id))):absent;
      if(unresolved.length)add(issues,allocated?'warning':'unknown','PASSIVE_UNKNOWN',unresolved.length+(allocated?' 个节点未被当前 PoB2 载入。':' 个天赋 ID 未收录于当前离线图谱。')+' 可能来自不同版本或额外天赋；原始记录仍保留。','passives');
    }
    const allocated = new Set([t.classStart,t.ascStart].filter(Boolean));
    for (const id of ids) if (!(id === t.classStart || id === t.ascStart || id === t.anoint)) allocated.add(id);
    const startIds = [t.classStart,t.ascStart].filter(id => id && own(all,id));
    const adj = adjacency(graph,new Set([...allocated,...startIds]));
    const reached = new Set(startIds), queue = [...startIds];
    for (let i=0;i<queue.length;i++) for (const next of adj.get(queue[i]) || []) {
      const a = nodeView(graph,queue[i]), b = nodeView(graph,next);
      if (a && b && a.asc !== b.asc) continue;
      if (!reached.has(next)) {reached.add(next);queue.push(next);}
    }
    const disconnected=[...allocated].filter(id=>!reached.has(id));
    if(disconnected.length)add(issues,'unknown','PASSIVE_DISCONNECTED',disconnected.length+' 个已分配天赋无法用本地图谱确认路径。跨武器组、外部节点与特殊分配需和 PoB2 核对。','passives');
    const option = classOption(graph,doc);
    const selectedAsc = option?.ascendancies?.find(a => a.id === doc.character?.ascendancyId || a.start === t.ascStart || english(a.name) === english(doc.character?.ascendancyName));
    const ascNames = new Set((option?.ascendancies || []).map(a => english(a.name)));
    for (const id of ids) {
      const n = nodeView(graph,id);
      if (n?.asc && ascNames.size && !ascNames.has(english(n.asc))) add(issues,'error','PASSIVE_WRONG_ASCENDANCY','天赋不属于所选职业的升华：'+id,'passives');
      else if (n?.asc && selectedAsc && english(n.asc) !== english(selectedAsc.name)) add(issues,'error','PASSIVE_WRONG_ASCENDANCY','天赋不属于当前升华：'+id,'passives');
    }
    if (t.anoint && (!own(all,t.anoint) || !nodeView(graph,t.anoint)?.anoint)) add(issues,'unknown','ANOINT_UNVERIFIED','涂油节点未确认，请核对目录版本：'+String(t.anoint),'passives');
    if ((t.other || []).length&&!absent.length&&!disconnected.length) add(issues,'unknown','PASSIVE_UNMAPPED','有未映射的天赋记录，已原样保留：'+t.other.length,'passives');
    for (const warning of t.warnings || []) if(!text(warning).startsWith('未映射或未连接记录原样保留'))add(issues,'warning','TREE_WARNING',text(warning),'passives');
    const main = new Set((t.main || []).filter(id => own(all,id)));
    const asc = new Set((t.asc || []).filter(id => own(all,id)));
    const points = graph.points || {},engine = result?.points;
    const split = (doc.passives||[]).some(p=>p.weapon_sets?.length);
    // The engine accounts for free nodes, shared points across weapon sets and extra points.
    if(engine&&number(engine.used)!=null&&number(engine.limit)!=null){
      if(engine.used>engine.limit)add(issues,'error','PASSIVE_POINTS_EXCEEDED','PoB2 实算普通天赋超过上限：'+engine.used+' / '+engine.limit,'passives');
      if(number(engine.weaponLimit)!=null)for(const [i,used] of (engine.weapons||[]).entries())if(used>engine.weaponLimit)add(issues,'error','WEAPON_PASSIVES_EXCEEDED','武器组 '+(i+1)+' 天赋超过实算上限：'+used+' / '+engine.weaponLimit,'passives');
    }else if(split){add(issues,'unknown','WEAPON_PASSIVES_UNVERIFIED','武器组共享点数及额外点数需要 PoB2 实算核验。','passives')}
    else if(number(points.total)!=null&&main.size>points.total)add(issues,'warning','PASSIVE_POINTS_EXCEEDED','已超过标准天赋点预算，额外点数与进度待核验：'+main.size+' / '+points.total,'passives');
    const ascCount=number(engine?.ascend)??asc.size;
    if(number(points.ascendancy)!=null&&ascCount>points.ascendancy)add(issues,'error','ASCENDANCY_POINTS_EXCEEDED','升华天赋超过可用点数：'+ascCount+' / '+points.ascendancy,'passives');
  }
  function checkBaseline(doc, result, issues) {
    if (!result || typeof result !== 'object') {add(issues,'unknown','ENGINE_RESULT_MISSING','没有真实 PoB2 计算结果，属性、精魂和抗性未核验。','stats'); return;}
    const stats = result.stats;
    if (!stats || typeof stats !== 'object') add(issues,'unknown','ENGINE_STATS_MISSING','真实计算结果缺少属性数据，未核验。','stats');
    else {
      const spirit = stat(stats,['spiritunreserved','unreservedspirit']) ?? stat(stats,STAT_KEYS.spirit);
      if (spirit == null) add(issues,'unknown','SPIRIT_UNKNOWN','计算结果缺少精魂，未核验。','stats');
      else if (spirit < 0) add(issues,'error','SPIRIT_OVER_BUDGET','精魂超出可用上限 '+Math.abs(spirit)+'。','stats');
      for (const [key,label] of [['fire','火焰'],['cold','冰冷'],['lightning','闪电'],['chaos','混沌']]) {
        const value = stat(stats,STAT_KEYS[key]);
        if (value == null) add(issues,'unknown','RESISTANCE_UNKNOWN',label+'抗性在计算结果中缺失，未核验。','stats');
        else if (value < 0) add(issues,'warning','RESISTANCE_NEGATIVE',label+'抗性低于 0%：'+value+'%。','stats');
        else if (value < 75) add(issues,'warning','RESISTANCE_LOW',label+'抗性未达到 75%：'+value+'%。','stats');
      }
    }
    for (const warning of Array.isArray(result.warnings) ? result.warnings : []) add(issues,'warning','ENGINE_WARNING',typeof warning === 'string' ? warning : JSON.stringify(warning),'stats');
    for (const error of Array.isArray(result.errors) ? result.errors : []) add(issues,'error','ENGINE_ERROR',typeof error === 'string' ? error : JSON.stringify(error),'stats');
  }
  function checkMainGroup(doc, result, issues) {
    const main = number(doc.mainGroup), groups = Array.isArray(doc.skills) ? doc.skills : [];
    if (main == null) {add(issues,'unknown','MAIN_GROUP_UNKNOWN','未指定主技能组。','skills'); return;}
    if (!Number.isInteger(main) || main < 1 || main > groups.length) {add(issues,'error','MAIN_GROUP_INVALID','主技能组编号无效：'+main,'skills',{group:main}); return;}
    const group = groups.find(s => s.group === main) || groups[main-1];
    if (!group || !enabled(group) || !(group.gems || []).some(enabled)) add(issues,'error','MAIN_GROUP_INACTIVE','主技能组不存在或未启用。','skills',{group:main});
    if (result?.skill?.mainSocketGroup != null && number(result.skill.mainSocketGroup) !== main) add(issues,'warning','MAIN_GROUP_ENGINE_MISMATCH','文档主组与引擎结果主组不一致，请确认计算的是同一版本。','skills',{group:main});
  }
  function check(doc, context = {}) {
    const issues = [];
    if (!checkDocument(doc,issues)) return issues;
    const {graph = null,index = null,gear = null,result = null} = context || {};
    if (!gear || typeof gear !== 'object') add(issues,'unknown','GEAR_CATALOG_MISSING','缺少装备目录，装备规则未核验。','equipment');
    if (!index || typeof index !== 'object') add(issues,'unknown','REFERENCE_MISSING','缺少离线规则目录，宝石与天赋未核验。','skills');
    if (!gear || !index || !graph) {
      // Continue with whichever independent datasets are available.
      if (gear) checkEquipment(doc,gear,result,issues);
      if (index) checkSkills(doc,gear,index,issues);
      if (graph) checkTree(doc,graph,index,issues,result);
    } else {
      checkEquipment(doc,gear,result,issues); checkSkills(doc,gear,index,issues); checkTree(doc,graph,index,issues,result);
    }
    checkLimitsTotal(doc,gear,issues,result?.weaponSet||doc.equipment?.weaponSet||1);
    checkBaseline(doc,result,issues);
    checkMainGroup(doc,result,issues);
    return issues;
  }
  function checkLimitsTotal(doc, gear, issues, weaponSet) {
    const byId = new Map((doc.equipment?.items || []).map(i => [i?.id,i]));
    const catalogItems = Array.isArray(gear?.items) ? gear.items : Object.values(gear?.items || {});
    const activeSlots = (doc.equipment?.slots || []).filter(s => activeSlot(s.slot,weaponSet));
    const equipped = activeSlots.map(s => ({slot:s.slot,item:byId.get(s.itemId)})).filter(x => isUnique(x.item));
    const sockets = (doc.equipment?.sockets || []).map(s => {
      const item = byId.get(s?.itemId);
      if (s?.itemId && !item) add(issues,'error','ITEM_REFERENCE_MISSING','珠宝插槽引用的装备不存在：'+s.nodeId+' → '+s.itemId,'equipment');
      if (item) {
        const candidates = resolveCatalog(item,catalogItems);
        if (candidates.length === 1 && candidates[0].category !== '珠宝') add(issues,'error','ITEM_SLOT_MISMATCH','插槽物品不是珠宝：'+String(s.nodeId||''),'equipment',{slot:'Jewel socket '+String(s.nodeId||'')});
      }
      return {slot:'Jewel socket '+String(s?.nodeId||''),item,socket:true};
    });
    // PoB2 stores one item template per ID and slots only reference that ID.
    // Reuse is accepted by the engine, so require a physical-item count check
    // instead of declaring every shared template invalid. Alternate weapon
    // sets are independent loadouts and must not be mixed into the active set.
    const references = new Map();
    for (const entry of activeSlots) {
      if (entry.itemId && byId.has(entry.itemId)) {
        const rows = references.get(entry.itemId) || [];
        rows.push(entry.slot); references.set(entry.itemId, rows);
      }
    }
    for (const entry of sockets) {
      if (entry.item?.id) {
        const rows = references.get(entry.item.id) || [];
        rows.push(entry.slot); references.set(entry.item.id, rows);
      }
    }
    for (const [id, positions] of references) if (positions.length > 1) {
      add(issues,'warning','ITEM_REFERENCE_REUSED','同一物品 ID 在多个活动位置使用，请核实实物件数：'+positions.join('、'),'equipment',{slot:positions[0],itemId:id});
    }
    const uniqueSockets = sockets.filter(x => isUnique(x.item));
    const all = equipped.concat(uniqueSockets), limits = new Map();
    for (const {item} of all) {
      const limit = number(limitedTotal(item));
      if (limit != null) limits.set(text(item.name) || item.id,limit);
    }
    const counts = new Map();
    for (const {slot,item,socket} of all) {
      const key = text(item.name) || item.id, used = (counts.get(key) || 0) + 1;
      counts.set(key,used);
      const limit = limits.get(key);
      if (limit != null && used > limit) add(issues,'error','LIMITED_ITEM_COUNT','限定装备超出允许件数：'+key+'（'+used+' / '+limit+'）','equipment',{slot});
    }
  }
  function limitedTotal(item) {
    const limits = [...text(item?.raw).matchAll(/^\s*Limited to\s*:?\s*(\d+)\s*$/gim)].map(m => Number(m[1]));
    return limits.length ? limits.reduce((a,b) => a+b,0) : null;
  }
  window.BuildRules = Object.freeze({check,activeSlot});
})();
