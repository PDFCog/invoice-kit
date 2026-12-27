import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import {
  writeUbl, readUbl, readInvoiceXml, detectSyntax, ublProfileOf, writeInvoice, writeCii, check, checkProfile, isCreditNote,
  UBL_CUSTOMIZATION_IDS, type Invoice, type UblProfile,
} from "../src/index.js";

const fixture = (f: string): Invoice => JSON.parse(readFileSync(new URL(`./fixtures/${f}`, import.meta.url), "utf8"));
const fixtures = readdirSync(new URL("./fixtures/", import.meta.url)).filter((f) => f.endsWith(".json"));
const errs = (inv: Invoice, profile?: UblProfile) => (profile ? checkProfile(inv, profile) : check(inv)).filter((i) => i.severity === "error").map((i) => i.rule).sort();
const base = (): Invoice => ({
  number: "INV-1", issueDate: "2026-01-15", dueDate: "2026-02-14", currency: "EUR",
  seller: { name: "Acme GmbH", vatId: "DE123456789", address: { country: "DE", city: "Berlin", postalCode: "10115", street: "Main 1" } },
  buyer: { name: "Buyer SAS", address: { country: "FR" } },
  lines: [{ id: "1", name: "Widget", quantity: 3, unitPrice: 10, vatCategory: "S", vatRate: 19 }],
});
const PROFILES: UblProfile[] = ["ubl-en16931", "xrechnung-ubl", "peppol-bis-billing"];

