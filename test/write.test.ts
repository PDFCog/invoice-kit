import { describe, it, expect } from "vitest";
import { writeCii, escapeXml, GUIDELINE_IDS, computeTotals, type Invoice } from "../src/index.js";

const base = (): Invoice => ({
  number: "INV-1", issueDate: "2026-01-15", currency: "EUR",
  seller: { name: "Acme GmbH", vatId: "DE123456789", address: { country: "DE", city: "Berlin", postalCode: "10115", street: "Main 1" } },
  buyer: { name: "Buyer SAS", address: { country: "FR" } },
  lines: [{ id: "1", name: "Widget", quantity: 3, unitPrice: 10, vatCategory: "S", vatRate: 19 }],
});

describe("writeCii", () => {
  it("emits XML prolog, root and namespaces", () => {
    const x = writeCii(base(), "factur-x-en16931");
    expect(x.startsWith('<?xml version="1.0" encoding="UTF-8"?>')).toBe(true);
    expect(x).toContain("<rsm:CrossIndustryInvoice");
    expect(x).toContain('xmlns:rsm="urn:un:unece:uncefact:data:standard:CrossIndustryInvoice:100"');
  });
  it("uses correct guideline IDs per profile", () => {
    expect(writeCii(base(), "factur-x-en16931")).toContain("<ram:ID>urn:cen.eu:en16931:2017</ram:ID>");
    expect(writeCii(base(), "zugferd-en16931")).toContain("<ram:ID>urn:cen.eu:en16931:2017</ram:ID>");
    const i = base(); i.buyerReference = "04011000-12345-34";
    expect(writeCii(i, "xrechnung")).toContain("<ram:ID>urn:cen.eu:en16931:2017#compliant#urn:xeinkauf.de:kosit:xrechnung_3.0</ram:ID>");
    expect(GUIDELINE_IDS.xrechnung).toBe("urn:cen.eu:en16931:2017#compliant#urn:xeinkauf.de:kosit:xrechnung_3.0");
  });
  it("golden snippets: header, line, totals", () => {
    const x = writeCii(base(), "factur-x-en16931");
    expect(x).toContain('<ram:TypeCode>380</ram:TypeCode>');
    expect(x).toContain('<udt:DateTimeString format="102">20260115</udt:DateTimeString>');
    expect(x).toContain("<ram:LineID>1</ram:LineID>");
    expect(x).toContain('<ram:BilledQuantity unitCode="C62">3</ram:BilledQuantity>');
    expect(x).toContain("<ram:ChargeAmount>10</ram:ChargeAmount>");
    expect(x).toContain("<ram:LineTotalAmount>30.00</ram:LineTotalAmount>");
    expect(x).toContain("<ram:TaxBasisTotalAmount>30.00</ram:TaxBasisTotalAmount>");
    expect(x).toContain('<ram:TaxTotalAmount currencyID="EUR">5.70</ram:TaxTotalAmount>');
    expect(x).toContain("<ram:GrandTotalAmount>35.70</ram:GrandTotalAmount>");
    expect(x).toContain("<ram:DuePayableAmount>35.70</ram:DuePayableAmount>");
    expect(x).toContain('<ram:ID schemeID="VA">DE123456789</ram:ID>');
    expect(x).toContain("<ram:CountryID>DE</ram:CountryID>");
  });
  it("uses provided totals instead of computing", () => {
    const i = base(); i.totals = { lineNet: 30, taxBasis: 30, taxTotal: 5.7, grandTotal: 35.7, due: 10 };
    expect(writeCii(i, "zugferd-en16931")).toContain("<ram:DuePayableAmount>10.00</ram:DuePayableAmount>");
  });
  it("escapes XML in text fields and strips control chars", () => {
    const i = base(); i.number = "A&B<1>"; i.lines[0].name = `Tom & "Jerry's" <x>\u0001`;
    const x = writeCii(i, "factur-x-en16931");
    expect(x).toContain("<ram:ID>A&amp;B&lt;1&gt;</ram:ID>");
    expect(x).toContain("Tom &amp; &quot;Jerry&apos;s&quot; &lt;x&gt;</ram:Name>");
    expect(x).not.toContain("\u0001");
    expect(escapeXml("<&>")).toBe("&lt;&amp;&gt;");
  });
  it("groups ApplicableTradeTax by category and rate (multi-VAT)", () => {
    const i = base();
    i.lines = [
      { id: "1", name: "A", quantity: 1, unitPrice: 100, vatCategory: "S", vatRate: 19 },
      { id: "2", name: "B", quantity: 2, unitPrice: 50, vatCategory: "S", vatRate: 19 },
      { id: "3", name: "C", quantity: 1, unitPrice: 40, vatCategory: "S", vatRate: 7 },
      { id: "4", name: "D", quantity: 1, unitPrice: 25, vatCategory: "Z", vatRate: 0 },
    ];
    const x = writeCii(i, "factur-x-en16931");
    const header = x.split("<ram:ApplicableHeaderTradeSettlement>")[1];
    const headerTaxes = header.match(/<ram:ApplicableTradeTax>.*?<\/ram:ApplicableTradeTax>/g)!;
    expect(headerTaxes).toHaveLength(3);
    expect(headerTaxes[0]).toBe("<ram:ApplicableTradeTax><ram:CalculatedAmount>38.00</ram:CalculatedAmount><ram:TypeCode>VAT</ram:TypeCode><ram:BasisAmount>200.00</ram:BasisAmount><ram:CategoryCode>S</ram:CategoryCode><ram:RateApplicablePercent>19</ram:RateApplicablePercent></ram:ApplicableTradeTax>");
    expect(headerTaxes[1]).toContain("<ram:CalculatedAmount>2.80</ram:CalculatedAmount>");
    expect(headerTaxes[2]).toContain("<ram:CategoryCode>Z</ram:CategoryCode>");
    const t = computeTotals(i);
    expect(x).toContain(`<ram:TaxTotalAmount currencyID="EUR">${t.taxTotal.toFixed(2)}</ram:TaxTotalAmount>`);
  });
  it("writes credit note type code 381", () => {
    const i = base(); i.typeCode = "381";
    expect(writeCii(i, "factur-x-en16931")).toContain("<ram:TypeCode>381</ram:TypeCode>");
  });
  it("XRechnung without BuyerReference throws; blank also throws", () => {
    expect(() => writeCii(base(), "xrechnung")).toThrow(/buyerReference/);
    const i = base(); i.buyerReference = "  ";
    expect(() => writeCii(i, "xrechnung")).toThrow(/buyerReference/);
  });
  it("XRechnung with BuyerReference emits it before the seller", () => {
    const i = base(); i.buyerReference = "REF-9";
    const x = writeCii(i, "xrechnung");
    expect(x).toContain("<ram:BuyerReference>REF-9</ram:BuyerReference>");
    expect(x.indexOf("BuyerReference")).toBeLessThan(x.indexOf("SellerTradeParty"));
  });
  it("emits payment means and due date when present", () => {
    const i = base(); i.dueDate = "2026-02-14"; i.paymentMeans = { code: "58", iban: "DE89370400440532013000", bic: "COBADEFFXXX" };
    const x = writeCii(i, "factur-x-en16931");
    expect(x).toContain("<ram:TypeCode>58</ram:TypeCode>");
    expect(x).toContain("<ram:IBANID>DE89370400440532013000</ram:IBANID>");
    expect(x).toContain("<ram:BICID>COBADEFFXXX</ram:BICID>");
    expect(x).toContain('format="102">20260214<');
  });
  it("omits rate for category O and honors unitCode", () => {
    const i = base(); i.lines = [{ id: "1", name: "X", quantity: 1.5, unitCode: "HUR", unitPrice: 20, vatCategory: "O", vatRate: 0 }];
    const x = writeCii(i, "factur-x-en16931");
    expect(x).not.toContain("RateApplicablePercent");
    expect(x).toContain('<ram:BilledQuantity unitCode="HUR">1.5</ram:BilledQuantity>');
  });
  it("throws on unknown profile", () => {
    expect(() => writeCii(base(), "nope" as never)).toThrow(/Unknown profile/);
  });
});

