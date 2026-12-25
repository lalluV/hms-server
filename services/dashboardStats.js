const mongoose = require("mongoose");
const dayjs = require("dayjs");
const { localYmd } = require("../utils/localDate");

const HOSPITAL_TZ = "Asia/Kolkata";
const CLOSED_ADMISSION_STATUSES = new Set([
  "Discharged",
  "Expired",
  "LAMA",
  "Transferred",
]);

const calendarToday = () =>
  new Intl.DateTimeFormat("en-CA", {
    timeZone: HOSPITAL_TZ,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());

const resolveRange = (timeframe, todayStr) => {
  if (timeframe?.start) return timeframe;
  const today = dayjs(todayStr);
  if (timeframe === "today") return { start: todayStr, end: todayStr };
  if (timeframe === "month") {
    return { start: today.startOf("month").format("YYYY-MM-DD"), end: todayStr };
  }
  if (timeframe === "6m") {
    return {
      start: today.startOf("month").subtract(5, "month").format("YYYY-MM-DD"),
      end: todayStr,
    };
  }
  if (timeframe === "12m") {
    return {
      start: today.startOf("month").subtract(11, "month").format("YYYY-MM-DD"),
      end: todayStr,
    };
  }
  return null;
};

const chartBuckets = (timeframe, todayStr) => {
  const today = dayjs(todayStr);
  // One day alone says little, so today is drawn with the six days before it.
  if (timeframe === "today") {
    return Array.from({ length: 7 }, (_, i) => {
      const d = today.subtract(6 - i, "day");
      return { key: d.format("YYYY-MM-DD"), label: d.format("D MMM") };
    });
  }
  if (timeframe === "month") {
    const start = today.startOf("month");
    const days = today.date();
    return Array.from({ length: days }, (_, i) => {
      const d = start.add(i, "day");
      return { key: d.format("YYYY-MM-DD"), label: d.format("D MMM") };
    });
  }
  const months = timeframe === "6m" ? 6 : 12;
  return Array.from({ length: months }, (_, i) => {
    const d = today.startOf("month").subtract(months - 1 - i, "month");
    return { key: d.format("YYYY-MM"), label: d.format("MMM") };
  });
};

const inRange = (dayKey, range) => {
  if (!dayKey || dayKey === "unknown") return !range;
  if (!range) return true;
  return dayKey >= range.start && dayKey <= range.end;
};

const sumMap = (map, range) => {
  let total = 0;
  for (const [key, value] of Object.entries(map || {})) {
    if (inRange(key, range)) total += Number(value) || 0;
  }
  return total;
};

const addToMap = (map, key, amount) => {
  if (!key || !amount) return;
  map[key] = (map[key] || 0) + amount;
};

const rowsToDayMap = (rows) => {
  const map = {};
  for (const row of rows || []) {
    addToMap(map, row._id || "unknown", Number(row.total) || 0);
  }
  return map;
};

const eventDateExpr = (primary, fallback) => ({
  $convert: {
    input: { $ifNull: [primary, fallback || null] },
    to: "date",
    onError: null,
    onNull: null,
  },
});

const dayKeyExpr = (dateExpr) => ({
  $cond: [
    { $eq: [dateExpr, null] },
    "unknown",
    {
      $dateToString: {
        format: "%Y-%m-%d",
        date: dateExpr,
        timezone: HOSPITAL_TZ,
      },
    },
  ],
});

/** The first of the paths that holds a real date; blank text counts as none. */
const firstDateExpr = (...paths) =>
  paths.reduceRight(
    (rest, path) => ({
      $ifNull: [{ $convert: { input: path, to: "date", onError: null, onNull: null } }, rest],
    }),
    null,
  );

/** Day of a stored date in the hospital's timezone; plain dates stay as written. */
const dayText = (value) => {
  if (!value) return "";
  if (/^\d{4}-\d{2}-\d{2}$/.test(String(value))) return String(value);
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "" : localYmd(date, HOSPITAL_TZ);
};

const moneyExpr = (path) => ({
  $convert: { input: { $ifNull: [path, 0] }, to: "double", onError: 0, onNull: 0 },
});

const lineAmountExpr = (ratePath, qtyPath) => ({
  $multiply: [
    moneyExpr(ratePath),
    {
      $cond: [
        { $gt: [moneyExpr(qtyPath), 0] },
        moneyExpr(qtyPath),
        1,
      ],
    },
  ],
});

/** Share of a bill still charged after its discount, set before its lines are split. */
const chargedShareStage = (ratePath, qtyPath) => ({
  $addFields: {
    chargedShare: {
      $let: {
        vars: {
          gross: {
            $sum: {
              $map: { input: { $ifNull: ["$items", []] }, as: "item", in: lineAmountExpr(`$$item.${ratePath}`, `$$item.${qtyPath}`) },
            },
          },
          discount: { $max: [moneyExpr("$discount"), 0] },
        },
        in: {
          $cond: [
            { $gt: ["$$gross", 0] },
            { $max: [{ $divide: [{ $subtract: ["$$gross", "$$discount"] }, "$$gross"] }, 0] },
            1,
          ],
        },
      },
    },
  },
});

const admissionEndDate = (admission, todayStr) => {
  if (!CLOSED_ADMISSION_STATUSES.has(admission?.patient_status)) return todayStr;
  const candidates = [
    admission.dischargeDate,
    admission.dischargedAt,
    admission.updatedAt,
  ];
  for (const candidate of candidates) {
    const day = dayText(candidate);
    if (day) return day;
  }
  return todayStr;
};

const staySegments = (admission, wardPriceById, todayStr) => {
  const transfers = (Array.isArray(admission?.transfers) ? admission.transfers : [])
    .filter((transfer) => transfer && transfer.transferDate);
  const source = transfers.length
    ? transfers
    : admission?.admissionDate
      ? [
          {
            transferDate: admission.admissionDate,
            wardId: admission.wardId,
            price: wardPriceById[admission.wardId] || 0,
          },
        ]
      : [];
  const endDate = admissionEndDate(admission, todayStr);

  return source
    .map((transfer, index) => {
      const start = dayjs(dayText(transfer.transferDate) || null);
      if (!start.isValid()) return null;
      const nextDate = source[index + 1]?.transferDate;
      const end = dayjs((nextDate ? dayText(nextDate) : endDate) || null);
      if (!end.isValid()) return null;
      const listedPrice = Number(transfer.price);
      const price =
        Number.isFinite(listedPrice) && listedPrice > 0
          ? listedPrice
          : Number(wardPriceById[transfer.wardId] || wardPriceById[admission.wardId] || 0);
      return {
        start: start.format("YYYY-MM-DD"),
        // A transfer day is billed to the ward moved into, as on the patient's bill.
        end: (nextDate ? end.subtract(1, "day") : end).format("YYYY-MM-DD"),
        price,
      };
    })
    .filter(Boolean);
};

const accumulateWardDays = (segments, todayStr) => {
  const map = {};
  for (const segment of segments) {
    let cursor = dayjs(segment.start);
    const end = dayjs(segment.end);
    if (!cursor.isValid() || !end.isValid() || segment.price <= 0) continue;
    let guard = 0;
    while ((cursor.isBefore(end, "day") || cursor.isSame(end, "day")) && guard < 4000) {
      const key = cursor.format("YYYY-MM-DD");
      if (key <= todayStr) addToMap(map, key, segment.price);
      cursor = cursor.add(1, "day");
      guard += 1;
    }
  }
  return map;
};

async function computeDashboardStatistics(tenantDb, hospitalId, timeframeQuery, asOfDate, branch = {}) {
  const Patient = tenantDb.model("Patient");
  const Appointment = tenantDb.model("Appointment");
  const Consultation = tenantDb.model("Consultation");
  const Action = tenantDb.model("Action");
  const DiagnosticsReceipt = tenantDb.model("DiagnosticsReceipt");
  const PharmacyReceipt = tenantDb.model("PharmacyReceipt");
  const Expense = tenantDb.model("Expense");
  const Staff = tenantDb.model("Staff");
  const IPAdmission = tenantDb.model("IPAdmission");
  const Ward = tenantDb.model("Ward");

    const hospitalObjId = mongoose.Types.ObjectId.isValid(hospitalId)
      ? new mongoose.Types.ObjectId(hospitalId)
      : hospitalId;

    // Match filter that safely matches either string or ObjectId in Mongo
    const matchFilter = {
      hospitalId: { $in: [hospitalId, hospitalObjId] },
    };
    // Patients and staff belong to the hospital; activity belongs to a branch.
    const hospitalWide = { ...matchFilter };
    Object.assign(matchFilter, branch);

    const timeframe = timeframeQuery?.start || ["today", "month", "6m", "12m", "all"].includes(timeframeQuery)
      ? timeframeQuery
      : "all";
    const todayStr = asOfDate || calendarToday();
    const range = resolveRange(timeframe, todayStr);
    const monthStart = dayjs(todayStr).startOf("month").format("YYYY-MM-DD");
    // For monthlyRevenue we always need month-to-date; widen the scan window accordingly.
    const chartRange =
      timeframe === "today"
        ? { start: dayjs(todayStr).subtract(6, "day").format("YYYY-MM-DD"), end: todayStr }
        : range;
    const scanStart = range ? [range.start, monthStart, chartRange.start].sort()[0] : null;

    const dayGroupStages = (primary, fallback, { bound = true } = {}) => [
      { $addFields: { eventDate: eventDateExpr(primary, fallback) } },
      { $addFields: { dayKey: dayKeyExpr("$eventDate") } },
      ...(bound && scanStart
        ? [
            {
              $match: {
                $or: [
                  { dayKey: { $gte: scanStart, $lte: todayStr } },
                  { dayKey: "unknown" },
                ],
              },
            },
          ]
        : []),
    ];

    // Ward revenue needs stays that overlap the scan window, not full history.
    // People who may work in every branch count in each of them.
    const staffFilter = branch.branchId
      ? { ...hospitalWide, $or: [{ branchIds: branch.branchId }, { branchIds: { $exists: false } }, { branchIds: { $size: 0 } }] }
      : hospitalWide;

    const admissionFilter = scanStart
      ? {
          ...matchFilter,
          $or: [
            { patient_status: "Admitted" },
            { patient_status: { $nin: [...CLOSED_ADMISSION_STATUSES] } },
            { dischargeDate: { $gte: scanStart } },
            { dischargedAt: { $gte: scanStart } },
            { admissionDate: { $gte: scanStart } },
          ],
        }
      : matchFilter;

    const legacyWardFilter = scanStart
      ? {
          ...matchFilter,
          "transfers.0": { $exists: true },
          $or: [
            { active: true },
            { patient_status: "Admitted" },
            { dischargeDate: { $gte: scanStart } },
            { dischargedAt: { $gte: scanStart } },
          ],
        }
      : {
          ...matchFilter,
          "transfers.0": { $exists: true },
        };

    const [
      totalPatients,
      totalStaff,
      consultationByDay,
      diagnosticsByDay,
      actionByDay,
      pharmacyByDay,
      expenseByDay,
      patientByDay,
      appointmentByDay,
      departmentStatsAgg,
      admissions,
      wards,
      legacyWardPatients,
    ] = await Promise.all([
      Patient.countDocuments(matchFilter),
      Staff.countDocuments(staffFilter),

      Consultation.aggregate([
        { $match: { ...matchFilter, cancelledAt: null } },
        ...dayGroupStages("$createdAt", "$date"),
        chargedShareStage("charges", "quantity"),
        { $unwind: { path: "$items", preserveNullAndEmptyArrays: false } },
        {
          $group: {
            _id: "$dayKey",
            total: { $sum: { $multiply: ["$chargedShare", lineAmountExpr("$items.charges", "$items.quantity")] } },
          },
        },
      ]),

      DiagnosticsReceipt.aggregate([
        {
          $match: {
            ...matchFilter,
            type: {
              $nin: [
                "lab-purchase",
                "lab-purchase-return",
                "lab-Indent",
                "lab-indent",
              ],
            },
          },
        },
        ...dayGroupStages("$createdAt", "$date"),
        {
          $group: {
            _id: "$dayKey",
            total: {
              // Net of discount when the bill has a total; older bills only list prices.
              $sum: {
                $multiply: [
                  { $cond: [{ $eq: ["$type", "lab-sale-return"] }, -1, 1] },
                  {
                    $cond: [
                      { $isNumber: "$totalAmount" },
                      "$totalAmount",
                      {
                        $sum: {
                          $map: {
                            input: { $ifNull: ["$items", []] },
                            as: "item",
                            in: moneyExpr("$$item.price"),
                          },
                        },
                      },
                    ],
                  },
                ],
              },
            },
          },
        },
      ]),

      Action.aggregate([
        { $match: { ...matchFilter, cancelledAt: null, patientId: { $exists: true, $ne: null } } },
        ...dayGroupStages("$createdAt", "$date"),
        chargedShareStage("rate", "quantity"),
        { $unwind: { path: "$items", preserveNullAndEmptyArrays: false } },
        {
          $group: {
            _id: {
              day: "$dayKey",
              category: {
                $toLower: {
                  $ifNull: [
                    "$items.category",
                    { $ifNull: ["$items.mainCategory", ""] },
                  ],
                },
              },
            },
            total: { $sum: { $multiply: ["$chargedShare", lineAmountExpr("$items.rate", "$items.quantity")] } },
          },
        },
      ]),

      PharmacyReceipt.aggregate([
        {
          $match: {
            ...matchFilter,
            type: { $in: ["pharmacy-sale", "pharmacy", "pharmacy-sale-return"] },
          },
        },
        ...dayGroupStages("$createdAt", "$date"),
        {
          $group: {
            _id: "$dayKey",
            total: {
              $sum: {
                $cond: [
                  { $eq: ["$type", "pharmacy-sale-return"] },
                  { $multiply: [moneyExpr("$totalAmount"), -1] },
                  moneyExpr("$totalAmount"),
                ],
              },
            },
          },
        },
      ]),

      Expense.aggregate([
        { $match: { ...matchFilter, cancelledAt: null } },
        // A late entry counts on the day the expense belongs to.
        ...dayGroupStages("$expenseDate", { $ifNull: ["$createdAt", "$createdAtOriginal"] }),
        { $group: { _id: "$dayKey", total: { $sum: moneyExpr("$amount") } } },
      ]),

      Patient.aggregate([
        { $match: matchFilter },
        ...dayGroupStages(firstDateExpr("$registration_date", "$createdAt")),
        { $group: { _id: "$dayKey", total: { $sum: 1 } } },
      ]),

      Appointment.aggregate([
        { $match: { ...matchFilter, status: { $nin: ["cancelled", "Cancelled"] } } },
        // Unbounded — totalAppointments is all-time; period uses range filter in JS
        ...dayGroupStages("$appointmentDate", "$createdAt", { bound: false }),
        { $group: { _id: "$dayKey", total: { $sum: 1 } } },
      ]),

      Staff.aggregate([
        { $match: staffFilter },
        { $group: { _id: { $ifNull: ["$department", "Other"] }, count: { $sum: 1 } } },
      ]),

      IPAdmission.find(admissionFilter)
        .select(
          "patientId transfers patient_status dischargeDate dischargedAt admissionDate wardId updatedAt",
        )
        .lean(),

      Ward.find(matchFilter).select("wardId price").lean(),

      Patient.aggregate([
        { $match: legacyWardFilter },
        {
          $project: {
            transfers: 1,
            active: 1,
            dischargeDate: 1,
            dischargedAt: 1,
            updatedAt: 1,
            patient_status: 1,
          },
        },
      ]),
    ]);

    const consultationMap = rowsToDayMap(consultationByDay);
    const labMap = rowsToDayMap(diagnosticsByDay);
    const pharmacyMap = rowsToDayMap(pharmacyByDay);
    const expenseMap = rowsToDayMap(expenseByDay);
    const patientRegMap = rowsToDayMap(patientByDay);
    const appointmentMap = rowsToDayMap(appointmentByDay);

    const procedureMap = {};
    const serviceMap = {};
    for (const row of actionByDay) {
      const day = row?._id?.day || "unknown";
      const category = String(row?._id?.category || "");
      const amount = Number(row.total) || 0;
      if (category.includes("procedure")) addToMap(procedureMap, day, amount);
      else if (category.includes("service")) addToMap(serviceMap, day, amount);
    }

    const wardPriceById = {};
    for (const ward of wards) {
      wardPriceById[String(ward.wardId)] = Number(ward.price) || 0;
    }

    const coveredPatients = new Set(
      (admissions || []).map((admission) => String(admission.patientId)),
    );
    const legacyByPatient = {};
    for (const patient of legacyWardPatients || []) {
      legacyByPatient[String(patient._id)] = patient;
    }

    const wardMap = {};
    const addStay = (record) => {
      // Someone who refused admission never had a bed.
      if (record.patient_status === "Refused Admission") return;
      const segments = staySegments(record, wardPriceById, todayStr);
      const days = accumulateWardDays(segments, todayStr);
      for (const [day, amount] of Object.entries(days)) {
        addToMap(wardMap, day, amount);
      }
    };

    for (const admission of admissions || []) {
      const legacy = legacyByPatient[String(admission.patientId)];
      const hasTransfers =
        Array.isArray(admission.transfers) && admission.transfers.length > 0;
      if (!hasTransfers && legacy?.transfers?.length) {
        addStay({
          ...admission,
          transfers: legacy.transfers,
          dischargeDate: admission.dischargeDate || legacy.dischargeDate,
          dischargedAt: admission.dischargedAt || legacy.dischargedAt,
          patient_status:
            admission.patient_status ||
            (legacy.active === false ? "Discharged" : "Admitted"),
        });
      } else {
        addStay(admission);
      }
    }

    for (const patient of legacyWardPatients || []) {
      if (coveredPatients.has(String(patient._id))) continue;
      addStay({
        ...patient,
        patient_status:
          patient.patient_status ||
          (patient.active === false ? "Discharged" : "Admitted"),
      });
    }

    const monthRange = { start: monthStart, end: todayStr };
    const totalConsultationCharges = sumMap(consultationMap, range);
    const totalInvestigationCharges = sumMap(labMap, range);
    const totalProcedureCharges = sumMap(procedureMap, range);
    const totalServiceCharges = sumMap(serviceMap, range);
    const totalPharmacyCharges = sumMap(pharmacyMap, range);
    const totalWardCharges = sumMap(wardMap, range);
    const totalExpenses = sumMap(expenseMap, range);

    const totalRevenue =
      totalWardCharges +
      totalConsultationCharges +
      totalServiceCharges +
      totalProcedureCharges +
      totalInvestigationCharges +
      totalPharmacyCharges;

    const monthlyRevenue =
      sumMap(consultationMap, monthRange) +
      sumMap(labMap, monthRange) +
      sumMap(procedureMap, monthRange) +
      sumMap(serviceMap, monthRange) +
      sumMap(pharmacyMap, monthRange) +
      sumMap(wardMap, monthRange);

    const buckets = chartBuckets(timeframe, todayStr);
    const dailyBuckets = timeframe === "today" || timeframe === "month";
    const streamMaps = [
      consultationMap,
      labMap,
      procedureMap,
      serviceMap,
      pharmacyMap,
      wardMap,
    ];

    const monthlyData = buckets.map((bucket) => {
      let total = 0;
      for (const map of streamMaps) {
        for (const [day, amount] of Object.entries(map)) {
          if (!day || day === "unknown" || !inRange(day, chartRange)) continue;
          const key = dailyBuckets ? day : day.slice(0, 7);
          if (key === bucket.key) total += Number(amount) || 0;
        }
      }
      return { key: bucket.key, month: bucket.label, total };
    });

    const patientData = buckets.map((bucket) => {
      let count = 0;
      for (const [day, amount] of Object.entries(patientRegMap)) {
        if (!day || day === "unknown" || !inRange(day, chartRange)) continue;
        const key = dailyBuckets ? day : day.slice(0, 7);
        if (key === bucket.key) count += Number(amount) || 0;
      }
      return { key: bucket.key, month: bucket.label, count };
    });

    const todayAppointments = appointmentMap[todayStr] || 0;
    const totalAppointments = sumMap(appointmentMap, null);
    const periodAppointments = range
      ? sumMap(appointmentMap, range)
      : totalAppointments;

    const departmentStats = departmentStatsAgg.map((dept) => ({
      dept: dept._id,
      count: dept.count,
    }));

    return {
      timeframe,
      totalPatients,
      period: range,
      totalAppointments,
      todayAppointments,
      periodAppointments,
      totalRevenue,
      monthlyRevenue,
      totalStaff,
      totalExpenses,
      pharmacyRevenue: totalPharmacyCharges,
      labRevenue: totalInvestigationCharges,
      consultationRevenue: totalConsultationCharges,
      procedureRevenue: totalProcedureCharges,
      serviceRevenue: totalServiceCharges,
      wardRevenue: totalWardCharges,
      monthlyData,
      patientData,
      departmentStats,
      billingBreakdown: {
        wardCharges: totalWardCharges,
        consultationCharges: totalConsultationCharges,
        investigationCharges: totalInvestigationCharges,
        serviceCharges: totalServiceCharges,
        procedureCharges: totalProcedureCharges,
        pharmacyCharges: totalPharmacyCharges,
      },
    };
}


module.exports = {
  HOSPITAL_TZ,
  calendarToday,
  eventDateExpr,
  dayKeyExpr,
  dayText,
  firstDateExpr,
  computeDashboardStatistics,
};
