
const assert=require("node:assert/strict"),fs=require("node:fs"),vm=require("node:vm"),path=require("node:path");
const worker=fs.readFileSync(path.join(__dirname,"extension","worker.js"),"utf8");
const url="https://chatgpt.com/c/00000000-0000-0000-0000-000000000001";
const url2="https://chatgpt.com/c/00000000-0000-0000-0000-000000000002";
const wait=ms=>new Promise(r=>setTimeout(r,ms));
async function run(failSecond=false){
  let listener,opened=[],sent=[],closed=[],finished=[],pending=null,connections=0,last;
  const tabs=new Map([[1,{id:1,url:"https://example.com/",windowId:5,active:true}]]);
  const e=()=>({addListener(x){this.fn=x;}});
  const chrome={
    permissions:{request:async()=>true},action:{setBadgeText:async()=>{},onClicked:{addListener:x=>listener=x}},
    runtime:{connectNative(){connections++;let onMessage=e();return {onMessage,onDisconnect:e(),disconnect(){},postMessage(m){
      const respond=x=>queueMicrotask(()=>onMessage.fn(x));
      if(m.op==="arm"){assert.equal(m.version,6);respond({ok:true,continuous:true,backgroundUrl:url});}
      else if(m.op==="pending")respond({ok:true,pendingId:pending,pendingUrl:pending==="second"?url2:url});
      else if(m.op==="inspect")respond({ok:true});
      else if(m.op==="claim"){
        assert.equal(m.expectedId,pending);assert.equal(m.url,pending==="second"?url2:url);
        last=pending;pending=null;respond({ok:true,job:{id:last,lease:last,text:last}});
      }else if(m.op==="finish") {
        finished.push(m.reason);respond({ok:true,repeat:m.reason==="BACKGROUND_TAB_CLOSED"});
      }else if(m.op==="receipt")respond({ok:true,confirmed:false});
      else assert.fail(m.op);
    }}}},
    tabs:{onActivated:e(),onUpdated:e(),onRemoved:e(),get:async id=>tabs.get(id),
      query:async f=>[...tabs.values()].filter(t=>t.url===f.url),
      create:async args=>{assert.equal(args.active,false);const id=2+opened.length;assert.equal(args.url,id===2?url:url2);opened.push(id);
        const t={...args,id,status:"complete"};tabs.set(id,t);return t;},
      remove:async id=>{assert.notEqual(id,1);closed.push(id);tabs.delete(id);}},
    scripting:{executeScript:async ({target,args,func})=>{
      assert.equal(target.tabId,opened.at(-1));assert.equal(tabs.get(1).active,true);
      if(args[3]===true)return [{result:{outcome:"READY"}}];
      if(func.name==="observeCompletion")return [{result:failSecond&&last==="second"?"CLOSE_ROUTE_OR_FOCUS":"CLOSE_CONFIRMED"}];
      sent.push(args[1]);return [{result:{outcome:"CLICKED_UNVERIFIED",reason:"SEND_CLICK_RETURNED",priorCount:3}}];
    }}
  };
  const ctx=vm.createContext({chrome,setTimeout,clearTimeout});
  vm.runInContext(worker,ctx);
  const state=()=>vm.runInContext("current?.stage ?? null",ctx);
  async function until(f){for(let i=0;i<200;i++){if(f())return;await wait(20);}assert.fail("timed out: "+state());}
  listener(tabs.get(1));await wait(100);
  assert.deepEqual(opened,[]);
  assert.equal(vm.runInContext("current.deadline",ctx),Infinity);
  pending="first";await until(()=>finished.length===1);
  assert.deepEqual(closed,[2]);assert.equal(vm.runInContext("current.deadline",ctx),Infinity);
  pending="second";await until(()=>finished.length===2);
  assert.deepEqual(sent,["first","second"]);assert.equal(connections,1);
  assert.deepEqual(closed,failSecond?[2]:[2,3]);
  if(failSecond)assert.equal(state(),null);
  else {listener(tabs.get(1));await until(()=>state()===null);}
  pending="third";await wait(1050);
  assert.deepEqual(sent,["first","second"]);assert.deepEqual(opened,[2,3]);
}
(async()=>{await run();await run(true);console.log("2/2 session cases: two sends per arm; pause and ambiguous close stop subsequent sends");})().catch(err=>{console.error(err);process.exit(1);});
