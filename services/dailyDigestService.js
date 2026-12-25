/** The daily report: one day of the hospital, on screen and on WhatsApp. */
const { calendarToday, computeDashboardStatistics } = require("./dashboardStats");
const { duesByGroup, patientActivity, scopeFor } = require("./dashboardReport");
const { dayBook } = require("./accountsService");
const { isDay, localYmd } = require("../utils/localDate");
const { round } = require("../utils/billBalance");

const METHOD_NAMES = { cash: "Cash", UPI: "UPI", card: "Card", bank_transfer: "Bank transfer", cheque: "Cheque", not_recorded: "Not recorded" };

function formatCurrency(amount = 0) {
  return new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: "INR",
    maximumFractionDigits: 0,
  }).format(Number(amount) || 0);
}

function formatDigestDate(dateStr) {
  const [year, month, day] = dateStr.split("-").map(Number);
  const utc = new Date(Date.UTC(year, month - 1, day));
  const show = (options) => new Intl.DateTimeFormat("en-GB", { ...options, timeZone: "UTC" }).format(utc);
  return {
    formattedDate: show({ day: "2-digit", month: "short", year: "numeric" }),
    dayOfWeek: show({ weekday: "long" }),
  };
}

/**
 * One day's figures. Bills use the dashboard's calculation and money uses the
 * accounts day book, so all three always agree.
 */
async function computeHospitalDailyDigest(tenantDb, hospitalId, targetDate = new Date(), { branch = {}, clinical = false } = {}) {
  const date = isDay(targetDate) ? targetDate : localYmd(new Date(targetDate || Date.now()));
  const scope = scopeFor(hospitalId, branch);
  const isToday = date === calendarToday();
  const [stats, activity, book, dues] = await Promise.all([
    clinical ? {} : computeDashboardStatistics(tenantDb, hospitalId, "today", date, branch),
    patientActivity(tenantDb, scope, date, date),
    clinical ? null : dayBook(tenantDb, scope, date, date),
    // Dues are only known as of now, so an older day does not show them.
    clinical || !isToday ? null : duesByGroup(tenantDb, scope),
  ]);

  const streams = [
    { id: "consultation", name: "Consultation", amount: stats.consultationRevenue },
    { id: "lab", name: "Lab & radiology", amount: stats.labRevenue },
    { id: "procedures", name: "Procedures", amount: stats.procedureRevenue },
    { id: "services", name: "Services", amount: stats.serviceRevenue },
    { id: "pharmacy", name: "Pharmacy", amount: stats.pharmacyRevenue },
    { id: "ward", name: "Ward", amount: stats.wardRevenue },
  ].map((s) => ({ ...s, amount: round(Number(s.amount) || 0) }));
  const billed = round(streams.reduce((sum, s) => sum + s.amount, 0));
  const expenses = round(Number(stats.totalExpenses) || 0);

  return {
    date,
    isToday,
    clinical,
    ...formatDigestDate(date),
    timestamp: new Date().toISOString(),
    streams: clinical ? [] : streams,
    activity,
    money: book && {
      received: book.totals.in,
      paidOut: book.totals.out,
      net: book.totals.net,
      byMethod: book.totals.byMethod,
      bySource: book.totals.bySource,
    },
    toCollect: dues && round(dues.patient?.amount || 0),
    // Names kept from the first version: these are bills made, not money received.
    financials: { grossCollections: billed, expenses, netCollections: round(billed - expenses) },
  };
}

const line = (label, value) => `${label}: *${value}*`;
const rupees = (label, amount) => line(label, formatCurrency(amount));
const count = (value) => String(Number(value) || 0);

const ACTIVITY = [
  ["registrations", "New patients"], ["visits", "OP visits"], ["appointments", "Appointments"], ["consultations", "Consultations"],
  ["labBills", "Lab bills"], ["pharmacyBills", "Pharmacy bills"], ["admissions", "Admissions"], ["discharges", "Discharges"],
  ["inpatients", "In hospital"],
];

