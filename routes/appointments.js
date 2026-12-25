const express = require("express");
const { applyBranchFilter, branchFilter, hasBranch } = require("../utils/branchScope");
const mongoose = require("mongoose");
const router = express.Router();
const { applyTenantEntitlements } = require("../utils/applyTenantEntitlements");
const { localYmd } = require("../utils/localDate");
const Hospital = require("../models/Hospital");
const { acquireKeyLock } = require("../utils/keyLock");
const {
  CLOSED,
  appointmentDay,
  repairAppointmentDates,
  slotClash,
  slotProblem,
} = require("../utils/appointmentSlot");
const {
  sendAppointmentWhatsApp,
  mapWhatsAppHttpError,
} = require("../utils/whatsappCloud");

applyTenantEntitlements(router, { moduleKey: "core" });

const clashMessage = (other) =>
  `This doctor already has ${other.name || "a booking"} at ${other.slotTime || other.time}. Choose another time.`;

function phoneProblem(value) {
  const digits = String(value ?? "").replace(/\D/g, "");
  if (!String(value ?? "").trim()) return "";
  return digits.length >= 10 && digits.length <= 13 ? "" : "Enter a valid 10-digit mobile number.";
}

const escapeRegex = (value) => String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

router.param("id", (req, res, next, id) =>
  mongoose.Types.ObjectId.isValid(id)
    ? next()
    : res.status(400).json({ message: "Invalid appointment id" }),
);

const APPOINTMENT_EVENT_TO_TEMPLATE = {
  booked: "appointment_booked",
  confirmed: "appointment_confirmed",
  rescheduled: "appointment_rescheduled",
  cancelled: "appointment_cancelled",
};

function appointmentPhone(appointment) {
  return appointment?.phone || appointment?.mobile || null;
}

function appointmentDoctorName(appointment) {
  return appointment?.doctorName || appointment?.doctor || "-";
}

function appointmentDate(appointment) {
  return (
    appointment?.slotDate ||
    appointment?.appointmentDate ||
    appointment?.rescheduledDate ||
    "-"
  );
}

function appointmentTime(appointment) {
  return (
    appointment?.slotTime ||
    appointment?.time ||
    appointment?.rescheduledTime ||
    "-"
  );
}

