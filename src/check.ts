import type { CiiProfile, Invoice, InvoiceLine, Party, VatCategory } from "./model.js";
export interface Issue { rule: string; severity: "error" | "warning"; message: string; path?: string }
import { cents, centsOfProduct, dec, fromCents, mul, sameCents, vatCents } from "./decimal.js";
/** The net of a line in cents: the declared lineNet, else quantity x unit price, exactly, rounded half up to the cent. */
const lineCents = (l: InvoiceLine): bigint => (l.lineNet !== undefined ? cents(dec(l.lineNet)) : centsOfProduct(l.quantity, l.unitPrice));
export const lineNetOf = (l: InvoiceLine): number => fromCents(lineCents(l));
const blank = (s?: string) => !s || !s.trim();

/** Categories whose rate and tax amount must be 0 (BR-Z/E/AE/IC/G-05, -09). */
export const ZERO_RATE_CATEGORIES: readonly VatCategory[] = ["Z", "E", "AE", "K", "G"];
/** Categories that need an exemption reason text or code in the VAT breakdown (BR-E/AE/IC/G/O-10). */
export const REASON_CATEGORIES: readonly VatCategory[] = ["E", "AE", "K", "G", "O"];
const NO_RATE = (c: VatCategory) => c === "O";

export interface TaxBreakdownRow {
  category: VatCategory;
  rate: number; // 0 for O
  exemptionReason?: string;
  exemptionReasonCode?: string;
  basis: number;
  tax: number;
}
/** VAT breakdown (BG-23): one row per category + rate + exemption reason (+ code), in first-seen order.
 *  Tax is basis x rate for S; always 0 for Z, E, AE, K, G, O. */
export function computeBreakdown(inv: Invoice): TaxBreakdownRow[] {
  const groups = new Map<string, { row: TaxBreakdownRow; basis: bigint }>();
  for (const l of inv.lines) {
    const rate = NO_RATE(l.vatCategory) ? 0 : l.vatRate;
    const reason = l.exemptionReason?.trim() || undefined;
    const code = l.exemptionReasonCode?.trim() || undefined;
    const k = JSON.stringify([l.vatCategory, rate, reason ?? "", code ?? ""]);
    const g = groups.get(k) ?? { row: { category: l.vatCategory, rate, exemptionReason: reason, exemptionReasonCode: code, basis: 0, tax: 0 }, basis: 0n };
    g.basis += lineCents(l);
    groups.set(k, g);
  }
  return [...groups.values()].map(({ row, basis }) => ({ ...row, basis: fromCents(basis), tax: row.category === "S" ? fromCents(vatCents(basis, row.rate)) : 0 }));
}
export function computeTotals(inv: Invoice) {
  const rows = computeBreakdown(inv);
  const lineNet = fromCents(inv.lines.reduce((sum, l) => sum + lineCents(l), 0n));
  const taxTotal = fromCents(rows.reduce((sum, g) => sum + cents(dec(g.tax)), 0n));
  return { lineNet, taxBasis: lineNet, taxTotal, grandTotal: fromCents(cents(dec(lineNet)) + cents(dec(taxTotal))) };
}

const sellerIdentified = (p: Party) => !blank(p.vatId) || !blank(p.taxRegistration);

