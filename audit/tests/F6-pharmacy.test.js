// Runs the real, unmodified function text lifted from the React files; only network/state setters are stubbed.
require("./guard");
const test=require("node:test"),assert=require("node:assert/strict"),fs=require("fs"),path=require("path");
const {boot}=require("./harness");
const HMS=path.resolve(__dirname,"../../../hms"),P=HMS+"/src/Pages/";
const read=f=>fs.readFileSync(P+f,"utf8");
const cut=(s,a,b)=>{const i=s.indexOf(a);assert.ok(i>=0,"missing "+a);const j=s.indexOf(b,i);assert.ok(j>i,"missing "+b);return s.slice(i,j+b.length);};
const bundle=async f=>{const r=await require(HMS+"/node_modules/esbuild").build({entryPoints:[HMS+"/src/helpers/"+f],bundle:true,write:false,logLevel:"silent",format:"cjs",platform:"node",define:{"import.meta.env":"{}"}});const m={exports:{}};new Function("module","exports","require",r.outputFiles[0].text)(m,m.exports,require);return m.exports;};
const S=read("Pharmacy/Sale/CreatePharmacySale.jsx");
async function sale(stock){
  const cartHelpers=await bundle("pharmacyCart.js");const {availableQuantity,buildCartLine}=cartHelpers;
  const st={cart:[],puts:[]},cartRef={current:[]};
  const {addToCart}=new Function("mongoGetPharmacyInventoryById","availableQuantity","buildCartLine","cartRef","setCart","showError","showWarning",
   `${cut(S,"const addToCart =","\n  };\n")}\nreturn {addToCart};`)
   (async()=>({batches:structuredClone(stock)}),availableQuantity,buildCartLine,cartRef,c=>{st.cart=c;},()=>{},()=>{});
  // The screen sends billItems(cart); the server takes exactly those batches.
  const updateInventory=async cart=>{for(const i of cartHelpers.billItems(cart))st.puts.push(require("../../utils/pharmacyStock").takeFromBatches(stock,i.batches,i.item_code));};
  return {st,addToCart,updateInventory,buildCartLine};
}
const B=(batch_no,quantity,expiry_date,o={})=>({batch_no,quantity,expiry_date,pack_size:10,mrp:100,purchase_price:70,...o});
const sum=b=>b.reduce((s,x)=>s+Number(x.quantity),0);
const svc=require("../../services/pharmacyInvoiceAiService");
const scan=async o=>(await svc.processParsedInvoice({vendor:{name:"V"},invoice:{},items:[{itemDesc:"Dolo 650",quantity:10,packSize:10,purcRate:100,mrp:130,gstPercent:12,batchNo:"B1",expiryDate:"2029-01-31",...o}]},null)).items[0];

test("F6-001 ten tablets from an AI-scanned strip of MRP 130 sell for 130",async()=>{
  const i=await scan();const b=B(i.batchNo,i.totalQty,i.expiryDate,{pack_size:i.packSize,mrp:i.unitMRP,purchase_price:i.unitRate}); // Checkout.jsx:494-502
  const {buildCartLine}=await sale([b]);
  const r=buildCartLine({description:"Dolo",CGST:6,SGST:6},[b],10).line.batches;
  assert.equal(Number(r[0].bill_amount.toFixed(2)),130);});
test("F6-002 unreadable expiry and batch are left blank for a person to fill",async()=>{
  const i=await scan({expiryDate:null,batchNo:null});assert.deepEqual([i.expiryDate||null,i.batchNo||null],[null,null]);});
test("F6-002b a 0% GST line stays 0%",async()=>assert.equal((await scan({gstPercent:0})).purcTaxValue,0));
test("F6-007 GST inside 112.00 at 12% is 12.00",async()=>{
  const b=B("A",100,"2029-01-31",{mrp:112});const {buildCartLine}=await sale([b]);
  const r=buildCartLine({description:"x",CGST:6,SGST:6},[b],10).line.batches;assert.equal(Number(r[0].gst_amount.toFixed(2)),12);});
test("F6-016 picking the same medicine twice bills every unit taken from stock",async()=>{
  const p={item_code:"M1",description:"Dolo",batches:[B("A",100,"2029-01-31")]};const {st,addToCart,updateInventory}=await sale(p.batches);
  await addToCart(p);await addToCart(p);await updateInventory(st.cart);
  assert.equal(sum(st.cart[0].batches),100-sum(st.puts[0]));});
test("F6-B2-028 selling 5 keeps every other batch",async()=>{
  const {st,addToCart,updateInventory}=await sale([B("EARLY",50,"2028-01-31"),B("LATE",200,"2029-01-31"),B("OLD",7,"2020-01-31")]);
  await addToCart({item_code:"M1",description:"Dolo"},5);await updateInventory(st.cart);assert.equal(sum(st.puts[0]),252);});
