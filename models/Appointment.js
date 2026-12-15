const mongoose = require("mongoose");
const { branchFieldPlugin } = require("../utils/branchScope");

const appointmentSchema = new mongoose.Schema(
  {
    fullName: { type: String },
    hospitalId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Hospital",
      required: true,
    },
    name: { type: String, required: true },
    mobile: { type: String },
    phone: { type: String },
    gender: { type: String },
    email: { type: String },
    address: { type: String },
    doctor: { type: String, required: true },
    doctorName: { type: String },
    doctorId: { type: String },
    appointmentDate: { type: String },
    time: { type: String },
    slotDate: { type: String },
    slotTime: { type: String },
    treatment: { type: String },
    notes: { type: String },
    status: { type: String, default: "scheduled" },
    registered_by: { type: String },
    patientId: { type: String },
    consultationId: { type: String },
    convertedAt: { type: String },
    statusReason: { type: String },
    updatedBy: { type: String },
    cancelledAt: { type: String },
    cancelledBy: { type: String },
    noShowAt: { type: String },
    noShowBy: { type: String },
    rescheduledDate: { type: String },
    rescheduledTime: { type: String },
    originalDate: { type: String },
    originalTime: { type: String },
  },
  { strict: true, timestamps: true }
);

appointmentSchema.index({ hospitalId: 1, appointmentDate: 1, status: 1 });
appointmentSchema.index({ hospitalId: 1, slotDate: 1, status: 1 });

// Optional branch (location); records without one belong to the main branch.
appointmentSchema.plugin(branchFieldPlugin);

module.exports = mongoose.model("Appointment", appointmentSchema);
