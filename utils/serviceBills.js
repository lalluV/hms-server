/** Rules for service and procedure bills, and the doctor's orders they cover. */
const mongoose = require("mongoose");
const { PAYMENT_METHODS } = require("./accountsBook");
const { round } = require("./billBalance");
const { isDay, localYmd } = require("./localDate");
const { refuse } = require("./routeHelpers");

const MAX_QUANTITY = 999;
const text = (value) => String(value ?? "").trim();
const key = (value) => text(value).toLowerCase().replace(/\s+/g, " ");

/** Services still on the price list. A removed one stays only on old bills. */
const listed = (hospitalId) => ({ hospitalId, active: { $ne: false } });

/** Ordered by the doctor and on no bill yet, whether or not it is done. */
const notBilled = (order) =>
  Boolean(order?.name) && !order.billId && !order.paidAt && !/^(paid|billed|cancel)/i.test(order.status || "");

/** Bill lines with the hospital's own names and prices. */
async function billLines(db, hospitalId, items) {
  if (!Array.isArray(items) || !items.length) throw refuse(400, "Add at least one service");
  const codes = items.map((item) => text(item?.service_code)).filter(Boolean);
  const prices = await db.model("NurseDesc").find({ ...listed(hospitalId), service_code: { $in: codes } }).lean();
  const today = localYmd();
  return items.map((item) => {
    const name = text(item?.name) || "A service";
    const found = prices.filter((p) => p.service_code === text(item?.service_code));
    if (!found.length) throw refuse(400, `${name} is not on the services price list`);
    const rate = Number(item.rate);
    const price = found.find((p) => round(p.rate) === round(rate));
    if (!price) throw refuse(409, `The price of ${name} is ₹${found[0].rate} now. Check the new total and save again`);
    const quantity = Number(item.quantity ?? 1);
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > MAX_QUANTITY) {
      throw refuse(400, `Enter a whole number for the quantity of ${name}`);
    }
    const date = text(item.date) || today;
    if (!isDay(date) || date > today) throw refuse(400, `The date of ${name} cannot be in the future`);
    return {
      service_code: price.service_code, name: price.name, category: price.category,
      ...(price.sub_category ? { sub_category: price.sub_category } : {}),
      rate: round(price.rate), quantity, date, notes: text(item.notes).slice(0, 300),
      ...(item.order ? { order: { name: text(item.order.name), orderedAt: text(item.order.orderedAt) } } : {}),
    };
  });
}

/** Total, discount and how it is paid. The status always follows from the payment. */
function billMoney(body, lines) {
  const base = round(lines.reduce((sum, line) => sum + line.rate * line.quantity, 0));
  const discount = round(Number(body.discount ?? 0));
  if (!(discount >= 0)) throw refuse(400, "The discount is not a valid amount");
  if (discount > base) throw refuse(400, "The discount is larger than the bill");
  const total = round(base - discount);
  if (body.totalAmount !== undefined && Math.abs(Number(body.totalAmount) - total) > 0.01) {
    throw refuse(400, "The bill total does not match its services. Reload the page and try again");
  }
  const unpaid = /due/i.test(text(body.paymentStatus));
  const type = text(body.paymentType) || (unpaid ? "due" : "");
  const methods = Object.fromEntries(PAYMENT_METHODS.map((method) => [method, 0]));
  if (type === "due") return { base, discount, total, paymentType: "due", paymentStatus: "Due", paymentSplit: methods };
  if (type === "Insurance") {
    return { base, discount, total, paymentType: type, paymentStatus: "Pending Insurance Payment", paymentSplit: methods };
  }
  if (type === "split") {
    for (const method of PAYMENT_METHODS) methods[method] = round(Number(body.paymentSplit?.[method] ?? 0));
    const parts = Object.values(methods);
    if (parts.some((amount) => !(amount >= 0))) throw refuse(400, "Payments cannot be negative");
    if (Math.abs(parts.reduce((sum, amount) => sum + amount, 0) - total) > 0.01) {
      throw refuse(400, "The payments do not add up to the bill total");
    }
  } else if (PAYMENT_METHODS.includes(type)) methods[type] = total;
  else throw refuse(400, "Choose how the bill is paid");
  if (unpaid) throw refuse(400, "A bill marked as due cannot also be paid");
  return { base, discount, total, paymentType: type, paymentStatus: "Paid", paymentSplit: methods };
}