describe("writeCii: tax categories, XRechnung, delivery", () => {
  const settle = (x: string) => x.split("<ram:ApplicableHeaderTradeSettlement>")[1];
  const headerTaxes = (x: string) => settle(x).match(/<ram:ApplicableTradeTax>.*?<\/ram:ApplicableTradeTax>/g)!;
  it("emits ExemptionReason / ExemptionReasonCode in schema order", () => {
    const i = base(); i.lines = [{ id: "1", name: "x", quantity: 1, unitPrice: 100, vatCategory: "E", vatRate: 0, exemptionReason: "Steuerfrei & so", exemptionReasonCode: "VATEX-EU-132" }];
    const t = headerTaxes(writeCii(i, "factur-x-en16931"));
    expect(t).toEqual(["<ram:ApplicableTradeTax><ram:CalculatedAmount>0.00</ram:CalculatedAmount><ram:TypeCode>VAT</ram:TypeCode><ram:ExemptionReason>Steuerfrei &amp; so</ram:ExemptionReason><ram:BasisAmount>100.00</ram:BasisAmount><ram:CategoryCode>E</ram:CategoryCode><ram:ExemptionReasonCode>VATEX-EU-132</ram:ExemptionReasonCode><ram:RateApplicablePercent>0</ram:RateApplicablePercent></ram:ApplicableTradeTax>"]);
  });
  it("groups rows by category + rate + reason and keeps tax 0 for non-S categories", () => {
    const i = base();
    i.lines = [
      { id: "1", name: "a", quantity: 1, unitPrice: 10, vatCategory: "E", vatRate: 0, exemptionReason: "A" },
      { id: "2", name: "b", quantity: 1, unitPrice: 20, vatCategory: "E", vatRate: 0, exemptionReason: "B" },
      { id: "3", name: "c", quantity: 1, unitPrice: 30, vatCategory: "E", vatRate: 0, exemptionReason: "A" },
    ];
    const x = writeCii(i, "factur-x-en16931");
    expect(headerTaxes(x)).toHaveLength(2);
    expect(headerTaxes(x)[0]).toContain("<ram:BasisAmount>40.00</ram:BasisAmount>");
    expect(x).toContain('<ram:TaxTotalAmount currencyID="EUR">0.00</ram:TaxTotalAmount>');
  });
  it("derives written totals from the breakdown, ignoring disagreeing inv.totals", () => {
    const i = base(); i.totals = { lineNet: 1, taxBasis: 1, taxTotal: 1, grandTotal: 1, due: 7 };
    const x = writeCii(i, "factur-x-en16931");
    expect(x).toContain("<ram:TaxBasisTotalAmount>30.00</ram:TaxBasisTotalAmount>");
    expect(x).toContain("<ram:GrandTotalAmount>35.70</ram:GrandTotalAmount>");
    expect(x).toContain('<ram:TaxTotalAmount currencyID="EUR">5.70</ram:TaxTotalAmount>');
    expect(x).toContain("<ram:DuePayableAmount>7.00</ram:DuePayableAmount>");
  });
  it("category O omits seller and buyer VAT registration and the rate", () => {
    const i = base(); i.buyer.vatId = "FR1";
    i.lines = [{ id: "1", name: "x", quantity: 1, unitPrice: 5, vatCategory: "O", vatRate: 0, exemptionReason: "Not subject to VAT" }];
    const x = writeCii(i, "factur-x-en16931");
    expect(x).not.toContain('schemeID="VA"');
    expect(x).not.toContain("RateApplicablePercent");
  });
  it("always writes a delivery date (default: issue date) and optional ship-to country", () => {
    let x = writeCii(base(), "factur-x-en16931");
    expect(x).toContain('<ram:ActualDeliverySupplyChainEvent><ram:OccurrenceDateTime><udt:DateTimeString format="102">20260115</udt:DateTimeString>');
    expect(x).not.toContain("<ram:ApplicableHeaderTradeDelivery/>");
    expect(x).not.toContain("ShipToTradeParty");
    const i = base(); i.deliveryDate = "2026-01-10"; i.deliveryCountry = "FR"; i.deliveryCity = "Paris"; i.deliveryPostalCode = "75001";
    x = writeCii(i, "factur-x-en16931");
    expect(x).toContain('format="102">20260110<');
    expect(x).toContain("<ram:ShipToTradeParty><ram:PostalTradeAddress><ram:PostcodeCode>75001</ram:PostcodeCode><ram:CityName>Paris</ram:CityName><ram:CountryID>FR</ram:CountryID>");
  });
  it("emits the Peppol business process only for xrechnung", () => {
    const i = base(); i.buyerReference = "R";
    const pid = "<ram:BusinessProcessSpecifiedDocumentContextParameter><ram:ID>urn:fdc:peppol.eu:2017:poid:billing:01:1.0</ram:ID>";
    const x = writeCii(i, "xrechnung");
    expect(x).toContain(pid);
    expect(x.indexOf("BusinessProcess")).toBeLessThan(x.indexOf("GuidelineSpecified"));
    expect(writeCii(i, "factur-x-en16931")).not.toContain("BusinessProcess");
  });
  it("emits seller contact and electronic address", () => {
    const i = base();
    i.seller.contact = { name: "Erika", phone: "+49 30 1", email: "e@a.example" };
    i.seller.electronicAddress = { id: "e@a.example", scheme: "EM" };
    i.buyer.electronicAddress = { id: "0088:123", scheme: "0088" };
    const x = writeCii(i, "factur-x-en16931");
    expect(x).toContain("<ram:DefinedTradeContact><ram:PersonName>Erika</ram:PersonName><ram:TelephoneUniversalCommunication><ram:CompleteNumber>+49 30 1</ram:CompleteNumber></ram:TelephoneUniversalCommunication><ram:EmailURIUniversalCommunication><ram:URIID>e@a.example</ram:URIID></ram:EmailURIUniversalCommunication></ram:DefinedTradeContact>");
    expect(x).toContain('<ram:URIID schemeID="EM">e@a.example</ram:URIID>');
    expect(x).toContain('<ram:URIID schemeID="0088">0088:123</ram:URIID>');
  });
});
