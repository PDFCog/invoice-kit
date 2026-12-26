import { describe, it, expect } from "vitest";
import { check, readCii, writeCii, computeTotals, type Invoice } from "../src/index.js";

const base = (lines: Invoice["lines"], totals?: Invoice["totals"]): Invoice => ({
  number: "R5-1", issueDate: "2026-02-01", currency: "EUR",
  seller: { name: "Acme", vatId: "DE123456789", address: { country: "DE" } }, buyer: { name: "Buyer", address: { country: "FR" } }, lines, ...(totals ? { totals } : {}),
});
const row = (id: string, q: number, p: number, rate = 7): Invoice["lines"][number] => ({ id, name: "Item " + id, quantity: q, unitPrice: p, vatCategory: "S", vatRate: rate });
const errs = (i: Invoice) => check(i).filter((x) => x.severity === "error").map((x) => `${x.rule}: ${x.message}`);
const figures = (xml: string) => {
  const grab = (tag: string) => [...xml.matchAll(new RegExp(`<ram:${tag}[^>]*>([^<]*)<`, "g"))].map((m) => m[1]!);
  return { rows: grab("CalculatedAmount"), tax: grab("TaxTotalAmount"), grand: grab("GrandTotalAmount"), due: grab("DuePayableAmount"), basis: grab("TaxBasisTotalAmount"), lineNet: grab("LineTotalAmount") };
};

describe("declared totals inside the tolerance are written as declared", () => {
  // 1 x 64.50 at 7 %: 4.515 -> the kit computes 4.52, a JavaScript client with Math.round writes 4.51.
  const inv = base([row("1", 1, 64.5)], { lineNet: 64.5, taxBasis: 64.5, taxTotal: 4.51, grandTotal: 69.01 });
  it("validate accepts with a warning (BR-CO-14 tolerance)", () => {
    expect(errs(inv)).toEqual([]);
    expect(check(inv).some((x) => x.severity === "warning" && x.rule === "BR-CO-14")).toBe(true);
  });
  it("the file states the caller's tax, grand total and due, and the VAT row agrees", () => {
    const f = figures(writeCii(inv, "factur-x-en16931"));
    expect(f.rows).toEqual(["4.51"]);
    expect(f.tax).toEqual(["4.51"]);
    expect(f.grand).toEqual(["69.01"]);
    expect(f.due).toEqual(["69.01"]);
    expect(f.basis).toEqual(["64.50"]);
  });
  it("what is written reads back and passes its own check with no error", () => {
    const back = readCii(writeCii(inv, "factur-x-en16931"));
    expect(back.totals?.taxTotal).toBe(4.51);
    expect(errs({ ...back, seller: inv.seller, buyer: inv.buyer })).toEqual([]);
  });
  it("a declared due is kept", () => {
    expect(figures(writeCii({ ...inv, totals: { ...inv.totals!, due: 50 } }, "factur-x-en16931")).due).toEqual(["50.00"]);
  });
  it("several rows: the cent goes on standard-rated rows in order and the rows add up to the header", () => {
    const i = base([row("1", 1, 64.5, 7), row("2", 1, 64.5, 19), row("3", 1, 10, 0)].map((l, k) => (k === 2 ? { ...l, vatCategory: "Z" as const, vatRate: 0 } : l)));
    const c = computeTotals(i);
    for (const off of [-0.02, -0.01, 0.01, 0.02]) {
      const tax = Math.round((c.taxTotal + off) * 100) / 100, t = { lineNet: c.lineNet, taxBasis: c.taxBasis, taxTotal: tax, grandTotal: Math.round((c.taxBasis + tax) * 100) / 100 };
      const w = { ...i, totals: t };
      expect(errs(w)).toEqual([]);
      const f = figures(writeCii(w, "factur-x-en16931"));
      const sum = f.rows.reduce((a, x) => a + Math.round(Number(x) * 100), 0);
      expect(sum).toBe(Math.round(tax * 100));
      expect(f.tax).toEqual([tax.toFixed(2)]);
      expect(f.grand).toEqual([t.grandTotal.toFixed(2)]);
      const back = readCii(writeCii(w, "factur-x-en16931"));
      expect(errs({ ...back, seller: i.seller, buyer: i.buyer })).toEqual([]);
    }
  });
  it("outside the tolerance: still an error, and the file keeps the computed figures", () => {
    const bad = base([row("1", 1, 64.5)], { lineNet: 64.5, taxBasis: 64.5, taxTotal: 4.5, grandTotal: 69 });
    expect(errs(bad).length).toBeGreaterThan(0);
    expect(figures(writeCii(bad, "factur-x-en16931")).tax).toEqual(["4.52"]);
    const noGrand = base([row("1", 1, 64.5)], { lineNet: 64.5, taxBasis: 64.5, taxTotal: 4.51, grandTotal: 69.02 });
    expect(errs(noGrand).length).toBeGreaterThan(0);
    expect(figures(writeCii(noGrand, "factur-x-en16931")).grand).toEqual(["69.02"]);
  });
  it("no declared totals: unchanged", () => {
    expect(figures(writeCii(base([row("1", 1, 64.5)]), "factur-x-en16931")).tax).toEqual(["4.52"]);
  });
});

describe("the reader takes only XML decimals", () => {
  const xml = writeCii(base([row("1", 16, 1)]), "factur-x-en16931");
  for (const bad of ["0x10", "1.6e1", "Infinity", "1,5", "1 6", "--16"]) {
    it(`refuses BilledQuantity "${bad}"`, () => {
      expect(() => readCii(xml.replace(">16<", `>${bad}<`))).toThrow(/invalid number/);
    });
  }
  for (const good of ["16", "16.0", "+16", "-16", ".5", "16."]) {
    it(`reads BilledQuantity "${good}"`, () => {
      expect(readCii(xml.replace(">16<", `>${good}<`)).lines[0]!.quantity).toBe(Number(good));
    });
  }
});

describe("the typeCode message", () => {
  it("says text or a number", () => {
    const i = base([row("1", 1, 10)]);
    expect(errs({ ...i, typeCode: [380] as never }).join(" ")).toMatch(/text or a number/);
    expect(errs({ ...i, typeCode: 380 as never })).toEqual([]);
  });
});
