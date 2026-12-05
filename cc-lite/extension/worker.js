/* Isolated one-shot transport; no service APIs or reading conversation history. */
const HOST = "com.sirrosa.clementine_cc_lite";
const FIXTURE = /^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}\/fixture\/[a-z0-9-]+$/;
const LIVE = /^https:\/\/chatgpt\.com\/c\/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
let current = null;

function scope(url) {
  if (typeof url !== "string") return null;
  if (FIXTURE.test(url)) return "http://127.0.0.1/*";
  if (LIVE.test(url)) return "https://chatgpt.com/*";
  return null;
}

/* Composer adapted from the independently accepted T03 worker, AST-Command-Center 4d843041.
 * The CC Lite arm, native pipe, exact tab ID and one-shot results are unchanged. */
async function composerSend(url,message,deadline){
 const prompt=message.replace(/\r\n?/g,"\n");
 let attempted=false,sent=false;
 const bg=()=>!document.hasFocus();
 const result=(status,reason)=>({outcome:status,reason});
 const visible=e=>e?.isConnected&&!e.hidden&&e.getClientRects().length>0&&getComputedStyle(e).visibility==="visible";
 const enabled=e=>!e.disabled&&e.getAttribute("aria-disabled")!=="true";
 const named=s=>[...document.querySelectorAll(s)].filter(visible);
 const stop='button[data-testid="stop-button"],button[aria-label="Stop generating"],button[aria-label="Zatrzymaj"],button[aria-label="Zatrzymaj generowanie"]';
 const send='button[data-testid="send-button"],button[aria-label="Send"],button[aria-label="Send prompt"],button[aria-label="Wyślij"],button[aria-label="Wyślij zapytanie"]';
 let foregroundSeen=false;
 const watchForeground=()=>{if(!bg())foregroundSeen=true;};
 const stateProblem=()=>{
  if(Date.now()>=deadline)return "DEADLINE_EXPIRED";
  if(window.top!==window||location.href!==url)return "ROUTE_CHANGED";
  if(document.readyState!=="complete")return "DOCUMENT_NOT_COMPLETE";
  if(named(stop).length||document.querySelector("dialog[open],[role=dialog][aria-modal=true]"))return "BUSY_OR_DIALOG";
  if(!bg()||foregroundSeen)return "FOREGROUND_OBSERVED";
  return null;
 };
 const find=()=>{
  const editors=named('#prompt-textarea,[data-testid="composer-input"],[data-testid="prompt-textarea"],form [contenteditable="true"][role="textbox"],form textarea').filter(e=>e.isContentEditable||e instanceof HTMLTextAreaElement);
  if(editors.length!==1)return null;
  const e=editors[0],form=e.closest("form");
  if(!form||!enabled(e)||e.readOnly)return null;
  return {e,form};
 };
 // READBACK_BEGIN: serialize only supported plain-text structures, never layout whitespace.
 function logicalDraftText(e){
  const lf=s=>s.replace(/\r\n?/g,"\n");
  if(e instanceof HTMLTextAreaElement)return lf(e.value);
  const inline=n=>{
   if(n.nodeType===Node.TEXT_NODE)return n.nodeValue;
   if(n.nodeType===Node.ELEMENT_NODE&&n.tagName==="BR"&&!n.hidden)return "\n";
   throw Error("DRAFT_MARKUP_UNSUPPORTED");
  };
  const block=n=>{
   if(n.hidden)throw Error("DRAFT_MARKUP_UNSUPPORTED");
   const children=[...n.childNodes];
   if(children.length===1&&children[0].nodeType===Node.ELEMENT_NODE&&children[0].tagName==="BR"&&!children[0].hidden)return "";
   return children.map(inline).join("");
  };
  const lines=[];let run=null;
  for(const n of e.childNodes){
   if(n.nodeType===Node.ELEMENT_NODE&&(n.tagName==="P"||n.tagName==="DIV")){
    if(run!==null){lines.push(run);run=null;}
    lines.push(block(n));
   }else run=(run??"")+inline(n);
  }
  if(run!==null)lines.push(run);
  return lf(lines.join("\n"));
 }
 // READBACK_END
 const empty=e=>!String(e instanceof HTMLTextAreaElement?e.value:e.textContent).trim()&&!e.querySelector("img,video,iframe,[contenteditable=false]");
 const readbackProblem=(e,form)=>{
  const state=stateProblem();
  if(state)return "POST_"+state;
  const current=find();
  if(!current)return "POST_COMPOSER_UNAVAILABLE";
  if(current.e!==e)return "POST_EDITOR_CHANGED";
  if(current.form!==form)return "POST_FORM_CHANGED";
  try{return logicalDraftText(e)===prompt?null:"DRAFT_TEXT_MISMATCH";}
  catch(_){return "DRAFT_MARKUP_UNSUPPORTED";}
 };
 document.addEventListener("visibilitychange",watchForeground);
 window.addEventListener("focus",watchForeground);
 try{
  const before=stateProblem();
  if(before)return result("NOT_SENT",before);
  const c=find();
  if(!c)return result("NOT_SENT","EDITOR_UNAVAILABLE");
  if(!empty(c.e))return result("NOT_SENT","DRAFT_PRESENT");
  if([...c.form.querySelectorAll(send)].some(e=>visible(e)&&enabled(e)))return result("NOT_SENT","SEND_ENABLED_WITH_EMPTY_DRAFT");
  const {e,form}=c;
  if(e instanceof HTMLTextAreaElement){
   attempted=true;
   Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value").set.call(e,prompt);
   e.dispatchEvent(new InputEvent("input",{bubbles:true,inputType:"insertText",data:prompt}));
  }else{
   const sel=document.getSelection();if(!sel)return result("NOT_SENT","SELECTION_UNAVAILABLE");
   const range=document.createRange();range.selectNodeContents(e);range.collapse(false);
   sel.removeAllRanges();sel.addRange(range);
   const beforeCompose=stateProblem();
   if(beforeCompose)return result("NOT_SENT","PRE_COMPOSE_"+beforeCompose);
   attempted=true;
   if(!document.execCommand("insertText",false,prompt))return result("UNKNOWN","INSERT_TEXT_REJECTED");
  }
  // One composition, bounded readback only: never insert or click twice.
  let issue=null,buttons=[];
  for(let i=0;i<3;i++){
   await new Promise(resolve=>setTimeout(resolve,150));
   issue=readbackProblem(e,form);
   if(issue&&issue!=="DRAFT_TEXT_MISMATCH")return result("UNKNOWN",issue);
   if(!issue){
    buttons=[...form.querySelectorAll(send)].filter(b=>visible(b)&&enabled(b));
    if(buttons.length>1)return result("UNKNOWN","SEND_AMBIGUOUS");
    if(buttons.length===1)break;
    issue="SEND_NOT_ENABLED";
   }
  }
  if(issue)return result("UNKNOWN",issue);
  issue=readbackProblem(e,form);
  if(issue)return result("UNKNOWN",issue);
  const freshButtons=[...form.querySelectorAll(send)].filter(b=>visible(b)&&enabled(b));
  if(freshButtons.length!==1||freshButtons[0]!==buttons[0])return result("UNKNOWN","SEND_CONTROL_CHANGED");
  sent=true;freshButtons[0].click();
  const backgroundOK=bg()&&!foregroundSeen;
  return result(backgroundOK?"CLICKED_UNVERIFIED":"UNKNOWN",backgroundOK?"SEND_CLICK_RETURNED":"FOREGROUND_OBSERVED_AFTER_CLICK");
 }catch(_){return result(attempted||sent?"UNKNOWN":"NOT_SENT","CONTROL_OPERATION_FAILED");}
 finally{
  document.removeEventListener("visibilitychange",watchForeground);
  window.removeEventListener("focus",watchForeground);
 }
}

