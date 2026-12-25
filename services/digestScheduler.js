const mongoose = require("mongoose");
const Hospital = require("../models/Hospital");
const { resolveTenantConnection } = require("../utils/tenantRouter");
const { localHm, localYmd } = require("../utils/localDate");
const { isClinicalMode } = require("../utils/clinicalMode");
const {
  computeHospitalDailyDigest,
  formatDailyDigestWhatsAppMessage,
  formatDailyDigestCompactSummary,
  buildDailyDigestTemplateParams,
  buildDailyReportTemplateParams,
} = require("./dailyDigestService");
const { sendDailyDigestWhatsApp } = require("../utils/whatsappCloud");

const FIELD = "settings.dailyDigest";
/** A report missed at its time, e.g. during a restart, still goes out this long after. */
const LATE_MINUTES = 120;
const MAX_TRIES = 3;

const minutes = (hm) => Number(hm.slice(0, 2)) * 60 + Number(hm.slice(3, 5));

/** Whether a hospital's report should go out now. */
function isDue(settings, day, hm) {
  const { enabled, scheduledTime = "21:00", lastSentDate, claimedDate } = settings || {};
  if (!enabled || lastSentDate === day || claimedDate === day) return false;
  const late = minutes(hm) - minutes(scheduledTime || "21:00");
  return late >= 0 && late <= LATE_MINUTES;
}

/** Who gets the report. With nobody listed it goes to the hospital's own number. */
function recipientsOf(hospital) {
  const listed = (hospital.settings?.dailyDigest?.recipients || []).filter((r) => r?.phone);
  if (listed.length) return listed.map(({ name, phone, role }) => ({ name, phone, role }));
  return hospital.phone ? [{ phone: hospital.phone, name: hospital.name, role: "Hospital number" }] : [];
}

/**
 * Sends one hospital's daily report.
 *
 * @param {string} hospitalId
 * @param {object} [options]
 * @param {string} [options.overridePhone] - send only to this number
 * @param {Date|string} [options.targetDate] - day of the report (today)
 * @param {boolean} [options.scheduled] - the automatic report of the day
 */
async function runDailyDigestForHospital(hospitalId, options = {}) {
  const hospital = await Hospital.findById(hospitalId).lean();
  if (!hospital) {
    throw new Error(`Hospital with ID ${hospitalId} not found.`);
  }
  const recipients = options.overridePhone
    ? [{ phone: options.overridePhone, name: "", role: "" }]
    : recipientsOf(hospital);
  if (!recipients.length) {
    return { success: false, results: [], message: "Add a mobile number to send the daily report to." };
  }

  const tenantDb = await resolveTenantConnection(hospitalId);
  const clinical = isClinicalMode(hospital);
  const digest = await computeHospitalDailyDigest(tenantDb, hospitalId, options.targetDate || new Date(), { clinical });
  const fullMessage = formatDailyDigestWhatsAppMessage(hospital.name, digest);
  const content = {
    hospitalName: hospital.name,
    dateStr: digest.formattedDate,
    summaryText: formatDailyDigestCompactSummary(hospital.name, digest),
    fullFormattedMessage: fullMessage,
    // Both templates list amounts, which a hospital without billing does not have.
    ...(clinical ? {} : {
      reportParams: buildDailyReportTemplateParams(hospital.name, digest),
      detailedParams: buildDailyDigestTemplateParams(hospital.name, digest),
    }),
  };

  const results = [];
  for (const { phone, name } of recipients) {
    try {
      await sendDailyDigestWhatsApp({ phone, ...content });
      results.push({ phone, name, status: "sent" });
    } catch (err) {
      console.error(`Daily report to ${hospital.name} failed:`, err.message);
      results.push({ phone, name, status: "failed", error: err.message });
    }
  }

  const sent = results.filter((r) => r.status === "sent");
  const failed = results.filter((r) => r.status === "failed");
  if (!options.overridePhone && sent.length) {
    await Hospital.updateOne({ _id: hospital._id }, {
      $set: {
        [`${FIELD}.lastSentAt`]: new Date(),
        // A report sent by hand at noon does not replace the one at night.
        ...(options.scheduled ? { [`${FIELD}.lastSentDate`]: digest.date } : {}),
      },
    });
  }
  const names = (list) => list.map((r) => (r.name ? `${r.name} (${r.phone})` : r.phone)).join(", ");
  return {
    success: sent.length > 0,
    hospitalName: hospital.name,
    digest,
    fullMessage,
    results,
    message: [
      sent.length ? `Daily report sent to ${names(sent)}.` : "",
      failed.length ? `Not sent to ${names(failed)}: ${failed[0].error}` : "",
    ].filter(Boolean).join(" "),
  };
}

/** Sends the automatic report, and leaves it due again for a few tries if nobody got it. */
async function sendScheduled(hospital, day) {
  const last = hospital.settings?.dailyDigest?.failure;
  let message;
  try {
    const result = await runDailyDigestForHospital(hospital._id, { scheduled: true, targetDate: day });
    if (result.success) {
      const missed = result.results.some((r) => r.status === "failed");
      await Hospital.updateOne({ _id: hospital._id }, missed
        ? { $set: { [`${FIELD}.failure`]: { date: day, tries: MAX_TRIES, message: result.message } } }
        : { $unset: { [`${FIELD}.failure`]: 1 } });
      return result;
    }
    message = result.message;
  } catch (error) {
    console.error(`Daily report for ${hospital.name} failed:`, error.message);
    message = "The report could not be prepared.";
  }
  const tries = (last?.date === day ? last.tries : 0) + 1;
  await Hospital.updateOne({ _id: hospital._id }, {
    $set: { [`${FIELD}.failure`]: { date: day, tries, message } },
    ...(tries < MAX_TRIES ? { $unset: { [`${FIELD}.claimedDate`]: 1 } } : {}),
  });
  return { success: false, message };
}

/** One look at the clock: sends every report that is due. */
async function dispatchDue(now = new Date()) {
  const day = localYmd(now), hm = localHm(now);
  const hospitals = await Hospital.find({ active: true, [`${FIELD}.enabled`]: true }).select("_id name settings").lean();
  const sends = [];
  for (const h of hospitals) {
    if (!isDue(h.settings?.dailyDigest, day, hm)) continue;
    // Atomically claim today's send so only one server instance sends it.
    const claim = await Hospital.updateOne(
      { _id: h._id, [`${FIELD}.claimedDate`]: { $ne: day } },
      { $set: { [`${FIELD}.claimedDate`]: day } },
    );
    if (claim.modifiedCount) sends.push(sendScheduled(h, day));
  }
  return Promise.all(sends);
}

let schedulerTimer = null;

/** Checks every minute for hospitals whose daily report is due. */
function startDigestScheduler() {
  if (schedulerTimer) clearInterval(schedulerTimer);
  console.log("⏰ Daily report scheduler started.");
  schedulerTimer = setInterval(() => {
    if (mongoose.connection?.readyState !== 1) return undefined;
    return dispatchDue().catch((err) => console.error("Daily report scheduler:", err.message));
  }, 60000);
  if (schedulerTimer.unref) schedulerTimer.unref();
}

module.exports = { dispatchDue, isDue, recipientsOf, runDailyDigestForHospital, startDigestScheduler };
