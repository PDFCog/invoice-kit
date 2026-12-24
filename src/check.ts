import type { CiiProfile, Invoice, InvoiceLine, Party, VatCategory } from "./model.js";
export interface Issue { rule: string; severity: "error" | "warning"; message: string; path?: string }
const r2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
const lineNetOf = (l: InvoiceLine) => l.lineNet ?? r2(l.quantity * l.unitPrice);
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
  const groups = new Map<string, TaxBreakdownRow>();
  for (const l of inv.lines) {
    const rate = NO_RATE(l.vatCategory) ? 0 : l.vatRate;
    const reason = l.exemptionReason?.trim() || undefined;
    const code = l.exemptionReasonCode?.trim() || undefined;
    const k = JSON.stringify([l.vatCategory, rate, reason ?? "", code ?? ""]);
    const g = groups.get(k) ?? { category: l.vatCategory, rate, exemptionReason: reason, exemptionReasonCode: code, basis: 0, tax: 0 };
    g.basis += lineNetOf(l);
    groups.set(k, g);
  }
  const rows = [...groups.values()];
  for (const g of rows) {
    g.basis = r2(g.basis);
    g.tax = g.category === "S" ? r2(g.basis * g.rate / 100) : 0;
  }
  return rows;
}
export function computeTotals(inv: Invoice) {
  const rows = computeBreakdown(inv);
  const lineNet = r2(inv.lines.reduce((s, l) => s + lineNetOf(l), 0));
  const taxTotal = r2(rows.reduce((s, g) => s + g.tax, 0));
  return { lineNet, taxBasis: lineNet, taxTotal, grandTotal: r2(lineNet + taxTotal) };
}

const sellerIdentified = (p: Party) => !blank(p.vatId) || !blank(p.taxRegistration);

export function check(inv: Invoice): Issue[] {
  const out: Issue[] = [];
  const e = (rule: string, message: string, path?: string) => out.push({ rule, severity: "error", message, path });
  const w = (rule: string, message: string, path?: string) => out.push({ rule, severity: "warning", message, path });
  if (!inv.number) e("BR-2", "Invoice number is required", "number");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(inv.issueDate ?? "")) e("BR-3", "Issue date must be YYYY-MM-DD", "issueDate");
  if (!/^[A-Z]{3}$/.test(inv.currency ?? "")) e("BR-5", "Currency must be ISO 4217", "currency");
  if (!inv.seller?.name) e("BR-6", "Seller name is required", "seller.name");
  if (!inv.buyer?.name) e("BR-7", "Buyer name is required", "buyer.name");
  if (!inv.seller?.address?.country) e("BR-9", "Seller country is required", "seller.address.country");
  if (!inv.buyer?.address?.country) e("BR-11", "Buyer country is required", "buyer.address.country");
  if (inv.deliveryDate !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(inv.deliveryDate)) e("BR-IC-11", "Delivery date must be YYYY-MM-DD", "deliveryDate");
  if (inv.deliveryCountry !== undefined && !/^[A-Z]{2}$/.test(inv.deliveryCountry)) e("BT-80", "Delivery country must be ISO 3166-1 alpha-2", "deliveryCountry");
  if (!inv.lines?.length) { e("BR-16", "At least one invoice line is required", "lines"); return out; }

  const cats = new Set<VatCategory>();
  inv.lines.forEach((l, i) => {
    const p = `lines[${i}]`;
    cats.add(l.vatCategory);
    if (!l.name) e("BR-25", "Line item name is required", `${p}.name`);
    if (!(l.quantity > 0) && inv.typeCode !== "381") e("BR-22", "Line quantity must be > 0", `${p}.quantity`);
    if (l.lineNet !== undefined && Math.abs(l.lineNet - r2(l.quantity * l.unitPrice)) > 0.01)
      e("BR-CO-10", "Line net differs from quantity x unit price", `${p}.lineNet`);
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

  if (inv.totals) {
    const c = computeTotals(inv);
    const t = inv.totals;
    const bad = (a: number, x: number) => !(Math.abs(a - x) <= 0.01);
    if (bad(t.lineNet, c.lineNet)) e("BR-CO-10", `Sum of line nets ${c.lineNet} != ${t.lineNet}`, "totals.lineNet");
    if (bad(t.taxBasis, c.taxBasis)) e("BR-CO-13", `Tax basis ${c.taxBasis} != ${t.taxBasis}`, "totals.taxBasis");
    if (bad(t.taxTotal, c.taxTotal)) e("BR-CO-14", `Tax total ${c.taxTotal} != ${t.taxTotal}`, "totals.taxTotal");
    if (bad(t.grandTotal, c.grandTotal)) e("BR-CO-15", `Grand total ${c.grandTotal} != ${t.grandTotal}`, "totals.grandTotal");
  }
  return out;
}

/** check() plus the rules of one output profile. For "xrechnung": BR-DE-1/2/3/4/5/6/7/8/9/15 and the
 *  seller/buyer electronic address (PEPPOL-EN16931-R020/R010). The other profiles add nothing. */
export function checkProfile(inv: Invoice, profile: CiiProfile): Issue[] {
  const out = check(inv);
  if (profile !== "xrechnung") return out;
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
