import { describe, it, expect } from "vitest";
import { check, checkProfile, computeBreakdown, computeTotals, readCii, writeCii, writtenFigures, type Invoice } from "../src/index.js";

// An independent decimal calculator for the tests: amounts as strings, scaled integers, half up (away from zero) to the cent.
const parts = (t: string): [bigint, number] => { const [w, f = ""] = t.split("."); return [BigInt(w + f), f.length]; };
const roundCents = (v: bigint, scale: number): bigint => {
  const neg = v < 0n, a = neg ? -v : v;
  const q = scale <= 2 ? a * 10n ** BigInt(2 - scale) : (a * 2n + 10n ** BigInt(scale - 2)) / (2n * 10n ** BigInt(scale - 2));
  return neg ? -q : q;
};
const money = (c: bigint): number => Number(c) / 100;
const text = (n: number) => String(n);
interface L { q: string; p: string; rate: string; net?: boolean }
function expected(lines: L[]) {
  const byRate = new Map<string, bigint>();
  let net = 0n;
  for (const l of lines) {
    const [qv, qs] = parts(l.q), [pv, ps] = parts(l.p);
    const c = roundCents(qv * pv, qs + ps);
    net += c;
    byRate.set(l.rate, (byRate.get(l.rate) ?? 0n) + c);
  }
  let tax = 0n;
  for (const [rate, basis] of byRate) { const [rv, rs] = parts(rate); tax += roundCents(basis * rv, rs + 4); }  // basis is in cents: cents x rate / 100
  return { lineNet: money(net), taxBasis: money(net), taxTotal: money(tax), grandTotal: money(net + tax) };
}
const invoice = (lines: L[], withNet: boolean, typeCode?: Invoice["typeCode"]): Invoice => ({
  number: "M-1", issueDate: "2026-02-01", currency: "EUR", ...(typeCode ? { typeCode } : {}),
  seller: { name: "Acme", vatId: "DE123456789", address: { country: "DE" } }, buyer: { name: "Buyer", address: { country: "FR" } },
  lines: lines.map((l, i) => {
    const [qv, qs] = parts(l.q), [pv, ps] = parts(l.p);
    return { id: String(i + 1), name: "Item", quantity: Number(l.q), unitPrice: Number(l.p), vatCategory: "S", vatRate: Number(l.rate), ...(withNet ? { lineNet: money(roundCents(qv * pv, qs + ps)) } : {}) };
  }),
});
const errors = (i: Invoice) => check(i).filter((x) => x.severity === "error").map((x) => `${x.rule}: ${x.message}`);

