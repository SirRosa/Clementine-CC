const assert=require("node:assert/strict"), fs=require("node:fs"), vm=require("node:vm");
const code=fs.readFileSync(require("node:path").join(__dirname,"extension","worker.js"),"utf8");
const U=n=>"https://chatgpt.com/c/00000000-0000-0000-0000-00000000000"+n;
const tabs=new Map([[1,{id:1,url:"https://example.com/",windowId:5,active:true}],
 [8,{id:8,url:U(2),status:"complete",windowId:5,active:false}],
 [9,{id:9,url:U(3),status:"complete",windowId:5,active:false}]]);
const closed=[],sent=[],outbox=[],results=[],pending=[];
const evt=()=>({addListener(x){this.fn=x;}});
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
let answered=false,connections=0,nextTab=12,readRejected=false;
const chrome={
 permissions:{request:async()=>true},action:{setBadgeText:async()=>{},onClicked:evt()},
 runtime:{connectNative(){connections++;let onMessage=evt();return{onMessage,onDisconnect:evt(),disconnect(){},postMessage(m){
  const res=x=>queueMicrotask(()=>onMessage.fn(x));
  if(m.op==="arm"){assert.equal(m.version,8);return res({ok:true,continuous:true,backgroundUrl:U(1)});}
  if(m.op==="pending"){outbox.push(...m.events);return res({ok:true,pendingId:pending[0]?.id,pendingUrl:pending[0]?.url,eventsAccepted:m.events.length});}
  if(m.op==="inspect")return res({ok:true});
  if(m.op==="claim"){const job=pending.shift();assert.equal(m.expectedId,job.id);return res({ok:true,job});}
  if(m.op==="decline"){const job=pending.shift();assert.equal(m.expectedId,job.id);results.push([job.id,m.reason]);return res({ok:true,repeat:true});}
  if(m.op==="finish"){results.push([m.id,m.outcome]);return res({ok:true,repeat:true});}
  assert.fail(m.op);
 }}}}, tabs:{onActivated:evt(),onUpdated:evt(),onRemoved:evt(),get:async id=>tabs.get(id),
 query:async filter=>[...tabs.values()].filter(x=>x.url.startsWith(filter.url.slice(0,-1))),
 create:async args=>{
   assert.equal(args.active,false);
   const t={...args,id:nextTab++,url:undefined,pendingUrl:args.url,status:"loading"};
   tabs.set(t.id,t);
   setTimeout(()=>Object.assign(t,{url:args.url,pendingUrl:undefined,status:"complete"}),500);
   return t;
 },
 remove:async id=>{assert.ok(id>=12);closed.push(id);tabs.delete(id);}},
 scripting:{executeScript:async ({target,args,func})=>{
  const id=target.tabId;
  assert.ok(tabs.get(1).active);
  if(func.name==="observeTurn"){
   if (id===12&&!readRejected){readRejected=true;throw Error("transient reinjection");}
   return [{result:{state:id===12&&!answered?"DELIVERED":"DONE",id:"msg"+id,answer:"reply"+id}}];
  }
  if(args[3]===true)return [{result:id===9?{outcome:"NOT_SENT",reason:"BUSY_OR_DIALOG"}:{outcome:"READY"}}];
  sent.push(id);
  return [{result:{outcome:"CLICKED_UNVERIFIED",reason:"SEND_CLICK_RETURNED",priorCount:3,priorIds:["old"]}}];
 }}
};
const ctx=vm.createContext({chrome,setTimeout,clearTimeout});
vm.runInContext(code,ctx);
async function until(f){for(let i=0;i<240;i++){if(f())return;await sleep(25);}assert.fail("timed out: "+JSON.stringify({results,sent,closed,outbox}));}
function push(id,n){pending.push({id,url:U(n),text:id,lease:id});}
(async()=>{
  chrome.action.onClicked.fn(tabs.get(1));
  push("slow",1);
  await until(()=>outbox.some(x=>x.id==="slow"&&x.kind==="DELIVERED"));
  assert.ok(outbox.some(x=>x.id==="slow"&&x.kind==="WATCH_READ_REJECTED"));
  push("same-while-running",1);
  await until(()=>results.some(x=>x[0]==="same-while-running"&&x[1]==="TARGET_TURN_OBSERVED"));
  push("existing",2);
  await until(()=>outbox.some(x=>x.id==="existing"&&x.kind==="TURN_FINISHED"));
  assert.deepEqual(closed,[]); assert.ok(tabs.has(8));
  assert.ok(!outbox.some(x=>x.id==="slow"&&x.kind==="TURN_FINISHED"));
  push("busy",3);
  await until(()=>results.some(x=>x[0]==="busy"&&x[1]==="BUSY_OR_DIALOG"));
  answered=true;
  await until(()=>outbox.some(x=>x.id==="slow"&&x.kind==="TAB_CLOSED"));
  assert.deepEqual(closed,[12]);assert.deepEqual(sent,[12,8]);assert.equal(connections,1);
  chrome.action.onClicked.fn(tabs.get(1));
  console.log("PASS: slow turn independent, same-target guard, reuse without closing, busy refusal, owned close");
})().catch(err=>{console.error(err);process.exit(1)});

