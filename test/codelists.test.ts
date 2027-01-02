import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { check, checkProfile, ibanOk, type Invoice } from "../src/index.js";
import { COUNTRY_CODES, CURRENCY_CODES, EAS_CODES, PAYMENT_MEANS_CODES, VAT_ID_PREFIXES } from "../src/codelists.js";

const xr = (): Invoice => JSON.parse(readFileSync(new URL("./fixtures/xrechnung.json", import.meta.url), "utf8"));
const rules = (inv: Invoice, profile?: "xrechnung" | "xrechnung-ubl" | "peppol-bis-billing") =>
  (profile ? checkProfile(inv, profile) : check(inv)).filter((i) => i.severity === "error").map((i) => i.rule);

describe("code lists of EN 16931 (what the official validators refuse, check() refuses too)", () => {
  it("the fixture itself is clean", () => expect(rules(xr(), "xrechnung")).toEqual([]));

  it("BR-CL-04: currency must be in ISO 4217 as the standard lists it", () => {
    for (const bad of ["ABC", "BGN", "ANG", "EUX"]) { const i = xr(); i.currency = bad; expect(rules(i), bad).toContain("BR-CL-04"); }
    for (const ok of ["EUR", "USD", "CHF", "XCG", "PLN"]) { const i = xr(); i.currency = ok; expect(rules(i), ok).toEqual([]); }
    const i = xr(); i.currency = "eur"; expect(rules(i)).toContain("BR-5");
  });

  it("BR-CL-14: seller and buyer country must be an ISO 3166-1 alpha-2 code in capitals", () => {
    for (const bad of ["XX", "de", "Germany", "UK", "ZZ", " DE"]) {
      for (const role of ["seller", "buyer"] as const) { const i = xr(); i[role].address.country = bad; expect(rules(i), `${role} ${bad}`).toContain("BR-CL-14"); }
    }
    for (const ok of ["DE", "FR", "GB", "XI", "1A", "GR"]) { const i = xr(); i.buyer.address.country = ok; expect(rules(i), ok).toEqual([]); }
  });

  it("BR-CL-15: delivery country must be a known code", () => {
    const i = xr(); i.deliveryCountry = "QQ"; expect(rules(i)).toContain("BR-CL-15");
    const j = xr(); j.deliveryCountry = "deu"; expect(rules(j)).toContain("BT-80");
    const k = xr(); k.deliveryCountry = "AT"; expect(rules(k)).toEqual([]);
  });

  it("BR-CL-25: electronic address scheme must be in the EAS list", () => {
    for (const bad of ["9999", "em", "EMAIL", "9958"]) { const i = xr(); i.seller.electronicAddress = { id: "a@b.de", scheme: bad }; expect(rules(i), bad).toContain("BR-CL-25"); }
    for (const ok of ["EM", "0204", "9930", "0088"]) { const i = xr(); i.buyer.electronicAddress = { id: "x", scheme: ok }; expect(rules(i), ok).toEqual([]); }
  });

  it("BR-CL-16 and BR-61: payment means code is from UNTDID 4461, and a credit transfer names its account", () => {
    for (const bad of ["999", "ABC", "058"]) { const i = xr(); i.paymentMeans = { code: bad }; expect(rules(i), bad).toContain("BR-CL-16"); }
    for (const code of ["30", "58"]) { const i = xr(); i.paymentMeans = { code }; expect(rules(i), code).toContain("BR-61"); }
    const ok = xr(); ok.paymentMeans = { code: "30", iban: "DE89370400440532013000" }; expect(rules(ok)).toEqual([]);
    const cash = xr(); cash.paymentMeans = { code: "10" }; expect(rules(cash)).toEqual([]);
  });

  it("BR-CO-09: a VAT identifier starts with its country code", () => {
    for (const bad of ["123456789", "XX123456789", "de123456789"]) {
      const i = xr(); i.seller.vatId = bad; expect(rules(i), bad).toContain("BR-CO-09");
      const j = xr(); j.buyer.vatId = bad; expect(rules(j), bad).toContain("BR-CO-09");
    }
    for (const ok of ["DE123456789", "EL123456789", "FR12345678901", "XI123456789"]) { const i = xr(); i.buyer.vatId = ok; expect(rules(i), ok).toEqual([]); }
  });

  it("BR-2: an invoice number of spaces only is no invoice number", () => {
    const i = xr(); i.number = "   "; expect(rules(i)).toContain("BR-2");
  });
});

describe("XRechnung payment rules", () => {
  it("BR-DE-24 and BR-DE-25: card and direct debit payments need groups the model does not carry, so they are refused", () => {
    for (const code of ["48", "54", "55"]) { const i = xr(); i.paymentMeans = { code }; expect(rules(i, "xrechnung"), code).toContain("BR-DE-24"); }
    const dd = xr(); dd.paymentMeans = { code: "59", iban: "DE89370400440532013000" };
    expect(rules(dd, "xrechnung")).toContain("BR-DE-25");
    expect(rules(dd, "xrechnung-ubl")).toContain("BR-DE-25");
    expect(rules(dd)).toEqual([]); // plain EN 16931 allows the code
  });
  it("BR-DE-19: a wrong IBAN checksum is a warning, as in the official rules", () => {
    const i = xr(); i.paymentMeans = { code: "58", iban: "DE00370400440532013000" };
    const all = checkProfile(i, "xrechnung");
    expect(all.filter((x) => x.severity === "error")).toEqual([]);
    expect(all.map((x) => x.rule)).toContain("BR-DE-19");
  });
  it("ibanOk follows ISO 13616", () => {
    expect(ibanOk("DE89370400440532013000")).toBe(true);
    expect(ibanOk("DE89 3704 0044 0532 0130 00")).toBe(true);
    expect(ibanOk("GB82WEST12345698765432")).toBe(true);
    expect(ibanOk("DE88370400440532013000")).toBe(false);
    expect(ibanOk("NOT-AN-IBAN")).toBe(false);
    expect(ibanOk("")).toBe(false);
  });
});

describe("generated lists look right", () => {
  it("sizes and members", () => {
    expect(CURRENCY_CODES.size).toBeGreaterThan(150); expect(CURRENCY_CODES.has("EUR")).toBe(true); expect(CURRENCY_CODES.has("BGN")).toBe(false);
    expect(COUNTRY_CODES.size).toBeGreaterThan(240); expect(COUNTRY_CODES.has("DE")).toBe(true); expect(COUNTRY_CODES.has("UK")).toBe(false);
    expect(EAS_CODES.has("EM")).toBe(true); expect(PAYMENT_MEANS_CODES.has("58")).toBe(true);
    expect(VAT_ID_PREFIXES.has("EL")).toBe(true); expect(COUNTRY_CODES.has("EL")).toBe(false);
  });
});
