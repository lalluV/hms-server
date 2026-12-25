/**
 * Pharmacy figures from saved bills and current stock.
 *
 * Selling prices include GST; the bill discount is spread over its lines, so
 * taxable + GST always equals what the customer paid. Returns count as negative.
 */
const { outstanding, paidLater } = require("./billBalance");

const num = (v) => Number(v) || 0;
const round = (v) => Math.round((num(v) + Number.EPSILON) * 100) / 100;
const DAY = 86_400_000;
const dayKey = (d) => new Date(d).toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });

function saleLines(bill) {
  const lines = (bill.items || []).flatMap((item) =>
    (item.batches || []).map((b) => {
      const rate = b.gst_rate !== undefined ? num(b.gst_rate) : num(item.CGST) + num(item.SGST) + num(item.IGST);
      return {
        code: item.item_code,
        batch: b.batch_no || "",
        name: item.description || item.generic_name || item.item_code,
        hsn: item.hsn_code || "",
        rate,
        quantity: num(b.quantity),
        gross: num(b.bill_amount) || num(b.mrp) * num(b.quantity),
        cost: num(b.purchase_price) * num(b.quantity),
      };
    }),
  );
  const gross = lines.reduce((s, l) => s + l.gross, 0);
  const share = gross > 0 ? Math.max(gross - num(bill.discount), 0) / gross : 0;
  return lines.map((l) => {
    const net = l.gross * share;
    const taxable = (net * 100) / (100 + l.rate);
    return { ...l, net, taxable, gst: net - taxable };
  });
}

function purchaseLines(bill) {
  return (bill.items || []).map((i) => {
    const rate = num(i.cgst) + num(i.sgst) + num(i.igst);
    const base = num(i.unitRate) * num(i.quantityApproved) * (1 - num(i.discount) / 100);
    const taxable = i.purcTax === "in" ? (base * 100) / (100 + rate) : base;
    return {
      name: i.itemDesc || i.itemId,
      rate,
      taxable,
      gst: (taxable * rate) / 100,
      igst: (taxable * num(i.igst)) / 100,
      net: taxable * (1 + rate / 100),
    };
  });
}

function group() {
  const map = new Map();
  return {
    add(key, label, values) {
      const row = map.get(key) || { ...label };
      for (const [k, v] of Object.entries(values)) row[k] = num(row[k]) + v;
      map.set(key, row);
    },
    rows(sortKey, dir = -1) {
      return [...map.values()]
        .sort((a, b) => (a[sortKey] > b[sortKey] ? 1 : a[sortKey] < b[sortKey] ? -1 : 0) * dir)
        .map((r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, typeof v === "number" ? round(v) : v])));
    },
  };
}

function stockReport(items, now = Date.now()) {
  const today = Date.parse(`${dayKey(now)}T00:00:00Z`);
  const totals = { items: items.length, units: 0, costValue: 0, mrpValue: 0, low: 0, out: 0, expiredValue: 0, expiringValue: 0 };
  const lowStock = [];
  const expiry = [];
  for (const item of items) {
    const name = item.description || item.generic_name || item.item_code;
    let usable = 0;
    for (const b of item.batches || []) {
      const quantity = num(b.quantity);
      if (quantity <= 0) continue;
      const pack = num(b.pack_size) || 1;
      const cost = (quantity / pack) * num(b.purchase_price);
      const at = Date.parse(String(b.expiry_date || "").slice(0, 10));
      const daysLeft = Number.isFinite(at) ? Math.round((at - today) / DAY) : null;
      const expired = daysLeft === null || daysLeft < 0;
      totals.units += quantity;
      totals.costValue += cost;
      totals.mrpValue += (quantity / pack) * num(b.mrp);
      if (!expired) usable += quantity;
      if (expired) totals.expiredValue += cost;
      else if (daysLeft <= 90) totals.expiringValue += cost;
      if (expired || daysLeft <= 90) {
        expiry.push({ item_code: item.item_code, name, batch_no: b.batch_no || "", expiry_date: b.expiry_date || "", daysLeft, quantity, costValue: round(cost), expired });
      }
    }
    if (usable < 10) {
      lowStock.push({ item_code: item.item_code, name, manufacturer: item.manufacturer || "", quantity: usable });
      if (usable === 0) totals.out += 1;
      else totals.low += 1;
    }
  }
  for (const k of ["costValue", "mrpValue", "expiredValue", "expiringValue"]) totals[k] = round(totals[k]);
  return {
    totals,
    lowStock: lowStock.sort((a, b) => a.quantity - b.quantity),
    expiry: expiry.sort((a, b) => (a.daysLeft ?? -99999) - (b.daysLeft ?? -99999)),
  };
}

