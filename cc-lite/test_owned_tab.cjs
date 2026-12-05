const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const path = require("node:path");
const worker = fs.readFileSync(path.join(__dirname,"extension","worker.js"),"utf8");
const url = "https://chatgpt.com/c/00000000-0000-0000-0000-000000000001";
const wait = ms => new Promise(resolve=>setTimeout(resolve,ms));
async function trial({duplicate=false,confirmed=true}={}) {
  let listener, created=0, clicked=0, probes=0, removed=[], queued=false;
  let finished;
  const tabs=new Map([[1,{id:1,windowId:5,url:"https://example.com/",active:true,status:"complete"}]]);
  if(duplicate) tabs.set(9,{id:9,windowId:5,url,active:false,status:"complete"});
  const ev=()=>({addListener(fn){this.fn=fn;}});
  const chrome = {
    permissions:{request:async()=>true},
    action:{setBadgeText:async()=>{},onClicked:{addListener:fn=>listener=fn}},
    runtime:{connectNative(){
      const onMessage=ev(),onDisconnect=ev();
      return {onMessage,onDisconnect,disconnect(){},postMessage(m){
        const messages={arm:{ok:true,backgroundUrl:url},pending:{ok:true,pendingId:queued?"job":null},claim:{ok:true,job:{id:"job",lease:"lease",text:"test"}},inspect:{ok:true},finish:{ok:true}};
        if(m.op==="claim") {assert.equal(m.expectedId,"job"); assert.equal(probes,3);}
        if(m.op==="finish") finished=m;
        assert.ok(messages[m.op],m.op);
        queueMicrotask(()=>onMessage.fn(messages[m.op]));
      }};
    }},
    tabs:{onActivated:ev(),onUpdated:ev(),onRemoved:ev(),
      get:async id=>{if(!tabs.has(id))throw Error("missing");return tabs.get(id);},
      query:async f=>[...tabs.values()].filter(t=>t.url===f.url),
      create:async args=>{
        assert.deepEqual(JSON.parse(JSON.stringify(args)),{windowId:5,url,active:false});
        created++; const t={...args,id:2,status:"complete"};tabs.set(2,t);return t;
      },
      remove:async id=>{assert.equal(id,2);removed.push(id);tabs.delete(id);}
    },
    scripting:{executeScript:async ({target,func,args})=>{
      assert.equal(target.tabId,2);
      assert.equal(tabs.get(1).active,true);
      assert.equal(args[0],url);
      if(func.name==="observeCompletion") return [{result:confirmed?"CLOSE_CONFIRMED":"CLOSE_ROUTE_OR_FOCUS"}];
      if(args[3]===true) return [{result:++probes===1?{outcome:"NOT_SENT",reason:"EDITOR_UNAVAILABLE"}:{outcome:"READY"}}];
      clicked++;return [{result:{outcome:"CLICKED_UNVERIFIED",reason:"SEND_CLICK_RETURNED",priorCount:3}}];
    }}
  };
  const ctx=vm.createContext({chrome,setTimeout,clearTimeout});
  vm.runInContext(worker,ctx);
  listener(tabs.get(1)); await wait(100);
  assert.equal(created,0,"arm with empty queue must not open a tab");
  assert.equal(clicked,0);
  queued=true;
  for(let i=0;i<190 && vm.runInContext("current!==null",ctx);i++) await wait(15);
  assert.equal(vm.runInContext("current===null",ctx),true);
  assert.equal(created,duplicate?0:1);
  assert.equal(clicked,duplicate?0:1);
  assert.deepEqual(removed,!duplicate&&confirmed?[2]:[]);
  if(!duplicate) assert.equal(finished.reason,confirmed?"BACKGROUND_TAB_CLOSED":"CLOSE_ROUTE_OR_FOCUS");
  assert.equal(tabs.has(1),true);
  if(duplicate)assert.equal(tabs.has(9),true);
}
(async()=>{await trial();await trial({confirmed:false});await trial({duplicate:true});console.log("3/3 background tab lifecycle cases passed");})().catch(err=>{console.error(err);process.exit(1);});