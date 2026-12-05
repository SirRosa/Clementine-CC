
const assert=require("node:assert/strict"),fs=require("node:fs"),vm=require("node:vm"),path=require("node:path");
const worker=fs.readFileSync(path.join(__dirname,"extension","worker.js"),"utf8");
const source=worker.slice(worker.indexOf("function observeCompletion("),worker.indexOf("function badge("));
function check(opt={}) {
  const button={disabled:false,hidden:!!opt.hiddenCopy,getClientRects:()=>[1]};
  const stop={hidden:!!opt.hiddenStop,getClientRects:()=>[1]};
  const msg={innerText:opt.wrong?"old":"Test   123",textContent:"Test 123",
    compareDocumentPosition:()=>opt.olderReply?2:4,getAttribute:()=>opt.noId?null:"new"};
  if(opt.wrong)msg.textContent="wrong";
  const ans={textContent:opt.empty?"":"Confirmed",closest:x=>x.includes("aria-busy")?(opt.busy?{}:null):{querySelector:()=>opt.noCopy?null:button}};
  const document={hasFocus:()=>!!opt.focus,querySelectorAll:s=>{
    if(s.startsWith("button"))return opt.stop||opt.hiddenStop?[stop]:[];
    if(opt.fallback&&s.startsWith("[data-message-author-role"))return [];
    if(s.includes('"user"'))return [msg];
    return opt.noReply?[]:[ans];
  }};
  const scope={document,location:{href:"expected"},Node:{DOCUMENT_POSITION_FOLLOWING:4},
    getComputedStyle:()=>({visibility:"visible"}),priorIds:opt.priorIds||[],old:!!opt.old,
    count:opt.count??1};
  return vm.runInNewContext(source+'\nobserveCompletion("expected","Test 123",count,priorIds,old);',scope);
}
const cases=[
  [{}, "CLOSE_CONFIRMED"],
  [{fallback:true,hiddenStop:true}, "CLOSE_CONFIRMED"],
  [{wrong:true}, "CLOSE_MESSAGE_NOT_SEEN"],
  [{old:true}, "CLOSE_MESSAGE_NOT_SEEN"],
  [{olderReply:true}, "CLOSE_REPLY_NOT_SEEN"],
  [{noReply:true}, "CLOSE_REPLY_NOT_SEEN"],
  [{empty:true}, "CLOSE_REPLY_NOT_SEEN"],
  [{stop:true}, "CLOSE_TURN_BUSY"],
  [{busy:true}, "CLOSE_TURN_BUSY"],
  [{hiddenCopy:true}, "CLOSE_ACTIONS_NOT_SEEN"],
  [{noCopy:true}, "CLOSE_ACTIONS_NOT_SEEN"],
  [{priorIds:["new"]}, "CLOSE_NEW_TURN_UNCERTAIN"],
  [{noId:true}, "CLOSE_NEW_TURN_UNCERTAIN"],
  [{focus:true}, "CLOSE_ROUTE_OR_FOCUS"],
];
for(const [opt,expected] of cases) assert.equal(check(opt),expected,JSON.stringify(opt));
console.log(cases.length+"/" + cases.length + " completion signal cases passed");
