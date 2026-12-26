import type { CiiProfile, Invoice, InvoiceLine, Party } from "./model.js";
import { assertWritable, lineNetOf, writtenFigures } from "./check.js";
import { cents, dec, fromCents, plain } from "./decimal.js";

export type { CiiProfile } from "./model.js";

export const XRECHNUNG_PROCESS_ID = "urn:fdc:peppol.eu:2017:poid:billing:01:1.0";

export const GUIDELINE_IDS: Record<CiiProfile, string> = {
  "factur-x-en16931": "urn:cen.eu:en16931:2017",
  "zugferd-en16931": "urn:cen.eu:en16931:2017",
  xrechnung: "urn:cen.eu:en16931:2017#compliant#urn:xeinkauf.de:kosit:xrechnung_3.0",
};

const amt = (n: number) => {
  const text = fromCents(cents(dec(n))).toFixed(2);
  if (!/^-?\d+\.\d\d$/.test(text) || Math.abs(n) > 1e12) throw new Error(`Invalid invoice: ${n} cannot be written as an amount`); // never an exponent form
  return text;
};
/** Quantity and price exactly as given (trimmed, never an exponent form), so that a file always validates against what was declared. */
const num = (n: number) => {
  const t = plain(n, Infinity);
  if (t === null) throw new Error(`Invalid invoice: ${n} cannot be written as a number`);
  return t;
};

export function escapeXml(s: string): string {
  return s
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "")
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&apos;");
}
const date = (d: string) => `<udt:DateTimeString format="102">${escapeXml(d.replace(/-/g, ""))}</udt:DateTimeString>`;
const noRate = (c: string) => c === "O";

function party(tag: string, p: Party, seller: boolean, omitVat: boolean): string {
  const a = p.address;
  const out: string[] = [`<ram:${tag}>`, `<ram:Name>${escapeXml(p.name)}</ram:Name>`];
  if (p.legalId) out.push(`<ram:SpecifiedLegalOrganization><ram:ID>${escapeXml(p.legalId)}</ram:ID></ram:SpecifiedLegalOrganization>`);
  const c = p.contact;
  if (c && (c.name || c.phone || c.email)) {
    out.push("<ram:DefinedTradeContact>");
    if (c.name) out.push(`<ram:PersonName>${escapeXml(c.name)}</ram:PersonName>`);
    if (c.phone) out.push(`<ram:TelephoneUniversalCommunication><ram:CompleteNumber>${escapeXml(c.phone)}</ram:CompleteNumber></ram:TelephoneUniversalCommunication>`);
    if (c.email) out.push(`<ram:EmailURIUniversalCommunication><ram:URIID>${escapeXml(c.email)}</ram:URIID></ram:EmailURIUniversalCommunication>`);
    out.push("</ram:DefinedTradeContact>");
  }
  out.push("<ram:PostalTradeAddress>");
  if (a.postalCode) out.push(`<ram:PostcodeCode>${escapeXml(a.postalCode)}</ram:PostcodeCode>`);
  if (a.street) out.push(`<ram:LineOne>${escapeXml(a.street)}</ram:LineOne>`);
  if (a.city) out.push(`<ram:CityName>${escapeXml(a.city)}</ram:CityName>`);
  out.push(`<ram:CountryID>${escapeXml(a.country)}</ram:CountryID>`, "</ram:PostalTradeAddress>");
  const ea = p.electronicAddress ?? (p.email ? { id: p.email, scheme: "EM" } : undefined);
  if (ea) out.push(`<ram:URIUniversalCommunication><ram:URIID schemeID="${escapeXml(ea.scheme)}">${escapeXml(ea.id)}</ram:URIID></ram:URIUniversalCommunication>`);
  if (seller && p.taxRegistration) out.push(`<ram:SpecifiedTaxRegistration><ram:ID schemeID="FC">${escapeXml(p.taxRegistration)}</ram:ID></ram:SpecifiedTaxRegistration>`);
  if (p.vatId && !omitVat) out.push(`<ram:SpecifiedTaxRegistration><ram:ID schemeID="VA">${escapeXml(p.vatId)}</ram:ID></ram:SpecifiedTaxRegistration>`);
  out.push(`</ram:${tag}>`);
  return out.join("");
}

