import { describe, it, expect } from "vitest";
import { readCii, writeCii, type Invoice } from "../src/index.js";

const XML = `<?xml version="1.0" encoding="UTF-8"?>
<rsm:CrossIndustryInvoice xmlns:rsm="urn:un:unece:uncefact:data:standard:CrossIndustryInvoice:100" xmlns:ram="urn:un:unece:uncefact:data:standard:ReusableAggregateBusinessInformationEntity:100" xmlns:udt="urn:un:unece:uncefact:data:standard:UnqualifiedDataType:100">
 <rsm:ExchangedDocument><ram:ID>INV-001</ram:ID><ram:TypeCode>380</ram:TypeCode>
  <ram:IssueDateTime><udt:DateTimeString format="102">20260115</udt:DateTimeString></ram:IssueDateTime></rsm:ExchangedDocument>
 <rsm:SupplyChainTradeTransaction>
  <ram:IncludedSupplyChainTradeLineItem>
   <ram:AssociatedDocumentLineDocument><ram:LineID>001</ram:LineID></ram:AssociatedDocumentLineDocument>
   <ram:SpecifiedTradeProduct><ram:Name>Widget &amp; Co</ram:Name></ram:SpecifiedTradeProduct>
   <ram:SpecifiedLineTradeAgreement><ram:NetPriceProductTradePrice><ram:ChargeAmount>10.00</ram:ChargeAmount></ram:NetPriceProductTradePrice></ram:SpecifiedLineTradeAgreement>
   <ram:SpecifiedLineTradeDelivery><ram:BilledQuantity unitCode="H87">3</ram:BilledQuantity></ram:SpecifiedLineTradeDelivery>
   <ram:SpecifiedLineTradeSettlement><ram:ApplicableTradeTax><ram:TypeCode>VAT</ram:TypeCode><ram:CategoryCode>S</ram:CategoryCode><ram:RateApplicablePercent>19</ram:RateApplicablePercent></ram:ApplicableTradeTax>
    <ram:SpecifiedTradeSettlementLineMonetarySummation><ram:LineTotalAmount>30.00</ram:LineTotalAmount></ram:SpecifiedTradeSettlementLineMonetarySummation></ram:SpecifiedLineTradeSettlement>
  </ram:IncludedSupplyChainTradeLineItem>
  <ram:ApplicableHeaderTradeAgreement><ram:BuyerReference>04011000-12345-34</ram:BuyerReference>
   <ram:SellerTradeParty><ram:Name>Acme GmbH</ram:Name><ram:SpecifiedLegalOrganization><ram:ID>HRB1</ram:ID></ram:SpecifiedLegalOrganization>
    <ram:PostalTradeAddress><ram:PostcodeCode>10115</ram:PostcodeCode><ram:LineOne>Main 1</ram:LineOne><ram:CityName>Berlin</ram:CityName><ram:CountryID>DE</ram:CountryID></ram:PostalTradeAddress>
    <ram:URIUniversalCommunication><ram:URIID schemeID="EM">a@acme.de</ram:URIID></ram:URIUniversalCommunication>
    <ram:SpecifiedTaxRegistration><ram:ID schemeID="VA">DE123456789</ram:ID></ram:SpecifiedTaxRegistration></ram:SellerTradeParty>
   <ram:BuyerTradeParty><ram:Name>Buyer SAS</ram:Name><ram:PostalTradeAddress><ram:CountryID>FR</ram:CountryID></ram:PostalTradeAddress></ram:BuyerTradeParty>
  </ram:ApplicableHeaderTradeAgreement>
  <ram:ApplicableHeaderTradeSettlement><ram:InvoiceCurrencyCode>EUR</ram:InvoiceCurrencyCode>
   <ram:SpecifiedTradeSettlementPaymentMeans><ram:TypeCode>58</ram:TypeCode><ram:PayeePartyCreditorFinancialAccount><ram:IBANID>DE02120300000000202051</ram:IBANID></ram:PayeePartyCreditorFinancialAccount></ram:SpecifiedTradeSettlementPaymentMeans>
   <ram:SpecifiedTradePaymentTerms><ram:DueDateDateTime><udt:DateTimeString format="102">20260214</udt:DateTimeString></ram:DueDateDateTime></ram:SpecifiedTradePaymentTerms>
   <ram:SpecifiedTradeSettlementHeaderMonetarySummation><ram:LineTotalAmount>30.00</ram:LineTotalAmount><ram:TaxBasisTotalAmount>30.00</ram:TaxBasisTotalAmount><ram:TaxTotalAmount currencyID="EUR">5.70</ram:TaxTotalAmount><ram:GrandTotalAmount>35.70</ram:GrandTotalAmount><ram:DuePayableAmount>35.70</ram:DuePayableAmount></ram:SpecifiedTradeSettlementHeaderMonetarySummation>
  </ram:ApplicableHeaderTradeSettlement>
 </rsm:SupplyChainTradeTransaction>
</rsm:CrossIndustryInvoice>`;

