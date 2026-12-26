import { describe, it, expect } from "vitest";
import { check, checkProfile, computeBreakdown, computeTotals, type Invoice } from "../src/index.js";
const base = (): Invoice => ({
  number: "INV-1", issueDate: "2026-01-15", currency: "EUR",
  seller: { name: "Acme GmbH", vatId: "DE123456789", address: { country: "DE" } },
  buyer: { name: "Buyer SAS", address: { country: "FR" } },
  lines: [{ id: "1", name: "Widget", quantity: 3, unitPrice: 10, vatCategory: "S", vatRate: 19 }],
});
describe("check", () => {
  it("passes a valid invoice", () => expect(check(base())).toEqual([]));
  it("computes totals", () => expect(computeTotals(base())).toEqual({ lineNet: 30, taxBasis: 30, taxTotal: 5.7, grandTotal: 35.7 }));
  it("flags wrong grand total", () => {
    const i = base(); i.totals = { lineNet: 30, taxBasis: 30, taxTotal: 5.7, grandTotal: 36 };
    expect(check(i).map(x => x.rule)).toContain("BR-CO-15");
  });
  it("refuses stated totals one cent off, for every VAT category, as KoSIT and Mustang do", () => {
    for (const [cat, rate] of [["S", 19], ["S", 7], ["Z", 0], ["E", 0], ["AE", 0]] as const) {
      const i = base(); i.buyer.vatId = "FR12345678901"; i.lines = [{ id: "1", name: "Item", quantity: 3, unitPrice: 10.01, vatCategory: cat, vatRate: rate, ...(cat === "S" || cat === "Z" ? {} : { exemptionReason: "Reason" }) }];
      const t = computeTotals(i);
      for (const delta of [0.01, -0.01]) {
        i.totals = { ...t, taxTotal: Math.round((t.taxTotal + delta) * 100) / 100 };
        expect(check(i).map((x) => x.rule), `${cat} ${rate} ${delta}`).toContain("BR-CO-14");
      }
      i.totals = { ...t };
      expect(check(i).filter((x) => x.severity === "error"), `${cat} ${rate} exact`).toEqual([]);
    }
  });
  it("flags missing lines and bad date", () => {
    const i = base(); i.lines = []; i.issueDate = "15/01/2026";
    expect(check(i).map(x => x.rule)).toEqual(expect.arrayContaining(["BR-3", "BR-16"]));
  });
  const rules = (i: Invoice) => check(i).filter((x) => x.severity === "error").map((x) => x.rule);
  const withLine = (c: Invoice["lines"][number]["vatCategory"], extra: object = {}, rate = 0): Invoice => {
    const i = base(); i.lines = [{ id: "1", name: "x", quantity: 1, unitPrice: 100, vatCategory: c, vatRate: rate, ...extra }]; return i;
  };
  it("requires seller VAT id / tax registration for S (BR-S-02)", () => {
    const i = base(); delete i.seller.vatId;
    expect(rules(i)).toContain("BR-S-02");
    i.seller.taxRegistration = "12/345/67890";
    expect(rules(i)).not.toContain("BR-S-02");
  });
  it("flags S with rate 0 (BR-S-05)", () => expect(rules(withLine("S", {}, 0))).toContain("BR-S-05"));
  it.each([["Z", "BR-Z-05"], ["E", "BR-E-05"], ["AE", "BR-AE-05"], ["K", "BR-IC-05"], ["G", "BR-G-05"]] as const)(
    "flags %s with a non-zero rate (%s)", (c, rule) => {
      const i = withLine(c, { exemptionReason: "r" }, 19);
      i.buyer.vatId = "FR1"; i.deliveryCountry = "FR";
      expect(rules(i)).toContain(rule);
    });
  it.each([["E", "BR-E-10"], ["AE", "BR-AE-10"], ["K", "BR-IC-10"], ["G", "BR-G-10"], ["O", "BR-O-10"]] as const)(
    "%s requires an exemption reason or code (%s)", (c, rule) => {
      const i = withLine(c); i.buyer.vatId = "FR1"; i.deliveryCountry = "FR";
      if (c === "O") delete i.seller.vatId;
      expect(rules(i)).toContain(rule);
      i.lines[0].exemptionReasonCode = "VATEX-X";
      expect(rules(i)).not.toContain(rule);
      delete i.lines[0].exemptionReasonCode; i.lines[0].exemptionReason = "text";
      expect(rules(i)).not.toContain(rule);
    });
  it("Z needs no exemption reason", () => expect(rules(withLine("Z"))).toEqual([]));
  it("K needs deliveryCountry (BR-IC-12) and buyer VAT id", () => {
    const i = withLine("K", { exemptionReasonCode: "VATEX-EU-IC" });
    expect(rules(i)).toEqual(expect.arrayContaining(["BR-IC-12", "BR-IC-02"]));
    i.deliveryCountry = "FR"; i.buyer.vatId = "FR12345678901";
    expect(rules(i)).toEqual([]);
  });
  it("O: warns that VAT ids are dropped, rejects mixing with other categories", () => {
    const i = withLine("O", { exemptionReason: "Not subject" }); i.seller.legalId = "HRB 1";
    expect(check(i).filter((x) => x.severity === "warning").map((x) => x.rule)).toContain("BR-O-02");
    expect(rules(i)).toEqual([]);
    i.lines.push({ id: "2", name: "y", quantity: 1, unitPrice: 1, vatCategory: "S", vatRate: 19 });
    expect(rules(i)).toContain("BR-O-11");
  });
  it("breakdown groups by category + rate + reason", () => {
    const i = base();
    i.lines = [
      { id: "1", name: "a", quantity: 1, unitPrice: 10, vatCategory: "E", vatRate: 0, exemptionReason: "A" },
      { id: "2", name: "b", quantity: 1, unitPrice: 20, vatCategory: "E", vatRate: 0, exemptionReason: "B" },
      { id: "3", name: "c", quantity: 1, unitPrice: 5, vatCategory: "E", vatRate: 0, exemptionReason: "A" },
      { id: "4", name: "d", quantity: 1, unitPrice: 100, vatCategory: "S", vatRate: 19 },
    ];
    expect(computeBreakdown(i).map((r) => [r.category, r.exemptionReason, r.basis, r.tax])).toEqual([
      ["E", "A", 15, 0], ["E", "B", 20, 0], ["S", undefined, 100, 19],
    ]);
    expect(computeTotals(i).taxTotal).toBe(19);
  });
  it("flags every disagreeing totals field", () => {
    const i = base();
    i.totals = { lineNet: 31, taxBasis: 31, taxTotal: 1, grandTotal: 2 };
    expect(rules(i)).toEqual(expect.arrayContaining(["BR-CO-10", "BR-CO-13", "BR-CO-14", "BR-CO-15"]));
    i.totals = { lineNet: 30, taxBasis: 30, taxTotal: 5.7, grandTotal: 35.7 };
    expect(rules(i)).toEqual([]);
  });
});

