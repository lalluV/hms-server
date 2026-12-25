const HOSPITAL_TZ = process.env.HOSPITAL_TZ || "Asia/Kolkata";

/** Calendar date (YYYY-MM-DD) in the hospital's timezone, not UTC. */
function localYmd(date = new Date(), timeZone = HOSPITAL_TZ) {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date);
}

/** Wall-clock time (HH:mm, 24h) in the hospital's timezone. */
function localHm(date = new Date(), timeZone = HOSPITAL_TZ) {
  return new Intl.DateTimeFormat("en-GB", {
    timeZone,
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(date);
}

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

/** The instant a calendar date begins in the hospital's timezone. */
function startOfLocalDay(ymd, timeZone = HOSPITAL_TZ) {
  const utc = new Date(`${ymd}T00:00:00.000Z`);
  if (Number.isNaN(utc.getTime())) return utc;
  const p = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", {
      timeZone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit",
      hour: "2-digit", minute: "2-digit", second: "2-digit",
    }).formatToParts(utc).map((x) => [x.type, x.value]),
  );
  const shown = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return new Date(utc.getTime() - (shown - utc.getTime()));
}

/** Range edges from a query: a bare date covers that whole day, a full timestamp is used as sent. */
function rangeStart(value) {
  return DATE_ONLY.test(String(value)) ? startOfLocalDay(value) : new Date(value);
}
function rangeEnd(value) {
  if (!DATE_ONLY.test(String(value))) return new Date(value);
  const next = new Date(`${value}T00:00:00.000Z`);
  if (Number.isNaN(next.getTime())) return next;
  next.setUTCDate(next.getUTCDate() + 1);
  return new Date(startOfLocalDay(next.toISOString().slice(0, 10)).getTime() - 1);
}

/** True for a real calendar date written YYYY-MM-DD. */
function isDay(value) {
  const date = new Date(`${value}T00:00:00.000Z`);
  return DATE_ONLY.test(String(value)) && !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

module.exports = { HOSPITAL_TZ, isDay, localYmd, localHm, rangeStart, rangeEnd };
