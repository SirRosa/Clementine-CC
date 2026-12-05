/* Uses the production MV3 worker with mock Chrome and a real native host process. */
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const vm = require("node:vm");
const {spawn,execFileSync} = require("node:child_process");

const python = process.env.PYTHON || "python3";
const bridge = path.join(__dirname, "bridge.py");
const state = fs.mkdtempSync(path.join(os.tmpdir(), "cc-lite-test-"));
const url = "http://127.0.0.1:8765/fixture/allowed";
const other = "http://127.0.0.1:8765/fixture/other";
const command = (args, input) => JSON.parse(execFileSync(python, [bridge,"--state",state,...args],
  {input, encoding:"utf8"}));
let selected = 1, duplicate = false, listener, clicks = 0, messageRead, draft = "", busy = false;
let currentChild;
const tabs = () => [
  {id:1,url,status:"complete",active:selected === 1},
  {id:2,url:other,status:"complete",active:selected === 2},
  ...(duplicate ? [{id:3,url,status:"complete",active:false}] : []),
];
function event() {
  let callback;
  return {addListener:fn => callback=fn, emit:value => callback?.(value)};
}
function nativePort() {
  const child = spawn(python, [bridge,"--state",state,"native"], {stdio:["pipe","pipe","inherit"]});
  currentChild = child;
  const onMessage = event(), onDisconnect = event();
  let buffer = Buffer.alloc(0);
  child.stdout.on("data", chunk => {
    buffer = Buffer.concat([buffer,chunk]);
    while (buffer.length >= 4 && buffer.length >= 4 + buffer.readUInt32LE()) {
      const size = buffer.readUInt32LE();
      const reply = JSON.parse(buffer.subarray(4,4+size));
      buffer = buffer.subarray(4+size);
      onMessage.emit(reply);
    }
  });
  child.on("exit", () => onDisconnect.emit());
  child.stdin.on("error", () => {});
  return {onMessage,onDisconnect,disconnect:() => child.stdin.end(), postMessage:value => {
    const data = Buffer.from(JSON.stringify(value));
    const header = Buffer.alloc(4);
    header.writeUInt32LE(data.length);
    child.stdin.write(Buffer.concat([header,data]));
  }};
}
function runComposer(func, args) {
  const form = {querySelectorAll:() => draft ? [send] : []};
  class Textarea {
    get value(){return draft;}
    set value(v){draft=v;}
    getClientRects(){return [1];}
    getAttribute(){return null;}
    querySelector(){return null;}
    closest(){return form;}
    dispatchEvent(){}
  }
  const field=new Textarea();
  field.isConnected=true;
  const send = {isConnected:true,disabled:false,getClientRects:() => [1],getAttribute:() => null,
    click:() => {clicks++;messageRead=draft;draft="";}};
  const location = {href:url};
  const window = {addEventListener(){},removeEventListener(){}}; window.top=window;
  const document = {
    readyState:"complete", addEventListener(){},removeEventListener(){},
    hasFocus:() => selected === 1,
    querySelector:() => null,
    querySelectorAll: selector => selector.includes("#prompt-textarea") ? [field]
      : selector.includes("stop-button") ? (busy?[send]:[]) : [],
  };
  return vm.runInNewContext("("+func.toString()+")(...args)", {
    args, document,window,location, getComputedStyle:() => ({visibility:"visible"}),
    HTMLTextAreaElement:Textarea, InputEvent:class {},setTimeout,
  });
}
const mock = {
  action:{setBadgeText:async()=>{},onClicked:{addListener:fn=>listener=fn}},
  permissions:{request:async()=>true},
  runtime:{connectNative:name=>{assert.equal(name,"com.sirrosa.clementine_cc_lite");return nativePort();}},
  tabs:{onActivated:event(),onUpdated:event(),onRemoved:event(),get:async id=>tabs().find(t=>t.id===id),query:async({url:rule})=>tabs().filter(t=>t.url.startsWith(rule.slice(0,-1)))},
  scripting:{executeScript:async ({target,func,args})=>{
    assert.equal(target.tabId,1);
    assert.equal(selected,2);
    return [{result:await runComposer(func,args)}];
  }},
};
const ctx = vm.createContext({chrome:mock,setTimeout,clearTimeout});
vm.runInContext(fs.readFileSync(path.join(__dirname,"extension","worker.js"),"utf8"),ctx);
const stateOf = () => vm.runInContext("current?.stage ?? null",ctx);
const sleep = n => new Promise(r=>setTimeout(r,n));
async function until(get, check, ms=6000) {
  const end = Date.now()+ms;
  let value;
  do { value=get(); if (check(value)) return value; await sleep(50); } while(Date.now()<end);
  assert.fail("condition not met: "+JSON.stringify(value));
}
const read = id => command(["status",id]);
const queue = value => command(["send"],value).id;
const terminal = x => !["QUEUED","CLAIMED"].includes(x.status);
async function arm(target=1) {
  selected=target;
  await listener(tabs().find(t=>t.id===target));
  await until(stateOf,x=>x==="idle");
}
(async () => {
  command(["init",url]);
  await arm();
  const id = queue("Jedna wiadomość\nz polskimi znakami");
  await sleep(500);
  assert.equal(read(id).status,"QUEUED");
  duplicate=true;selected=2;await sleep(550);
  assert.equal(read(id).status,"QUEUED");
  duplicate=false;
  const done=await until(()=>read(id),terminal);
  assert.equal(done.status,"CLICKED_UNVERIFIED");
  assert.equal(clicks,1);
  assert.equal(messageRead,"Jedna wiadomość\nz polskimi znakami");
  assert.equal(selected,2);
  await until(stateOf,x=>x===null);
  await sleep(400);
  assert.equal(clicks,1);

  draft="szkic Pawła";
  await arm();
  selected=2;
  const id2=queue("Nie nadpisuj");
  const done2=await until(()=>read(id2),terminal);
  assert.deepEqual([done2.status,done2.reason],["NOT_SENT","DRAFT_PRESENT"]);
  assert.equal(draft,"szkic Pawła");
  assert.equal(clicks,1);
  await until(stateOf,x=>x===null);

  draft="";busy=true;
  await arm();
  selected=2;
  const id3=queue("Nie przerywaj");
  const done3=await until(()=>read(id3),terminal);
  assert.deepEqual([done3.status,done3.reason],["NOT_SENT","BUSY_OR_DIALOG"]);
  assert.equal(clicks,1);
  await until(stateOf,x=>x===null);

  selected=2;
  await listener(tabs()[1]);
  await until(stateOf,x=>x===null);
  const id4=queue("Brak uzbrojonego odbiorcy");
  assert.equal(command(["cancel",id4]).status,"CANCELLED");
  assert.equal(clicks,1);
  console.log("PASS: CLI -> SQLite -> native framing -> actual worker and composer -> status");
  console.log("PASS: 1 click; foreground unchanged; duplicate, draft, busy and wrong URL rejected");
})().catch(err=>{console.error(err);process.exitCode=1;}).finally(()=>{
  vm.runInContext('if(current) stop(current,"")',ctx);
  currentChild?.kill();
  fs.rmSync(state,{recursive:true,force:true});
});
