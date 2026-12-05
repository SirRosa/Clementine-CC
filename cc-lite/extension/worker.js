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
async function composerSend(url,message,deadline,probeOnly=false){
 const prompt=message.replace(/\r\n?/g,"\n");
 const priorUsers=[...document.querySelectorAll('[data-message-author-role="user"],[data-turn="user"][data-testid^="conversation-turn-"]')];
 const priorCount=document.querySelectorAll('[data-message-author-role="user"]').length;
 const priorIds=priorUsers.filter(el=>el.getAttribute("data-message-id")).map(el=>el.getAttribute("data-message-id"));
 const normalizedMsg=String(message).replace(/\s+/g," ").trim();
 const previousMatch=priorUsers.some(el=>String(el.innerText||el.textContent||"").replace(/\s+/g," ").trim()===normalizedMsg);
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
  if(probeOnly)return result("READY","EDITOR_READY");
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
  return {...result(backgroundOK?"CLICKED_UNVERIFIED":"UNKNOWN",backgroundOK?"SEND_CLICK_RETURNED":"FOREGROUND_OBSERVED_AFTER_CLICK"),priorCount,priorIds,previousMatch};
 }catch(_){return result(attempted||sent?"UNKNOWN":"NOT_SENT","CONTROL_OPERATION_FAILED");}
 finally{
  document.removeEventListener("visibilitychange",watchForeground);
  window.removeEventListener("focus",watchForeground);
 }
}


