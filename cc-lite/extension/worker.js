/* Isolated one-shot transport; no service APIs or reading conversation history. */
const HOST = "com.sirrosa.clementine_cc_lite";
const FIXTURE = /^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}\/fixture\/[a-z0-9-]+$/;
const LIVE = /^https:\/\/chatgpt\.com\/c\/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
let current = null;
const MAX_WATCHES = 4;
const WATCH_MS = 20 * 60 * 1000;
const nap = ms => new Promise(resolve => setTimeout(resolve, ms));
function sameTarget(actual, expected) {
  return typeof actual === "string" && actual.split(/[?#]/, 1)[0] === expected;
}
async function targetTabs(url) {
  return (await chrome.tabs.query({url:url+"*"})).filter(t =>
    sameTarget(t.url,url) || sameTarget(t.pendingUrl,url));
}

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
 const priorIds=priorUsers.flatMap(el=>[
   el.getAttribute("data-message-id"),
   el.closest('[data-turn="user"],[data-testid^="conversation-turn-"]')?.getAttribute("data-testid")
 ]).filter(Boolean);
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
  if(window.top!==window||location.href.split(/[?#]/,1)[0]!==url)return "ROUTE_CHANGED";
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
  if(probeOnly)return result("READY","EDITOR_READY");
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
    if (!sameTarget(t.url,a.url) && !(t.url === "about:blank" && sameTarget(t.pendingUrl,a.url))) return false;
    await chrome.tabs.remove(a.owned);
    a.owned = null;
    return true;
  } catch { return false; }
}
async function openOwned(a) {
  if (current !== a || !scope(a.url) || !Number.isInteger(a.win)) return false;
  if (a.watches.size >= MAX_WATCHES) return false;
  const matches = await targetTabs(a.url);
  if (current !== a) return false;
  if (matches.length) {
    if (matches.length !== 1 || matches[0].windowId !== a.win) return false;
    a.tab = matches[0].id;  // User's tab: never close it.
    return Number.isInteger(a.tab);
  }
  const t = await chrome.tabs.create({windowId:a.win, url:a.url, active:false});
  a.tab = a.owned = t.id;
  a.touched = !!t.active;
  if (current !== a || t.active || t.windowId !== a.win) {
    await closeOwned(a);
    return false;
  }
  return true;
}
function observeTurn(url, message, priorIds, previousCount, baselineKnown, previousMatch=false) {
  if (location.href.split(/[?#]/,1)[0] !== url) return {state:"STOP"};
  if (document.readyState !== "complete") return {state:"WAIT",why:"WATCH_PAGE_LOADING"};
  const visible = el => !el.hidden && el.getClientRects().length > 0 &&
    getComputedStyle(el).visibility === "visible";
  const norm = s => String(s ?? "").replace(/\s+/g," ").trim();
  const role = name => {
    const direct = [...document.querySelectorAll('[data-message-author-role="'+name+'"]')];
    return direct.length ? direct : [...document.querySelectorAll('[data-turn="'+name+'"][data-testid^="conversation-turn-"]')];
  };
  const users = role("user");
  const latest = users.at(-1);
  const messageNode = latest?.closest('[data-message-id]') || latest?.querySelector('[data-message-id]');
  const container = latest?.closest('[data-turn="user"],[data-testid^="conversation-turn-"]');
  const id = messageNode?.getAttribute("data-message-id") || container?.getAttribute("data-testid");
  const bodies = latest ? [latest,...latest.querySelectorAll('.whitespace-pre-wrap,[data-testid="user-message"]')] : [];
  if (!latest) return {state:"WAIT",why:"WATCH_USER_TURN_MISSING"};
  if (!id) return {state:"WAIT",why:"WATCH_USER_ID_MISSING"};
  if (!norm(message) || !bodies.some(el =>
      norm(el.innerText)===norm(message) || norm(el.textContent)===norm(message)))
    return {state:baselineKnown?"STOP":"WAIT",why:"WATCH_USER_TEXT_NOT_MATCHED"};
  // ChatGPT can replace off-screen turns rather than increasing the DOM count.
  // Never treat a pre-existing identical prompt as this send without extra evidence.
  if (priorIds.includes(id) || (!baselineKnown && (!priorIds.length || previousMatch) && users.length <= previousCount))
    return {state:"WAIT",why:"WATCH_USER_TURN_NOT_FRESH"};
  const reply = role("assistant").at(-1);
  const turn = reply?.closest('[data-turn="assistant"],[data-testid^="conversation-turn-"]');
  const stop = [...document.querySelectorAll('button[data-testid="stop-button"],button[aria-label="Stop generating"],button[aria-label="Zatrzymaj generowanie"]')];
  const copy = turn?.querySelector('button[data-testid="copy-turn-action-button"],button[aria-label="Copy response"],button[aria-label="Kopiuj odpowiedź"]');
  if (!reply || !norm(reply.textContent) ||
      !(latest.compareDocumentPosition(reply) & Node.DOCUMENT_POSITION_FOLLOWING) ||
      stop.some(visible) || reply.closest('[aria-busy="true"]') ||
      document.querySelector('dialog[open],[role="dialog"][aria-modal="true"]') ||
      !copy || !visible(copy) || copy.disabled) return {state:"DELIVERED",id,why:"WATCH_REPLY_NOT_FINAL"};
  return {state:"DONE",id,answer:reply.getAttribute("data-message-id") || turn.getAttribute("data-testid")};
}
function publish(a, w, kind) {
  // Native queue holds only job ID, state, time, not text or foreign credentials.
  if (a.events.length < 24) a.events.push({id:w.id,lease:w.lease,kind});
}
function observeNote(a,w,kind) {
  // At most one sample of each code; store no page data or message text.
  if (!kind || w.notes.has(kind) || w.notes.size>=8) return;
  w.notes.add(kind);
  publish(a,w,kind);
}
async function watchTurn(a,w) {
  w.notes=new Set();
  observeNote(a,w,"WATCH_STARTED");
  let failures=0;
  let delivered=false, stable=null, reason="OBSERVATION_EXPIRED";
  try {
    while (current===a && Date.now()<w.until) {
      let t;
      try { t=await chrome.tabs.get(w.tab); }
      catch { reason="WATCH_TAB_GONE"; break; }
      if (!t) { reason="WATCH_TAB_GONE"; break; }
      if (t.windowId!==w.win || t.discarded) { reason="WATCH_TAB_MOVED_OR_DISCARDED"; break; }
      if (!sameTarget(t.url,w.url)) {
        if (sameTarget(t.pendingUrl,w.url) || (!t.url && t.status==="loading")) {
          observeNote(a,w,"WATCH_PAGE_LOADING"); await nap(450); continue;
        }
        reason="WATCH_ROUTE_CHANGED"; break;
      }
      if (t.active) w.touched=true;
      let o;
      try {
        const out=await chrome.scripting.executeScript({target:{tabId:w.tab},func:observeTurn,
          args:[w.url,w.text,w.priorIds,w.priorCount,delivered,w.previousMatch]});
        o=out.length===1 ? out[0].result : null;
        if (!o?.state) throw Error("NO_OBSERVATION");
        failures=0;
      } catch {
        observeNote(a,w,"WATCH_READ_REJECTED");
        if (++failures>=3) { reason="WATCH_READ_UNAVAILABLE"; break; }
        stable=null;
        await nap(700);
        continue;
      }
      observeNote(a,w,o.why);
      if (o?.state==="STOP" || (delivered && o?.id && o.id!==w.messageId)) {
        reason="OBSERVATION_SUPERSEDED"; break;
      }
      if (o?.id && !delivered) {
        delivered=true; w.messageId=o.id; publish(a,w,"DELIVERED");
      }
      if (o?.state==="DONE" && o.answer && stable===o.answer) {
        publish(a,w,"TURN_FINISHED");
        if (w.owned && !w.touched) {
          reason=await closeOwned(w) ? "TAB_CLOSED" : "TAB_LEFT_OPEN";
        } else reason="TAB_LEFT_OPEN";
        break;
      }
      stable=o?.state==="DONE" ? o.answer : null;
      await nap(450);
    }
  } catch { reason="WATCH_INTERNAL_ERROR"; }
  if (current===a) publish(a,w,reason);
  a.watches.delete(w.tab);
}

function badge(text) { void chrome.action.setBadgeText({text}).catch(() => {}); }
async function tabGate(a) {
  let tab;
  try { tab = await chrome.tabs.get(a.tab); }
  catch { return "TARGET_CLOSED"; }
  // Immediately after tabs.create(), Chrome may not have committed the URL.
  // Wait only on the exact tab we just created; never inject into that blank page.
  if (a.owned === a.tab && (!tab.url || tab.url === "about:blank") &&
      (!tab.pendingUrl || sameTarget(tab.pendingUrl,a.url))) return "TARGET_LOADING";
  if (!tab.url) return "TARGET_URL_NOT_VISIBLE";
  if (!sameTarget(tab.url,a.url)) return "TARGET_URL_CHANGED";
  if (tab.active) return "TARGET_STILL_ACTIVE";
  if (tab.discarded) return "TARGET_DISCARDED";
  if (tab.status !== "complete") return "TARGET_LOADING";
  const matches = await targetTabs(a.url);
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
    if (a.lazy && !Number.isInteger(a.tab)) {
      a.stage = "pending";
      a.port.postMessage({op:"pending",url:a.url,events:a.events.slice(0,8)});
      return;
    }
    a.stage = "probe";
    let gate = await tabGate(a);
    if (a.lazy && a.watches.has(a.tab)) return abortPending(a,"TARGET_TURN_OBSERVED");
    if (a.lazy && Date.now() >= Math.min(a.deadline,a.openAt+15000))
      return abortPending(a,"EDITOR_WAIT_EXPIRED");
    if (a.lazy && !["TARGET_READY","TARGET_LOADING"].includes(gate))
      return abortPending(a,gate);
    if (current !== a) return;
    if (a.lazy && gate === "TARGET_READY") {
      const limit=Math.min(a.deadline,a.openAt+15000);
      if (Date.now() >= limit) return abortPending(a,"EDITOR_WAIT_EXPIRED");
      let out;
      try {
        out = await chrome.scripting.executeScript({target:{tabId:a.tab},func:composerSend,args:[a.url,"",limit,true]});
      } catch { gate = "EDITOR_PROBE_REJECTED"; }
      if (current !== a) return;
      if (gate === "EDITOR_PROBE_REJECTED") return abortPending(a,gate);
      const probe = out?.length===1 ? out[0].result : null;
      if (["DRAFT_PRESENT","BUSY_OR_DIALOG","FOREGROUND_OBSERVED"].includes(probe?.reason))
        return abortPending(a,probe.reason);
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
async function abortPending(a,reason) {
  if (a.owned) await closeOwned(a);
  a.owned=null;
  if (current !== a) return;
  a.stage="finish"; a.result="NOT_SENT";
  a.port.postMessage({op:"decline",url:a.url,expectedId:a.expectedId,reason});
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
  if (a.owned && result.outcome === "NOT_SENT") {await closeOwned(a); a.owned=null;}
  if (a.lazy && result.outcome==="CLICKED_UNVERIFIED" &&
      Number.isInteger(result.priorCount) && a.watches.size<MAX_WATCHES) {
    const w={id:job.id,lease:job.lease,tab:a.tab,owned:a.owned,win:a.win,url:a.url,
      touched:a.touched,text:job.text,priorIds:result.priorIds||[],priorCount:result.priorCount,previousMatch:result.previousMatch===true,
      until:Date.now()+WATCH_MS};
    a.watches.set(w.tab,w);
    a.owned=null; // Ownership passes to the independent observer.
    void watchTurn(a,w);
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
    const a = {port, tab:tab.id, url, win:tab.windowId, stage:"arm", deadline:Date.now()+120000, watches:new Map(),events:[]};
    current = a;
    a.watchdog = setTimeout(() => stop(a, "!"), 120000);
    port.onDisconnect.addListener(() => stop(a, "!"));
    port.onMessage.addListener(reply => {
      if (current !== a) return;
      if (!reply?.ok) return stop(a, "!");
      if (a.stage === "arm" && reply.backgroundUrl) {
        a.lazy = true;
        a.continuous = reply.continuous === true;
        if (a.continuous) { clearTimeout(a.watchdog); a.deadline=Infinity; }
        a.url = a.baseUrl = reply.backgroundUrl;
        if (scope(a.url) !== origin) return stop(a, "!");
        a.tab=null;
        a.stage = "idle"; badge("ON"); void tick(a);
        return;
      }
      if (a.stage==="pending" && Number.isInteger(reply.eventsAccepted)) a.events.splice(0,reply.eventsAccepted);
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
          if (!ok) return abortPending(a,"TAB_UNAVAILABLE");
          a.openAt = Date.now();
          a.stage = "idle"; badge("ON"); void tick(a);
        }).catch(() => stop(a, "!"));
        return;
      }
      if (a.stage === "editor_timeout") return stop(a, "!");
      if (a.stage === "finish") {
        if (!(a.continuous && reply.repeat && !a.owned))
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
    port.postMessage({op:"arm",url,origin,version:8});
  } catch { badge("!"); }
}
function wakeOnTabEvent() { if (current?.stage === "idle") void tick(current); }
chrome.tabs.onActivated.addListener(info => {
  if (current?.owned === info.tabId) current.touched = true;
  const watch=current?.watches.get(info.tabId); if (watch) watch.touched=true;
  wakeOnTabEvent();
});
chrome.tabs.onUpdated.addListener((id, change) => {
  if (current?.tab === id || change.url === current?.url) wakeOnTabEvent();
});
chrome.tabs.onRemoved.addListener(wakeOnTabEvent);
chrome.action.onClicked.addListener(tab => void arm(tab));