const calc=(file,dep,vars)=>{const s=read(file);const body=cut(s,"const processedData = useMemo(() => {",dep);return new Function(...Object.keys(vars),"useMemo",body+"\nreturn processedData;")(...Object.values(vars),f=>f());};
test("F6-027 sale tax report shows the tax of a real sale",async()=>{
  const p={item_code:"M1",description:"Dolo",batches:[B("A",100,"2029-01-31",{mrp:112,gst_rate:12})]};const {st,addToCart}=await sale(p.batches);await addToCart(p);const {saleBillTotals}=await bundle("pharmacyCart.js");
  const [r]=calc("Expenses/PharmacySaleTaxReport.jsx","}, [saleReceipts]);",{saleBillTotals,saleReceipts:[{items:st.cart,createdAt:"2026-12-01"}]});
  assert.equal(Number(r.beforeTax.toFixed(2)),10);});
test("F6-028 tax-inclusive purchase of 112 at 12% reports 100 + 12 = 112",()=>{
  const [r]=calc("Expenses/PharmacyPurchaseTaxReport.jsx","}, [purchaseReceipts, selectedVendor, startDate, endDate, searchTxt]);",{selectedVendor:"",startDate:null,endDate:null,searchTxt:"",purchaseReceipts:[{type:"pharmacy-purchase",createdAt:"2026-12-01",items:[{quantityApproved:1,unitRate:112,cgst:6,sgst:6,igst:0,purcTax:"in",purcAmt:112}]}]});
  assert.deepEqual([r.beforeTax,r.gstTotal,r.afterTax].map(x=>+x.toFixed(2)),[100,12,112]);});
test("F6-028b AI purchase of 10 packs at 100 reports 1000 before tax",async()=>{
  const [r]=calc("Expenses/PharmacyPurchaseTaxReport.jsx","}, [purchaseReceipts, selectedVendor, startDate, endDate, searchTxt]);",{selectedVendor:"",startDate:null,endDate:null,searchTxt:"",purchaseReceipts:[{type:"pharmacy-purchase",createdAt:"2026-12-01",items:[await scan()]}]});
  assert.equal(r.beforeTax,1000);});
test("F6-020 fulfilling an indent works in a browser that did not raise it",()=>{
  const c=cut(read("Pharmacy/Checkout.jsx"),"const indentStore =\n","dispatch(setIndentStore(updatedIndentStore));");
  assert.doesNotThrow(()=>new Function("localStorage","indentId","change","dispatch","setIndentStore",c)({getItem:()=>null,setItem(){}},"I1",{active:false},()=>{},x=>x));});
test("F6-029 doctorId filter returns only that doctor's sales",async t=>{
  const s=await boot();t.after(()=>s.stop());
  for(const d of ["D1","D2"]){const r=await s.A.post("/api/pharmacy-receipts",{receiptId:"R-"+d,type:"pharmacy-sale",patientId:"U1",totalAmount:10,items:[],doctorData:{id:d}});assert.ok(r.status<300,JSON.stringify(r.body));}
  const r=await s.A.get("/api/pharmacy-receipts?doctorId=D1&limit=20");assert.equal(r.status,200);assert.equal(r.body.pagination.totalItems,1);});

test("a part-issued ward request keeps only what is still missing",async()=>{
  const {indentRemainder}=await bundle("pharmacyCart.js");const w=(item_code,quantity)=>({item_code,quantity});
  assert.deepEqual(indentRemainder([w("A",10),w("B",2),w("C",1)],[w("A",4),w("C",3),w("X",9)]),[w("A",6),w("B",2)]);
  assert.deepEqual(indentRemainder([w("A",3),w("A",3)],[w("A",4)]),[w("A",2)]);
  assert.deepEqual(indentRemainder([w("A",3)],[w("A",3)]),[]);});

test("medicines without their own rate are billed at 5% GST; stock and saved bills keep theirs",async()=>{
  const {lineGstRate,saleBillTotals}=await bundle("pharmacyCart.js");
  assert.equal(lineGstRate({description:"Pan 40 Tablet"}),5);
  for(const d of ["Syringe 5ml","IV Set","Foley Catheter","Surgical Drape","Adult Diaper","Maternity Pad"])assert.equal(lineGstRate({description:d}),5,d);
  assert.equal(lineGstRate({description:"Pan 40 Tablet"},{gst_rate:12}),12);
  const old={items:[{description:"Cetirizine",CGST:6,SGST:6,batches:[{quantity:1,mrp:112,bill_amount:112}]}]};
  assert.equal(Math.round(saleBillTotals(old).gst*100)/100,12);});
