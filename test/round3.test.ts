import { describe, it, expect } from "vitest";
import { check, checkProfile, computeTotals, readCii, writeCii, TYPE_CODES, type Invoice } from "../src/index.js";

const base = (lines: Invoice["lines"], typeCode?: Invoice["typeCode"]): Invoice => ({
  number: "R3-1", issueDate: "2026-02-01", currency: "EUR", ...(typeCode !== undefined ? { typeCode } : {}),
  seller: { name: "Acme", vatId: "DE123456789", address: { country: "DE" } }, buyer: { name: "Buyer", address: { country: "FR" } }, lines,
});
const line = (q: number, p: number, rate = 19, extra: Partial<Invoice["lines"][number]> = {}): Invoice["lines"][number] =>
  ({ id: "1", name: "Item", quantity: q, unitPrice: p, vatCategory: "S", vatRate: rate, ...extra });
const errs = (i: Invoice) => check(i).filter((x) => x.severity === "error").map((x) => `${x.rule}: ${x.message}`);
/** The invoice as a file states it: written, read back (with its VAT rows), parties kept. */
const viaXml = (i: Invoice, edit: (xml: string) => string = (x) => x): Invoice => ({ ...readCii(edit(writeCii(i, "factur-x-en16931"))), seller: i.seller, buyer: i.buyer });

describe("document type codes: the whole official list is read and checked", () => {
  it("every code of the EN 16931 list validates in an XML file; unknown codes do not", () => {
    expect(TYPE_CODES).toContain("875"); expect(TYPE_CODES).toContain("386");
    for (const code of TYPE_CODES) {
      const i = base([line(2, 10)], code);
      i.totals = computeTotals(i);
      const back = viaXml(i);
      expect(back.typeCode, code).toBe(code);
      expect(errs(back), code).toEqual([]);
    }
    const bad = base([line(2, 10)], "999"); bad.totals = computeTotals(bad);
    expect(errs(bad).some((x) => x.startsWith("MODEL"))).toBe(true);
  });
  it("XRechnung warns (BR-DE-17) for codes outside its list, accepts 875, 876, 877", () => {
    const has = (code: string) => checkProfile(base([line(2, 10)], code), "xrechnung").some((x) => x.rule === "BR-DE-17");
    expect(has("875")).toBe(false); expect(has("876")).toBe(false); expect(has("877")).toBe(false); expect(has("326")).toBe(false);
    expect(has("386")).toBe(true);
  });
  it("a typeCode that is null or empty is 380, as before", () => {
    for (const v of [null, "", "  "]) {
      const i = base([line(2, 10)], v as unknown as string);
      expect(errs(i)).toEqual([]);
      expect(writeCii(i, "factur-x-en16931")).toContain("<ram:TypeCode>380</ram:TypeCode>");
    }
  });
});

describe("a declared line net within one cent of quantity x unit price is accepted", () => {
  it("the repro: 2 x 8.39 at 19 % with lineNet 16.79 (gross price 19.98)", () => {
    const i = base([line(2, 8.39, 19, { lineNet: 16.79 })]);
    i.totals = { lineNet: 16.79, taxBasis: 16.79, taxTotal: 3.19, grandTotal: 19.98 };
    expect(errs(i)).toEqual([]);
    expect(check(i).some((x) => x.severity === "warning" && x.rule === "BR-CO-10")).toBe(true);
    expect(errs(viaXml(i))).toEqual([]);
  });
  it("4,000 random lines, the net one cent off in each direction: valid with a warning; two cents off: refused", () => {
    let seed = 11;
    const rnd = (n: number) => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed % n; };
    for (let n = 0; n < 4000; n++) {
      const q = 1 + rnd(40), p = (100 + rnd(50000)) / 100, rate = [7, 19, 20][rnd(3)]!;
      const exact = Math.round(q * p * 100);
      for (const d of [-1, 1]) {
        const i = base([line(q, p, rate, { lineNet: (exact + d) / 100 })]);
        i.totals = computeTotals(i);
        expect(errs(i), `${q} x ${p} net ${(exact + d) / 100}`).toEqual([]);
        expect(check(i).some((x) => x.severity === "warning" && x.rule === "BR-CO-10")).toBe(true);
      }
      for (const d of [-2, 2]) {
        const i = base([line(q, p, rate, { lineNet: (exact + d) / 100 })]);
        i.totals = computeTotals(i);
        expect(errs(i).some((x) => x.startsWith("BR-CO-10")), `${q} x ${p} two cents`).toBe(true);
      }
    }
  });
});