// Get all appointments with pagination support
router.get("/", async (req, res) => {
  try {
    const Appointment = req.tenantDb.model("Appointment");
    await repairAppointmentDates(Appointment, req.hospitalId);

    const {
      page = 1,
      limit = 20,
      search = "",
      doctorId = "",
      patientId = "",
      status = "",
      startDate = "",
      endDate = "",
    } = req.query;

    // Build query
    const query = { hospitalId: req.hospitalId };
    // Patient-centric lookups stay hospital-wide; location lists follow the branch.
    if (!patientId) applyBranchFilter(req, query);

    // Filter by doctor ID
    if (doctorId) {
      query.doctorId = doctorId;
    }

    // Filter by patient ID
    if (patientId) {
      query.patientId = patientId;
    }

    // Filter by status
    if (status) {
      query.status = status;
    }

    // slotDate is stored as a YYYY-MM-DD string; compare as hospital-local dates.
    const toYmd = (value) => {
      const parsed = new Date(value);
      return Number.isNaN(parsed.getTime()) ? null : localYmd(parsed);
    };
    const fromYmd = startDate ? toYmd(startDate) : null;
    const toYmdValue = endDate ? toYmd(endDate) : null;
    if (fromYmd || toYmdValue) {
      query.slotDate = {};
      if (fromYmd) query.slotDate.$gte = fromYmd;
      if (toYmdValue) query.slotDate.$lte = `${toYmdValue}\uffff`;
    }

    // Search filter
    if (search && search.length >= 2) {
      const pattern = escapeRegex(search);
      query.$or = [
        { name: { $regex: pattern, $options: "i" } },
        { fullName: { $regex: pattern, $options: "i" } },
        { phone: { $regex: pattern, $options: "i" } },
        { mobile: { $regex: pattern, $options: "i" } },
        { doctor: { $regex: pattern, $options: "i" } },
        { doctorName: { $regex: pattern, $options: "i" } },
        { treatment: { $regex: pattern, $options: "i" } },
      ];
    }

    // Calculate pagination
    const pageNum = Math.max(1, parseInt(page, 10) || 1);
    const limitNum = Math.min(200, Math.max(1, parseInt(limit, 10) || 20));
    const skip = (pageNum - 1) * limitNum;

    // Get total count
    const total = await Appointment.countDocuments(query);

    // Get paginated appointments
    const appointments = await Appointment.find(query)
      .sort({ slotDate: -1, slotTime: 1, _id: 1 })
      .skip(skip)
      .limit(limitNum);

    res.json({
      appointments: appointments,
      pagination: {
        currentPage: pageNum,
        totalPages: Math.ceil(total / limitNum),
        totalItems: total,
        itemsPerPage: limitNum,
        hasNextPage: pageNum < Math.ceil(total / limitNum),
        hasPrevPage: pageNum > 1,
      },
    });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

// Get appointment by ID
router.get("/:id", async (req, res) => {
  try {
    const Appointment = req.tenantDb.model("Appointment");
    const appointment = await Appointment.findOne({
      _id: req.params.id,
      hospitalId: req.hospitalId,
    });
    if (!appointment) {
      return res.status(404).json({ message: "Appointment not found" });
    }
    res.json(appointment);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

// Create new appointment
router.post("/", async (req, res) => {
  let release = () => {};
  try {
    const Appointment = req.tenantDb.model("Appointment");
    const { _id, ...body } = req.body || {};
    const day = appointmentDay(body.slotDate || body.appointmentDate || body.date);
    const time = body.slotTime || body.time || "";
    const problem = slotProblem(day, time) || phoneProblem(body.phone || body.mobile);
    if (problem) return res.status(400).json({ message: problem });

    // Two desks booking the same doctor and day take turns.
    release = await acquireKeyLock(`slot:${req.hospitalId}:${body.doctorId}:${day}`);
    const taken = await slotClash(Appointment, {
      hospitalId: req.hospitalId,
      doctorId: body.doctorId,
      day,
      time,
    });
    if (taken) return res.status(409).json({ message: clashMessage(taken) });

    const appointment = new Appointment({
      ...body,
      slotDate: day,
      appointmentDate: day,
      slotTime: time,
      time,
      hospitalId: req.hospitalId,
    });
    const newAppointment = await appointment.save();
    res.status(201).json(newAppointment);
  } catch (error) {
    res.status(400).json({ message: error.message });
  } finally {
    release();
  }
});

// Update appointment
router.put("/:id", async (req, res) => {
  let release = () => {};
  try {
    const Appointment = req.tenantDb.model("Appointment");
    const { _id, hospitalId, createdAt, updatedAt, ...patch } = req.body || {};
    const current = await Appointment.findOne({ _id: req.params.id, hospitalId: req.hospitalId }).lean();
    if (!current) return res.status(404).json({ message: "Appointment not found" });
    // A converted appointment has been billed; it cannot be moved back.
    if (
      patch.status &&
      current.status === "converted_to_consultation" &&
      patch.status !== "converted_to_consultation"
    ) {
      return res.status(409).json({ message: "This appointment was already converted to a consultation." });
    }

    const oldDay = appointmentDay(current.slotDate || current.appointmentDate);
    const oldTime = current.slotTime || current.time || "";
    const dateSent = patch.slotDate ?? patch.appointmentDate;
    const day = dateSent === undefined ? oldDay : appointmentDay(dateSent);
    const time = patch.slotTime ?? patch.time ?? oldTime;
    const doctorId = patch.doctorId ?? current.doctorId;
    const moved = day !== oldDay || time !== oldTime;
    if (moved) {
      const problem = slotProblem(day, time);
      if (problem) return res.status(400).json({ message: problem });
      // Every field that names the slot moves together.
      Object.assign(patch, { slotDate: day, appointmentDate: day, slotTime: time, time });
    } else {
      // An unchanged slot is left as stored, however the screen formatted it.
      for (const key of ["slotDate", "appointmentDate", "slotTime", "time"]) delete patch[key];
    }
    const status = patch.status ?? current.status;
    const reopened = CLOSED.includes(current.status) && !CLOSED.includes(status);
    if ((moved || reopened || String(doctorId) !== String(current.doctorId)) && !CLOSED.includes(status)) {
      release = await acquireKeyLock(`slot:${req.hospitalId}:${doctorId}:${day}`);
      const taken = await slotClash(Appointment, {
        hospitalId: req.hospitalId,
        doctorId,
        day,
        time,
        exceptId: current._id,
      });
      if (taken) return res.status(409).json({ message: clashMessage(taken) });
    }
    const appointment = await Appointment.findOneAndUpdate(
      { _id: req.params.id, hospitalId: req.hospitalId },
      { $set: patch },
      { new: true }
    );
    if (!appointment) {
      return res.status(404).json({ message: "Appointment not found" });
    }
    res.json(appointment);
  } catch (error) {
    res.status(400).json({ message: error.message });
  } finally {
    release();
  }
});

/**
 * AUTHENTICATED: notify patient about an appointment via WhatsApp.
 * POST /api/appointments/:id/send-whatsapp
 * Body: { event: 'booked' | 'confirmed' | 'rescheduled' | 'cancelled' }
 */
router.post("/:id/send-whatsapp", async (req, res) => {
  try {
    const { event } = req.body || {};
    const templateKey = APPOINTMENT_EVENT_TO_TEMPLATE[event];
    if (!templateKey) {
      return res.status(400).json({
        message:
          "event must be one of: booked, confirmed, rescheduled, cancelled",
      });
    }

    const Appointment = req.tenantDb.model("Appointment");
    const appointment = await Appointment.findOne({
      _id: req.params.id,
      hospitalId: req.hospitalId,
    }).lean();

    if (!appointment) {
      return res.status(404).json({ message: "Appointment not found" });
    }

    const phone = appointmentPhone(appointment);
    if (!phone) {
      return res
        .status(400)
        .json({ message: "Appointment does not have a mobile number." });
    }

    const hospital = await Hospital.findById(req.hospitalId).lean();
    const result = await sendAppointmentWhatsApp({
      templateKey,
      phone,
      patientName: appointment.name || appointment.fullName,
      hospitalName: hospital?.name || "Your Clinic",
      doctorName: appointmentDoctorName(appointment),
      date: appointmentDate(appointment),
      time: appointmentTime(appointment),
    });

    return res.json({
      success: true,
      event,
      templateKey,
      destination: result.destination,
    });
  } catch (error) {
    console.error("Send appointment WhatsApp error:", error);
    const mapped = mapWhatsAppHttpError(error, res);
    if (mapped) return mapped;
    return res
      .status(500)
      .json({ message: "Failed to send appointment WhatsApp message." });
  }
});

// Delete appointment
router.delete("/:id", async (req, res) => {
  try {
    const Appointment = req.tenantDb.model("Appointment");
    const appointment = await Appointment.findOneAndDelete({
      _id: req.params.id,
      hospitalId: req.hospitalId,
      status: { $ne: "converted_to_consultation" },
    });
    if (!appointment) {
      const billed = await Appointment.exists({ _id: req.params.id, hospitalId: req.hospitalId });
      return billed
        ? res.status(409).json({ message: "This appointment has been billed, so it cannot be deleted." })
        : res.status(404).json({ message: "Appointment not found" });
    }
    res.json({ message: "Appointment deleted" });
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

// Get appointments by doctor ID
router.get("/doctor/:doctorId", async (req, res) => {
  try {
    const Appointment = req.tenantDb.model("Appointment");
    const appointments = await Appointment.find(
      applyBranchFilter(req, {
        doctorId: req.params.doctorId,
        hospitalId: req.hospitalId,
      }),
    );
    res.json(appointments);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

// Get appointments by patient ID
router.get("/patient/:patientId", async (req, res) => {
  try {
    const Appointment = req.tenantDb.model("Appointment");
    const appointments = await Appointment.find({
      patientId: req.params.patientId,
      hospitalId: req.hospitalId,
    });
    res.json(appointments);
  } catch (error) {
    res.status(500).json({ message: error.message });
  }
});

module.exports = router;