function buildPharmacyReport(receipts, stockItems, now) {
  const sales = { bills: 0, returns: 0, gross: 0, discount: 0, returnAmount: 0, net: 0, taxable: 0, gst: 0, cost: 0, due: 0 };
  const purchases = { bills: 0, returns: 0, amount: 0, returnAmount: 0, net: 0, taxable: 0, gst: 0, igst: 0, due: 0 };
  const transfers = { count: 0, cost: 0 };
  const byDay = group(), byMedicine = group(), byPayment = group(), byDoctor = group(), byVendor = group(), byHsn = group(), gstSale = group(), gstPurchase = group();

  for (const bill of receipts) {
    if (bill.type === "pharmacy-sale" || bill.type === "pharmacy-sale-return") {
      const back = bill.type === "pharmacy-sale-return";
      const sign = back ? -1 : 1;
      const lines = saleLines(bill);
      const sum = (k) => lines.reduce((s, l) => s + l[k], 0);
      const net = sum("net");
      if (back) {
        sales.returns += 1;
        sales.returnAmount += net;
      } else {
        sales.bills += 1;
        sales.gross += sum("gross");
        sales.discount += sum("gross") - net;
        sales.due += outstanding(bill);
      }
      sales.net += sign * net;
      sales.taxable += sign * sum("taxable");
      sales.gst += sign * sum("gst");
      sales.cost += sign * sum("cost");
      byDay.add(dayKey(bill.createdAt), { date: dayKey(bill.createdAt) }, { bills: back ? 0 : 1, sales: back ? 0 : net, returns: back ? net : 0, net: sign * net });
      const named = String(bill.doctorData?.name || "").trim();
      const doctor = !named || /^(not given|walk-?in|n\/a|-)$/i.test(named) ? "Walk-in / not given" : named;
      byDoctor.add(doctor, { doctor }, { bills: back ? 0 : 1, net: sign * net });
      const splits = Object.entries(bill.paymentSplit || {}).filter(([, v]) => num(v) > 0);
      const pay = (method, amount) => Math.abs(amount) > 0.004 && byPayment.add(method, { method }, { amount });
      if (back) {
        const setOff = Math.min(num(bill.setOff), net);
        pay("due", -setOff);
        pay(`refund:${bill.paymentType || "cash"}`, setOff - net);
      } else if (bill.paymentType === "split" && splits.length) {
        for (const [m, v] of splits) pay(m, num(v));
      } else if (bill.paymentStatus === "Paid" && !bill.payments?.length) {
        // A bill left due on a stay is collected by the final hospital bill.
        pay(["due", "Credit"].includes(bill.paymentType) ? "Final hospital bill" : bill.paymentType || "cash", net);
      } else {
        for (const p of bill.payments || []) pay(p.method, num(p.amount));
        pay("due", net - paidLater(bill));
      }
      for (const l of lines) {
        const part = { taxable: sign * l.taxable, gst: sign * l.gst, net: sign * l.net };
        byMedicine.add(l.code, { item_code: l.code, name: l.name }, { quantity: sign * l.quantity, net: part.net, profit: sign * (l.net - l.gst - l.cost) });
        gstSale.add(l.rate, { rate: l.rate }, part);
        byHsn.add(`${l.hsn}|${l.rate}`, { hsn: l.hsn || "-", rate: l.rate }, { quantity: sign * l.quantity, ...part });
      }
    } else if (bill.type === "pharmacy-purchase" || bill.type === "pharmacy-purchase-return") {
      const back = bill.type === "pharmacy-purchase-return";
      const sign = back ? -1 : 1;
      const lines = purchaseLines(bill);
      const sum = (k) => lines.reduce((s, l) => s + l[k], 0);
      const net = sum("net");
      const due = outstanding(bill);
      purchases[back ? "returns" : "bills"] += 1;
      purchases[back ? "returnAmount" : "amount"] += net;
      purchases.net += sign * net;
      purchases.taxable += sign * sum("taxable");
      purchases.gst += sign * sum("gst");
      purchases.igst += sign * sum("igst");
      purchases.due += due;
      const vendor = bill.vendorData?.vendorName || "Not given";
      byVendor.add(vendor, { vendor, GST: bill.vendorData?.GST || "" }, { bills: back ? 0 : 1, purchased: back ? 0 : net, returned: back ? net : 0, net: sign * net, due });
      for (const l of lines) gstPurchase.add(l.rate, { rate: l.rate }, { taxable: sign * l.taxable, gst: sign * l.gst, net: sign * l.net });
    } else if (bill.type === "internal-transfors-receipt") {
      transfers.count += 1;
      transfers.cost += (bill.items || []).flatMap((i) => i.batches || []).reduce((s, b) => s + num(b.purchase_price) * num(b.quantity), 0);
    }
  }
  sales.profit = sales.taxable - sales.cost;
  for (const part of [sales, purchases, transfers]) for (const k of Object.keys(part)) part[k] = round(part[k]);
  return {
    sales, purchases, transfers,
    gst: { output: sales.gst, input: purchases.gst, payable: round(sales.gst - purchases.gst), sale: gstSale.rows("rate", 1), purchase: gstPurchase.rows("rate", 1), hsn: byHsn.rows("net") },
    byDay: byDay.rows("date", 1), byMedicine: byMedicine.rows("net"), byPayment: byPayment.rows("amount"),
    byDoctor: byDoctor.rows("net"), byVendor: byVendor.rows("net"),
    stock: stockReport(stockItems, now),
  };
}

module.exports = { buildPharmacyReport, stockReport, saleLines, purchaseLines };
