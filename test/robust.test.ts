import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { check, checkProfile, embedInPdf, extractFromPdf, readCii, writeCii, type Invoice } from "../src/index.js";

const good = (): Invoice => JSON.parse(readFileSync("examples/invoice.json", "utf8"));
const rules = (inv: unknown) => check(inv as Invoice).map((i) => i.rule);

describe("input that does not match the types (parsed JSON)", () => {
  it.each([null, undefined, "x", 7, []])("check(%j) reports MODEL and does not throw", (v) => {
    expect(rules(v)).toEqual(["MODEL"]);
  });
  it("reports a string, NaN, Infinity or oversized number with its path", () => {
    for (const bad of ["100", NaN, Infinity, 1e300]) {
      const inv = good() as unknown as { lines: { unitPrice: unknown }[] };
      inv.lines[0]!.unitPrice = bad;
      const issues = check(inv as unknown as Invoice);
      expect(issues.map((i) => i.rule)).toEqual(["MODEL"]);
      expect(issues[0]!.path).toBe("lines[0].unitPrice");
    }
  });
  it("reports wrong containers", () => {
    expect(rules({ ...good(), lines: "x" })).toEqual(["MODEL"]);
    expect(rules({ ...good(), lines: [null] })).toEqual(["MODEL"]);
    expect(rules({ ...good(), buyer: { name: "x" } })).toEqual(["MODEL"]);
    expect(rules({ ...good(), totals: { lineNet: "1" } })).toContain("MODEL");
    expect(rules({ ...good(), typeCode: "999" })).toEqual(["MODEL"]);
    const l = good(); (l.lines[0] as unknown as { vatCategory: string }).vatCategory = "X";
    expect(rules(l)).toEqual(["MODEL"]);
  });
  it("checkProfile handles the same input, and refuses an unknown profile", () => {
    expect(checkProfile({} as Invoice, "xrechnung").length).toBeGreaterThan(0);
    expect(checkProfile(null as unknown as Invoice, "xrechnung").map((i) => i.rule)).toEqual(["MODEL"]);
    expect(() => checkProfile(good(), "nope" as never)).toThrow(/Unknown profile/);
  });
  it("writeCii refuses it with a clear error and never writes NaN", () => {
    for (const v of [null, {}, "x", { ...good(), lines: "x" }, { ...good(), seller: undefined }])
      expect(() => writeCii(v as Invoice, "factur-x-en16931")).toThrow(/^Invalid invoice: /);
    const inv = good(); inv.lines[0]!.quantity = NaN;
    expect(() => writeCii(inv, "factur-x-en16931")).toThrow(/finite number/);
  });
  it("a valid invoice is unaffected", () => {
    expect(check(good())).toEqual([]);
    expect(writeCii(good(), "factur-x-en16931")).toContain("<ram:GrandTotalAmount>1243.50</ram:GrandTotalAmount>");
  });
});

describe("dates and line ids", () => {
  it("BR-3 needs a real calendar date", () => {
    expect(rules({ ...good(), issueDate: "2026-02-30" })).toContain("BR-3");
    expect(rules({ ...good(), issueDate: "9999-99-99" })).toContain("BR-3");
    expect(rules({ ...good(), issueDate: "2028-02-29" })).not.toContain("BR-3");
  });
  it("a due date that is not a date is a MODEL issue", () => {
    expect(rules({ ...good(), dueDate: "soon" })).toEqual(["MODEL"]);
  });
  it("BR-21: every line needs an id", () => {
    const inv = good(); inv.lines[1]!.id = " ";
    const issues = check(inv);
    expect(issues.map((i) => i.rule)).toEqual(["BR-21"]);
    expect(issues[0]!.path).toBe("lines[1].id");
  });
});

describe("damaged files", () => {
  const enc = (s: string) => new TextEncoder().encode(s);
  it("a damaged PDF gives one clear error from extractFromPdf and embedInPdf", async () => {
    await expect(extractFromPdf(enc("%PDF-1.7\n"))).rejects.toThrow(/Not a readable PDF/);
    await expect(embedInPdf(enc("%PDF-1.7\n"), writeCii(good(), "factur-x-en16931"))).rejects.toThrow(/Not a readable PDF/);
    await expect(extractFromPdf(enc("hello"))).rejects.toThrow();
  });
  it("wrong argument types are named", async () => {
    await expect(extractFromPdf("x" as unknown as Uint8Array)).rejects.toThrow(/Uint8Array/);
    expect(() => readCii(null as unknown as string)).toThrow(/must be a string/);
  });
  it("entities are not expanded and external entities are refused", () => {
    const body = writeCii(good(), "factur-x-en16931").replace(/^<\?xml[^>]*\?>\s*/, "");
    const bomb = `<!ENTITY a "aaaaaaaaaa"><!ENTITY b "&a;&a;&a;&a;&a;&a;&a;&a;&a;&a;"><!ENTITY c "&b;&b;&b;&b;&b;&b;&b;&b;&b;&b;">`;
    const r = readCii(`<?xml version="1.0"?><!DOCTYPE l [${bomb}]>${body.replace("INV-2026-001", "&c;")}`);
    expect(r.number.length).toBeLessThan(10);
    expect(() => readCii(`<?xml version="1.0"?><!DOCTYPE l [<!ENTITY x SYSTEM "file:///etc/passwd">]>${body}`)).toThrow(/External entities/);
  });
});
