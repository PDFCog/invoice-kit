import { XMLParser, XMLValidator } from "fast-xml-parser";
import type { Invoice, InvoiceLine, Party } from "./model.js";

/** Parse a UN/CEFACT CII (Factur-X / ZUGFeRD / XRechnung CII) document into the Invoice model.
 *  Throws Error on malformed XML or when the root is not a CrossIndustryInvoice. Reads the v1 core subset only. */
type N = any; // parsed XML node (namespace prefixes stripped)
const arr = (x: N): N[] => (x === undefined || x === null ? [] : Array.isArray(x) ? x : [x]);
const txt = (x: N): string | undefined => {
  if (x === undefined || x === null) return undefined;
  const v = typeof x === "object" ? x["#text"] : x;
  return v === undefined ? undefined : String(v).trim();
};
/** The text of an element as XML sees it: only the four XML whitespace characters are trimmed (a no-break space is not whitespace to xs:decimal). */
const raw = (x: N): string | undefined => {
  if (x === undefined || x === null) return undefined;
  const v = typeof x === "object" ? x["#text"] ?? "" : x;
  return String(v).replace(/^[ \t\r\n]+|[ \t\r\n]+$/g, "");
};
const num = (x: N, name = ""): number | undefined => {
  const t = raw(x);
  if (t === undefined) return undefined;
  if (t === "") { if (name) throw new Error(`CII: ${name} is empty`); return undefined; }
  // An XML decimal (xs:decimal): digits with an optional sign and point. Not hex ("0x10"), an exponent ("1.6e1"), "Infinity", a thousands separator or a no-break space.
  if (!/^[+-]?(\d+(\.\d*)?|\.\d+)$/.test(t)) throw new Error(`CII: invalid number "${t}"`);
  const n = Number(t);
  if (!Number.isFinite(n)) throw new Error(`CII: invalid number "${t}"`);
  return n;
};
/** CII format 102 (YYYYMMDD) -> YYYY-MM-DD; passes through already-ISO dates. */
const date = (x: N): string | undefined => {
  const t = txt(x?.DateTimeString ?? x);
  if (!t) return undefined;
  if (/^\d{8}$/.test(t)) return `${t.slice(0, 4)}-${t.slice(4, 6)}-${t.slice(6, 8)}`;
  return t;
};

function party(p: N): Party {
  const regs = arr(p?.SpecifiedTaxRegistration);
  const byScheme = (s: string) => txt(regs.find((r) => r?.ID?.["@_schemeID"] === s)?.ID);
  const a = p?.PostalTradeAddress ?? {};
  const out: Party = {
    name: txt(p?.Name) ?? "",
    address: { country: txt(a.CountryID) ?? "" },
  };
  if (txt(a.LineOne)) out.address.street = txt(a.LineOne);
  if (txt(a.CityName)) out.address.city = txt(a.CityName);
  if (txt(a.PostcodeCode)) out.address.postalCode = txt(a.PostcodeCode);
  const vat = byScheme("VA"), fc = byScheme("FC");
  if (vat) out.vatId = vat;
  if (fc) out.taxRegistration = fc;
  const uri = arr(p?.URIUniversalCommunication)[0]?.URIID;
  const uriId = txt(uri);
  const uriScheme = typeof uri === "object" ? uri?.["@_schemeID"] : undefined;
  if (uriId) {
    if (!uriScheme || uriScheme === "EM") out.email = uriId;
    else out.electronicAddress = { id: uriId, scheme: String(uriScheme) };
  }
  const tc = arr(p?.DefinedTradeContact)[0];
  if (tc) {
    const contact: NonNullable<Party["contact"]> = {};
    const cn = txt(tc.PersonName), cp = txt(tc.TelephoneUniversalCommunication?.CompleteNumber), ce = txt(tc.EmailURIUniversalCommunication?.URIID);
    if (cn) contact.name = cn;
    if (cp) contact.phone = cp;
    if (ce) contact.email = ce;
    if (Object.keys(contact).length) out.contact = contact;
  }
  const legal = txt(p?.SpecifiedLegalOrganization?.ID);
  if (legal) out.legalId = legal;
  return out;
}