/** WhatsApp text, one figure to a line. */
function formatDailyDigestWhatsAppMessage(hospitalName, digest) {
  const { streams, activity, financials, money, toCollect, clinical } = digest;
  const lines = [`*${hospitalName || "Hospital"}*`, `Daily report · ${digest.dayOfWeek}, ${digest.formattedDate}`, ""];
  if (!clinical) {
    if (money) {
      lines.push(
        rupees("Money received", money.received),
        ...money.byMethod.filter((m) => m.in > 0).map((m) => `${METHOD_NAMES[m.method] || m.method}: ${formatCurrency(m.in)}`),
        rupees("Money paid out", money.paidOut),
        rupees("Received less paid", money.net),
        "",
      );
    }
    lines.push(
      rupees("Billed, paid or not", financials.grossCollections),
      ...streams.filter((s) => s.amount).map((s) => `${s.name}: ${formatCurrency(s.amount)}`),
      rupees("Expenses", financials.expenses),
    );
    if (typeof toCollect === "number") lines.push(rupees("To collect from patients", toCollect));
    lines.push("");
  }
  lines.push(
    "*Patients*",
    ...ACTIVITY.filter(([key]) => !clinical || !["consultations", "pharmacyBills"].includes(key))
      .map(([key, label]) => line(clinical && key === "labBills" ? "Lab reports" : label, count(activity[key]))),
  );
  return lines.join("\n");
}

function formatDailyDigestCompactSummary(_hospitalName, digest) {
  const { streams, financials, money } = digest;
  return [
    ...(money ? [`Received: ${formatCurrency(money.received)}`, `Paid out: ${formatCurrency(money.paidOut)}`] : []),
    `Billed: ${formatCurrency(financials.grossCollections)}`,
    ...streams.map((s) => `${s.name}: ${formatCurrency(s.amount)}`),
    `Expenses: ${formatCurrency(financials.expenses)}`,
  ].join("\n");
}

const streamOf = (digest, id) => formatCurrency(digest.streams.find((s) => s.id === id)?.amount || 0);

/**
 * Ordered body variables for the older "daily_digest_detailed" Meta template.
 * Its approved wording is fixed at Meta, so the order must stay {{1}} … {{19}}.
 */
function buildDailyDigestTemplateParams(hospitalName, digest) {
  const { formattedDate, dayOfWeek, activity, financials } = digest;
  return [
    hospitalName || "Hospital",
    `${dayOfWeek}, ${formattedDate}`,
    formatCurrency(financials.grossCollections),
    ...["consultation", "lab", "procedures", "services", "pharmacy", "ward"].map((id) => streamOf(digest, id)),
    formatCurrency(financials.expenses),
    formatCurrency(financials.netCollections),
    ...["appointments", "consultations", "labBills", "pharmacyBills", "admissions", "discharges", "inpatients", "registrations"].map((k) => count(activity[k])),
  ];
}

/** Variables for the "daily_report" template; wording in docs/whatsapp-daily-report.md. */
function buildDailyReportTemplateParams(hospitalName, digest) {
  const { formattedDate, dayOfWeek, activity, financials, money } = digest;
  const by = (...methods) => formatCurrency((money?.byMethod || []).filter((m) => methods.includes(m.method)).reduce((s, m) => s + m.in, 0));
  return [
    hospitalName || "Hospital",
    `${dayOfWeek}, ${formattedDate}`,
    formatCurrency(money?.received),
    by("cash"), by("UPI"), by("card"), by("bank_transfer", "cheque", "not_recorded"),
    formatCurrency(money?.paidOut),
    formatCurrency(financials.grossCollections),
    ...["consultation", "lab", "procedures", "services", "pharmacy", "ward"].map((id) => streamOf(digest, id)),
    formatCurrency(financials.expenses),
    typeof digest.toCollect === "number" ? formatCurrency(digest.toCollect) : "-",
    ...["registrations", "visits", "appointments", "admissions", "discharges", "inpatients"].map((k) => count(activity[k])),
  ];
}

module.exports = {
  formatCurrency,
  buildDailyDigestTemplateParams,
  buildDailyReportTemplateParams,
  computeHospitalDailyDigest,
  formatDailyDigestWhatsAppMessage,
  formatDailyDigestCompactSummary,
};