const CATEGORIES: readonly string[] = ["S", "Z", "E", "AE", "K", "G", "O"];
const TYPE_CODES: readonly string[] = ["380", "381", "384", "389", "326", "383"];
const PROFILES: readonly string[] = ["factur-x-en16931", "zugferd-en16931", "xrechnung"];
/** Amounts above this cannot be written to the cent as a JavaScript number. */
const MAX_AMOUNT = 1e12;
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
/** A real calendar date written as YYYY-MM-DD. */
const isDate = (v: unknown): boolean => {
  if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const d = new Date(`${v}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === v;
};

/**
 * Problems with the shape of the input, reported with the rule id "MODEL": a field of the wrong type, a
 * number that is not finite, an unknown code. An invoice often arrives as parsed JSON, where the TypeScript
 * types promise nothing. check() runs this first and stops there, so the rules below never see a value
 * they cannot handle, and writeCii() refuses such an invoice instead of writing "NaN" into a file.
 */
function shape(inv: unknown): Issue[] {
  const out: Issue[] = [];
  const e = (message: string, path: string) => out.push({ rule: "MODEL", severity: "error", message, path });
  if (!isObj(inv)) { e("The invoice must be an object", ""); return out; }
  const str = (o: Record<string, unknown>, k: string, p: string) => {
    if (o[k] !== undefined && o[k] !== null && typeof o[k] !== "string") e(`${p} must be a string`, p);
  };
  const num = (v: unknown, p: string, required: boolean) => {
    if (v === undefined || v === null) { if (required) e(`${p} is required and must be a number`, p); return; }
    if (typeof v !== "number" || !Number.isFinite(v)) e(`${p} must be a finite number, not ${typeof v === "number" ? String(v) : `a ${typeof v}`}`, p);
    else if (Math.abs(v) > MAX_AMOUNT) e(`${p} is too large to be written to the cent`, p);
  };
  for (const k of ["number", "issueDate", "dueDate", "deliveryDate", "deliveryCountry", "deliveryCity", "deliveryPostalCode", "currency", "buyerReference"]) str(inv, k, k);
  if (inv.typeCode !== undefined && !TYPE_CODES.includes(String(inv.typeCode))) e(`typeCode must be one of ${TYPE_CODES.join(", ")}`, "typeCode");
  if (inv.dueDate !== undefined && inv.dueDate !== null && typeof inv.dueDate === "string" && !isDate(inv.dueDate)) e("dueDate must be a date written as YYYY-MM-DD", "dueDate");
  for (const role of ["seller", "buyer"]) {
    const p = inv[role];
    if (p === undefined || p === null) continue; // BR-6 / BR-7 report a missing party
    if (!isObj(p)) { e(`${role} must be an object`, role); continue; }
    for (const k of ["name", "vatId", "taxRegistration", "legalId", "email"]) str(p, k, `${role}.${k}`);
    if (!isObj(p.address)) e(`${role}.address must be an object with a country`, `${role}.address`);
    else for (const k of ["street", "city", "postalCode", "country"]) str(p.address, k, `${role}.address.${k}`);
    if (p.contact !== undefined && p.contact !== null) {
      if (!isObj(p.contact)) e(`${role}.contact must be an object`, `${role}.contact`);
      else for (const k of ["name", "phone", "email"]) str(p.contact, k, `${role}.contact.${k}`);
    }
    if (p.electronicAddress !== undefined && p.electronicAddress !== null) {
      if (!isObj(p.electronicAddress)) e(`${role}.electronicAddress must be an object with id and scheme`, `${role}.electronicAddress`);
      else for (const k of ["id", "scheme"]) str(p.electronicAddress, k, `${role}.electronicAddress.${k}`);
    }
  }
  if (inv.lines !== undefined && inv.lines !== null) {
    if (!Array.isArray(inv.lines)) e("lines must be an array", "lines");
    else inv.lines.forEach((l: unknown, i: number) => {
      const p = `lines[${i}]`;
      if (!isObj(l)) { e(`${p} must be an object`, p); return; }
      for (const k of ["id", "name", "unitCode", "exemptionReason", "exemptionReasonCode"]) str(l, k, `${p}.${k}`);
      num(l.quantity, `${p}.quantity`, true);
      num(l.unitPrice, `${p}.unitPrice`, true);
      num(l.vatRate, `${p}.vatRate`, true);
      num(l.lineNet, `${p}.lineNet`, false);
      if (!CATEGORIES.includes(l.vatCategory as string)) e(`${p}.vatCategory must be one of ${CATEGORIES.join(", ")}`, `${p}.vatCategory`);
    });
  }
  if (inv.paymentMeans !== undefined && inv.paymentMeans !== null) {
    if (!isObj(inv.paymentMeans)) e("paymentMeans must be an object", "paymentMeans");
    else for (const k of ["code", "iban", "bic"]) str(inv.paymentMeans, k, `paymentMeans.${k}`);
  }
  if (inv.totals !== undefined && inv.totals !== null) {
    if (!isObj(inv.totals)) e("totals must be an object", "totals");
    else {
      for (const k of ["lineNet", "taxBasis", "taxTotal", "grandTotal"]) num(inv.totals[k], `totals.${k}`, true);
      num(inv.totals.due, "totals.due", false);
    }
  }
  return out;
}
/** The computed totals (and every line net) must fit what can be written to the cent; returns the reason, or "". */
export function tooLarge(inv: Invoice): string {
  for (const l of inv.lines) if (Math.abs(lineNetOf(l)) > MAX_AMOUNT) return `line ${l.id} net is too large to be written to the cent`;
  const t = computeTotals(inv);
  for (const k of ["lineNet", "taxTotal", "grandTotal"] as const) if (Math.abs(t[k]) > MAX_AMOUNT) return `totals.${k} (${t[k]}) is too large to be written to the cent`;
  return "";
}
/** Throws when the invoice has a shape problem (see the "MODEL" issues of check()). Used by writeCii(). */
export function assertWritable(inv: unknown): void {
  const bad = shape(inv);
  if (!bad.length && !(isObj(inv) && Array.isArray(inv.lines) && inv.lines.length && isObj(inv.seller) && isObj(inv.buyer)))
    bad.push({ rule: "MODEL", severity: "error", message: "seller, buyer and at least one line are required", path: "" });
  if (!bad.length) { const big = tooLarge(inv as Invoice); if (big) bad.push({ rule: "MODEL", severity: "error", message: big, path: "totals" }); }
  if (bad.length) throw new Error(`Invalid invoice: ${bad[0]!.message}${bad.length > 1 ? ` (and ${bad.length - 1} more; run check() for the full list)` : ""}`);
}

export function check(inv: Invoice): Issue[] {
  const out: Issue[] = [];
  const e = (rule: string, message: string, path?: string) => out.push({ rule, severity: "error", message, path });
  const w = (rule: string, message: string, path?: string) => out.push({ rule, severity: "warning", message, path });
  const wrong = shape(inv);
  if (wrong.length) return wrong;
  if (!inv.number) e("BR-2", "Invoice number is required", "number");
  if (!isDate(inv.issueDate)) e("BR-3", "Issue date must be a date written as YYYY-MM-DD", "issueDate");
  if (!/^[A-Z]{3}$/.test(inv.currency ?? "")) e("BR-5", "Currency must be ISO 4217", "currency");
  if (!inv.seller?.name) e("BR-6", "Seller name is required", "seller.name");
  if (!inv.buyer?.name) e("BR-7", "Buyer name is required", "buyer.name");
  if (!inv.seller?.address?.country) e("BR-9", "Seller country is required", "seller.address.country");
  if (!inv.buyer?.address?.country) e("BR-11", "Buyer country is required", "buyer.address.country");
  if (inv.deliveryDate !== undefined && !isDate(inv.deliveryDate)) e("BR-IC-11", "Delivery date must be a date written as YYYY-MM-DD", "deliveryDate");
  if (inv.deliveryCountry !== undefined && !/^[A-Z]{2}$/.test(inv.deliveryCountry)) e("BT-80", "Delivery country must be ISO 3166-1 alpha-2", "deliveryCountry");
  if (!inv.lines?.length) { e("BR-16", "At least one invoice line is required", "lines"); return out; }

  const cats = new Set<VatCategory>();
  inv.lines.forEach((l, i) => {
    const p = `lines[${i}]`;
    cats.add(l.vatCategory);
    if (blank(l.id)) e("BR-21", "Line identifier (BT-126) is required", `${p}.id`);
    if (!l.name) e("BR-25", "Line item name is required", `${p}.name`);
    if (!(l.quantity > 0) && String(inv.typeCode) !== "381") e("BR-22", "Line quantity must be > 0", `${p}.quantity`);
    if (l.lineNet !== undefined) {
      // Exact: the declared net may be the product rounded either way to the cent (software differs on a half cent), never further away.
      const x = mul(dec(l.quantity), dec(l.unitPrice)), d = dec(l.lineNet);
      const scale = Math.max(x.s, d.s), diff = x.v * 10n ** BigInt(scale - x.s) - d.v * 10n ** BigInt(scale - d.s);
      if ((diff < 0n ? -diff : diff) * 100n >= 10n ** BigInt(scale)) e("BR-CO-10", "Line net differs from quantity x unit price", `${p}.lineNet`);
    }
    const c = l.vatCategory;
    if (c === "S" && !(l.vatRate > 0)) e("BR-S-05", "Standard rated line (S) must have a VAT rate > 0; use Z for zero-rated", `${p}.vatRate`);
    if (ZERO_RATE_CATEGORIES.includes(c) && l.vatRate !== 0) {
      const id = { Z: "BR-Z-05", E: "BR-E-05", AE: "BR-AE-05", K: "BR-IC-05", G: "BR-G-05" }[c as "Z"];
      e(id, `VAT category ${c} requires a VAT rate of 0 (and tax amount 0), got ${l.vatRate}`, `${p}.vatRate`);
    }
    if (l.unitPrice < 0) e("BR-27", "Item net price must not be negative; use typeCode 381 with a positive price for credits", `${p}.unitPrice`);
    if ((c === "S" || c === "Z") && (!blank(l.exemptionReason) || !blank(l.exemptionReasonCode)))
      e(c === "S" ? "BR-S-10" : "BR-Z-10", `VAT category ${c} must not carry an exemption reason or code`, `${p}.exemptionReason`);
    if (c === "O" && l.vatRate !== 0) e("BR-O-05", "VAT category O must not carry a VAT rate", `${p}.vatRate`);
  });

  // EN 16931 allows only one VAT breakdown row per exempt category, so reasons must agree within it.
  for (const c of REASON_CATEGORIES) {
    const combos = new Set(inv.lines.filter(l => l.vatCategory === c)
      .map(l => `${l.exemptionReason?.trim() ?? ""}|${l.exemptionReasonCode?.trim() ?? ""}`));
    if (combos.size > 1) e(`BR-${c === "K" ? "IC" : c}-08`, `Lines in VAT category ${c} must share one exemption reason and code (one breakdown row per category)`, "lines[].exemptionReason");
  }

  // Exemption reason / code per breakdown row (BT-120 / BT-121).
  for (const g of computeBreakdown(inv)) {
    if (REASON_CATEGORIES.includes(g.category) && blank(g.exemptionReason) && blank(g.exemptionReasonCode)) {
      const id = { E: "BR-E-10", AE: "BR-AE-10", K: "BR-IC-10", G: "BR-G-10", O: "BR-O-10" }[g.category as "E"];
      e(id, `VAT category ${g.category} needs an exemption reason (BT-120) or reason code (BT-121)`, "lines[].exemptionReason");
    }
  }

  // Seller / buyer identification per category.
  const s = inv.seller, b = inv.buyer;
  if (s) {
    if ((["S", "Z", "E"] as VatCategory[]).some((c) => cats.has(c)) && !sellerIdentified(s))
      e("BR-S-02", "Seller VAT identifier (BT-31) or tax registration (BT-32) is required for categories S, Z, E", "seller.vatId");
    if (cats.has("AE") && !sellerIdentified(s)) e("BR-AE-02", "Reverse charge needs the seller VAT id or tax registration", "seller.vatId");
    if (cats.has("AE") && blank(b?.vatId) && blank(b?.legalId)) e("BR-AE-02", "Reverse charge needs the buyer VAT id or legal registration id", "buyer.vatId");
    if (cats.has("K") && blank(s.vatId)) e("BR-IC-02", "Intra-community supply needs the seller VAT id", "seller.vatId");
    if (cats.has("K") && blank(b?.vatId)) e("BR-IC-02", "Intra-community supply needs the buyer VAT id", "buyer.vatId");
    if (cats.has("G") && blank(s.vatId)) e("BR-G-02", "Export outside the EU needs the seller VAT id", "seller.vatId");
  }
  // BR-CO-26: seller identifier, legal registration id and/or VAT id (the VAT id is dropped from the output for category O).
  if (s && blank(s.legalId) && (blank(s.vatId) || cats.has("O"))) e("BR-CO-26", "Seller needs a legal registration id (legalId) or a VAT id (vatId; not written for category O)", "seller.legalId");
  if (cats.has("K") && blank(inv.deliveryCountry)) e("BR-IC-12", "Intra-community supply needs the deliver-to country (deliveryCountry, BT-80)", "deliveryCountry");
  if (cats.has("O")) {
    if (cats.size > 1) e("BR-O-11", "Category O (not subject to VAT) must not be combined with other VAT categories", "lines");
    if (!blank(s?.vatId)) w("BR-O-02", "Seller VAT id is omitted from the output for category O", "seller.vatId");
    if (!blank(b?.vatId)) w("BR-O-02", "Buyer VAT id is omitted from the output for category O", "buyer.vatId");
  }

  const tooBig = tooLarge(inv);
  if (tooBig) { e("MODEL", tooBig, "totals"); return out; }
  if (inv.totals) {
    const c = computeTotals(inv);
    const t = inv.totals;
    // EN 16931 BR-CO-10, -13 and -15 are equalities of declared amounts with two decimals: compared in whole cents, no tolerance, on exact
    // decimals (KoSIT and Mustang refuse a one-cent difference; binary float noise must not decide it either way).
    const rows = computeBreakdown(inv);
    const lineNet = inv.lines.reduce((sum, l) => sum + lineCents(l), 0n);
    const taxTotal = rows.reduce((sum, g) => sum + cents(dec(g.tax)), 0n);
    if (!sameCents(t.lineNet, lineNet)) e("BR-CO-10", `Sum of line nets ${c.lineNet} != ${t.lineNet}`, "totals.lineNet");
    if (!sameCents(t.taxBasis, lineNet)) e("BR-CO-13", `Tax basis ${c.taxBasis} != ${t.taxBasis}`, "totals.taxBasis");
    // BR-CO-17 lets the tax of a standard-rated row differ from basis x rate within rounding: at most one cent (a half cent rounded the other way).
    // BR-Z-09, BR-E-09 and the like make the tax of every other row 0. The kit sees only the sum of the rows (BR-CO-14), so the sum may differ from
    // the computed one by one cent for every standard-rated row and by nothing for the rest. The sums are exact: BR-CO-15 grand = basis + tax.
    const band = BigInt(rows.filter((g) => g.category === "S" && g.rate !== 0).length);
    const off = cents(dec(t.taxTotal)) - taxTotal;
    // Within the tolerance a different tax is only a warning, and only together with a grand total that follows it (a lone tax figure is a mistake).
    const followed = sameCents(t.grandTotal, cents(dec(t.taxBasis)) + cents(dec(t.taxTotal)));
    if (off !== 0n) {
      const within = (off < 0n ? -off : off) <= band && followed;
      const message = `Tax total ${c.taxTotal} != ${t.taxTotal}`;
      if (within) w("BR-CO-14", `${message} (within the BR-CO-17 tolerance: validators accept it, the kit computes half up)`, "totals.taxTotal");
      else e("BR-CO-14", message, "totals.taxTotal");
    }
    if (!sameCents(t.grandTotal, cents(dec(t.taxBasis)) + cents(dec(t.taxTotal)))) e("BR-CO-15", `Grand total ${fromCents(cents(dec(t.taxBasis)) + cents(dec(t.taxTotal)))} != ${t.grandTotal}`, "totals.grandTotal");
  }
  return out;
}

/** check() plus the rules of one output profile. For "xrechnung": BR-DE-1/2/3/4/5/6/7/8/9/15 and the
 *  seller/buyer electronic address (PEPPOL-EN16931-R020/R010). The other profiles add nothing. */
export function checkProfile(inv: Invoice, profile: CiiProfile): Issue[] {
  if (!PROFILES.includes(profile)) throw new Error(`Unknown profile: ${String(profile)}`);
  const out = check(inv);
  if (profile !== "xrechnung" || out.some((i) => i.rule === "MODEL") || !inv.lines?.length) return out;
  const e = (rule: string, message: string, path?: string) => out.push({ rule, severity: "error", message, path });
  const s = inv.seller, b = inv.buyer;
  if (inv.lines.some((l) => l.vatCategory === "O")) e("BR-DE-14", "XRechnung requires a VAT rate (BT-119) in every breakdown, which category O cannot carry", "lines");
  if (blank(inv.buyerReference)) e("BR-DE-15", "Buyer reference (BT-10) is required", "buyerReference");
  if (!inv.paymentMeans || blank(inv.paymentMeans.code)) e("BR-DE-1", "Payment instructions (BG-16, paymentMeans) are required", "paymentMeans");
  else if (inv.paymentMeans.code === "58" && blank(inv.paymentMeans.iban)) e("BR-DE-23", "SEPA credit transfer (58) needs an IBAN", "paymentMeans.iban");
  if (!s?.contact || (blank(s.contact.name) && blank(s.contact.phone) && blank(s.contact.email))) e("BR-DE-2", "Seller contact (BG-6) is required", "seller.contact");
  else {
    if (blank(s.contact.name)) e("BR-DE-5", "Seller contact name (BT-41) is required", "seller.contact.name");
    if (blank(s.contact.phone)) e("BR-DE-6", "Seller contact phone (BT-42) is required", "seller.contact.phone");
    if (blank(s.contact.email)) e("BR-DE-7", "Seller contact email (BT-43) is required", "seller.contact.email");
  }
  if (blank(s?.address?.city)) e("BR-DE-3", "Seller city (BT-37) is required", "seller.address.city");
  if (blank(s?.address?.postalCode)) e("BR-DE-4", "Seller post code (BT-38) is required", "seller.address.postalCode");
  if (blank(b?.address?.city)) e("BR-DE-8", "Buyer city (BT-52) is required", "buyer.address.city");
  if (!blank(inv.deliveryCountry)) {
    if (blank(inv.deliveryCity)) e("BR-DE-10", "Deliver-to city (BT-77) is required when a deliver-to address is given", "deliveryCity");
    if (blank(inv.deliveryPostalCode)) e("BR-DE-11", "Deliver-to post code (BT-78) is required when a deliver-to address is given", "deliveryPostalCode");
  }
  if (blank(b?.address?.postalCode)) e("BR-DE-9", "Buyer post code (BT-53) is required", "buyer.address.postalCode");
  const ea = (p: Party | undefined) => (p?.electronicAddress && !blank(p.electronicAddress.id) && !blank(p.electronicAddress.scheme)) || !blank(p?.email);
  if (!ea(s)) e("PEPPOL-EN16931-R020", "Seller electronic address (BT-34: id + scheme) is required", "seller.electronicAddress");
  if (!ea(b)) e("PEPPOL-EN16931-R010", "Buyer electronic address (BT-49: id + scheme) is required", "buyer.electronicAddress");
  return out;
}