function tradeTax(o: { calc?: string; basis?: string; cat: string; rate: number; reason?: string; reasonCode?: string }): string {
  return (
    (o.calc !== undefined ? `<ram:CalculatedAmount>${o.calc}</ram:CalculatedAmount>` : "") +
    `<ram:TypeCode>VAT</ram:TypeCode>` +
    (o.reason ? `<ram:ExemptionReason>${escapeXml(o.reason)}</ram:ExemptionReason>` : "") +
    (o.basis !== undefined ? `<ram:BasisAmount>${o.basis}</ram:BasisAmount>` : "") +
    `<ram:CategoryCode>${escapeXml(o.cat)}</ram:CategoryCode>` +
    (o.reasonCode ? `<ram:ExemptionReasonCode>${escapeXml(o.reasonCode)}</ram:ExemptionReasonCode>` : "") +
    (noRate(o.cat) ? "" : `<ram:RateApplicablePercent>${num(o.rate)}</ram:RateApplicablePercent>`)
  );
}

export function writeCii(inv: Invoice, profile: CiiProfile): string {
  const guideline = GUIDELINE_IDS[profile];
  if (!guideline) throw new Error(`Unknown profile: ${String(profile)}`);
  assertWritable(inv);
  if (profile === "xrechnung" && !inv.buyerReference?.trim()) {
    throw new Error("XRechnung requires buyerReference (BT-10)");
  }
  // The VAT rows and the header come from one set of figures: the computed ones, or the caller's own tax total and grand total when they are within
  // the BR-CO-17 tolerance (see writtenFigures). `due` may be supplied.
  const { rows: breakdown, totals } = writtenFigures(inv);
  const due = inv.totals?.due ?? totals.grandTotal;
  const cur = escapeXml(inv.currency);
  // BR-O-02: with category O the seller (and buyer) VAT id must not be present.
  const omitVat = inv.lines.some((l) => l.vatCategory === "O");

  const lines = inv.lines.map((l) => `<ram:IncludedSupplyChainTradeLineItem>` +
    `<ram:AssociatedDocumentLineDocument><ram:LineID>${escapeXml(l.id)}</ram:LineID></ram:AssociatedDocumentLineDocument>` +
    `<ram:SpecifiedTradeProduct><ram:Name>${escapeXml(l.name)}</ram:Name></ram:SpecifiedTradeProduct>` +
    `<ram:SpecifiedLineTradeAgreement><ram:NetPriceProductTradePrice><ram:ChargeAmount>${num(l.unitPrice)}</ram:ChargeAmount></ram:NetPriceProductTradePrice></ram:SpecifiedLineTradeAgreement>` +
    `<ram:SpecifiedLineTradeDelivery><ram:BilledQuantity unitCode="${escapeXml(l.unitCode ?? "C62")}">${num(l.quantity)}</ram:BilledQuantity></ram:SpecifiedLineTradeDelivery>` +
    `<ram:SpecifiedLineTradeSettlement><ram:ApplicableTradeTax>${tradeTax({ cat: l.vatCategory, rate: l.vatRate })}</ram:ApplicableTradeTax>` +
    `<ram:SpecifiedTradeSettlementLineMonetarySummation><ram:LineTotalAmount>${amt(lineNetOf(l))}</ram:LineTotalAmount></ram:SpecifiedTradeSettlementLineMonetarySummation></ram:SpecifiedLineTradeSettlement>` +
    `</ram:IncludedSupplyChainTradeLineItem>`).join("");

  const taxes = breakdown.map((g) =>
    `<ram:ApplicableTradeTax>${tradeTax({ calc: amt(g.tax), basis: amt(g.basis), cat: g.category, rate: g.rate, reason: g.exemptionReason, reasonCode: g.exemptionReasonCode })}</ram:ApplicableTradeTax>`).join("");

  const pm = inv.paymentMeans;
  const payment = pm
    ? `<ram:SpecifiedTradeSettlementPaymentMeans><ram:TypeCode>${escapeXml(pm.code)}</ram:TypeCode>` +
      (pm.iban ? `<ram:PayeePartyCreditorFinancialAccount><ram:IBANID>${escapeXml(pm.iban)}</ram:IBANID></ram:PayeePartyCreditorFinancialAccount>` : "") +
      (pm.bic ? `<ram:PayeeSpecifiedCreditorFinancialInstitution><ram:BICID>${escapeXml(pm.bic)}</ram:BICID></ram:PayeeSpecifiedCreditorFinancialInstitution>` : "") +
      `</ram:SpecifiedTradeSettlementPaymentMeans>`
    : "";
  const delivery = `<ram:ApplicableHeaderTradeDelivery>` +
    (inv.deliveryCountry ? `<ram:ShipToTradeParty><ram:PostalTradeAddress>${inv.deliveryPostalCode ? `<ram:PostcodeCode>${escapeXml(inv.deliveryPostalCode)}</ram:PostcodeCode>` : ""}${inv.deliveryCity ? `<ram:CityName>${escapeXml(inv.deliveryCity)}</ram:CityName>` : ""}<ram:CountryID>${escapeXml(inv.deliveryCountry)}</ram:CountryID></ram:PostalTradeAddress></ram:ShipToTradeParty>` : "") +
    `<ram:ActualDeliverySupplyChainEvent><ram:OccurrenceDateTime>${date(inv.deliveryDate ?? inv.issueDate)}</ram:OccurrenceDateTime></ram:ActualDeliverySupplyChainEvent>` +
    `</ram:ApplicableHeaderTradeDelivery>`;
  const terms = inv.dueDate ? `<ram:SpecifiedTradePaymentTerms><ram:DueDateDateTime>${date(inv.dueDate)}</ram:DueDateDateTime></ram:SpecifiedTradePaymentTerms>` : "";

  return `<?xml version="1.0" encoding="UTF-8"?>\n` +
    `<rsm:CrossIndustryInvoice xmlns:rsm="urn:un:unece:uncefact:data:standard:CrossIndustryInvoice:100" ` +
    `xmlns:ram="urn:un:unece:uncefact:data:standard:ReusableAggregateBusinessInformationEntity:100" ` +
    `xmlns:udt="urn:un:unece:uncefact:data:standard:UnqualifiedDataType:100">` +
    `<rsm:ExchangedDocumentContext>${profile === "xrechnung" ? `<ram:BusinessProcessSpecifiedDocumentContextParameter><ram:ID>${XRECHNUNG_PROCESS_ID}</ram:ID></ram:BusinessProcessSpecifiedDocumentContextParameter>` : ""}<ram:GuidelineSpecifiedDocumentContextParameter><ram:ID>${escapeXml(guideline)}</ram:ID></ram:GuidelineSpecifiedDocumentContextParameter></rsm:ExchangedDocumentContext>` +
    `<rsm:ExchangedDocument><ram:ID>${escapeXml(inv.number)}</ram:ID><ram:TypeCode>${inv.typeCode === undefined || inv.typeCode === null || String(inv.typeCode).trim() === "" ? "380" : String(inv.typeCode).trim()}</ram:TypeCode>` +
    `<ram:IssueDateTime>${date(inv.issueDate)}</ram:IssueDateTime></rsm:ExchangedDocument>` +
    `<rsm:SupplyChainTradeTransaction>${lines}` +
    `<ram:ApplicableHeaderTradeAgreement>` +
    (inv.buyerReference ? `<ram:BuyerReference>${escapeXml(inv.buyerReference)}</ram:BuyerReference>` : "") +
    party("SellerTradeParty", inv.seller, true, omitVat) + party("BuyerTradeParty", inv.buyer, false, omitVat) +
    `</ram:ApplicableHeaderTradeAgreement>${delivery}` +
    `<ram:ApplicableHeaderTradeSettlement><ram:InvoiceCurrencyCode>${cur}</ram:InvoiceCurrencyCode>${payment}${taxes}${terms}` +
    `<ram:SpecifiedTradeSettlementHeaderMonetarySummation>` +
    `<ram:LineTotalAmount>${amt(totals.lineNet)}</ram:LineTotalAmount>` +
    `<ram:TaxBasisTotalAmount>${amt(totals.taxBasis)}</ram:TaxBasisTotalAmount>` +
    `<ram:TaxTotalAmount currencyID="${cur}">${amt(totals.taxTotal)}</ram:TaxTotalAmount>` +
    `<ram:GrandTotalAmount>${amt(totals.grandTotal)}</ram:GrandTotalAmount>` +
    `<ram:DuePayableAmount>${amt(due)}</ram:DuePayableAmount>` +
    `</ram:SpecifiedTradeSettlementHeaderMonetarySummation></ram:ApplicableHeaderTradeSettlement>` +
    `</rsm:SupplyChainTradeTransaction></rsm:CrossIndustryInvoice>\n`;
}