describe("a file's VAT rows are checked one by one", () => {
  const two = () => { const i = base([line(100, 1, 19, { id: "1" }), line(100, 1, 7, { id: "2" })]); i.totals = computeTotals(i); return i; };
  const rowsXml = (a: string, b: string, header: string, grand: string) => (x: string) => {
    let n = 0;
    return x.replace(/<ram:CalculatedAmount>[^<]*</g, () => `<ram:CalculatedAmount>${[a, b][n++]}<`)
      .replace(/<ram:TaxTotalAmount([^>]*)>[^<]*</, `<ram:TaxTotalAmount$1>${header}<`)
      .replace(/<ram:GrandTotalAmount>[^<]*</, `<ram:GrandTotalAmount>${grand}<`)
      .replace(/<ram:DuePayableAmount>[^<]*</, `<ram:DuePayableAmount>${grand}<`);
  };
  it("the exact file is valid", () => expect(errs(viaXml(two()))).toEqual([]));
  it("rows 19.02 + 7.00 with header 26.02 and the grand total following: refused (two cents off on one row)", () => {
    expect(errs(viaXml(two(), rowsXml("19.02", "7.00", "26.02", "226.02"))).some((x) => x.startsWith("BR-CO-17"))).toBe(true);
  });
  it("exact rows 19.00 + 7.00 but header 26.02: refused (the header is not the sum of the rows)", () => {
    expect(errs(viaXml(two(), rowsXml("19.00", "7.00", "26.02", "226.02"))).some((x) => x.startsWith("BR-CO-14"))).toBe(true);
  });
  it("one cent off on a row, header the sum of the rows, grand total following: valid with a warning", () => {
    const back = viaXml(two(), rowsXml("19.01", "7.00", "26.01", "226.01"));
    expect(errs(back)).toEqual([]);
    expect(check(back).some((x) => x.severity === "warning" && x.rule === "BR-CO-17")).toBe(true);
  });
  it("a zero-rated row with tax 0.01 is refused", () => {
    const i = base([line(100, 1, 0, { vatCategory: "Z" })]); i.totals = computeTotals(i);
    const back = viaXml(i, (x) => x.replace(/<ram:CalculatedAmount>[^<]*</, "<ram:CalculatedAmount>0.01<").replace(/<ram:TaxTotalAmount([^>]*)>[^<]*</, "<ram:TaxTotalAmount$1>0.01<").replace(/<ram:GrandTotalAmount>[^<]*</, "<ram:GrandTotalAmount>100.01<"));
    expect(errs(back).some((x) => x.startsWith("BR-CO-17"))).toBe(true);
  });
  it("a row that no line explains, or a missing one, is refused", () => {
    const back = viaXml(two());
    back.totals!.rows = back.totals!.rows!.slice(0, 1);
    expect(errs(back).some((x) => x.startsWith("BR-CO-17"))).toBe(true);
  });
});

describe("every file create writes validates: prices and quantities with up to 10 decimals", () => {
  it("the repros: 1000 x 1.23456 and 1e-7 x 1e7", () => {
    for (const [q, p] of [[1000, 1.23456], [1e-7, 1e7], [0.000001, 1000000], [3, 0.12345678]] as const) {
      const i = base([line(q, p)]); i.totals = computeTotals(i);
      expect(errs(i)).toEqual([]);
      const xml = writeCii(i, "factur-x-en16931");
      expect(xml).not.toMatch(/e[+-]\d/i);
      expect(errs(viaXml(i))).toEqual([]);
    }
  });
  it("500 random invoices with up to 8 decimals in price and quantity: written, read back, valid", () => {
    let seed = 5;
    const rnd = (n: number) => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed % n; };
    for (let n = 0; n < 500; n++) {
      const dq = rnd(9), dp = rnd(9);
      const q = Number(((1 + rnd(100000)) / 10 ** Math.min(dq, 5)).toFixed(dq)) || 1, p = Number(((1 + rnd(1000000)) / 10 ** Math.min(dp, 6)).toFixed(dp)) || 1;
      const i = base([line(q, p, [7, 19, 21][rnd(3)]!)]);
      i.totals = computeTotals(i);
      expect(errs(i), `${q} x ${p}`).toEqual([]);
      expect(errs(viaXml(i)), `${q} x ${p}`).toEqual([]);
    }
  });
  it("more than 10 decimals is refused with a clear message", () => {
    const i = base([line(1, 0.123456789012)]);
    expect(errs(i).some((x) => /more than 10 decimals/.test(x))).toBe(true);
    expect(() => writeCii(i, "factur-x-en16931")).toThrow(/decimals/);
  });
});
