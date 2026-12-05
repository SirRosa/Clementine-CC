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

function composerSend(url, message) {
  const absent = reason => ({outcome:"NOT_SENT",reason});
  const uncertain = reason => ({outcome:"UNKNOWN",reason});
  const visible = node => node && node.isConnected && !node.hidden &&
    node.getClientRects().length > 0 && getComputedStyle(node).visibility === "visible";
  const one = selector => {
    const matches = Array.from(document.querySelectorAll(selector)).filter(visible);
    return matches.length === 1 ? matches[0] : null;
  };
  const stillTarget = () => window.top === window && location.href === url &&
    document.visibilityState === "hidden";
  const busy = () => Array.from(document.querySelectorAll(
    'button[data-testid="stop-button"],button[aria-label="Stop generating"],button[aria-label="Zatrzymaj"]'
  )).some(visible);
  if (!stillTarget()) return absent("WRONG_OR_FOREGROUND_TAB");
  if (busy() || document.querySelector("dialog[open],[role=dialog][aria-modal=true]"))
    return absent("BUSY_OR_DIALOG");
  const field = one("#prompt-textarea");
  if (!field?.isContentEditable || field.getAttribute("aria-disabled") === "true")
    return absent("EDITOR_UNAVAILABLE");
  if (field.textContent.trim() || field.querySelector("img,video,[contenteditable=false]"))
    return absent("DRAFT_PRESENT");
  const form = field.closest("form");
  if (!form) return absent("FORM_UNAVAILABLE");

  return (async () => {
    try {
      // Only interacts with the ordinary composer; does not activate the tab or read output.
      field.focus({preventScroll:true});
      const selection = getSelection();
      if (!selection || !stillTarget()) return uncertain("FOCUS_STATE_CHANGED");
      const range = document.createRange();
      range.selectNodeContents(field);
      selection.removeAllRanges();
      selection.addRange(range);
      if (!document.execCommand("insertText", false, message))
        return uncertain("INSERT_FAILED");
      const normalize = value => value.replace(/\r\n/g, "\n").replace(/\u00a0/g, " ").trim();
      const cutOff = Date.now() + 1500;
      do {
        if (!stillTarget() || !field.isConnected || busy()) return uncertain("STATE_CHANGED");
        if (normalize(field.innerText) !== normalize(message)) return uncertain("DRAFT_MISMATCH");
        const send = one('button[data-testid="send-button"]');
        if (send && form.contains(send) && !send.disabled && send.getAttribute("aria-disabled") !== "true") {
          send.click();
          return {outcome:"CLICKED_UNVERIFIED",reason:"COMPOSER_CLICK"};
        }
        await new Promise(resolve => setTimeout(resolve, 50));
      } while (Date.now() < cutOff);
      return uncertain("SEND_NOT_READY");
    } catch { return uncertain("COMPOSER_ERROR"); }
  })();
}

function badge(text) { void chrome.action.setBadgeText({text}).catch(() => {}); }
async function eligible(a) {
  const tabs = (await chrome.tabs.query({})).filter(t => t.url === a.url);
  const t = tabs[0];
  return tabs.length === 1 && t.id === a.tab && !t.active && !t.discarded && t.status === "complete";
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
    if (await eligible(a) && current === a) {
      a.stage = "claim";
      a.port.postMessage({op:"claim",url:a.url});
    } else if (current === a) a.timer = setTimeout(() => void tick(a), 300);
  } catch { stop(a, "!"); }
}
async function dispatch(a, job) {
  let invoked = false;
  let result = {outcome:"NOT_SENT",reason:"TAB_NOT_READY"};
  try {
    if (Date.now() < a.deadline && await eligible(a) && current === a) {
      invoked = true;
      const out = await chrome.scripting.executeScript({
        target:{tabId:a.tab}, func:composerSend, args:[a.url,job.text]});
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
chrome.action.onClicked.addListener(tab => void arm(tab));