describe("readCii", () => {
  it("parses a CII document into the Invoice model", () => {
    const inv = readCii(XML);
    expect(inv.number).toBe("INV-001");
    expect(inv.typeCode).toBe("380");
    expect(inv.issueDate).toBe("2026-01-15");
    expect(inv.dueDate).toBe("2026-02-14");
    expect(inv.currency).toBe("EUR");
    expect(inv.buyerReference).toBe("04011000-12345-34");
    expect(inv.seller).toEqual({
      name: "Acme GmbH", vatId: "DE123456789", legalId: "HRB1", email: "a@acme.de",
      address: { street: "Main 1", city: "Berlin", postalCode: "10115", country: "DE" },
    });
    expect(inv.buyer).toEqual({ name: "Buyer SAS", address: { country: "FR" } });
    expect(inv.lines).toEqual([{ id: "001", name: "Widget & Co", quantity: 3, unitCode: "H87", unitPrice: 10, vatCategory: "S", vatRate: 19, lineNet: 30 }]);
    expect(inv.paymentMeans).toEqual({ code: "58", iban: "DE02120300000000202051" });
    expect(inv.totals).toEqual({ lineNet: 30, taxBasis: 30, taxTotal: 5.7, grandTotal: 35.7, due: 35.7, rows: [] });
  });

  it("roundtrips through writeCii", () => {
    const src: Invoice = {
      number: "RT-1", issueDate: "2026-03-01", currency: "EUR",
      seller: { name: "Seller", vatId: "DE1", address: { country: "DE", city: "Bonn" } },
      buyer: { name: "Buyer", address: { country: "AT" } },
      lines: [{ id: "1", name: "Thing", quantity: 2, unitPrice: 5, vatCategory: "S", vatRate: 20 }],
    };
    const back = readCii(writeCii(src, "factur-x-en16931"));
    expect(back.number).toBe("RT-1");
    expect(back.issueDate).toBe("2026-03-01");
    expect(back.seller.name).toBe("Seller");
    expect(back.buyer.address.country).toBe("AT");
    expect(back.lines[0]).toMatchObject({ id: "1", name: "Thing", quantity: 2, unitPrice: 5, vatRate: 20 });
  });

  it("throws on malformed XML", () => {
    expect(() => readCii("<a><b></a>")).toThrow(/Malformed XML/);
    expect(() => readCii("")).toThrow();
  });
  it("throws on non-CII XML", () => {
    expect(() => readCii("<Invoice/>")).toThrow(/CrossIndustryInvoice/);
  });
});

describe("readCii: new fields roundtrip", () => {
  it("roundtrips contact, electronic address, exemption reason, delivery", () => {
    const src: Invoice = {
      number: "RT-2", issueDate: "2026-03-01", currency: "EUR", buyerReference: "BR",
      deliveryDate: "2026-02-20", deliveryCountry: "FR", deliveryCity: "Paris", deliveryPostalCode: "75001",
      seller: { name: "S", vatId: "DE1", address: { country: "DE", city: "Bonn", postalCode: "53111" },
        contact: { name: "Erika", phone: "+49 1", email: "e@s.example" }, electronicAddress: { id: "0204:991-1", scheme: "0204" } },
      buyer: { name: "B", vatId: "FR1", address: { country: "FR", city: "Paris", postalCode: "75001" }, email: "b@b.example" },
      lines: [
        { id: "1", name: "Thing", quantity: 2, unitPrice: 5, vatCategory: "K", vatRate: 0, exemptionReason: "Intra-community supply", exemptionReasonCode: "VATEX-EU-IC" },
        { id: "2", name: "Std", quantity: 1, unitPrice: 5, vatCategory: "S", vatRate: 19 },
      ],
      paymentMeans: { code: "58", iban: "DE89370400440532013000" },
    };
    for (const profile of ["factur-x-en16931", "xrechnung"] as const) {
      const back = readCii(writeCii(src, profile));
      expect(back.seller.contact).toEqual(src.seller.contact);
      expect(back.seller.electronicAddress).toEqual(src.seller.electronicAddress);
      expect(back.buyer.email).toBe("b@b.example");
      expect(back.deliveryDate).toBe("2026-02-20");
      expect(back.deliveryCountry).toBe("FR");
      expect(back.deliveryCity).toBe("Paris");
      expect(back.deliveryPostalCode).toBe("75001");
      expect(back.lines[0]).toMatchObject({ vatCategory: "K", exemptionReason: "Intra-community supply", exemptionReasonCode: "VATEX-EU-IC" });
      expect(back.lines[1].exemptionReason).toBeUndefined();
    }
  });
  it("defaults deliveryDate to the issue date when none was given", () => {
    const back = readCii(writeCii({ number: "D", issueDate: "2026-03-01", currency: "EUR", seller: { name: "S", vatId: "DE1", address: { country: "DE" } }, buyer: { name: "B", address: { country: "DE" } },
      lines: [{ id: "1", name: "T", quantity: 1, unitPrice: 1, vatCategory: "S", vatRate: 19 }] }, "factur-x-en16931"));
    expect(back.deliveryDate).toBe("2026-03-01");
  });
});