describe("checkProfile", () => {
  const xr = (): Invoice => ({
    number: "X-1", issueDate: "2026-01-15", currency: "EUR", buyerReference: "04011000-12345-34",
    seller: { name: "Acme", vatId: "DE123456789", address: { street: "s", city: "Berlin", postalCode: "10115", country: "DE" },
      contact: { name: "Erika", phone: "+49 30 1", email: "e@acme.example" }, electronicAddress: { id: "e@acme.example", scheme: "EM" } },
    buyer: { name: "Buyer", address: { city: "Hamburg", postalCode: "20095", country: "DE" }, electronicAddress: { id: "b@buyer.example", scheme: "EM" } },
    lines: [{ id: "1", name: "x", quantity: 1, unitPrice: 10, vatCategory: "S", vatRate: 19 }],
    paymentMeans: { code: "58", iban: "DE89370400440532013000" },
  });
  const rules = (i: Invoice) => checkProfile(i, "xrechnung").filter((x) => x.severity === "error").map((x) => x.rule);
  it("accepts a complete XRechnung invoice", () => expect(rules(xr())).toEqual([]));
  it("adds nothing for the EN 16931 profiles", () => {
    const i = xr(); delete i.paymentMeans; delete i.seller.contact;
    expect(checkProfile(i, "factur-x-en16931")).toEqual(check(i));
    expect(checkProfile(i, "zugferd-en16931")).toEqual(check(i));
  });
  it("BR-DE-14: category O cannot be expressed in XRechnung", () => {
    const i = xr(); i.lines = [{ id: "1", name: "x", quantity: 1, unitPrice: 1, vatCategory: "O", vatRate: 0, exemptionReason: "n" }]; i.seller.legalId = "HRB 1";
    expect(rules(i)).toContain("BR-DE-14");
  });
  it("BR-CO-26 seller identifier", () => {
    const i = base(); delete i.seller.vatId; i.seller.taxRegistration = "1/2/3";
    expect(check(i).map((x) => x.rule)).toContain("BR-CO-26");
    i.seller.legalId = "HRB 1";
    expect(check(i).map((x) => x.rule)).not.toContain("BR-CO-26");
  });
  it("BR-DE-1 payment instructions", () => { const i = xr(); delete i.paymentMeans; expect(rules(i)).toContain("BR-DE-1"); });
  it("BR-DE-2/5/6/7 seller contact", () => {
    const i = xr(); delete i.seller.contact;
    expect(rules(i)).toContain("BR-DE-2");
    i.seller.contact = { name: "E" };
    expect(rules(i)).toEqual(expect.arrayContaining(["BR-DE-6", "BR-DE-7"]));
    expect(rules(i)).not.toContain("BR-DE-5");
  });
  it("BR-DE-3/4/8/9 city and post code", () => {
    const i = xr(); delete i.seller.address.city; delete i.seller.address.postalCode; delete i.buyer.address.city; delete i.buyer.address.postalCode;
    expect(rules(i)).toEqual(expect.arrayContaining(["BR-DE-3", "BR-DE-4", "BR-DE-8", "BR-DE-9"]));
  });
  it("buyer reference and electronic addresses", () => {
    const i = xr(); delete i.buyerReference; delete i.seller.electronicAddress; delete i.buyer.electronicAddress;
    expect(rules(i)).toEqual(expect.arrayContaining(["BR-DE-15", "PEPPOL-EN16931-R020", "PEPPOL-EN16931-R010"]));
  });
  it("BR-DE-10/11 deliver-to city and post code", () => {
    const i = xr(); i.deliveryCountry = "FR";
    expect(rules(i)).toEqual(expect.arrayContaining(["BR-DE-10", "BR-DE-11"]));
  });
});

