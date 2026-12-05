
const assert=require("node:assert/strict"),fs=require("node:fs"),vm=require("node:vm"),path=require("node:path");
const worker=fs.readFileSync(path.join(__dirname,"extension","worker.js"),"utf8");
const source=worker.slice(worker.indexOf("async function composerSend("),worker.indexOf("// Background mode opens"));
async function test(present,focused=false) {
 let touched=0;
 const field={isConnected:true,readOnly:false,isContentEditable:true,getClientRects:()=>[1],
   closest:()=>({}),getAttribute:()=>null,set textContent(_){touched++;},focus:()=>touched++};
 const window={addEventListener(){},removeEventListener(){}};window.top=window;
 const document={readyState:"complete",hasFocus:()=>focused,querySelector:()=>null,
  querySelectorAll:s=>s.includes("#prompt-textarea")&&present?[field]:[],addEventListener(){},removeEventListener(){},
  execCommand:()=>{touched++;throw Error("probe must not edit");}};
 const result=await vm.runInNewContext(source+'\ncomposerSend("url","",Date.now()+1000,true);',
  {document,window,location:{href:"url"},getComputedStyle:()=>({visibility:"visible"})});
 assert.equal(touched,0);return result;
}
(async()=>{assert.equal((await test(false)).reason,"EDITOR_UNAVAILABLE");
assert.equal((await test(true)).outcome,"READY");
assert.equal((await test(true,true)).reason,"FOREGROUND_OBSERVED");
console.log("3/3 real probe logic cases passed; zero composer mutations");})().catch(err=>{console.error(err);process.exit(1);});
