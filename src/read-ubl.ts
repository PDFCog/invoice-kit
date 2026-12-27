import { XMLParser, XMLValidator } from "fast-xml-parser";
import type { Invoice, InvoiceLine, Party, Profile } from "./model.js";
import { readCii } from "./read.js";
import { UBL_CUSTOMIZATION_IDS } from "./write-ubl.js";

type N = any; // parsed XML node (namespace prefixes stripped)
const arr = (x: N): N[] => (x === undefined || x === null ? [] : Array.isArray(x) ? x : [x]);
const txt = (x: N): string | undefined => {
  if (x === undefined || x === null) return undefined;
  const v = typeof x === "object" ? x["#text"] : x;
  return v === undefined ? undefined : String(v).trim();
};
const raw = (x: N): string | undefined => {
  if (x === undefined || x === null) return undefined;
  const v = typeof x === "object" ? x["#text"] ?? "" : x;
  return String(v).replace(/^[ \t\r\n]+|[ \t\r\n]+$/g, "");
};
/** An xs:decimal, as readCii() reads it: no hex, exponent, Infinity, separators or a no-break space. */
const num = (x: N, name = ""): number | undefined => {
  const v = raw(x);
  if (v === undefined) return undefined;
  if (v === "") { if (name) throw new Error(`UBL: ${name} is empty`); return undefined; }
  if (!/^[+-]?(\d+(\.\d*)?|\.\d+)$/.test(v)) throw new Error(`UBL: invalid number "${v}"`);
  const n = Number(v);
  if (!Number.isFinite(n)) throw new Error(`UBL: invalid number "${v}"`);
  return n;
};
const attr = (x: N, name: string): string | undefined => (typeof x === "object" && x !== null && x[`@_${name}`] !== undefined ? String(x[`@_${name}`]) : undefined);

function parse(xml: string): N {
  if (typeof xml !== "string") throw new Error("The invoice XML must be a string");
  const valid = XMLValidator.validate(xml);
  if (valid !== true) throw new Error(`Malformed XML: ${valid.err.msg} (line ${valid.err.line})`);
  return new XMLParser({
    ignoreAttributes: false, attributeNamePrefix: "@_", removeNSPrefix: true,
    parseTagValue: false, parseAttributeValue: false, trimValues: false, processEntities: true,
  }).parse(xml);
}

function party(wrapper: N): Party {
  const p = wrapper?.Party ?? {};
  const a = p.PostalAddress ?? {};
  const legal = arr(p.PartyLegalEntity)[0] ?? {};
  const out: Party = {
    name: txt(legal.RegistrationName) ?? txt(arr(p.PartyName)[0]?.Name) ?? "",
    address: { country: txt(a.Country?.IdentificationCode) ?? "" },
  };
  if (txt(a.StreetName)) out.address.street = txt(a.StreetName);
  if (txt(a.CityName)) out.address.city = txt(a.CityName);
  if (txt(a.PostalZone)) out.address.postalCode = txt(a.PostalZone);
  for (const ts of arr(p.PartyTaxScheme)) {
    const id = txt(ts?.CompanyID), scheme = txt(ts?.TaxScheme?.ID);
    if (!id) continue;
    if (scheme === "VAT") { if (!out.vatId) out.vatId = id; } else if (!out.taxRegistration) out.taxRegistration = id;
  }
  const lid = txt(legal.CompanyID);
  if (lid) out.legalId = lid;
  const ep = p.EndpointID, epId = txt(ep), epScheme = attr(ep, "schemeID");
  if (epId) {
    if (!epScheme || epScheme === "EM") out.email = epId;
    else out.electronicAddress = { id: epId, scheme: epScheme };
  }
  const c = arr(p.Contact)[0];
  if (c) {
    const contact: NonNullable<Party["contact"]> = {};
    if (txt(c.Name)) contact.name = txt(c.Name);
    if (txt(c.Telephone)) contact.phone = txt(c.Telephone);
    if (txt(c.ElectronicMail)) contact.email = txt(c.ElectronicMail);
    if (Object.keys(contact).length) out.contact = contact;
  }
  return out;
}