function badge(text) { void chrome.action.setBadgeText({text}).catch(() => {}); }
async function tabGate(a) {
  let tab;
  try { tab = await chrome.tabs.get(a.tab); }
  catch { return "TARGET_CLOSED"; }
  if (!tab.url) return "TARGET_URL_NOT_VISIBLE";
  if (tab.url !== a.url) return "TARGET_URL_CHANGED";
  if (tab.active) return "TARGET_STILL_ACTIVE";
  if (tab.discarded) return "TARGET_DISCARDED";
  if (tab.status !== "complete") return "TARGET_LOADING";
  const matches = (await chrome.tabs.query({url:a.url})).filter(t => t.url === a.url);
  if (matches.length > 1) return "DUPLICATE_TARGET_TABS";
  if (matches.length !== 1 || matches[0].id !== a.tab) return "TARGET_NOT_UNIQUE";
  return "TARGET_READY";
}
function stop(a, text) {
  if (current !== a) return;
  current = null;
  clearTimeout(a.timer);
  clearTimeout(a.watchdog);
  badge(text);
  try { a.port.disconnect(); } catch {}
}
async function tick(a) {
  if (current !== a || a.stage !== "idle") return;
  if (Date.now() >= a.deadline) return stop(a, "");
  try {
    clearTimeout(a.timer);
    a.stage = "probe";
    const gate = await tabGate(a);
    if (current !== a) return;
    if (gate === "TARGET_READY") {
      a.stage = "claim";
      a.port.postMessage({op:"claim",url:a.url});
    } else {
      a.stage = "inspect";
      a.port.postMessage({op:"inspect",url:a.url,reason:gate});
    }
  } catch { stop(a, "!"); }
}
async function dispatch(a, job) {
  let invoked = false;
  let result = {outcome:"NOT_SENT",reason:"TAB_NOT_READY"};
  try {
    const gate = await tabGate(a);
    if (gate !== "TARGET_READY") result = {outcome:"NOT_SENT",reason:gate};
    if (Date.now() < a.deadline && gate === "TARGET_READY" && current === a) {
      invoked = true;
      const out = await chrome.scripting.executeScript({
        target:{tabId:a.tab}, func:composerSend, args:[a.url,job.text,a.deadline]});
      result = out.length === 1 && out[0].result
        ? out[0].result : {outcome:"UNKNOWN",reason:"NO_COMPOSER_RESULT"};
    }
  } catch {
    result = {outcome:invoked?"UNKNOWN":"NOT_SENT",reason:"INJECTION_ERROR"};
  }
  if (current !== a) return;
  a.stage = "finish";
  a.result = result.outcome;
  a.port.postMessage({op:"finish",url:a.url,id:job.id,lease:job.lease,...result});
}

