/**
 * WhatsApp to the doctor: "A discharge summary is waiting for your signature",
 * with an Open button. No patient name or illness. Off until the approved
 * template's name is in WHATSAPP_TEMPLATE_APPROVAL.
 */
const { sendWhatsAppTemplate } = require("./whatsappCloud");

/** Opens the hospital's own app, which asks for the normal login. No dots: a web server takes those for a file name. */
const linkToken = ({ code, kind, id, requestId }) => [code, kind, id, requestId].join("~");

/** Never fails the save: the doctor also sees it in the waiting box. */
async function tellDoctor({ hospitalId, doctor, kind, id, requestId }) {
  if (!process.env.WHATSAPP_TEMPLATE_APPROVAL || !doctor?.phone) return false;
  try {
    const hospital = await require("../models/Hospital").findById(hospitalId).select("name code").lean();
    await sendWhatsAppTemplate({
      phone: doctor.phone,
      templateKey: "approval_request",
      bodyParams: [doctor.name || "Doctor", hospital?.name || "Hospital"],
      buttonUrlSuffix: linkToken({ code: hospital?.code, kind, id, requestId }),
    });
    return true;
  } catch (error) {
    console.error("Approval message not sent:", error.message);
    return false;
  }
}

module.exports = { linkToken, tellDoctor };
