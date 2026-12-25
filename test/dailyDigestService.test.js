const test = require("node:test");
const assert = require("node:assert/strict");
const {
  formatCurrency,
  formatDailyDigestWhatsAppMessage,
  formatDailyDigestCompactSummary,
} = require("../services/dailyDigestService");
const { normalizeDestination } = require("../utils/whatsappCloud");

test("formatCurrency formats INR amounts correctly", () => {
  assert.equal(formatCurrency(0), "₹0");
  assert.equal(formatCurrency(1500), "₹1,500");
  assert.equal(formatCurrency(125000), "₹1,25,000");
  assert.equal(formatCurrency(1500000), "₹15,00,000");
});

test("normalizeDestination properly formats Indian mobile numbers for WhatsApp Cloud API", () => {
  assert.equal(normalizeDestination("9876543210"), "919876543210");
  assert.equal(normalizeDestination("+91 98765 43210"), "919876543210");
  assert.equal(normalizeDestination("09876543210"), "919876543210");
  assert.equal(normalizeDestination("+91-9876543210"), "919876543210");
  assert.equal(normalizeDestination("123"), null);
  assert.equal(normalizeDestination(""), null);
});

test("formatDailyDigestWhatsAppMessage generates complete formatted summary", () => {
  const digest = {
    formattedDate: "09 Sep 2026",
    dayOfWeek: "Wednesday",
    streams: [
      { id: "consultation", name: "Consultation", amount: 21000 },
      { id: "lab", name: "Diagnostics & Lab", amount: 38400 },
      { id: "pharmacy", name: "Pharmacy Sales", amount: 45200 },
    ],
    money: { received: 98000, paidOut: 6000, net: 92000, byMethod: [{ method: "cash", in: 60000, out: 6000 }, { method: "UPI", in: 38000, out: 0 }] },
    toCollect: 41600,
    activity: { appointments: 7, consultations: 42, inpatients: 18 },
    financials: {
      grossCollections: 139600,
      expenses: 14200,
      netCollections: 125400,
    },
  };

  const message = formatDailyDigestWhatsAppMessage("Sri Chakra Hospital", digest);

  assert.match(message, /\*Sri Chakra Hospital\*/);
  assert.match(message, /Wednesday, 09 Sep 2026/);
  assert.match(message, /Consultations\D*42/);
  assert.match(message, /Consultation\D*₹21,000/);
  assert.match(message, /Diagnostics & Lab\D*₹38,400/);
  assert.match(message, /Pharmacy Sales\D*₹45,200/);
  assert.match(message, /In hospital\D*18/);
  assert.match(message, /Money received\D*₹98,000/);
  assert.match(message, /Cash: ₹60,000\nUPI: ₹38,000/);
  assert.match(message, /Money paid out\D*₹6,000/);
  assert.match(message, /Billed, paid or not: \*₹1,39,600/);
  assert.match(message, /To collect from patients\D*₹41,600/);
  assert.match(message, /Expenses\D*₹14,200/);
  assert.match(message, /Received less paid\D*₹92,000/);
  assert.doesNotMatch(message, /digest/i);
});

test("formatDailyDigestCompactSummary generates concise summary", () => {
  const digest = {
    streams: [{ id: "lab", name: "Lab", amount: 8000 }],
    money: { received: 32000, paidOut: 1000 },
    financials: { grossCollections: 35000, expenses: 5000, netCollections: 30000 },
  };

  const summary = formatDailyDigestCompactSummary("Sri Chakra Hospital", digest);
  assert.match(summary, /Billed: ₹35,000/);
  assert.match(summary, /Lab: ₹8,000/);
  assert.match(summary, /Expenses: ₹5,000/);
  assert.match(summary, /Received: ₹32,000/);
  assert.match(summary, /Paid out: ₹1,000/);
});