export function readCii(xml: string): Invoice {
  if (typeof xml !== "string") throw new Error("The invoice XML must be a string");
  const valid = XMLValidator.validate(xml);
  if (valid !== true) throw new Error(`Malformed XML: ${valid.err.msg} (line ${valid.err.line})`);
  const doc: N = new XMLParser({
    ignoreAttributes: false,
    attributeNamePrefix: "@_",
    removeNSPrefix: true,
    parseTagValue: false, // keep IDs like "001" as strings
    parseAttributeValue: false,
    trimValues: false, // the reader decides what is whitespace: txt() trims text, num() only XML whitespace (a no-break space is not)
    processEntities: true,
  }).parse(xml);
  const root = doc?.CrossIndustryInvoice;
  if (!root) throw new Error("Not a CII document: missing CrossIndustryInvoice root");

  const hdr = root.ExchangedDocument ?? {};
  const tx = root.SupplyChainTradeTransaction;
  if (!tx) throw new Error("CII: missing SupplyChainTradeTransaction");
  const agr = tx.ApplicableHeaderTradeAgreement ?? {};
  const set = tx.ApplicableHeaderTradeSettlement ?? {};

  const headerTaxes = arr(set.ApplicableTradeTax);
  const lines: InvoiceLine[] = arr(tx.IncludedSupplyChainTradeLineItem).map((li) => {
    const qty = li.SpecifiedLineTradeDelivery?.BilledQuantity;
    const tax = arr(li.SpecifiedLineTradeSettlement?.ApplicableTradeTax)[0] ?? {};
    const line: InvoiceLine = {
      id: txt(li.AssociatedDocumentLineDocument?.LineID) ?? "",
      name: txt(li.SpecifiedTradeProduct?.Name) ?? "",
      quantity: num(qty) ?? 0,
      unitPrice: num(li.SpecifiedLineTradeAgreement?.NetPriceProductTradePrice?.ChargeAmount) ?? 0,
      vatCategory: (txt(tax.CategoryCode) ?? "S") as InvoiceLine["vatCategory"],
      vatRate: num(tax.RateApplicablePercent) ?? 0,
    };
    // Exemption reason lives on the header VAT breakdown row with the same category + rate.
    const row = headerTaxes.find((t) => txt(t.CategoryCode) === line.vatCategory && (num(t.RateApplicablePercent) ?? 0) === line.vatRate
      && (txt(t.ExemptionReason) || txt(t.ExemptionReasonCode)));
    if (row && txt(row.ExemptionReason)) line.exemptionReason = txt(row.ExemptionReason);
    if (row && txt(row.ExemptionReasonCode)) line.exemptionReasonCode = txt(row.ExemptionReasonCode);
    const unit = typeof qty === "object" ? qty?.["@_unitCode"] : undefined;
    if (unit) line.unitCode = unit;
    const ln = num(li.SpecifiedLineTradeSettlement?.SpecifiedTradeSettlementLineMonetarySummation?.LineTotalAmount, "LineTotalAmount");
    if (ln !== undefined) line.lineNet = ln;
    return line;
  });

  const inv: Invoice = {
    number: txt(hdr.ID) ?? "",
    issueDate: date(hdr.IssueDateTime) ?? "",
    currency: txt(set.InvoiceCurrencyCode) ?? "",
    seller: party(agr.SellerTradeParty),
    buyer: party(agr.BuyerTradeParty),
    lines,
  };
  const type = txt(hdr.TypeCode);
  if (type) inv.typeCode = type as Invoice["typeCode"];
  else (inv as { typeCodeMissing?: boolean }).typeCodeMissing = true;
  const br = txt(agr.BuyerReference);
  if (br) inv.buyerReference = br;
  const dd = date(tx.ApplicableHeaderTradeDelivery?.ActualDeliverySupplyChainEvent?.OccurrenceDateTime);
  if (dd) inv.deliveryDate = dd;
  const da = tx.ApplicableHeaderTradeDelivery?.ShipToTradeParty?.PostalTradeAddress;
  if (txt(da?.CountryID)) inv.deliveryCountry = txt(da.CountryID);
  if (txt(da?.CityName)) inv.deliveryCity = txt(da.CityName);
  if (txt(da?.PostcodeCode)) inv.deliveryPostalCode = txt(da.PostcodeCode);
  const due = date(arr(set.SpecifiedTradePaymentTerms)[0]?.DueDateDateTime);
  if (due) inv.dueDate = due;

  const pm = arr(set.SpecifiedTradeSettlementPaymentMeans)[0];
  if (pm) {
    const code = txt(pm.TypeCode);
    if (code) {
      inv.paymentMeans = { code };
      const iban = txt(pm.PayeePartyCreditorFinancialAccount?.IBANID);
      const bic = txt(pm.PayeeSpecifiedCreditorFinancialInstitution?.BICID);
      if (iban) inv.paymentMeans.iban = iban;
      if (bic) inv.paymentMeans.bic = bic;
    }
  }

  const s = set.SpecifiedTradeSettlementHeaderMonetarySummation;
  if (s) {
    const lineNet = num(s.LineTotalAmount, "LineTotalAmount"), taxBasis = num(s.TaxBasisTotalAmount, "TaxBasisTotalAmount"),
      taxTotal = num(s.TaxTotalAmount, "TaxTotalAmount"), grandTotal = num(s.GrandTotalAmount, "GrandTotalAmount"), dueAmt = num(s.DuePayableAmount, "DuePayableAmount");
    if (lineNet !== undefined && taxBasis !== undefined && taxTotal !== undefined && grandTotal !== undefined) {
      inv.totals = { lineNet, taxBasis, taxTotal, grandTotal };
      const rows = headerTaxes.filter((t) => num(t.CalculatedAmount) !== undefined && num(t.BasisAmount) !== undefined).map((t) => {
        const row: NonNullable<Invoice["totals"]>["rows"] extends (infer R)[] | undefined ? R : never = { category: (txt(t.CategoryCode) ?? "S") as InvoiceLine["vatCategory"], rate: num(t.RateApplicablePercent) ?? 0, basis: num(t.BasisAmount)!, tax: num(t.CalculatedAmount)! };
        if (txt(t.ExemptionReason)) row.exemptionReason = txt(t.ExemptionReason);
        if (txt(t.ExemptionReasonCode)) row.exemptionReasonCode = txt(t.ExemptionReasonCode);
        return row;
      });
      inv.totals.rows = rows; // a file with no row at all is refused by check() (BR-CO-18)
      if (dueAmt !== undefined) inv.totals.due = dueAmt;
    }
  }
  return inv;
}
