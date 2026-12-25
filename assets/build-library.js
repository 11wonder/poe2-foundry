// Synchronous view over a serial, revision-checked IndexedDB journal. Only committed state is announced to other tabs.
(() => {
  'use strict';
  const dbName='p2f.build.library.v3',storageKey='p2f.build.library.v2';
  const uid=()=>crypto.randomUUID(),now=()=>new Date().toISOString();
  const meta=d=>({source:d.source,filename:d.filename||'',alias:d.alias||'',payload:d.payload,edited:!!d.edited,at:d.metadata?.updatedAt||now()});
  const emit=(type,detail)=>window.dispatchEvent(new CustomEvent('p2f-library-'+type,{detail}));
  const empty=()=>({active:'',rows:[],logs:{},serial:0});
  let db,state=empty(),queue=Promise.resolve(),pending=0,problem='',fatal='',generation=0,lastFailure='',dirty=false,deriveView;
  const journalPrefix='p2f.build.recovery.v1.',maxPayload=12*1024*1024,maxFile=128*1024*1024;
  const batches=new Map();
  let rescue=[],memoryOnly=false;
  function rebuildRecovery(){
    const ordered=[...batches.values()].sort((a,b)=>b.time-a.time);
    rescue=ordered.flatMap(b=>b.roles);memoryOnly=ordered.some(b=>!b.stored);
  }
  function loadRecovery(){
    try{
      for(let i=0;i<localStorage.length;i++){
        const key=localStorage.key(i);if(!key?.startsWith(journalPrefix)||batches.has(key))continue;
        try{
          const entry=JSON.parse(localStorage.getItem(key));
          if(Number.isSafeInteger(entry?.time)&&Array.isArray(entry.roles)&&entry.roles.length&&entry.roles.every(r=>typeof r?.current?.payload==='string'))
            batches.set(key,{time:entry.time,roles:entry.roles,stored:true,compact:entry.compact===true});
        }catch{/* A malformed entry must not prevent recovering the others. */}
      }
    }catch{/* Storage may be disabled; the IndexedDB library remains independent. */}
    rebuildRecovery();
  }
  function preserve(roles){
    if(!roles.length)return;
    // Append immutable batches. A stale tab must never replace another tab's edits.
    const key=journalPrefix+uid();
    const time=[...batches.values()].reduce((n,b)=>Math.max(n,b.time+1),Date.now());
    let stored=false,compact=false;
    try{
      const raw=JSON.stringify({time,roles});
      localStorage.setItem(key,raw);stored=localStorage.getItem(key)===raw;
    }catch{
      // History is often much larger than the pending edit. Preserve the latest
      // payload even if the full journal cannot fit, keeping history in memory.
      try{
        const raw=JSON.stringify({time,compact:true,roles:roles.map(({current})=>({current}))});
        localStorage.setItem(key,raw);stored=localStorage.getItem(key)===raw;compact=stored;
      }catch{/* Memory-only download remains available. */}
    }
    batches.set(key,{time,roles,stored,compact});rebuildRecovery();
  }
  function clearRecovery(){
    let failed=false;
    for(const [key,batch] of batches){
      if(batch.stored)try{localStorage.removeItem(key)}catch{failed=true;continue}
      batches.delete(key);
    }
    rebuildRecovery();emit('change',{recovery:true});
    if(failed)throw Error('部分恢复副本未能清理，请检查浏览器存储权限。');
  }
  const pendingChanges=new Map();
  const channel=typeof BroadcastChannel==='function'?new BroadcastChannel(dbName):null;
  function legacy(){
    const old=localStorage.getItem(storageKey);
    const value=old?JSON.parse(old):{active:localStorage.getItem('p2f_active_build_id_v1'),rows:JSON.parse(localStorage.getItem('p2f_build_documents_v1')||'[]')};
    if(!Array.isArray(value.rows))throw Error('旧构筑库数据格式不正确');
    const draft=empty();
    for(const r of value.rows){
      const doc={...r,id:r.id||uid(),revision:r.revision||1};
      if(doc.edited&&doc.source==='pob2'&&doc.payload){doc.payload=PobCodec.invalidate(doc.payload,true);doc.statsSnapshot={}}
      draft.rows.push(doc);
    }
    draft.active=draft.rows.find(r=>r.id===value.active)?.id||draft.rows[0]?.id||'';
    return draft;
  }
  function transaction(fn,write=true){
    return new Promise((resolve,reject)=>{
      const tx=db.transaction('library',write?'readwrite':'readonly'),store=tx.objectStore('library');
      let output,failure;
      tx.onabort=()=>reject(failure||tx.error||Error('存储事务未完成'));
      tx.oncomplete=()=>resolve(output);
      const req=store.get('state');
      req.onsuccess=()=>{
        try{output=fn(req.result);if(write&&output!==req.result)store.put(output,'state')}
        catch(e){failure=e;tx.abort()}
      };
    });
  }
  async function reload(){
    if(pending){dirty=true;return}
    const fresh=await transaction(v=>v,false);
    if(pending){dirty=true;return}
    if(fresh&&fresh.serial>state.serial){state=projectState(fresh);emit('change',{external:true})}
  }
  const ready=(async()=>{
    loadRecovery();
    try{
      db=await new Promise((resolve,reject)=>{
        const req=indexedDB.open(dbName,1);
        req.onupgradeneeded=()=>req.result.createObjectStore('library');
        req.onsuccess=()=>resolve(req.result);req.onerror=()=>reject(req.error);
        req.onblocked=()=>reject(Error('请关闭其他工作台页面后重试'));
      });
      state=await transaction(v=>v||legacy());
      db.onversionchange=()=>{db.close();fatal=problem='构筑库版本已变化，请刷新';emit('error',problem)};
      if(channel)channel.onmessage=()=>reload().catch(e=>emit('error',e.message));
      window.addEventListener('focus',()=>reload().catch(e=>emit('error',e.message)));
      emit('change',{initial:true});
    }catch(e){fatal=problem='本地构筑库不可用：'+e.message;emit('change',{failed:true});emit('error',problem)}
  })();
  function writable(){if(fatal||!db)throw Error(fatal||'构筑库载入中')}
  function commit(next,recoverIds=[]){
    writable();const prev=state.serial,epoch=generation,token={};
    problem='';state=next={...next,serial:prev+1};pending++;
    const recoverSet=new Set(recoverIds);
    pendingChanges.set(token,{epoch,rows:next.rows.filter(r=>recoverSet.has(r.id)),logs:next.logs});
    queue=queue.then(async()=>{
      try{
        if(epoch!==generation)return;
        await transaction(stored=>{
          if(stored?.serial!==prev)throw Error('另一页面已更新角色库，已拒绝旧版本写入');
          return next;
        });
        // The transaction already committed; broadcast failure isn't a write failure.
        try{channel?.postMessage(next.serial)}catch{}
      }catch(e){
        generation++;
        // Preserve every uncommitted payload in this optimistic batch, not unrelated rows.
        const last=new Map();
        for(const change of pendingChanges.values())if(change.epoch===epoch)for(const row of change.rows){
          if(row.payload)last.set(row.id,{current:meta(row),history:change.logs[row.id]});
        }
        const recover=[...last.values()];
        // Keep every failed draft, but put the newest batch first so restoring
        // the recovery backup activates the latest payload rather than a stale one.
        preserve(recover);
        problem='未保存：'+(e.name==='QuotaExceededError'?'浏览器存储空间不足':e.message)+'。'+(recover.length?(memoryOnly?'部分副本仅在本页内存，请立即下载，勿刷新。':'恢复副本已暂存，请下载备份。'):'')+'请在最新版本上重试。';
        // Freeze new writes during rollback; don't rebase old queued snapshots onto it.
        const previousFatal=fatal;fatal=problem;
        try{state=projectState(await transaction(v=>v,false)||empty());fatal=previousFatal}
        catch{state=empty();fatal=problem='未能重新加载构筑库。请下载可用的恢复备份，再刷新页面。'}
        lastFailure=problem;
        emit('change',{failed:true});emit('error',problem);
      }finally{
        pendingChanges.delete(token);pending--;
        if(!pending){if(!problem)emit('committed',state.serial);if(dirty){dirty=false;try{await reload()}catch(e){emit('error',e.message)}}}
      }
    });
    emit('change',{saving:true});
  }
  function projectState(value){
    if(!deriveView)return value;
    const rows=value.rows.map(r=>{
      if(!r.payload)return r;
      try{
        const doc=deriveView(r.source,r.payload,r.filename);
        return {...r,...doc,id:r.id,revision:r.revision,alias:r.alias,edited:!!r.edited||!!doc.edited,metadata:{...r.metadata,...doc.metadata}};
      }catch{return r}
    });
    return {...value,rows};
  }
  function logFor(d){return state.logs[d.id]||{past:[],future:[],pins:[],original:meta(d)}}
  function current(d){
    const old=state.rows.find(x=>x.id===d.id);
    if(!old||old.revision!==d.revision)throw Error('该角色已删除或在其他位置修改，请重新打开。');
    return old;
  }
  function save(d,override){
    if(d.payload?.length>maxPayload)throw Error('单份构筑超过 12 MiB 字符限制，无法可靠备份。请精简后重试，原角色未更改。');
    const old=d.id?current(d):null;
    const doc={...d,id:old?.id||uid(),revision:(old?.revision||0)+1,metadata:{...d.metadata,updatedAt:now()}};
    const rows=old?state.rows.map(x=>x.id===doc.id?doc:x):[doc,...state.rows];
    const log=old?logFor(old):{original:meta(doc),past:[],future:[],pins:[]};
    const entry=override||(old?{...log,past:[...log.past,meta(old)].slice(-20),future:[]}:log);
    // Updating a background row (e.g. its alias) must not redirect chat to it.
    commit({...state,rows,active:old?state.active:doc.id,logs:{...state.logs,[doc.id]:entry}},[doc.id]);return doc;
  }
  function fork(original,edited){
    const first=meta(original);
    return save({...edited,id:null,revision:0},{original:first,past:[first],future:[],pins:[]});
  }
  function remove(id){
    const logs={...state.logs};delete logs[id];
    const rows=state.rows.filter(r=>r.id!==id);commit({...state,rows,logs,active:id===state.active?rows[0]?.id||'':state.active});
  }
  function activate(id){const d=state.rows.find(r=>r.id===id);if(!d)throw Error('角色不存在');commit({...state,active:id});return d}
  function pin(d,title){
    const log=logFor(current(d));if(log.pins.length>=30)throw Error('已达到 30 个命名版本，请删除不需要的版本。');
    save(d,{...log,pins:[{...meta(d),title:title.trim().slice(0,80)},...log.pins]});
  }
  function dropPin(d,i){const log=logFor(current(d));save(d,{...log,pins:log.pins.filter((_,n)=>i!==n)})}
  function restore(d,mode,derive,i=0){
    const old=current(d),log=logFor(old),past=log.past.slice(),future=log.future.slice();
    const prev=mode==='undo'?past.pop():mode==='redo'?future.pop():mode==='original'?log.original:log.pins[i];
    if(!prev?.payload)throw Error('没有可恢复版本');
    const doc=derive(prev.source,prev.payload,prev.filename);
    if(mode==='undo')future.push(meta(old));else{past.push(meta(old));if(mode!=='redo')future.length=0}
    return save({...doc,id:d.id,revision:d.revision,alias:prev.alias,edited:prev.edited,cardSource:old.cardSource}, {...log,past:past.slice(-20),future});
  }
  function backupRows(){return state.rows.filter(r=>r.payload).map(r=>({current:meta(r),history:state.logs[r.id]}))}
  function backup(){return JSON.stringify({format:'p2f-library',version:1,roles:backupRows()})}
  function backupParts(recovery=false,limit=maxFile){
    if(!Number.isInteger(limit)||limit<1024||limit>maxFile)throw Error('分卷大小不正确');
    const rows=recovery?rescue:backupRows(),encoder=new TextEncoder();
    if(!rows.length)throw Error('没有可备份的构筑。');
    const parts=[],prefix='{"format":"p2f-library","version":1,"roles":[',suffix=']}';
    let records=[],bytes=prefix.length+suffix.length;
    function finish(){
      if(!records.length)return;
      parts.push(prefix+records.join(',')+suffix);records=[];bytes=prefix.length+suffix.length;
    }
    // A single large history cannot fit a v1 volume. Split at snapshot boundaries,
    // never inside XML or UTF-8. Each set must be restored together, in any order.
    function splitHistory(row){
      finish();
      const id=uid(),chunks=[];let chunk=[],used=0;
      for(const [field,values] of [['current',[row.current]],['original',[row.history.original]],
        ['past',row.history.past],['future',row.history.future],['pins',row.history.pins]]){
        for(const value of values){
          const text=JSON.stringify([field,value]),size=encoder.encode(text).length+1;
          if(size+256>limit)throw Error('单个快照超过分卷上限，请先导出原格式副本。');
          if(used+size+256>limit){chunks.push(chunk);chunk=[];used=0}
          chunk.push(text);used+=size;
        }
      }
      chunks.push(chunk);
      for(const [i,entries] of chunks.entries()){
        const header=JSON.stringify({format:'p2f-history',version:2,id,part:i+1,total:chunks.length});
        parts.push(header.slice(0,-1)+',"entries":['+entries.join(',')+']}');
      }
    }
    for(const row of rows){
      // Avoid creating one giant JSON string for histories larger than the JS string limit.
      if(row.history){
        const h=row.history,versions=[row.current,h.original,...h.past,...h.future,...h.pins];
        if(versions.reduce((n,v)=>n+encoder.encode(JSON.stringify(v)).length,0)>limit){splitHistory(row);continue}
      }
      const text=JSON.stringify(row),size=encoder.encode(text).length;
      if(size+prefix.length+suffix.length>limit){
        if(row.history){splitHistory(row);continue}
        throw Error('单份构筑超过分卷上限，请先导出原格式副本。');
      }
      if(records.length>=500||bytes+size+(records.length?1:0)>limit)finish();
      bytes+=size+(records.length?1:0);records.push(text);
    }
    finish();return parts;
  }
  function recoveryBackup(){return JSON.stringify({format:'p2f-library',version:1,roles:rescue})}
  function importBackup(raw,derive){
    return importParts([JSON.parse(raw)],derive);
  }
  function importParts(parts,derive){
    const combined=[],sets=new Map();
    for(const data of parts){
      if(data?.format==='p2f-library'&&data.version===1&&Array.isArray(data.roles)&&data.roles.length&&data.roles.length<=2000){
        combined.push(...data.roles);
      }else{
        if(data?.format!=='p2f-history'||data.version!==2||typeof data.id!=='string'||!data.id||
           !Number.isInteger(data.total)||data.total<1||data.total>72||!Number.isInteger(data.part)||data.part<1||data.part>data.total||
           !Array.isArray(data.entries)||!data.entries.length||data.entries.length>72)throw Error('备份无效或为空，请检查所选文件。');
        if(!sets.has(data.id)){
          const row={history:{past:[],future:[],pins:[]}};
          sets.set(data.id,{row,total:data.total,chunks:new Map()});combined.push(row);
        }
        const set=sets.get(data.id);
        if(data.total!==set.total||set.chunks.has(data.part))throw Error('历史分卷重复或不匹配，未写入角色库。');
        set.chunks.set(data.part,data.entries);
      }
      if(combined.length>2000)throw Error('单次恢复上限为 2000 个角色，请分批导入。');
    }
    for(const {row,total,chunks} of sets.values()){
      if(chunks.size!==total)throw Error('历史分卷不完整，请同时选择同一组全部 '+total+' 卷。未写入角色库。');
      for(let i=1;i<=total;i++)for(const pair of chunks.get(i)){
        if(!Array.isArray(pair)||pair.length!==2||!pair[1])throw Error('历史分卷内容无效');
        const [field,value]=pair;
        if(field==='current'&&!row.current)row.current=value;
        else if(field==='original'&&!row.history.original)row.history.original=value;
        else if(['past','future','pins'].includes(field))row.history[field].push(value);
        else throw Error('历史记录重复或类型无效');
      }
      if(!row.current||!row.history.original)throw Error('缺少当前或初始版本，未写入角色库。');
    }
    const data={format:'p2f-library',version:1,roles:combined};
    if(data?.format!=='p2f-library'||data.version!==1||!Array.isArray(data.roles)||!data.roles.length||data.roles.length>2000)throw Error('备份无效、为空或超过单次恢复上限（2000 个角色）。');
    const rows=[],logs={...state.logs};
    function validate(v){
      if(!v||!['pob2','ninja-build','passive-build'].includes(v.source)||typeof v.payload!=='string'||!v.payload||v.payload.length>maxPayload)throw Error('备份中的角色数据不完整或超出单份长度限制');
      const payload=v.edited&&v.source==='pob2'?PobCodec.invalidate(v.payload,true):v.payload;
      const doc=derive(v.source,payload,String(v.filename||'').slice(0,220));
      return {...doc,alias:String(v.alias||'').slice(0,120),edited:!!v.edited||!!doc.edited,metadata:{...doc.metadata,updatedAt:now()}};
    }
    for(const row of data.roles){
      const doc={...validate(row.current),id:uid(),revision:1},h=row.history;
      if(h){
        const entry=v=>{if(v.source!==doc.source)throw Error('历史版本来源不一致');return {...meta(validate(v)),title:String(v.title||'').slice(0,80),at:String(v.at||now()).slice(0,32)}};
        if(h.past?.length>20||h.future?.length>20||h.pins?.length>30)throw Error('备份中的版本数超限');
        logs[doc.id]={original:entry(h.original),past:h.past.map(entry),future:h.future.map(entry),pins:h.pins.map(entry)};
      }
      rows.push(doc);
    }
    commit({...state,logs,rows:[...rows,...state.rows],active:rows[0].id},rows.map(d=>d.id));return rows.length;
  }
  window.addEventListener('beforeunload',e=>{if(pending||rescue.length){e.preventDefault();e.returnValue=''}});
  window.BuildLibrary={ready,save,fork,remove,activate,pin,dropPin,restore,backup,recoveryBackup,importBackup,logFor,
    clearRecovery,backupParts,importParts,
    project(fn){deriveView=fn;state=projectState(state)},
    load:()=>state.rows.find(r=>r.id===state.active)||null,list:()=>state.rows.slice(),status:()=>({pending,problem,rescue:!!rescue.length,memoryOnly,compact:[...batches.values()].some(b=>b.compact),recoveryCount:rescue.length}),
    flush:async()=>{const epoch=generation;await queue;if(epoch!==generation)throw Error(lastFailure);if(problem)throw Error(problem)}};
})();
