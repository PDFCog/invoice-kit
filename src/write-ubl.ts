import type { CiiProfile, Invoice, Party, Profile, UblProfile } from "./model.js";
import { writeCii } from "./write.js";
import { assertWritable, lineNetOf, writtenFigures } from "./check.js";
import { amt, escapeXml, num } from "./format.js";

export type { UblProfile } from "./model.js";

/** CustomizationID (BT-24) per UBL profile. */
export const UBL_CUSTOMIZATION_IDS: Record<UblProfile, string> = {
  "ubl-en16931": "urn:cen.eu:en16931:2017",
  "xrechnung-ubl": "urn:cen.eu:en16931:2017#compliant#urn:xeinkauf.de:kosit:xrechnung_3.0",
  "peppol-bis-billing": "urn:cen.eu:en16931:2017#compliant#urn:fdc:peppol.eu:2017:poacc:billing:3.0",
};
/** ProfileID (BT-23, business process) per UBL profile; plain EN 16931 writes none. */
export const UBL_PROFILE_IDS: Record<UblProfile, string | undefined> = {
  "ubl-en16931": undefined,
  "xrechnung-ubl": "urn:fdc:peppol.eu:2017:poacc:billing:01:1.0",
  "peppol-bis-billing": "urn:fdc:peppol.eu:2017:poacc:billing:01:1.0",
};
export const UBL_PROFILES: readonly UblProfile[] = ["ubl-en16931", "xrechnung-ubl", "peppol-bis-billing"];
export const isUblProfile = (p: unknown): p is UblProfile => typeof p === "string" && (UBL_PROFILES as readonly string[]).includes(p);

/** Document type codes (UNTDID 1001) that are written as a UBL CreditNote instead of an Invoice. */
export const CREDIT_NOTE_TYPE_CODES: readonly string[] = ["81", "83", "261", "262", "296", "308", "381", "396", "420", "458", "532"];
const typeOf = (inv: Invoice): string =>
  inv.typeCode === undefined || inv.typeCode === null || String(inv.typeCode).trim() === "" ? "380" : String(inv.typeCode).trim();
/** True when writeUbl() writes this invoice as a UBL CreditNote. */
export const isCreditNote = (inv: Invoice): boolean => CREDIT_NOTE_TYPE_CODES.includes(typeOf(inv));

const NS_INVOICE = "urn:oasis:names:specification:ubl:schema:xsd:Invoice-2";
const NS_CREDIT = "urn:oasis:names:specification:ubl:schema:xsd:CreditNote-2";
const NS_CAC = "urn:oasis:names:specification:ubl:schema:xsd:CommonAggregateComponents-2";
const NS_CBC = "urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2";

const t = (tag: string, v: string | undefined, attrs = ""): string => (v === undefined || v === "" ? "" : `<cbc:${tag}${attrs}>${escapeXml(v)}</cbc:${tag}>`);
const noRate = (c: string) => c === "O";

function address(a: { street?: string; city?: string; postalCode?: string; country: string }): string {
  return t("StreetName", a.street) + t("CityName", a.city) + t("PostalZone", a.postalCode) +
    `<cac:Country>${t("IdentificationCode", a.country)}</cac:Country>`;
}

function party(tag: string, p: Party, seller: boolean, omitVat: boolean): string {
  const out: string[] = [`<cac:${tag}><cac:Party>`];
  const ea = p.electronicAddress ?? (p.email ? { id: p.email, scheme: "EM" } : undefined);
  if (ea) out.push(t("EndpointID", ea.id, ` schemeID="${escapeXml(ea.scheme)}"`));
  out.push(`<cac:PostalAddress>${address(p.address)}</cac:PostalAddress>`);
  if (p.vatId && !omitVat) out.push(`<cac:PartyTaxScheme>${t("CompanyID", p.vatId)}<cac:TaxScheme><cbc:ID>VAT</cbc:ID></cac:TaxScheme></cac:PartyTaxScheme>`);
  if (seller && p.taxRegistration) out.push(`<cac:PartyTaxScheme>${t("CompanyID", p.taxRegistration)}<cac:TaxScheme><cbc:ID>FC</cbc:ID></cac:TaxScheme></cac:PartyTaxScheme>`);
  out.push(`<cac:PartyLegalEntity>${t("RegistrationName", p.name)}${t("CompanyID", p.legalId)}</cac:PartyLegalEntity>`);
  const c = p.contact;
  if (c && (c.name || c.phone || c.email)) out.push(`<cac:Contact>${t("Name", c.name)}${t("Telephone", c.phone)}${t("ElectronicMail", c.email)}</cac:Contact>`);
  out.push(`</cac:Party></cac:${tag}>`);
  return out.join("");
}