/** Parse a UBL 2.1 Invoice or CreditNote (EN 16931, XRechnung UBL, Peppol BIS Billing) into the Invoice model. Reads the same subset readCii() reads.
 *  Throws Error on malformed XML or when the root is neither Invoice nor CreditNote. */
export function readUbl(xml: string): Invoice {
  const doc = parse(xml);
  const credit = doc?.CreditNote !== undefined;
  const root = doc?.Invoice ?? doc?.CreditNote;
  if (!root || typeof root !== "object") throw new Error("Not a UBL document: missing Invoice or CreditNote root");
  const subtotals = arr(arr(root.TaxTotal)[0]?.TaxSubtotal);
  const lines: InvoiceLine[] = arr(credit ? root.CreditNoteLine : root.InvoiceLine).map((li) => {
    const qty = credit ? li.CreditedQuantity : li.InvoicedQuantity;
    const tc = arr(li.Item?.ClassifiedTaxCategory)[0] ?? {};
    const line: InvoiceLine = {
      id: txt(li.ID) ?? "",
      name: txt(li.Item?.Name) ?? "",
      quantity: num(qty) ?? 0,
      unitPrice: num(li.Price?.PriceAmount) ?? 0,
      vatCategory: (txt(tc.ID) ?? "S") as InvoiceLine["vatCategory"],
      vatRate: num(tc.Percent) ?? 0,
    };
    const row = subtotals.find((s) => txt(s.TaxCategory?.ID) === line.vatCategory && (num(s.TaxCategory?.Percent) ?? 0) === line.vatRate
      && (txt(s.TaxCategory?.TaxExemptionReason) || txt(s.TaxCategory?.TaxExemptionReasonCode)));
    if (row && txt(row.TaxCategory.TaxExemptionReason)) line.exemptionReason = txt(row.TaxCategory.TaxExemptionReason);
    if (row && txt(row.TaxCategory.TaxExemptionReasonCode)) line.exemptionReasonCode = txt(row.TaxCategory.TaxExemptionReasonCode);
    const unit = attr(qty, "unitCode");
    if (unit) line.unitCode = unit;
    const ln = num(li.LineExtensionAmount, "LineExtensionAmount");
    if (ln !== undefined) line.lineNet = ln;
    return line;
  });

  const inv: Invoice = {
    number: txt(root.ID) ?? "",
    issueDate: txt(root.IssueDate) ?? "",
    currency: txt(root.DocumentCurrencyCode) ?? "",
    seller: party(root.AccountingSupplierParty),
    buyer: party(root.AccountingCustomerParty),
    lines,
  };
  const type = txt(credit ? root.CreditNoteTypeCode : root.InvoiceTypeCode);
  if (type) inv.typeCode = type;
  else inv.typeCodeMissing = true;
  if (txt(root.BuyerReference)) inv.buyerReference = txt(root.BuyerReference);
  const del = arr(root.Delivery)[0];
  if (txt(del?.ActualDeliveryDate)) inv.deliveryDate = txt(del.ActualDeliveryDate);
  const da = del?.DeliveryLocation?.Address;
  if (txt(da?.Country?.IdentificationCode)) inv.deliveryCountry = txt(da.Country.IdentificationCode);
  if (txt(da?.CityName)) inv.deliveryCity = txt(da.CityName);
  if (txt(da?.PostalZone)) inv.deliveryPostalCode = txt(da.PostalZone);
  const pm = arr(root.PaymentMeans)[0];
  const due = txt(root.DueDate) ?? txt(pm?.PaymentDueDate);
  if (due) inv.dueDate = due;
  if (pm && txt(pm.PaymentMeansCode)) {
    inv.paymentMeans = { code: txt(pm.PaymentMeansCode)! };
    const acct = arr(pm.PayeeFinancialAccount)[0];
    if (txt(acct?.ID)) inv.paymentMeans.iban = txt(acct.ID);
    if (txt(acct?.FinancialInstitutionBranch?.ID)) inv.paymentMeans.bic = txt(acct.FinancialInstitutionBranch.ID);
  }

  const m = root.LegalMonetaryTotal;
  const tt = arr(root.TaxTotal)[0];
  if (m) {
    const lineNet = num(m.LineExtensionAmount, "LineExtensionAmount"), taxBasis = num(m.TaxExclusiveAmount, "TaxExclusiveAmount"),
      grandTotal = num(m.TaxInclusiveAmount, "TaxInclusiveAmount"), dueAmt = num(m.PayableAmount, "PayableAmount");
    const taxTotal = num(tt?.TaxAmount, "TaxAmount") ?? (lineNet !== undefined && subtotals.length === 0 ? 0 : undefined);
    if (lineNet !== undefined && taxBasis !== undefined && taxTotal !== undefined && grandTotal !== undefined) {
      inv.totals = { lineNet, taxBasis, taxTotal, grandTotal };
      inv.totals.rows = subtotals.filter((s) => num(s.TaxAmount) !== undefined && num(s.TaxableAmount) !== undefined).map((s) => {
        const row: NonNullable<NonNullable<Invoice["totals"]>["rows"]>[number] = {
          category: (txt(s.TaxCategory?.ID) ?? "S") as InvoiceLine["vatCategory"], rate: num(s.TaxCategory?.Percent) ?? 0,
          basis: num(s.TaxableAmount)!, tax: num(s.TaxAmount)!,
        };
        if (txt(s.TaxCategory?.TaxExemptionReason)) row.exemptionReason = txt(s.TaxCategory.TaxExemptionReason);
        if (txt(s.TaxCategory?.TaxExemptionReasonCode)) row.exemptionReasonCode = txt(s.TaxCategory.TaxExemptionReasonCode);
        return row;
      });
      if (dueAmt !== undefined) inv.totals.due = dueAmt;
    }
  }
  return inv;
}

