/**
 * WhatsApp to the doctor: "The discharge summary of <patient> (IP No: <number>) is
 * waiting for your signature at <hospital>", with an Open button. Never the illness:
 * messages show on a locked phone. Off until the approved template's name is in
 * WHATSAPP_TEMPLATE_APPROVAL.
 */
const { sendWhatsAppTemplate } = require("./whatsappCloud");

/** Opens the hospital's own app, which asks for the normal login. No dots: a web server takes those for a file name. */
const linkToken = ({ code, kind, id, requestId }) => [code, kind, id, requestId].join("~");

/** WhatsApp refuses empty words, new lines and long gaps. */
const word = (value, other) => String(value ?? "").replace(/\s+/g, " ").trim() || other;

/** Never fails the save: the doctor also sees it in the waiting box. */
async function tellDoctor({ db, hospitalId, doctor, kind, id, requestId }) {
  if (!process.env.WHATSAPP_TEMPLATE_APPROVAL || !doctor?.phone) return false;
  try {
    const hospital = await require("../models/Hospital").findById(hospitalId).select("name code").lean();
    const stay = await db.model("IPAdmission").findOne({ _id: id, hospitalId }).select("patientName ipNumber").lean();
    await sendWhatsAppTemplate({
      phone: doctor.phone,
      templateKey: "approval_request",
      bodyParams: [
        word(doctor.name, "Doctor"), word(stay?.patientName, "a patient"), word(stay?.ipNumber, "-"), word(hospital?.name, "the hospital"),
      ],
      buttonUrlSuffix: linkToken({ code: hospital?.code, kind, id, requestId }),
    });
    return true;
  } catch (error) {
    console.error("Approval message not sent:", error.message);
    return false;
  }
}

module.exports = { linkToken, tellDoctor };