function taxCategory(tag: string, o: { cat: string; rate: number; reason?: string; reasonCode?: string }): string {
  return `<cac:${tag}>${t("ID", o.cat)}` +
    (noRate(o.cat) ? "" : `<cbc:Percent>${num(o.rate)}</cbc:Percent>`) +
    t("TaxExemptionReasonCode", o.reasonCode) + t("TaxExemptionReason", o.reason) +
    `<cac:TaxScheme><cbc:ID>VAT</cbc:ID></cac:TaxScheme></cac:${tag}>`;
}

/**
 * Write the invoice as a UBL 2.1 document: an Invoice, or a CreditNote when the type code is a credit note (381 and the other
 * UNTDID 1001 credit codes, see CREDIT_NOTE_TYPE_CODES). Same model, the same figures and the same decimal rules as writeCii()
 * (writtenFigures: the VAT rows and the header come from one set of figures). Throws on an invoice with a shape problem.
 * For "xrechnung-ubl" a buyer reference (BT-10) is required, as for writeCii(inv, "xrechnung").
 */
export function writeUbl(inv: Invoice, opts: { profile: UblProfile } | UblProfile = { profile: "ubl-en16931" }): string {
  const profile = typeof opts === "string" ? opts : opts?.profile ?? "ubl-en16931";
  if (!isUblProfile(profile)) throw new Error(`Unknown UBL profile: ${String(profile)}`);
  assertWritable(inv);
  if (profile === "xrechnung-ubl" && !inv.buyerReference?.trim()) throw new Error("XRechnung requires buyerReference (BT-10)");
  const credit = isCreditNote(inv);
  const root = credit ? "CreditNote" : "Invoice";
  const lineTag = credit ? "CreditNoteLine" : "InvoiceLine";
  const qtyTag = credit ? "CreditedQuantity" : "InvoicedQuantity";
  const { rows, totals } = writtenFigures(inv);
  const due = inv.totals?.due ?? totals.grandTotal;
  const cur = escapeXml(inv.currency);
  const money = (tag: string, n: number) => `<cbc:${tag} currencyID="${cur}">${amt(n)}</cbc:${tag}>`;
  const omitVat = inv.lines.some((l) => l.vatCategory === "O"); // BR-O-02

  const pm = inv.paymentMeans;
  // UBL 2.1 has no header DueDate in a CreditNote: EN 16931 puts BT-9 there in PaymentMeans/PaymentDueDate.
  if (credit && inv.dueDate && !pm?.code) throw new Error("A UBL credit note states the due date (BT-9) in its payment instructions: give paymentMeans.code too");
  const payment = pm?.code
    ? `<cac:PaymentMeans>${t("PaymentMeansCode", pm.code)}${credit ? t("PaymentDueDate", inv.dueDate) : ""}` +
      (pm.iban ? `<cac:PayeeFinancialAccount>${t("ID", pm.iban)}${pm.bic ? `<cac:FinancialInstitutionBranch>${t("ID", pm.bic)}</cac:FinancialInstitutionBranch>` : ""}</cac:PayeeFinancialAccount>` : "") +
      `</cac:PaymentMeans>`
    : "";
  if (pm?.bic && !pm.iban) throw new Error("UBL states the BIC (BT-86) inside the payee account: give paymentMeans.iban too");
  const delivery = `<cac:Delivery>${t("ActualDeliveryDate", inv.deliveryDate ?? inv.issueDate)}` +
    (inv.deliveryCountry ? `<cac:DeliveryLocation><cac:Address>${t("CityName", inv.deliveryCity)}${t("PostalZone", inv.deliveryPostalCode)}<cac:Country>${t("IdentificationCode", inv.deliveryCountry)}</cac:Country></cac:Address></cac:DeliveryLocation>` : "") +
    `</cac:Delivery>`;
  const taxTotal = `<cac:TaxTotal>${money("TaxAmount", totals.taxTotal)}` +
    rows.map((g) => `<cac:TaxSubtotal>${money("TaxableAmount", g.basis)}${money("TaxAmount", g.tax)}` +
      taxCategory("TaxCategory", { cat: g.category, rate: g.rate, reason: g.exemptionReason, reasonCode: g.exemptionReasonCode }) + `</cac:TaxSubtotal>`).join("") +
    `</cac:TaxTotal>`;
  const monetary = `<cac:LegalMonetaryTotal>${money("LineExtensionAmount", totals.lineNet)}${money("TaxExclusiveAmount", totals.taxBasis)}` +
    `${money("TaxInclusiveAmount", totals.grandTotal)}${money("PayableAmount", due)}</cac:LegalMonetaryTotal>`;
  const lines = inv.lines.map((l) => `<cac:${lineTag}>${t("ID", l.id)}` +
    `<cbc:${qtyTag} unitCode="${escapeXml(l.unitCode ?? "C62")}">${num(l.quantity)}</cbc:${qtyTag}>` +
    money("LineExtensionAmount", lineNetOf(l)) +
    `<cac:Item>${t("Name", l.name)}${taxCategory("ClassifiedTaxCategory", { cat: l.vatCategory, rate: l.vatRate })}</cac:Item>` +
    `<cac:Price><cbc:PriceAmount currencyID="${cur}">${num(l.unitPrice)}</cbc:PriceAmount></cac:Price>` +
    `</cac:${lineTag}>`).join("");

  const profileId = UBL_PROFILE_IDS[profile];
  return `<?xml version="1.0" encoding="UTF-8"?>\n` +
    `<${root} xmlns="${credit ? NS_CREDIT : NS_INVOICE}" xmlns:cac="${NS_CAC}" xmlns:cbc="${NS_CBC}">` +
    t("CustomizationID", UBL_CUSTOMIZATION_IDS[profile]) + (profileId ? t("ProfileID", profileId) : "") +
    t("ID", inv.number) + t("IssueDate", inv.issueDate) + (credit ? "" : t("DueDate", inv.dueDate)) +
    t(credit ? "CreditNoteTypeCode" : "InvoiceTypeCode", typeOf(inv)) +
    t("DocumentCurrencyCode", inv.currency) + t("BuyerReference", inv.buyerReference) +
    party("AccountingSupplierParty", inv.seller, true, omitVat) + party("AccountingCustomerParty", inv.buyer, false, omitVat) +
    delivery + payment + taxTotal + monetary + lines +
    `</${root}>\n`;
}

/** Every output profile: the CII ones of writeCii() and the UBL ones of writeUbl(). */
export const ALL_PROFILES: readonly Profile[] = ["factur-x-en16931", "zugferd-en16931", "xrechnung", ...UBL_PROFILES];
/** The syntax a profile is written in. */
export const syntaxOfProfile = (p: Profile): "cii" | "ubl" => (isUblProfile(p) ? "ubl" : "cii");
/** Write the invoice in any profile: UBL profiles with writeUbl(), CII profiles with writeCii(). */
export function writeInvoice(inv: Invoice, profile: Profile): string {
  if (isUblProfile(profile)) return writeUbl(inv, { profile });
  if (!(ALL_PROFILES as readonly string[]).includes(profile)) throw new Error(`Unknown profile: ${String(profile)}`);
  return writeCii(inv, profile as CiiProfile);
}
