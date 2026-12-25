// F3: pure frontend helpers used on every OP save/autosave. No network.
const test=require("node:test"),assert=require("node:assert");
const path=require("node:path"),os=require("node:os"),fs=require("node:fs");
const HMS=path.resolve(__dirname,"../../../hms");
const esbuild=require(path.join(HMS,"node_modules/esbuild"));
const dir=fs.mkdtempSync(path.join(os.tmpdir(),"f3-"));
const out=path.join(dir,"b.cjs");
const stub={name:"stub",setup(b){b.onResolve({filter:/masterMedicinesService/},a=>({path:a.path,namespace:"s"}));b.onLoad({filter:/.*/,namespace:"s"},()=>({contents:"export const searchMasterMedicines=async()=>[]",loader:"js"}));}};
let M;
test.before(async()=>{await esbuild.build({entryPoints:[path.join(HMS,"src/helpers/masterMedicineResolve.js")],bundle:true,format:"cjs",platform:"node",outfile:out,plugins:[stub],logLevel:"silent"});M=require(out);});
test.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
const D=(time,amount=1)=>({time,amount,beforeFood:false});
const times=m=>m.dosages.map(d=>d.time);
const base={name:"Drug X",type:"Tablet",duration:{value:5,unit:"Days"}};
test("F3-003 morning+night stays morning+night after save",()=>{
  const m=M.buildManualMedicineFromAi({...base,frequency:{value:2,unit:"/Day"},dosages:[D("Morning"),D("Night")],patientDirections:"Take 1 tablet in the morning and 1 tablet at night"});
  console.log(JSON.stringify({t:times(m),dir:m.patientDirections}));
  assert.deepEqual(times(m),["Morning","Night"]);});
test("F3-003 morning+afternoon stays morning+afternoon after save",()=>{
  const m=M.buildManualMedicineFromAi({...base,frequency:{value:2,unit:"/Day"},dosages:[D("Morning"),D("Afternoon")]});
  assert.deepEqual(times(m),["Morning","Afternoon"]);});
test("F3-003 insulin morning+night units keep their times",()=>{
  const m=M.buildManualMedicineFromAi({name:"Insulin",type:"Injection",duration:{value:30,unit:"Days"},dosages:[{...D("Morning",10),unit:"IU"},{...D("Night",8),unit:"IU"}]});
  assert.deepEqual(times(m),["Morning","Night"]);});
test("F3-010 SOS medicine does not become a scheduled dose",()=>{
  const m=M.buildManualMedicineFromAi({name:"Para",type:"Tablet",patientDirections:"1 tablet only when needed for fever",duration:""});
  console.log(JSON.stringify({d:m.dosages,dur:m.duration,q:m.quantity}));
  assert.equal(m.dosages.length,0);});
test("F3-011 item code, generic and typed quantity survive a re-save",()=>{
  const m=M.buildManualMedicineFromAi({...base,item_code:"M123",generic_name:"paracetamol",quantity:"30",specialNotes:"n",route:"Sublingual",frequency:{value:1,unit:"/Day"},dosages:[D("Morning")]});
  console.log(JSON.stringify({i:m.item_code,g:m.generic_name,q:m.quantity,r:m.route,s:m.specialNotes}));
  assert.deepEqual([m.item_code,m.generic_name,m.quantity,m.route],["M123","paracetamol","30","Sublingual"]);});