describe("money is exact decimal arithmetic", () => {
  it("VAT that lands on a half cent rounds half up", () => {
    for (const [base, rate, tax] of [["64.50", "7", 4.52], ["42.50", "19", 8.08], ["21.50", "21", 4.52], ["73.00", "5.5", 4.02]] as const) {
      const i = invoice([{ q: "1", p: base, rate }], false);
      const t = computeTotals(i);
      expect(t.taxTotal, `${base} at ${rate}`).toBe(tax);
      i.totals = { ...t };
      expect(errors(i), `${base} at ${rate}`).toEqual([]);
      const xml = writeCii(i, "factur-x-en16931");
      expect(xml).toContain(`<ram:CalculatedAmount>${tax.toFixed(2)}</ram:CalculatedAmount>`);
      expect(errors({ ...readCii(xml), seller: i.seller, buyer: i.buyer })).toEqual([]);
    }
  });
  it("quantity x price on a half cent rounds half up, with and without lineNet", () => {
    for (const [q, p, net] of [["3", "0.825", 2.48], ["7", "1.005", 7.04], ["1", "4.015", 4.02]] as const) {
      for (const withNet of [false, true]) {
        const i = invoice([{ q, p, rate: "19" }], withNet);
        expect(computeBreakdown(i)[0]!.basis).toBe(net);
        i.totals = computeTotals(i);
        expect(errors(i), `${q} x ${p} lineNet=${withNet}`).toEqual([]);
      }
    }
  });
  it("negative halves round away from zero (credit notes)", () => {
    const i = invoice([{ q: "-3", p: "0.335", rate: "19" }], false, "381");
    expect(computeBreakdown(i)[0]!.basis).toBe(-1.01);
    i.totals = computeTotals(i);
    expect(i.totals).toEqual(expected([{ q: "-3", p: "0.335", rate: "19" }]));
    expect(errors(i)).toEqual([]);
  });
  it("a declared line net is accepted when it is the product rounded either way, not further", () => {
    const i = invoice([{ q: "3", p: "0.825", rate: "19" }], false);
    for (const [net, ok] of [[2.48, true], [2.47, true], [2.46, false], [2.49, false]] as const) {
      i.lines[0]!.lineNet = net;
      expect(check(i).some((x) => x.severity === "error" && x.rule === "BR-CO-10" && x.path === "lines[0].lineNet"), String(net)).toBe(!ok);
    }
  });
  it("accepts typeCode 326 and 383 (partial invoice, debit note) in XML that is read and checked", () => {
    for (const code of ["326", "383"] as const) {
      const i = invoice([{ q: "2", p: "10.00", rate: "19" }], false, code);
      i.totals = computeTotals(i);
      expect(errors(i)).toEqual([]);
      const back = readCii(writeCii(i, "factur-x-en16931"));
      expect(back.typeCode).toBe(code);
      expect(check({ ...back, seller: i.seller, buyer: i.buyer }).filter((x) => x.rule === "MODEL")).toEqual([]);
    }
  });
  it("a sweep of 20,000 generated valid invoices has no errors, and write agrees with an independent decimal calculator", () => {
    let seed = 12345;
    const rnd = (n: number) => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed % n; };
    const rates = ["19", "7", "21", "5.5"];
    const fixed = (n: number, d: number) => (n / 10 ** d).toFixed(d);
    for (let n = 0; n < 20000; n++) {
      const count = 1 + rnd(3);
      const lines: L[] = [];
      for (let k = 0; k < count; k++) lines.push({ q: fixed(1 + rnd(20000), 3), p: n % 2 ? fixed(50 + rnd(200000), 2) : fixed(5 + rnd(20000000), 4), rate: rates[rnd(4)]! });
      // Bases from 0.50 to 2000.00: scale the price so a single line lands in range.
      const withNet = n % 3 === 0;
      const i = invoice(lines, withNet);
      const want = expected(lines);
      i.totals = { ...want };
      const errs = errors(i);
      if (errs.length) throw new Error(`invoice ${n} ${JSON.stringify(lines)} totals ${JSON.stringify(want)}: ${errs.join("; ")}`);
      expect(computeTotals(i)).toEqual(want);
      if (n % 50 === 0) {
        const xml = writeCii(i, "factur-x-en16931");
        const m = /<ram:TaxTotalAmount[^>]*>([^<]+)</.exec(xml)!;
        expect(Number(m[1])).toBe(want.taxTotal);
      }
    }
  });
  it("every one-cent perturbation of a total is refused", () => {
    let seed = 99;
    const rnd = (n: number) => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed % n; };
    for (let n = 0; n < 1000; n++) {
      const lines: L[] = [{ q: (1 + rnd(5000) / 1000).toFixed(3), p: (1 + rnd(100000) / 100).toFixed(2), rate: ["19", "7", "21", "5.5"][rnd(4)]! }];
      const i = invoice(lines, n % 2 === 0);
      const t = expected(lines);
      for (const key of ["lineNet", "taxBasis", "taxTotal", "grandTotal"] as const) {
        for (const d of [0.01, -0.01]) {
          i.totals = { ...t, [key]: Math.round((t[key] + d) * 100) / 100 };
          expect(errors(i).length, `${JSON.stringify(lines)} ${key} ${d}`).toBeGreaterThan(0);
        }
      }
    }
  });
  it("a tax total that differs within BR-CO-17's tolerance is a warning, and only together with a grand total that follows it; a lone tax figure is an error", () => {
    const i = invoice([{ q: "1", p: "64.50", rate: "7" }], false);
    const t = computeTotals(i);
    i.totals = { ...t, taxTotal: 4.51, grandTotal: 69.01 };
    expect(errors(i)).toEqual([]);
    expect(check(i).filter((x) => x.severity === "warning").map((x) => x.rule)).toEqual(["BR-CO-14"]);
    i.totals = { ...t, taxTotal: 4.51 };
    expect(errors(i).some((x) => x.startsWith("BR-CO-14"))).toBe(true);
  });
  it("the tax tolerance is one cent per standard-rated row and nothing for other rows", () => {
    const one = invoice([{ q: "1", p: "64.50", rate: "7" }], false);
    const t = computeTotals(one);
    const withTax = (tax: number, grand = Math.round((64.5 + tax) * 100) / 100) => { one.totals = { ...t, taxTotal: tax, grandTotal: grand }; return errors(one); };
    expect(withTax(4.51)).toEqual([]);          // the half cent rounded the other way
    expect(withTax(4.53).length, "4.515 is rounded to 4.51 or 4.52, never 4.53").toBeGreaterThan(0);
    expect(withTax(5.52).length, "1.00 off").toBeGreaterThan(0);
    expect(withTax(5.53).length).toBeGreaterThan(0);
    expect(withTax(4.50).length, "two cents off with the grand total following").toBeGreaterThan(0);
    expect(withTax(4.54).length, "two cents off the other way").toBeGreaterThan(0);
    const two = invoice([{ q: "1", p: "64.50", rate: "7" }, { q: "1", p: "42.50", rate: "19" }], false);
    const t2 = computeTotals(two);
    const off = (d: number) => { two.totals = { ...t2, taxTotal: Math.round((t2.taxTotal + d) * 100) / 100, grandTotal: Math.round((t2.grandTotal + d) * 100) / 100 }; return errors(two); };
    expect(off(-0.02)).toEqual([]);             // two half-cent rows (4.515 and 8.075), both rounded down
    expect(off(0.02).length, "both rows are already rounded up").toBeGreaterThan(0);
    expect(off(0.03).length).toBeGreaterThan(0);
    expect(off(1.5).length, "1.50 off").toBeGreaterThan(0);
    const zero = invoice([{ q: "1", p: "100.00", rate: "0" }], false);
    zero.lines[0]!.vatCategory = "Z";
    const tz = computeTotals(zero);
    for (const tax of [0.49, 0.01, -0.01]) {
      zero.totals = { ...tz, taxTotal: tax, grandTotal: Math.round((100 + tax) * 100) / 100 };
      expect(errors(zero).length, `Z row with tax ${tax}`).toBeGreaterThan(0);
    }
  });
  it("totals too large to write are refused, and no amount is written in exponent form", () => {
    const big = invoice([{ q: "1", p: "1000000000000", rate: "19" }], false);
    expect(errors(big).some((x) => x.startsWith("MODEL") && /too large/.test(x))).toBe(true);
    expect(() => writeCii(big, "factur-x-en16931")).toThrow(/too large/);
    const huge = invoice([{ q: "1000000000000", p: "1000000000000", rate: "19" }], false);
    expect(() => writeCii(huge, "factur-x-en16931")).toThrow(/Invalid invoice/);
    expect(errors(huge).length).toBeGreaterThan(0);
    const ok = invoice([{ q: "1", p: "999999999999", rate: "0" }], false);
    ok.lines[0]!.vatCategory = "Z";
    expect(() => writeCii(ok, "factur-x-en16931")).not.toThrow();
  });
  it("typeCode given as a JSON number is accepted and written as text", () => {
    const i = invoice([{ q: "2", p: "10.00", rate: "19" }], false);
    (i as any).typeCode = 380;
    i.totals = computeTotals(i);
    expect(errors(i)).toEqual([]);
    expect(writeCii(i, "factur-x-en16931")).toContain("<ram:TypeCode>380</ram:TypeCode>");
    (i as any).typeCode = 381; i.lines[0]!.quantity = -2; i.totals = computeTotals(i);
    expect(errors(i)).toEqual([]);
    (i as any).typeCode = 999;
    expect(errors(i).some((x) => x.startsWith("MODEL"))).toBe(true);
  });
  it("every perturbation of 1 and 2 cents of a total is refused (a tax total that the grand total follows by one cent excepted: a warning)", () => {
    let seed = 7;
    const rnd = (n: number) => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed % n; };
    for (let n = 0; n < 500; n++) {
      const lines: L[] = [{ q: (1 + rnd(5000) / 1000).toFixed(3), p: (1 + rnd(100000) / 100).toFixed(2), rate: ["19", "7", "21", "5.5"][rnd(4)]! }];
      const i = invoice(lines, n % 2 === 0);
      const t = expected(lines);
      for (const d of [0.01, 0.02, -0.01, -0.02]) {
        for (const key of ["lineNet", "taxBasis", "grandTotal"] as const) {
          i.totals = { ...t, [key]: Math.round((t[key] + d) * 100) / 100 };
          expect(errors(i).length, `${key} ${d}`).toBeGreaterThan(0);
        }
        i.totals = { ...t, taxTotal: Math.round((t.taxTotal + d) * 100) / 100 };
        expect(errors(i).length, `taxTotal alone ${d}`).toBeGreaterThan(0);
        i.totals = { ...t, taxTotal: Math.round((t.taxTotal + d) * 100) / 100, grandTotal: Math.round((t.grandTotal + d) * 100) / 100 };
        // Two cents is always refused; one cent only where the tax total is a rounding of the rows (writtenFigures can place it).
        if (Math.abs(d) > 0.015) expect(errors(i).length, `tax and grand together ${d}`).toBeGreaterThan(0);
        else if (errors(i).length === 0) expect(writtenFigures(i).problem, `tax and grand together ${d}`).toBeUndefined();
      }
    }
  });
});