// Background mode opens at most one temporary tab in the current window.
// Never activate a tab or close one that was not created by this arm.
async function closeOwned(a) {
  if (!Number.isInteger(a.owned) || a.touched) return false;
  try {
    const t = await chrome.tabs.get(a.owned);
    if (t.active || t.windowId !== a.win) return false;
    if (t.url !== a.url && !(t.url === "about:blank" && t.pendingUrl === a.url)) return false;
    await chrome.tabs.remove(a.owned);
    a.owned = null;
    return true;
  } catch { return false; }
}
async function openOwned(a) {
  if (current !== a || !scope(a.url) || !Number.isInteger(a.win)) return false;
  const matches = (await chrome.tabs.query({url:a.url})).filter(t => t.url === a.url || t.pendingUrl === a.url);
  if (matches.length || current !== a) return false;
  const t = await chrome.tabs.create({windowId:a.win, url:a.url, active:false});
  a.tab = a.owned = t.id;
  a.touched = !!t.active;
  if (current !== a || t.active || t.windowId !== a.win) {
    await closeOwned(a);
    return false;
  }
  return true;
}
function observeCompletion(url, message, previousCount, priorIds, previousMatch, external=false) {
  if (location.href !== url || document.hasFocus()) return "CLOSE_ROUTE_OR_FOCUS";
  if (external) {
    if (document.readyState !== "complete") return "CLOSE_DOCUMENT_LOADING";
    const buttons = [...document.querySelectorAll('button[data-testid="stop-button"],button[aria-label="Stop generating"],button[aria-label="Zatrzymaj generowanie"]')];
    if (buttons.some(el=>!el.hidden&&el.getClientRects().length&&getComputedStyle(el).visibility==="visible")) return "CLOSE_TURN_BUSY";
    if (document.querySelector('dialog[open],[role="dialog"][aria-modal="true"]')) return "CLOSE_DIALOG_OPEN";
    return "CLOSE_CONFIRMED";
  }
  const normalize = s => String(s ?? "").replace(/\s+/g," ").trim();
  const role = name => {
    const direct = [...document.querySelectorAll('[data-message-author-role="'+name+'"]')];
    return direct.length ? direct : [...document.querySelectorAll('[data-turn="'+name+'"][data-testid^="conversation-turn-"]')];
  };
  const users = role("user");
  const last = users.at(-1);
  if (previousMatch || !last || !normalize(message) ||
      (normalize(last.innerText) !== normalize(message) && normalize(last.textContent) !== normalize(message)))
    return "CLOSE_MESSAGE_NOT_SEEN";
  const reply = role("assistant").at(-1);
  if (!reply || !normalize(reply.textContent) ||
      !(last.compareDocumentPosition(reply) & Node.DOCUMENT_POSITION_FOLLOWING))
    return "CLOSE_REPLY_NOT_SEEN";
  const visible = el => !el.hidden && el.getClientRects().length > 0 &&
    getComputedStyle(el).visibility === "visible";
  const stop = [...document.querySelectorAll('button[data-testid="stop-button"],button[aria-label="Stop generating"],button[aria-label="Zatrzymaj"],button[aria-label="Zatrzymaj generowanie"]')];
  if (stop.some(visible) || reply.closest('[aria-busy="true"]'))
    return "CLOSE_TURN_BUSY";
  // A finished renderer exposes response actions. Do not equate any streamed
  // text with completion; the preceding answer's toolbar is out of scope.
  const turn = reply.closest('[data-turn="assistant"],[data-testid^="conversation-turn-"]');
  const copy = turn?.querySelector('button[data-testid="copy-turn-action-button"],button[aria-label="Copy response"],button[aria-label="Kopiuj odpowiedź"]');
  if (!copy || !visible(copy) || copy.disabled) return "CLOSE_ACTIONS_NOT_SEEN";
  const id = last.getAttribute("data-message-id");
  if ((id && priorIds.includes(id)) || (users.length <= previousCount && !id))
    return "CLOSE_NEW_TURN_UNCERTAIN";
  return "CLOSE_CONFIRMED";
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
  if (a.owned && !a.dispatched) void closeOwned(a);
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
    if (a.lazy && !a.owned) {
      a.stage = "pending";
      a.port.postMessage({op:"pending",url:a.url});
      return;
    }
    a.stage = "probe";
    let gate = await tabGate(a);
    if (current !== a) return;
    if (a.lazy && gate === "TARGET_READY") {
      const limit=Math.min(a.deadline,a.openAt+15000);
      if (Date.now() >= limit) {
        a.stage = "editor_timeout";
        a.port.postMessage({op:"inspect",url:a.url,reason:"EDITOR_WAIT_EXPIRED"});
        return;
      }
      let out;
      try {
        out = await chrome.scripting.executeScript({target:{tabId:a.tab},func:composerSend,args:[a.url,"",limit,true]});
      } catch { gate = "EDITOR_PROBE_REJECTED"; }
      if (current !== a) return;
      if (gate === "EDITOR_PROBE_REJECTED") {
        a.stage = "editor_timeout";
        a.port.postMessage({op:"inspect",url:a.url,reason:gate});
        return;
      }
      a.editorReady = out?.length === 1 && out[0].result?.outcome === "READY" ? (a.editorReady || 0)+1 : 0;
      if (a.editorReady < 2) gate = "EDITOR_INITIALIZING";
    } else { a.editorReady=0; }
    if (gate === "TARGET_READY") {
      a.stage = "claim";
      a.port.postMessage({op:"claim",url:a.url,expectedId:a.expectedId});
    } else {
      a.stage = "inspect";
      a.port.postMessage({op:"inspect",url:a.url,reason:gate});
    }
  } catch { stop(a, "!"); }
}
function queryReceipt(a, job) {
  return new Promise(resolve=>{
    const timer=setTimeout(()=>{if(a.receipt)a.receipt=null;resolve(false);},1250);
    a.receipt=value=>{clearTimeout(timer);a.receipt=null;resolve(value);};
    a.stage="receipt";
    a.port.postMessage({op:"receipt",id:job.id,lease:job.lease,url:a.url});
  });
}
async function dispatch(a, job) {
  let invoked = false;
  let result = {outcome:"NOT_SENT",reason:"TAB_NOT_READY"};
  try {
    const gate = await tabGate(a);
    if (gate !== "TARGET_READY") result = {outcome:"NOT_SENT",reason:gate};
    if (Date.now() < a.deadline && gate === "TARGET_READY" && current === a) {
      invoked = true;
      a.dispatched = true;
      const out = await chrome.scripting.executeScript({
        target:{tabId:a.tab}, func:composerSend, args:[a.url,job.text,a.deadline]});
      result = out.length === 1 && out[0].result
        ? out[0].result : {outcome:"UNKNOWN",reason:"NO_COMPOSER_RESULT"};
    }
  } catch {
    result = {outcome:invoked?"UNKNOWN":"NOT_SENT",reason:"INJECTION_ERROR"};
  }
  if (a.owned && result.outcome === "NOT_SENT") await closeOwned(a);
  if (a.owned && result.outcome === "CLICKED_UNVERIFIED" && Number.isInteger(result.priorCount)) {
    try {
      const limit=Math.min(a.deadline,Date.now()+34000);
      let code="CLOSE_POLL_EXPIRED", settled=0, external=false, lastReceipt=Date.now();
      while (current === a && !a.touched && Date.now() < limit) {
        if (a.lazy && !external && Date.now()-lastReceipt>=1200) {
          external=await queryReceipt(a,job);
          lastReceipt=Date.now();
          if(current!==a || a.touched)break;
          a.stage="dispatch";
        }
        const out = await chrome.scripting.executeScript({target:{tabId:a.tab}, func:observeCompletion,
          args:[a.url,job.text,result.priorCount,result.priorIds || [],!!result.previousMatch,external]});
        code = out.length === 1 ? out[0].result : "CLOSE_NO_OBSERVATION";
        if (code === "CLOSE_ROUTE_OR_FOCUS") break;
        settled = code === "CLOSE_CONFIRMED" ? settled+1 : 0;
        if (settled >= 2) {
          code = await closeOwned(a) ? "BACKGROUND_TAB_CLOSED" : "CLOSE_TAB_NOT_OWNED";
          break;
        }
        await new Promise(resolve=>setTimeout(resolve,450));
      }
      result.reason = typeof code === "string" && /^[A-Z_]{1,48}$/.test(code) ? code : "CLOSE_NO_OBSERVATION";
    } catch { result.reason="CLOSE_OBSERVATION_FAILED"; }
  }
  if (current !== a) return;
  a.stage = "finish";
  a.result = result.outcome;
  a.closedOwned = result.reason === "BACKGROUND_TAB_CLOSED";
  a.port.postMessage({op:"finish",url:a.url,id:job.id,lease:job.lease,...result});
}