export type InvoiceSyntax = "cii" | "ubl";
/** Which e-invoice syntax an XML text is: "cii" (CrossIndustryInvoice), "ubl" (UBL Invoice or CreditNote), or null for neither. Looks at the root element only. */
export function detectSyntax(xml: string): InvoiceSyntax | null {
  if (typeof xml !== "string") return null;
  const m = /<(?:[A-Za-z_][\w.-]*:)?(CrossIndustryInvoice|Invoice|CreditNote)[\s>/]/.exec(xml.replace(/<\?[\s\S]*?\?>|<!--[\s\S]*?-->/g, ""));
  if (!m) return null;
  return m[1] === "CrossIndustryInvoice" ? "cii" : "ubl";
}

/** The profile a UBL document declares in its CustomizationID, when it is one this kit writes. */
export function ublProfileOf(xml: string): Profile | undefined {
  const m = /<(?:cbc:)?CustomizationID[^>]*>\s*([^<]+?)\s*</.exec(xml);
  if (!m) return undefined;
  return (Object.entries(UBL_CUSTOMIZATION_IDS).find(([, id]) => id === m[1]) ?? [])[0] as Profile | undefined;
}

/** Read any e-invoice XML this kit understands (CII or UBL), with the syntax it was in. Throws when it is neither. */
export function readInvoiceXml(xml: string): { syntax: InvoiceSyntax; invoice: Invoice } {
  const syntax = detectSyntax(xml);
  if (syntax === "ubl") return { syntax, invoice: readUbl(xml) };
  if (syntax === "cii") return { syntax, invoice: readCii(xml) };
  throw new Error("Not an e-invoice: the root is neither a CII CrossIndustryInvoice nor a UBL Invoice or CreditNote");
}
