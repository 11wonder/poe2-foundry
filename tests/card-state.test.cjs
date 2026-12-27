const test=require("node:test"), assert=require("node:assert/strict");
const fs=require("node:fs"), vm=require("node:vm"), path=require("node:path");
function state(){
  const context=vm.createContext({document:{addEventListener(){}},ACTIVE_LANG:"cn",pendingChatBuilds:[{id:"A"}],renderPendingChatBuilds(){}});
  for(const name of ["controller","library"]) vm.runInContext(fs.readFileSync(
    path.join(__dirname,"../frontend/cards/"+name+".js"),"utf8"),context);
  return [context,vm.runInContext("BD_CARDS",context)];
}
test("old detail response cannot overwrite a later card or language",async()=>{
  const [ctx,store]=state(), pending={};
  ctx.apiUrl=x=>x;
  ctx.fetch=url=>new Promise(resolve=>pending[url.at(-1)]=()=>resolve({ok:true,json:async()=>({id:url.at(-1)})}));
  ctx.renderBdCardDetail=()=>{};
  const a=ctx.openSavedBdCard("A"), b=ctx.openSavedBdCard("B");
  pending.B(); await b; pending.A(); await a;
  assert.equal(store.id,"B");
  const retry=ctx.openSavedBdCard("A");
  ctx.ACTIVE_LANG="us"; pending.A(); await retry;
  assert.equal(store.id,"B");
});
test("editing refreshes an explicit chat reference without retargeting it",()=>{
  const [ctx,s]=state();
  const old=s.ticket();
  s.select({id:"A",edit_revision:"r2",snapshot:{character:{level:95}}});
  assert.equal(old(),false);
  assert.equal(ctx.pendingChatBuilds[0].level,95);
  assert.equal(ctx.pendingChatBuilds[0].edit_revision,"r2");
  s.select({id:"B"});
  assert.equal(ctx.pendingChatBuilds[0].id,"A");
});