describe("writeUbl", () => {
  it("writes a UBL 2.1 Invoice with the profile's CustomizationID and ProfileID", () => {
    const i = base(); i.buyerReference = "04011000-12345-34";
    const x = writeUbl(i, { profile: "ubl-en16931" });
    expect(x.startsWith('<?xml version="1.0" encoding="UTF-8"?>\n<Invoice xmlns="urn:oasis:names:specification:ubl:schema:xsd:Invoice-2"')).toBe(true);
    expect(x).toContain("<cbc:CustomizationID>urn:cen.eu:en16931:2017</cbc:CustomizationID>");
    expect(x).not.toContain("<cbc:ProfileID>");
    const xr = writeUbl(i, { profile: "xrechnung-ubl" });
    expect(xr).toContain("<cbc:CustomizationID>urn:cen.eu:en16931:2017#compliant#urn:xeinkauf.de:kosit:xrechnung_3.0</cbc:CustomizationID>");
    expect(xr).toContain("<cbc:ProfileID>urn:fdc:peppol.eu:2017:poacc:billing:01:1.0</cbc:ProfileID>");
    expect(writeUbl(i, "peppol-bis-billing")).toContain("<cbc:CustomizationID>urn:cen.eu:en16931:2017#compliant#urn:fdc:peppol.eu:2017:poacc:billing:3.0</cbc:CustomizationID>");
  });
  it("golden snippets: header, party, tax, totals, line", () => {
    const x = writeUbl(base());
    for (const s of [
      "<cbc:ID>INV-1</cbc:ID><cbc:IssueDate>2026-01-15</cbc:IssueDate><cbc:DueDate>2026-02-14</cbc:DueDate><cbc:InvoiceTypeCode>380</cbc:InvoiceTypeCode><cbc:DocumentCurrencyCode>EUR</cbc:DocumentCurrencyCode>",
      "<cac:PartyTaxScheme><cbc:CompanyID>DE123456789</cbc:CompanyID><cac:TaxScheme><cbc:ID>VAT</cbc:ID></cac:TaxScheme></cac:PartyTaxScheme>",
      "<cac:PartyLegalEntity><cbc:RegistrationName>Acme GmbH</cbc:RegistrationName></cac:PartyLegalEntity>",
      '<cac:TaxTotal><cbc:TaxAmount currencyID="EUR">5.70</cbc:TaxAmount><cac:TaxSubtotal><cbc:TaxableAmount currencyID="EUR">30.00</cbc:TaxableAmount><cbc:TaxAmount currencyID="EUR">5.70</cbc:TaxAmount><cac:TaxCategory><cbc:ID>S</cbc:ID><cbc:Percent>19</cbc:Percent>',
      '<cbc:LineExtensionAmount currencyID="EUR">30.00</cbc:LineExtensionAmount><cbc:TaxExclusiveAmount currencyID="EUR">30.00</cbc:TaxExclusiveAmount><cbc:TaxInclusiveAmount currencyID="EUR">35.70</cbc:TaxInclusiveAmount><cbc:PayableAmount currencyID="EUR">35.70</cbc:PayableAmount>',
      '<cbc:InvoicedQuantity unitCode="C62">3</cbc:InvoicedQuantity>',
      '<cac:Price><cbc:PriceAmount currencyID="EUR">10</cbc:PriceAmount></cac:Price>',
    ]) expect(x).toContain(s);
  });
  it("states the same figures as writeCii (half-cent VAT, declared rows, credit notes)", () => {
    for (const f of fixtures) {
      const inv = fixture(f);
      if (errs(inv).length) continue;
      const u = readUbl(writeUbl(inv)), c = readInvoiceXml(writeCii(inv, "factur-x-en16931")).invoice;
      expect(u.totals, f).toEqual(c.totals);
      expect(u.lines.map((l) => l.lineNet), f).toEqual(c.lines.map((l) => l.lineNet));
    }
  });
  it("writes a CreditNote for credit note type codes", () => {
    const i = base(); i.typeCode = "381"; i.paymentMeans = { code: "58", iban: "DE02120300000000202051", bic: "BYLADEM1001" };
    expect(isCreditNote(i)).toBe(true);
    const x = writeUbl(i);
    expect(x).toContain('<CreditNote xmlns="urn:oasis:names:specification:ubl:schema:xsd:CreditNote-2"');
    expect(x).toContain("<cbc:CreditNoteTypeCode>381</cbc:CreditNoteTypeCode>");
    expect(x).toContain('<cbc:CreditedQuantity unitCode="C62">3</cbc:CreditedQuantity>');
    expect(x).not.toContain("<cbc:DueDate>");
    expect(x).toContain("<cbc:PaymentMeansCode>58</cbc:PaymentMeansCode><cbc:PaymentDueDate>2026-02-14</cbc:PaymentDueDate>");
    const back = readUbl(x);
    expect(back.typeCode).toBe("381");
    expect(back.dueDate).toBe("2026-02-14");
    expect(back.paymentMeans).toEqual(i.paymentMeans);
  });
  it("refuses what UBL cannot state instead of dropping it", () => {
    const i = base(); i.typeCode = "381";
    expect(() => writeUbl(i)).toThrow(/due date/);
    const j = base(); j.paymentMeans = { code: "58", bic: "BYLADEM1001" };
    expect(() => writeUbl(j)).toThrow(/iban/);
    const k = base(); expect(() => writeUbl(k, { profile: "xrechnung-ubl" })).toThrow(/buyerReference/);
    expect(() => writeUbl(base(), { profile: "zugferd" as UblProfile })).toThrow(/Unknown UBL profile/);
    const bad = base(); (bad.lines[0] as { quantity: unknown }).quantity = Number.NaN;
    expect(() => writeUbl(bad)).toThrow(/Invalid invoice/);
  });
  it("escapes text and omits the VAT ids for category O (BR-O-02)", () => {
    const i = base(); i.number = "A&B<1>"; i.lines = [{ id: "1", name: 'Tom & "J"', quantity: 1, unitPrice: 5, vatCategory: "O", vatRate: 0, exemptionReason: "Not subject" }];
    i.seller.legalId = "HRB 1";
    const x = writeUbl(i);
    expect(x).toContain("<cbc:ID>A&amp;B&lt;1&gt;</cbc:ID>");
    expect(x).toContain("<cbc:Name>Tom &amp; &quot;J&quot;</cbc:Name>");
    expect(x).not.toContain("DE123456789");
    expect(x).toContain("<cac:TaxCategory><cbc:ID>O</cbc:ID><cbc:TaxExemptionReason>Not subject</cbc:TaxExemptionReason>");
  });
});

