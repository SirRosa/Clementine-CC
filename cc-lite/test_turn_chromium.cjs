const fs=require("node:fs"),vm=require("node:vm"),assert=require("node:assert/strict");
const path=require("node:path");
const { chromium }=require(process.argv[2]);
const code=fs.readFileSync(path.join(__dirname,"extension","worker.js"),"utf8");
const hooks={addListener(){}};
const ctx=vm.createContext({chrome:{tabs:{onActivated:hooks,onUpdated:hooks,onRemoved:hooks},action:{onClicked:hooks}}});
vm.runInContext(code,ctx);
const inspect=vm.runInContext("observeTurn.toString()",ctx);
const target="http://127.0.0.1:41239/fixture/turn";
const input="Arbitrary input, no receipt requested.";
const html='<main><div data-message-author-role="user" data-message-id="old">Arbitrary input, no receipt requested.</div><section data-turn="assistant" data-testid="conversation-turn-2"><div data-message-author-role="assistant">Older answer</div><button data-testid="copy-turn-action-button">Copy</button></section></main>';
(async()=>{
 const browser=await chromium.launchPersistentContext(path.join(__dirname,"chromium-fixture-profile"),{headless:true,executablePath:process.argv[3]});
 try {
  await browser.route(target,route=>route.fulfill({contentType:"text/html",body:html}));
  const page=await browser.newPage();await page.goto(target);
  const check=(known=false)=>page.evaluate(({inspect,target,input,known})=>new Function("return ("+inspect+")")()(target,input,["old"],1,known),{inspect,target,input,known});
  assert.deepEqual(await check(),{state:"WAIT",why:"WATCH_USER_TURN_NOT_FRESH"});
  await page.evaluate(()=>document.querySelector("main").insertAdjacentHTML("beforeend",'<div data-message-author-role="user" data-message-id="new">Arbitrary input, no receipt requested.</div>'));
  await page.evaluate(()=>document.querySelector('[data-message-id="old"]').remove());
  assert.equal((await check()).state,"DELIVERED"); // New ID with unchanged count.
  await page.evaluate(()=>{
    const p=document.querySelector('[data-message-id="new"]');
    p.innerHTML='<span class="whitespace-pre-wrap">Arbitrary input, no receipt requested.</span><button>Edit</button>';
  });
  assert.equal((await check()).state,"DELIVERED"); // Exclude toolbar text.
  await page.evaluate(()=>document.querySelector("main").insertAdjacentHTML("beforeend",'<section aria-busy="true" data-turn="assistant" data-testid="conversation-turn-4"><div data-message-author-role="assistant" data-message-id="reply">Any answer, no token needed</div><button data-testid="copy-turn-action-button">Copy</button></section><button id="s" data-testid="stop-button">Stop</button>'));
  assert.equal((await check(true)).state,"DELIVERED");
  await page.evaluate(()=>{ document.querySelector("#s").remove();document.querySelector("[aria-busy]").removeAttribute("aria-busy"); });
  assert.deepEqual(await check(true),{state:"DONE",id:"new",answer:"reply"});
  await page.evaluate(()=>document.querySelector("main").insertAdjacentHTML("beforeend",'<div data-message-author-role="user" data-message-id="newer">New manual task</div>'));
  assert.equal((await check(true)).state,"STOP");
  console.log("5/5 Chromium DOM checks: stale turn, delivery, streaming, free-form completion, manual supersession");
 } finally {await browser.close();}
})().catch(err=>{console.error(err);process.exit(1)});

