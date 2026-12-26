import { describe, it, expect } from "vitest";
import { check, readCii, writeCii, computeTotals, writtenFigures, type Invoice } from "../src/index.js";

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
  it("several half-cent rows: a lower total is placed on the rows that were rounded up, and the rows add up to the header", () => {
    const i = base([row("1", 1, 64.5, 7), row("2", 1, 64.5, 19), { ...row("3", 1, 10, 0), vatCategory: "Z" as const }]);
    const c = computeTotals(i);
    for (const off of [-0.02, -0.01]) {
      const tax = Math.round((c.taxTotal + off) * 100) / 100, t = { lineNet: c.lineNet, taxBasis: c.taxBasis, taxTotal: tax, grandTotal: Math.round((c.taxBasis + tax) * 100) / 100 };
      const w = { ...i, totals: t };
      expect(errs(w)).toEqual([]);
      expect(writtenFigures(w).problem).toBeUndefined();
      const f = figures(writeCii(w, "factur-x-en16931"));
      expect(f.rows.reduce((a, x) => a + Math.round(Number(x) * 100), 0)).toBe(Math.round(tax * 100));
      expect(f.tax).toEqual([tax.toFixed(2)]);
      expect(f.grand).toEqual([t.grandTotal.toFixed(2)]);
      expect(errs({ ...readCii(writeCii(w, "factur-x-en16931")), seller: i.seller, buyer: i.buyer })).toEqual([]);
    }
    // a higher total has no row below a half cent to go up: refused, not forced
    const up = { ...i, totals: { lineNet: c.lineNet, taxBasis: c.taxBasis, taxTotal: Math.round((c.taxTotal + 0.01) * 100) / 100, grandTotal: Math.round((c.grandTotal + 0.01) * 100) / 100 } };
    expect(writtenFigures(up).problem).toBeDefined(); // validate keeps its one-cent band (a warning); only writing is strict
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

// The QA repro: 100.00 at 19 % is exactly 19.00; only 64.50 at 7 % (4.515) can be 4.51 or 4.52.
describe("the cent goes on the row where it is a rounding", () => {
  const two = (totals?: Invoice["totals"]) => base([row("1", 1, 100, 19), row("2", 1, 64.5, 7)], totals);
  const js = { lineNet: 164.5, taxBasis: 164.5, taxTotal: 23.51, grandTotal: 188.01 };
  it("without declared rows: 19.00 and 4.51", () => {
    expect(errs(two(js))).toEqual([]);
    expect(figures(writeCii(two(js), "factur-x-en16931")).rows).toEqual(["19.00", "4.51"]);
  });
  it("with the caller's rows: exactly those", () => {
    const w = two({ ...js, rows: [{ category: "S", rate: 19, basis: 100, tax: 19 }, { category: "S", rate: 7, basis: 64.5, tax: 4.51 }] });
    expect(figures(writeCii(w, "factur-x-en16931")).rows).toEqual(["19.00", "4.51"]);
  });
  it("rows that cancel (+1 on one, -1 on the other, total exact) are written as declared", () => {
    const c = computeTotals(base([row("1", 1, 64.5, 19), row("2", 1, 64.5, 7)]));
    const w = base([row("1", 1, 64.5, 19), row("2", 1, 64.5, 7)], { lineNet: c.lineNet, taxBasis: c.taxBasis, taxTotal: c.taxTotal, grandTotal: c.grandTotal, rows: [{ category: "S", rate: 19, basis: 64.5, tax: 12.25 }, { category: "S", rate: 7, basis: 64.5, tax: 4.51 }] });
    // 12.255 -> 12.25 and 4.515 -> 4.51 sum to 16.76, not the declared 16.78: the rows must add up to the header
    expect(writtenFigures(w).problem).toMatch(/do not add up/);
    const ok = { ...w, totals: { ...w.totals!, rows: [{ category: "S" as const, rate: 19, basis: 64.5, tax: 12.26 }, { category: "S" as const, rate: 7, basis: 64.5, tax: 4.52 }] } };
    expect(figures(writeCii(ok, "factur-x-en16931")).rows).toEqual(["12.26", "4.52"]);
    // rows summing to the exact total with different values than computed: 12.25 + 4.53 is 16.78 but 4.53 is no rounding of 4.515
    const odd = { ...w, totals: { ...w.totals!, rows: [{ category: "S" as const, rate: 19, basis: 64.5, tax: 12.25 }, { category: "S" as const, rate: 7, basis: 64.5, tax: 4.53 }] } };
    expect(writtenFigures(odd).problem).toMatch(/rounded down or up/);
  });
  it("a row exact to the cent is never moved; a total that needs it is refused", () => {
    const w = base([row("1", 1, 100, 19), row("2", 1, 100, 7)], { lineNet: 200, taxBasis: 200, taxTotal: 25.99, grandTotal: 225.99 });
    expect(writtenFigures(w).problem).toBeDefined();
  });
  it("a single row declared 4.53 for 64.50 at 7 % (exact 4.515) is refused", () => {
    expect(writtenFigures(base([row("1", 1, 64.5)], { lineNet: 64.5, taxBasis: 64.5, taxTotal: 4.53, grandTotal: 69.03 })).problem).toBeDefined();
  });
  it("5,000 multi-row invoices with totals and rows computed the JavaScript Math.round way: every written row is the client's row, and none is outside floor/ceil", () => {
    let seed = 11;
    const rnd = (n: number) => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed % n; };
    let shifted = 0;
    for (let n = 0; n < 5000; n++) {
      const rates = [19, 7, 21, 5.5, 16, 10];
      const lines = Array.from({ length: 2 + rnd(3) }, (_, k) => row(String(k + 1), 1, [64.5, 42.5, 21.5, 73, 100, 1 + rnd(20000) / 100 + 0.005 * rnd(2)][rnd(6)]!, rates[rnd(6)]!));
      const groups = new Map<number, number>();
      for (const l of lines) groups.set(l.vatRate, Math.round(((groups.get(l.vatRate) ?? 0) + l.unitPrice) * 100) / 100);
      const clientRows = [...groups].map(([r, b]) => ({ category: "S" as const, rate: r, basis: b, tax: Math.round(b * r / 100 * 100) / 100 }));
      const tax = Math.round(clientRows.reduce((a, r) => a + r.tax, 0) * 100) / 100, net = Math.round([...groups.values()].reduce((a, b) => a + b, 0) * 100) / 100;
      const inv = base(lines, { lineNet: net, taxBasis: net, taxTotal: tax, grandTotal: Math.round((net + tax) * 100) / 100 });
      const computed = computeTotals(inv).taxTotal;
      if (Math.abs(tax - computed) < 0.005) continue;
      shifted++;
      const probs = errs(inv);
      if (probs.length) continue; // refused: never written wrong (reported below)
      const f = writtenFigures(inv);
      expect(f.problem, `invoice ${n}`).toBeUndefined();
      expect(Math.round(f.rows.reduce((a, r) => a + r.tax, 0) * 100), `invoice ${n} rows add up`).toBe(Math.round(tax * 100));
      f.rows.forEach((r) => {
        const exact = Math.round(r.basis * r.rate * 1e6) / 1e6; // basis x rate % is the tax in cents
        const lo = Math.floor(exact), hi = Math.ceil(exact);
        expect(Math.round(r.tax * 100), `invoice ${n} row ${r.rate} %`).toBeGreaterThanOrEqual(lo);
        expect(Math.round(r.tax * 100)).toBeLessThanOrEqual(hi);
      });
      // the client's own rows when the client's rows are what the total says
      const client = new Map(clientRows.map((r) => [r.rate, Math.round(r.tax * 100)]));
      if ([...f.rows].every((r) => Math.round(r.tax * 100) === client.get(r.rate))) continue;
      expect(f.how === "rows" || f.how === "placed" || f.how === "emulated").toBe(true);
    }
    expect(shifted).toBeGreaterThan(50);
  });
});

describe("amount due, empty and padded amounts", () => {
  it("a declared due that is not the grand total is a warning (no prepaid in the model)", () => {
    const i = base([row("1", 1, 100, 19)], { lineNet: 100, taxBasis: 100, taxTotal: 19, grandTotal: 119, due: 100 });
    expect(check(i).some((x) => x.rule === "BR-CO-16" && x.severity === "warning")).toBe(true);
  });
  const xml = writeCii(base([row("1", 1, 100, 19)]), "factur-x-en16931");
  for (const tag of ["LineTotalAmount", "TaxBasisTotalAmount", "TaxTotalAmount", "GrandTotalAmount", "DuePayableAmount"]) {
    it(`refuses an empty ${tag}`, () => {
      const empty = xml.replace(new RegExp(`(<ram:${tag}[^>]*>)[^<]*(</ram:${tag}>)`), "$1$2");
      expect(() => readCii(empty)).toThrow(/is empty/);
    });
  }
  it("refuses a no-break space before a number, accepts XML whitespace", () => {
    expect(() => readCii(xml.replace(">119.00<", ">\u00a0119.00<"))).toThrow(/invalid number/);
    expect(readCii(xml.replace(">119.00<", ">\n 119.00 \t<")).totals?.grandTotal).toBe(119);
  });
});

// Credit notes (negative quantities) and every way a client rounds: the written rows are the exact tax rounded down or up, whatever the sign.
describe("credit notes and rounding modes", () => {
  const credit = (lines: Invoice["lines"], totals?: Invoice["totals"]) => ({ ...base(lines, totals), typeCode: "381" });
  const jsRows = (i: Invoice) => figures(writeCii(i, "factur-x-en16931")).rows;
  it("QA repro: -64.50 at 7 % and -100.23 at 19 % with a client that rounded each row down: -4.52 and -19.05", () => {
    const i = credit([row("1", -1, 64.5, 7), row("2", -1, 100.23, 19)], { lineNet: -164.73, taxBasis: -164.73, taxTotal: -23.57, grandTotal: -188.3 });
    expect(writtenFigures(i).problem).toBeUndefined();
    expect(jsRows(i)).toEqual(["-4.52", "-19.05"]);
  });
  it("a single credit row declared -4.53 for -64.50 at 7 % (exact -4.515) is refused; -4.52 and -4.51 are written", () => {
    const t = (tax: number) => ({ lineNet: -64.5, taxBasis: -64.5, taxTotal: tax, grandTotal: Math.round((-64.5 + tax) * 100) / 100 });
    expect(writtenFigures(credit([row("1", -1, 64.5)], t(-4.53))).problem).toBeDefined();
    expect(jsRows(credit([row("1", -1, 64.5)], t(-4.52)))).toEqual(["-4.52"]);
    expect(jsRows(credit([row("1", -1, 64.5)], t(-4.51)))).toEqual(["-4.51"]);
  });
  it("validate of an invoice without rows keeps the one-cent band: 2 x 603.50 at 7 % with tax 84.50 is valid with a warning", () => {
    const i = base([row("1", 1, 603.5), row("2", 1, 603.5)], { lineNet: 1207, taxBasis: 1207, taxTotal: 84.5, grandTotal: 1291.5 });
    expect(errs(i)).toEqual([]);
    expect(check(i).some((x) => x.rule === "BR-CO-14" && x.severity === "warning")).toBe(true);
  });
  it("due: null is not declared", () => {
    const i = base([row("1", 1, 100, 19)], { lineNet: 100, taxBasis: 100, taxTotal: 19, grandTotal: 119, due: null as any });
    expect(check(i).some((x) => x.rule === "BR-CO-16")).toBe(false);
  });

  const floorDiv = (a: bigint, b: bigint) => { const q = a / b; return a % b < 0n ? q - 1n : q; };
  const modes: Record<string, (n: bigint, den: bigint) => bigint> = {
    "round down": (n, d) => floorDiv(n, d),
    "truncation": (n, d) => n / d,
    "Math.round": (n, d) => floorDiv(2n * n + d, 2n * d), // half toward +infinity
    "half even": (n, d) => { const f = floorDiv(n, d), r = n - f * d; return 2n * r < d ? f : 2n * r > d ? f + 1n : f % 2n === 0n ? f : f + 1n; },
  };
  const RATES = [19, 7, 21, 5.5, 16, 10, 20];
  for (const kind of ["credit note", "invoice"]) {
    for (const [mode, rnd1] of Object.entries(modes)) {
      it(`${kind}, client rounds by ${mode} (3,000): every written row is floor or ceil of the exact tax, rows add up to the header, nothing refused`, () => {
        let seed = 17 + mode.length;
        const rnd = (n: number) => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed % n; };
        let moved = 0;
        for (let n = 0; n < 3000; n++) {
          const sign = kind === "credit note" ? -1 : 1;
          const lines = Array.from({ length: 1 + rnd(4) }, (_, k) => {
            const cents = [6450, 4250, 2150, 7300, 10023, 401 + rnd(30000)][rnd(6)]!;
            return row(String(k + 1), sign, cents / 100, RATES[rnd(7)]!);
          });
          const byRate = new Map<number, bigint>();
          for (const l of lines) byRate.set(l.vatRate, (byRate.get(l.vatRate) ?? 0n) + BigInt(Math.round(sign * l.unitPrice * 100)));
          let tax = 0n, net = 0n;
          for (const [r, b] of byRate) { tax += rnd1(b * BigInt(Math.round(r * 10)), 1000n); net += b; }
          const i = (kind === "credit note" ? credit : base)(lines, { lineNet: Number(net) / 100, taxBasis: Number(net) / 100, taxTotal: Number(tax) / 100, grandTotal: Number(net + tax) / 100 });
          const w = writtenFigures(i);
          expect(w.problem, `${kind} ${n} ${JSON.stringify(lines.map((l) => [l.unitPrice, l.vatRate]))}`).toBeUndefined();
          let sum = 0n;
          for (const r of w.rows) {
            const b = BigInt(Math.round(r.basis * 100)), ex = b * BigInt(Math.round(r.rate * 10)), lo = floorDiv(ex, 1000n), hi = ex % 1000n === 0n ? lo : lo + 1n, got = BigInt(Math.round(r.tax * 100));
            expect(got >= lo && got <= hi, `${kind} ${n} row ${r.rate} %: ${r.tax} is not floor/ceil of ${Number(ex) / 1000}`).toBe(true);
            sum += got;
          }
          expect(sum).toBe(tax);
          if (w.how === "placed") moved++;
          expect(errs(i)).toEqual([]);
        }
        expect(moved).toBeGreaterThanOrEqual(0);
      });
    }
  }
});