describe("readUbl round trip", () => {
  it("write -> read -> check gives the same result for every fixture and UBL profile", () => {
    let n = 0;
    for (const f of fixtures) {
      const inv = fixture(f);
      if (errs(inv).length) continue;
      for (const p of PROFILES) {
        if (errs(inv, p).length) continue;
        if (isCreditNote(inv) && inv.dueDate && !inv.paymentMeans?.code) continue;
        const xml = writeUbl(inv, { profile: p });
        const back = readUbl(xml);
        expect(errs(back, p), `${f} ${p}`).toEqual([]);
        expect(back.lines.length, f).toBe(inv.lines.length);
        expect(writeUbl(back, { profile: p }), `${f} ${p} rewrite`).toBe(xml);
        expect(ublProfileOf(xml)).toBe(p);
        n++;
      }
    }
    expect(n).toBeGreaterThan(50);
  });
  it("keeps parties, contacts, endpoints, delivery and exemption reasons", () => {
    const inv = fixture("full.json");
    const back = readUbl(writeUbl(inv, { profile: "ubl-en16931" }));
    const cii = readInvoiceXml(writeCii(inv, "factur-x-en16931")).invoice; // an "EM" endpoint is read back as email, as readCii() does
    expect(back.seller).toEqual(cii.seller);
    expect(back.buyer).toEqual(cii.buyer);
    expect(back.number).toBe(inv.number);
    expect(back.buyerReference).toBe(inv.buyerReference);
    expect(back.paymentMeans).toEqual(inv.paymentMeans);
    const ex = fixture("exemption-e.json");
    expect(readUbl(writeUbl(ex)).lines[0]!.exemptionReason).toBe(ex.lines[0]!.exemptionReason);
  });
  it("refuses malformed XML, a non-UBL root and bad numbers", () => {
    expect(() => readUbl("<Invoice>")).toThrow(/Malformed XML/);
    expect(() => readUbl("<Order/>")).toThrow(/Not a UBL document/);
    const x = writeUbl(base()).replace(">30.00</cbc:LineExtensionAmount><cac:Item>", ">3e1</cbc:LineExtensionAmount><cac:Item>");
    expect(() => readUbl(x)).toThrow(/invalid number/);
  });
});

describe("syntax detection and writeInvoice", () => {
  it("detects CII and UBL by the root element", () => {
    expect(detectSyntax(writeUbl(base()))).toBe("ubl");
    expect(detectSyntax(writeCii(base(), "factur-x-en16931"))).toBe("cii");
    expect(detectSyntax("<?xml version=\"1.0\"?><!-- Invoice --><ubl:CreditNote xmlns:ubl=\"x\"/>")).toBe("ubl");
    expect(detectSyntax("<html/>")).toBe(null);
    expect(() => readInvoiceXml("<html/>")).toThrow(/Not an e-invoice/);
    expect(readInvoiceXml(writeUbl(base())).syntax).toBe("ubl");
  });
  it("writeInvoice dispatches by profile", () => {
    const i = base(); i.buyerReference = "R1";
    expect(writeInvoice(i, "xrechnung-ubl")).toContain(UBL_CUSTOMIZATION_IDS["xrechnung-ubl"]);
    expect(writeInvoice(i, "factur-x-en16931")).toContain("<rsm:CrossIndustryInvoice");
    expect(() => writeInvoice(i, "nope" as UblProfile)).toThrow(/Unknown profile/);
  });
  it("checkProfile: xrechnung-ubl has the BR-DE rules, peppol-bis-billing needs endpoints and a buyer reference", () => {
    expect(errs(base(), "xrechnung-ubl")).toEqual(errs(base(), "xrechnung" as UblProfile));
    expect(errs(base(), "xrechnung-ubl")).toContain("BR-DE-15");
    expect(errs(base(), "peppol-bis-billing")).toEqual(["PEPPOL-EN16931-R003", "PEPPOL-EN16931-R010", "PEPPOL-EN16931-R020"]);
    expect(errs(base(), "ubl-en16931")).toEqual([]);
  });
});