describe("check: QA round 2 regressions", () => {
  const inv = (lines: any[]): Invoice => ({ ...base(), seller: { name: "Acme GmbH", vatId: "DE123456789", address: { country: "DE" } }, lines });
  const e = (over: object) => ({ id: "1", name: "x", quantity: 1, unitPrice: 10, vatCategory: "E", vatRate: 0, exemptionReason: "A", ...over });
  it("rejects mixed exemption reasons within one category", () => {
    const r = check(inv([e({}), e({ id: "2", exemptionReason: "B" })])).map(x => x.rule);
    expect(r).toContain("BR-E-08");
  });
  it("accepts matching reasons", () => expect(check(inv([e({}), e({ id: "2" })])).filter(x => x.rule.endsWith("-08"))).toEqual([]));
  it("rejects a reason on an S line", () => {
    const r = check(inv([e({ vatCategory: "S", vatRate: 19 })])).map(x => x.rule);
    expect(r).toContain("BR-S-10");
  });
  it("rejects negative unit price", () => expect(check(inv([e({ unitPrice: -5 })])).map(x => x.rule)).toContain("BR-27"));
});

describe("half cents (VAT that lands on 0.5 cent)", () => {
  const mk = (net: number, rate: number, tax: number): Invoice => ({
    number: "1", issueDate: "2026-01-01", currency: "EUR",
    seller: { name: "S", vatId: "DE123456789", address: { country: "DE" } }, buyer: { name: "B", address: { country: "DE" } },
    lines: [{ id: "1", name: "x", quantity: 1, unitPrice: net, vatCategory: "S", vatRate: rate }],
    totals: { lineNet: net, taxBasis: net, taxTotal: tax, grandTotal: Math.round((net + tax) * 100) / 100 },
  });
  it("rounds half up: 21.50 at 21% is 4.52, 30.50 at 7% is 2.14", () => {
    expect(check(mk(21.5, 21, 4.52)).filter((i) => i.severity === "error")).toEqual([]);
    expect(check(mk(30.5, 7, 2.14)).filter((i) => i.severity === "error")).toEqual([]);
    expect(check(mk(21.5, 21, 4.51)).some((i) => i.rule === "BR-CO-14")).toBe(true);
  });
  it("matches exact integer half-up rounding for every net amount up to 200.00 at common rates", () => {
    for (let cents = 1; cents <= 20000; cents++) for (const rate of [5, 7, 19, 20, 21]) {
      const exact = Math.floor((cents * rate * 100 + 5000) / 10000) / 100;
      expect(computeTotals(mk(cents / 100, rate, 0)).taxTotal).toBe(exact);
    }
  });
  it("rounds negative amounts half away from zero", () => {
    expect(computeTotals(mk(-21.5, 21, 0)).taxTotal).toBe(-4.52);
  });
});
