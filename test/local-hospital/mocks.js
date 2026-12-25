// Fakes every outside service (WhatsApp, AI, file storage) after guard.js. Nothing leaves this machine.
const path = require("path"), NM = path.resolve(__dirname, "../../node_modules");
for (const k of ["OPENAI_API_KEY", "GEMINI_API_KEY", "DEEPSEEK_API_KEY", "WHATSAPP_ACCESS_TOKEN", "WHATSAPP_PHONE_NUMBER_ID", "CLOUDFLARE_ACCOUNT_ID", "R2_ACCESS_KEY_ID", "R2_SECRET_ACCESS_KEY", "R2_BUCKET_NAME"]) process.env[k] = "audit-mock";
process.env.R2_PUBLIC_URL = "http://localhost:3101/audit-mock-files";
const log = (s) => process.stdout.write("MOCK " + s + "\n");
const AI = JSON.stringify({ mockAI: true, summary: "MOCK AI OUTPUT", diagnosis: "MOCK diagnosis", chiefComplaints: "MOCK complaint", advice: "MOCK advice", medications: [], results: [], items: [] });
function answer(url, body) {
  const u = new URL(url);
  if (u.host === "graph.facebook.com") { let b = {}; try { b = JSON.parse(body); } catch {} log(`whatsapp to=${b.to} type=${b.type} template=${b.template?.name}`); return { messages: [{ id: "wamid.mock" }] }; }
  log(`${u.host}${u.pathname}`);
  if (String(typeof body === "string" ? body : JSON.stringify(body || "")).includes("Parse this purchase invoice")) return { choices: [{ message: { content: INVOICE } }] };
  if (/generativelanguage/.test(u.host)) return { candidates: [{ content: { parts: [{ text: AI }], role: "model" }, finishReason: "STOP" }], name: "files/mock", file: { uri: "mock", name: "files/mock", state: "ACTIVE" } };
  if (/audio\/transcriptions/.test(u.pathname)) return { text: "MOCK transcript" };
  if (/\/files/.test(u.pathname)) return { id: "file-mock" };
  if (/\/responses/.test(u.pathname)) return { id: "r", output_text: AI, output: [{ type: "message", content: [{ type: "output_text", text: AI }] }] };
  return { id: "mock", choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content: AI } }], usage: {} };
}
const INVOICE = JSON.stringify({ vendor: { name: "Mock Distributors", gst: null, address: "1 Test Street" }, invoice: { invoiceNo: "MOCK-1", invoiceDate: "2026-12-01", invoiceValue: 224 },
  items: [{ itemDesc: "Mockcillin 500 Tab", batchNo: "MB1", expiryDate: "2028-01-31", quantity: 2, packSize: 10, purcRate: 100, mrp: 150, gstPercent: 12 },
    { itemDesc: "Blurry 10 Tab", batchNo: null, expiryDate: null, quantity: 1, packSize: 10, purcRate: 50, mrp: null, gstPercent: null }] });
const local = (url) => /^\/|^https?:\/\/(localhost|127\.0\.0\.1)/.test(url);
const realFetch = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  const url = String(input?.url || input);
  if (local(url)) return realFetch(input, init);
  return new Response(JSON.stringify(answer(url, init?.body)), { status: 200, headers: { "content-type": "application/json" } });
};
const axios = require(path.join(NM, "axios/dist/node/axios.cjs"));
const realAdapter = axios.getAdapter(axios.defaults.adapter);
axios.defaults.adapter = async (cfg) => {
  const url = axios.getUri(cfg);
  if (local(url)) return realAdapter(cfg);
  return { data: answer(url, cfg.data), status: 200, statusText: "OK", headers: {}, config: cfg, request: {} };
};
const { S3Client } = require(path.join(NM, "@aws-sdk/client-s3"));
S3Client.prototype.send = async function (cmd) { log(`storage ${cmd.constructor.name} ${cmd.input?.Key}`); return { ETag: "mock" }; };