async function arm(tab) {
  if (current) { stop(current, ""); return; }
  const url = tab.url;
  const pattern = scope(url);
  if (!Number.isInteger(tab.id) || tab.incognito) { badge("!"); return; }
  try {
    const origin = pattern || "https://chatgpt.com/*";
    if (!await chrome.permissions.request({origins:[origin]})) { badge("!"); return; }
    connectArmed(tab, origin);
  } catch { badge("!"); }
}
function connectArmed(tab, origin) {
  if (current) return;
  const url = tab.url;
  try {
    const port = chrome.runtime.connectNative(HOST);
    const a = {port, tab:tab.id, url, win:tab.windowId, stage:"arm", deadline:Date.now()+120000};
    current = a;
    a.watchdog = setTimeout(() => stop(a, "!"), 120000);
    port.onDisconnect.addListener(() => stop(a, "!"));
    port.onMessage.addListener(reply => {
      if (current !== a) return;
      if (a.stage === "receipt" && a.receipt) { a.receipt(!!reply?.ok && !!reply?.confirmed); return; }
      if (!reply?.ok) return stop(a, "!");
      if (a.stage === "arm" && reply.backgroundUrl) {
        a.lazy = true;
        a.continuous = reply.continuous === true;
        if (a.continuous) { clearTimeout(a.watchdog); a.deadline=Infinity; }
        a.url = a.baseUrl = reply.backgroundUrl;
        if (scope(a.url) !== origin) return stop(a, "!");
        a.stage = "idle"; badge("ON"); void tick(a);
        return;
      }
      if (a.stage === "pending" && reply.pendingId) {
        const nextUrl = reply.pendingUrl || a.baseUrl;
        if (scope(nextUrl) !== origin) return stop(a, "!");
        a.url = nextUrl;
        a.expectedId = reply.pendingId;
        if (a.continuous) {
          a.deadline=Date.now()+55000;
          a.watchdog=setTimeout(()=>stop(a,"!"),55000);
        }
        a.stage = "opening";
        void openOwned(a).then(ok => {
          if (current !== a) return;
          if (!ok) return stop(a, "!");
          a.openAt = Date.now();
          a.stage = "idle"; badge("ON"); void tick(a);
        }).catch(() => stop(a, "!"));
        return;
      }
      if (a.stage === "editor_timeout") return stop(a, "!");
      if (a.stage === "finish") {
        if (!(a.continuous && reply.repeat && a.closedOwned && !a.owned))
          return stop(a, a.result === "CLICKED_UNVERIFIED" && !a.continuous ? "1" : "!");
        clearTimeout(a.watchdog);
        Object.assign(a,{stage:"idle",deadline:Infinity,tab:null,expectedId:null,url:a.baseUrl,
          editorReady:0,touched:false,dispatched:false,closedOwned:false});
        badge("ON"); void tick(a);
        return;
      }
      if (a.stage === "claim" && reply.pendingChanged) return stop(a, "!");
      if (a.stage === "claim" && reply.job) {
        a.stage = "dispatch";
        void dispatch(a, reply.job).catch(() => stop(a, "!"));
        return;
      }
      a.stage = "idle"; badge("ON");
      a.timer = setTimeout(() => void tick(a), a.continuous && !a.owned ? 1000 : 300);
    });
    port.postMessage({op:"arm",url,origin,version:6});
  } catch { badge("!"); }
}
function wakeOnTabEvent() { if (current?.stage === "idle") void tick(current); }
chrome.tabs.onActivated.addListener(info => {
  if (current?.owned === info.tabId) current.touched = true;
  wakeOnTabEvent();
});
chrome.tabs.onUpdated.addListener((id, change) => {
  if (current?.tab === id || change.url === current?.url) wakeOnTabEvent();
});
chrome.tabs.onRemoved.addListener(wakeOnTabEvent);
chrome.action.onClicked.addListener(tab => void arm(tab));
