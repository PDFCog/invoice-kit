import { describe, it, expect } from "vitest";
import { check, computeTotals, readCii, writeCii, type Invoice } from "../src/index.js";
import { dec } from "../src/decimal.js";

const base = (lines: Invoice["lines"], extra: Partial<Invoice> = {}): Invoice => ({
  number: "R4-1", issueDate: "2026-02-01", currency: "EUR",
  seller: { name: "Acme", vatId: "DE123456789", address: { country: "DE" } }, buyer: { name: "Buyer", address: { country: "FR" } }, lines, ...extra,
});
const line = (q: number, p: number, rate = 19): Invoice["lines"][number] => ({ id: "1", name: "Item", quantity: q, unitPrice: p, vatCategory: "S", vatRate: rate });
const errs = (i: Invoice) => check(i).filter((x) => x.severity === "error").map((x) => `${x.rule}: ${x.message}`);
const viaXml = (i: Invoice, edit: (xml: string) => string = (x) => x): Invoice => ({ ...readCii(edit(writeCii(i, "factur-x-en16931"))), seller: i.seller, buyer: i.buyer });
// An exact calculator on the shortest decimal text of the numbers.
const exact = (q: number, p: number, rate: number) => {
  const a = dec(q), b = dec(p), r = dec(rate);
  const net = a.v * b.v, ns = a.s + b.s;
  const half = (v: bigint, s: number) => { if (s <= 2) return v * 10n ** BigInt(2 - s); const d = 10n ** BigInt(s - 2); return (v * 2n + d) / (2n * d); };
  const netC = half(net, ns);
  const taxC = half(netC * r.v, r.s + 4);
  return { lineNet: Number(netC) / 100, taxTotal: Number(taxC) / 100, grandTotal: Number(netC + taxC) / 100 };
};

describe("numbers a JSON parser yields are never refused for their decimals", () => {
  it("the repros: 0.1 + 0.2, 1.1 * 3, 9.99 / 1.19", () => {
    for (const [q, p] of [[3, 0.1 + 0.2], [1.1 * 3, 10], [1, 9.99 / 1.19]] as const) {
      const i = base([line(q, p)]); i.totals = computeTotals(i);
      expect(errs(i), `${q} x ${p}`).toEqual([]);
      const xml = writeCii(i, "factur-x-en16931");
      expect(xml).not.toMatch(/\de[+-]?\d/i);
      const back = viaXml(i);
      expect(errs(back), `${q} x ${p}`).toEqual([]);
      expect(back.totals).toMatchObject({ lineNet: i.totals.lineNet, taxTotal: i.totals.taxTotal, grandTotal: i.totals.grandTotal });
    }
  });
  it("2,000 lines priced gross / 1.19 and 2,000 with float-noise quantities: accepted, files re-validate, totals equal the exact calculator", () => {
    let seed = 9;
    const rnd = (n: number) => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed % n; };
    for (let n = 0; n < 4000; n++) {
      const gross = (100 + rnd(100000)) / 100;
      const [q, p] = n < 2000 ? [1 + rnd(20), gross / 1.19] : [(1 + rnd(30)) * 1.1 / (1 + rnd(3)), (100 + rnd(9000)) / 100];
      const i = base([line(q, p)]); i.totals = computeTotals(i);
      expect(errs(i), `${q} x ${p}`).toEqual([]);
      const e = exact(q, p, 19);
      expect(i.totals, `${q} x ${p}`).toMatchObject(e);
      if (n % 20 === 0) {
        const back = viaXml(i);
        expect(errs(back), `${q} x ${p}`).toEqual([]);
        expect(back.totals).toMatchObject(e);
      }
    }
  });
  it("a vatRate with long decimals is accepted and written, create and validate agree", () => {
    const i = base([line(10, 10, 19.123456789012)]); i.totals = computeTotals(i);
    expect(errs(i)).toEqual([]);
    const back = viaXml(i);
    expect(back.lines[0]!.vatRate).toBe(19.123456789012);
    expect(errs(back)).toEqual([]);
  });
  it("non-finite numbers and magnitudes over the limit are still refused", () => {
    expect(errs(base([line(Infinity, 1)])).length).toBeGreaterThan(0);
    expect(errs(base([line(NaN, 1)])).length).toBeGreaterThan(0);
    expect(errs(base([line(1e13, 1)])).length).toBeGreaterThan(0);
  });
});

describe("files and fields that must be refused", () => {
  it("a file with no VAT breakdown row at all is refused (BR-CO-18)", () => {
    const i = base([line(2, 10)]); i.totals = computeTotals(i);
    const xml = writeCii(i, "factur-x-en16931").replace(/<ram:ApplicableTradeTax>(?:(?!<\/ram:ApplicableTradeTax>).)*<ram:CalculatedAmount>.*?<\/ram:ApplicableTradeTax>/s, "");
    expect(errs({ ...readCii(xml), seller: i.seller, buyer: i.buyer }).some((x) => x.startsWith("BR-CO-18"))).toBe(true);
    expect(errs(viaXml(i))).toEqual([]);
  });
  it("an empty or absent TypeCode element in a file is refused (BR-02); JSON null and empty still default to 380", () => {
    const i = base([line(2, 10)]); i.totals = computeTotals(i);
    for (const edit of [(x: string) => x.replace(/<ram:TypeCode>380<\/ram:TypeCode>/, ""), (x: string) => x.replace(/<ram:TypeCode>380<\/ram:TypeCode>/, "<ram:TypeCode></ram:TypeCode>")])
      expect(errs(viaXml(i, edit)).some((x) => x.startsWith("BR-02"))).toBe(true);
    for (const v of [null, ""]) expect(errs(base([line(2, 10)], { typeCode: v as unknown as string }))).toEqual([]);
  });
  it("typeCode as an array or object is refused", () => {
    for (const v of [["380"], { a: 1 }]) expect(errs(base([line(2, 10)], { typeCode: v as unknown as string })).some((x) => /typeCode must be text/.test(x))).toBe(true);
  });
  it("totals.rows: [{}] gives a readable message", () => {
    const i = base([line(2, 10)]); i.totals = { ...computeTotals(i), rows: [{}] as never };
    const m = errs(i).join(" | ");
    expect(m).toMatch(/totals\.rows\[0\]\.category/);
    expect(m).not.toMatch(/undefined/);
  });
});