async function arm(tab) {
  if (current) { stop(current, ""); return; }
  const url = tab.url;
  const pattern = scope(url);
  if (!pattern || !Number.isInteger(tab.id) || tab.incognito) { badge("!"); return; }
  try {
    if (!await chrome.permissions.request({origins:[pattern]})) { badge("!"); return; }
    connectArmed(tab);
  } catch { badge("!"); }
}
function connectArmed(tab) {
  if (current) return;
  const url = tab.url;
  try {
    const port = chrome.runtime.connectNative(HOST);
    const a = {port, tab:tab.id, url, stage:"arm", deadline:Date.now()+120000};
    current = a;
    a.watchdog = setTimeout(() => stop(a, "!"), 120000);
    port.onDisconnect.addListener(() => stop(a, "!"));
    port.onMessage.addListener(reply => {
      if (current !== a) return;
      if (!reply?.ok) return stop(a, "!");
      if (a.stage === "finish") return stop(a, a.result === "CLICKED_UNVERIFIED" ? "1" : "!");
      if (a.stage === "claim" && reply.job) {
        a.stage = "dispatch";
        void dispatch(a, reply.job).catch(() => stop(a, "!"));
        return;
      }
      a.stage = "idle"; badge("ON");
      a.timer = setTimeout(() => void tick(a), 300);
    });
    port.postMessage({op:"arm",url});
  } catch { badge("!"); }
}
function wakeOnTabEvent() { if (current?.stage === "idle") void tick(current); }
chrome.tabs.onActivated.addListener(wakeOnTabEvent);
chrome.tabs.onUpdated.addListener((id, change) => {
  if (current?.tab === id || change.url === current?.url) wakeOnTabEvent();
});
chrome.tabs.onRemoved.addListener(wakeOnTabEvent);
chrome.action.onClicked.addListener(tab => void arm(tab));