/** The stay a new bill goes on: the one named, or the one the patient is in now. */
async function stayFor(db, hospitalId, patient, admissionId) {
  const IPAdmission = db.model("IPAdmission");
  const mine = { hospitalId, patientId: patient._id };
  if (!admissionId) return IPAdmission.findOne({ ...mine, patient_status: "Admitted" }).lean();
  const stay = mongoose.Types.ObjectId.isValid(String(admissionId))
    ? await IPAdmission.findOne({ ...mine, _id: String(admissionId) }).lean()
    : null;
  if (!stay) throw refuse(400, "That stay does not belong to this patient");
  return stay;
}

const finalBillFor = (db, hospitalId, stay) =>
  db.model("AdvanceReceipt").exists({ hospitalId, receiptType: "Final Bill", admissionId: String(stay._id) });

/** Matches one order. It has no id of its own: its name and time identify it. */
const sameOrder = (prefix, order) => ({
  [`${prefix}name`]: order.name,
  [`${prefix}updatedAt`]: order.orderedAt || null,
  [`${prefix}billId`]: null,
});

/** Puts the bill's id on the orders it covers, so no order is ever billed twice. */
async function claimOrders(db, stay, bill) {
  for (const { order } of bill.items) {
    if (!order) continue;
    const done = stay && await db.model("IPAdmission").updateOne(
      { _id: stay._id, procedures: { $elemMatch: sameOrder("", order) } },
      { $set: { "procedures.$[order].billId": String(bill._id) } },
      { arrayFilters: [sameOrder("order.", order)] },
    );
    if (!done?.modifiedCount) throw refuse(409, `${order.name} is already on a bill. Reload the page`);
  }
}

/** Shows the doctor and nurses that an order is billed. A finished one stays finished. */
const showBilled = (db, stay, bill, status) =>
  db.model("IPAdmission").updateOne(
    { _id: stay._id, "procedures.billId": String(bill._id) },
    { $set: { "procedures.$[order].status": status, "procedures.$[order].billNo": bill.receiptId } },
    { arrayFilters: [{ "order.billId": String(bill._id), "order.status": { $ne: "Completed" } }] },
  );

/**
 * A doctor's page saves the whole list of orders. Only billing says which bill an
 * order is on: a page opened before the bill was made must not wipe that out.
 */
function keepBilling(stored, sent) {
  const id = (order) => `${key(order?.name)}|${order?.updatedAt || ""}`;
  const billed = new Map((stored || []).filter((order) => order?.billId).map((order) => [id(order), order]));
  const kept = (Array.isArray(sent) ? sent : []).map((order) => {
    if (!order || typeof order !== "object") return order;
    const { billId, billNo, ...rest } = order;
    const now = billed.get(id(order));
    if (!now) return /^billed$/i.test(rest.status || "") ? { ...rest, status: "Pending" } : rest;
    billed.delete(id(order));
    return {
      ...rest,
      quantity: now.quantity,
      status: rest.status === "Completed" ? "Completed" : now.status,
      billId: now.billId,
      ...(now.billNo ? { billNo: now.billNo } : {}),
    };
  });
  return [...kept, ...billed.values()];
}

/** The bill was cancelled or not saved: its orders can be billed again. */
async function releaseOrders(db, hospitalId, billId) {
  const IPAdmission = db.model("IPAdmission");
  const mine = { hospitalId, "procedures.billId": String(billId) };
  await IPAdmission.updateMany(mine, { $set: { "procedures.$[order].status": "Pending" } }, {
    arrayFilters: [{ "order.billId": String(billId), "order.status": { $ne: "Completed" } }],
  });
  await IPAdmission.updateMany(mine, { $unset: { "procedures.$[order].billId": "", "procedures.$[order].billNo": "" } }, {
    arrayFilters: [{ "order.billId": String(billId) }],
  });
}

/** What the doctor ordered that still has to be billed, with today's prices. */
async function ordersToBill(db, hospitalId, orders) {
  const waiting = (orders || []).filter(notBilled);
  if (!waiting.length) return [];
  const prices = await db.model("NurseDesc").find(listed(hospitalId)).lean();
  return waiting.map((order) => {
    const price =
      prices.find((p) => p.service_code === text(order.service_code)) ||
      prices.find((p) => key(p.name) === key(order.name));
    return {
      name: order.name, orderedAt: text(order.updatedAt), orderedBy: text(order.performedBy),
      quantity: Math.min(Math.max(Math.trunc(Number(order.quantity)) || 1, 1), MAX_QUANTITY),
      done: order.status === "Completed",
      service: price
        ? { service_code: price.service_code, name: price.name, category: price.category, rate: price.rate }
        : null,
    };
  });
}

module.exports = {
  billLines, billMoney, claimOrders, finalBillFor, keepBilling, key, listed, ordersToBill, releaseOrders, showBilled, stayFor,
};
