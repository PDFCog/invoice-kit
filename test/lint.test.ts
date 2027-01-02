import { describe, it, expect } from "vitest";
import { PDFDocument, PDFName, PDFDict, PDFArray } from "pdf-lib";
import { readFileSync, existsSync, mkdtempSync, writeFileSync, copyFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { lint, amountsIn, ibansIn, ruleHelp, RULE_HELP_CODES, writeCii, writeUbl, embedInPdf, inspectPdf, type Invoice } from "../src/index.js";

const FULL = JSON.parse(readFileSync("test/fixtures/full.json", "utf8")) as Invoice;
const BASE = new Uint8Array(readFileSync("test/fixtures/base-pdfa3b.pdf"));
const PAGE = new Uint8Array(readFileSync("test/fixtures/lint/page-text.pdf"));
const XR = writeCii(FULL, "xrechnung");
const codes = (r: { findings: { code: string }[] }) => r.findings.map((f) => f.code);
/** The invoice printed on test/fixtures/lint/page-text.pdf. */
const PRINTED: Invoice = {
  ...FULL,
  number: "NL-2026-0412",
  lines: [
    { id: "1", name: "Brand workshop (full day)", quantity: 2, unitPrice: 1250, vatCategory: "S", vatRate: 19 },
    { id: "2", name: "Design system licence, 12 months", quantity: 1, unitPrice: 3480, vatCategory: "S", vatRate: 19 },
    { id: "3", name: "Support hours", quantity: 12, unitPrice: 95, vatCategory: "S", vatRate: 19 },
    { id: "4", name: "Icon set, 40 icons", quantity: 40, unitPrice: 18.5, vatCategory: "S", vatRate: 19 },
  ],
  totals: undefined,
} as Invoice;
const hybrid = (inv: Invoice, base = BASE) => embedInPdf(base, writeCii(inv, "factur-x-en16931"), { forcePdfaClaim: true });

describe("lint: XML layer", () => {
  it("accepts a valid XRechnung in both syntaxes and makes no network request", async () => {
    for (const xml of [XR, writeUbl(FULL, "xrechnung-ubl")]) {
      const r = await lint(xml);
      expect(r.findings.filter((f) => f.severity === "error")).toEqual([]);
      expect(r).toMatchObject({ kind: "xml", status: "valid", profile: expect.stringContaining("xrechnung"), offline: true, layers: { xml: "pass", pdf: "skipped", visual: "skipped" } });
      expect(r.totals).toMatchObject({ currency: "EUR", grandTotal: 1243.5 });
    }
  });
  it("takes bytes as well as text", async () => {
    expect((await lint(new TextEncoder().encode(XR))).status).toBe("valid");
  });
  it("names the rule, the field and the fix for each error, in the language asked for", async () => {
    const bad = XR.replace("<ram:InvoiceCurrencyCode>EUR", "<ram:InvoiceCurrencyCode>ABC").replace(/<ram:BuyerReference>[^<]*<\/ram:BuyerReference>/, "");
    const en = await lint(bad);
    expect(en.status).toBe("invalid");
    expect(en.layers.xml).toBe("fail");
    expect(codes(en)).toEqual(expect.arrayContaining(["BR-CL-04", "BR-DE-15"]));
    const f = en.findings.find((x) => x.code === "BR-DE-15")!;
    expect(f).toMatchObject({ layer: "xml", severity: "error", field: expect.stringContaining("BT-10") });
    const de = (await lint(bad, { lang: "de" })).findings.find((x) => x.code === "BR-DE-15")!;
    const fr = (await lint(bad, { lang: "fr" })).findings.find((x) => x.code === "BR-DE-15")!;
    expect(new Set([f.fix, de.fix, fr.fix]).size).toBe(3);
    expect(en.summary.errors).toBe(en.findings.filter((x) => x.severity === "error").length);
  });
  it("reports broken XML and files that are no invoice without throwing", async () => {
    expect(codes(await lint("<a><b></a>"))).toContain("XML-SYNTAX");
    expect(codes(await lint("<html><body>hello</body></html>"))).toContain("XML-NOT-INVOICE");
    expect((await lint("")).status).toBe("invalid");
    expect((await lint(new Uint8Array([0, 1, 2, 3, 255]))).status).toBe("invalid");
    expect((await lint("<a>".repeat(5000))).status).toBe("invalid");
  });
  it("does not expand entities or fetch anything a file points to", async () => {
    const r = await lint(`<?xml version="1.0"?><!DOCTYPE x [<!ENTITY e SYSTEM "file:///etc/passwd">]>` + XR.replace(/^<\?xml[^>]*\?>/, ""));
    expect(r.status).toBe("invalid");
    expect(JSON.stringify(r)).not.toContain("root:");
  });
  it("checks against the profile asked for instead of the declared one", async () => {
    const plain = writeCii({ ...FULL, buyerReference: undefined } as Invoice, "factur-x-en16931");
    expect((await lint(plain)).status).toBe("valid");
    expect(codes(await lint(plain, { profile: "xrechnung" }))).toContain("BR-DE-15");
  });
});

describe("lint: PDF container layer", () => {
  it("accepts a hybrid PDF written by this kit", async () => {
    const r = await lint(await hybrid(FULL), { pdfText: false });
    expect(r.findings.filter((f) => f.severity === "error")).toEqual([]);
    expect(r).toMatchObject({ kind: "pdf", status: "valid", syntax: "cii", layers: { xml: "pass", pdf: "pass", visual: "skipped" } });
  });
  it("says a plain PDF is not an e-invoice", async () => {
    const r = await lint(BASE, { pdfText: false });
    expect(r.status).toBe("invalid");
    expect(codes(r)).toEqual(["PDF-NO-XML"]);
  });
  it("reports a file that only looks like a PDF", async () => {
    const r = await lint(new TextEncoder().encode("%PDF-1.7\nnot really"), { pdfText: false });
    expect(r.status).toBe("invalid");
    expect(r.findings[0]!.layer).toBe("pdf");
  });
  it("finds a missing /AF entry and a missing AFRelationship", async () => {
    const doc = await PDFDocument.load(await hybrid(FULL), { updateMetadata: false });
    doc.catalog.delete(PDFName.of("AF"));
    const names = doc.catalog.lookup(PDFName.of("Names"), PDFDict).lookup(PDFName.of("EmbeddedFiles"), PDFDict).lookup(PDFName.of("Names"), PDFArray);
    (names.lookup(1, PDFDict)).delete(PDFName.of("AFRelationship"));
    const r = await lint(await doc.save({ useObjectStreams: false }), { pdfText: false });
    expect(codes(r)).toEqual(expect.arrayContaining(["PDF-AF-LIST", "PDF-AF-RELATIONSHIP"]));
    expect(r.layers.pdf).toBe("fail");
    expect(r.layers.xml).toBe("pass");
  });
  it("finds XMP that names another file or another profile", async () => {
    const good = Buffer.from(await hybrid(FULL)).toString("latin1");
    const tamper = (from: string, to: string) => { expect(good).toContain(from); expect(to.length).toBe(from.length); return new Uint8Array(Buffer.from(good.split(from).join(to), "latin1")); };
    const info = await inspectPdf(new Uint8Array(Buffer.from(good, "latin1")));
    expect(info.fx.DocumentFileName).toBe("factur-x.xml");
    expect(codes(await lint(tamper("<fx:DocumentFileName>factur-x.xml", "<fx:DocumentFileName>factur-y.xml"), { pdfText: false }))).toContain("PDF-XMP-FILENAME");
    expect(codes(await lint(tamper("<fx:ConformanceLevel>EN 16931", "<fx:ConformanceLevel>EXTENDED"), { pdfText: false }))).toContain("PDF-XMP-PROFILE");
  });
  it("reports a PDF without a PDF/A-3 claim", async () => {
    const good = Buffer.from(await hybrid(FULL)).toString("latin1");
    expect(good).toContain("<pdfaid:part>3</pdfaid:part>");
    const r = await lint(new Uint8Array(Buffer.from(good.split("<pdfaid:part>3</pdfaid:part>").join("<pdfaid:part>1</pdfaid:part>"), "latin1")), { pdfText: false });
    expect(codes(r)).toContain("PDF-NOT-PDFA3");
  });
  it("reports the XML errors of the embedded invoice", async () => {
    const xml = writeCii(FULL, "factur-x-en16931").replace("<ram:InvoiceCurrencyCode>EUR", "<ram:InvoiceCurrencyCode>ABC");
    const r = await lint(await embedInPdf(BASE, xml, { forcePdfaClaim: true }), { pdfText: false });
    expect(r.layers).toMatchObject({ xml: "fail", pdf: "pass" });
    expect(codes(r)).toContain("BR-CL-04");
  });
});

describe("lint: page against XML", () => {
  const TEXT = "Acme GmbH  Invoice RE-2026-0042\nNet 1.050,00  VAT 193,50\nTotal 1.243,50 EUR\nIBAN DE89 3704 0044 0532 0130 00";
  it("passes when the page prints what the XML charges", async () => {
    const r = await lint(await hybrid(FULL), { pdfText: TEXT });
    expect(r.layers.visual).toBe("pass");
    expect(r.findings.filter((f) => f.layer === "visual")).toEqual([]);
  });
  it("fails when the page shows another total than the XML", async () => {
    const r = await lint(await hybrid(FULL), { pdfText: TEXT.replace("1.243,50", "1.143,50") });
    expect(r.status).toBe("invalid");
    expect(r.layers).toEqual({ xml: "pass", pdf: "pass", visual: "fail" });
    expect(r.findings.find((f) => f.code === "VISUAL-TOTAL-MISMATCH")).toMatchObject({ severity: "error", path: "totals.grandTotal", fix: expect.any(String) });
  });
  it("fails when the page prints another bank account than the XML pays to", async () => {
    const r = await lint(await hybrid(FULL), { pdfText: TEXT.replace("DE89 3704 0044 0532 0130 00", "GB82 WEST 1234 5698 7654 32") });
    expect(codes(r)).toContain("VISUAL-IBAN-MISMATCH");
    expect(r.status).toBe("invalid");
  });
  it("warns when the invoice number is not on the page", async () => {
    const r = await lint(await hybrid(FULL), { pdfText: TEXT.replace("RE-2026-0042", "RE-2026-0043") });
    expect(r.findings.find((f) => f.code === "VISUAL-NUMBER-MISSING")?.severity).toBe("warning");
    expect(r.status).toBe("valid");
  });
  it("warns instead of failing when the page is a scan", async () => {
    const r = await lint(await hybrid(FULL), { pdfText: "  " });
    expect(codes(r)).toContain("VISUAL-NO-TEXT");
    expect(r.status).toBe("valid");
    expect(r.layers.visual).toBe("skipped");
  });
  it("reads the page itself when pdfx.js is installed", async () => {
    const good = await lint(await hybrid(PRINTED, PAGE));
    expect(good.findings.filter((f) => f.layer === "visual")).toEqual([]);
    expect(good.layers.visual).toBe("pass");
    expect(good.totals?.grandTotal).toBe(9353.4);
    const bad = await lint(await hybrid(FULL, PAGE));
    expect(codes(bad)).toEqual(expect.arrayContaining(["VISUAL-TOTAL-MISMATCH", "VISUAL-NUMBER-MISSING"]));
  });
});

describe("amountsIn / ibansIn", () => {
  it("reads German, English, French and Swiss number styles", () => {
    for (const s of ["1.323,50", "1,323.50", "1 323,50", "1\u00a0323,50", "1'323.50", "1323.50", "1323,5"]) expect(amountsIn(`Total ${s} EUR`).has(132350n), s).toBe(true);
    expect(amountsIn("595 EUR").has(59500n)).toBe(true);
    expect(amountsIn("Qty 2 x 25,00").has(2500n)).toBe(true);
    expect(amountsIn("no numbers here").size).toBe(0);
  });
  it("keeps two numbers next to each other apart", () => {
    const a = amountsIn("2 1.250,00 2.500,00");
    expect(a.has(125000n) && a.has(250000n)).toBe(true);
  });
  it("finds valid IBANs with or without spaces and ignores look-alikes", () => {
    expect(ibansIn("IBAN: DE89 3704 0044 0532 0130 00 BIC COBADEFFXXX")).toEqual(["DE89370400440532013000"]);
    expect(ibansIn("gb82west12345698765432")).toEqual(["GB82WEST12345698765432"]);
    expect(ibansIn("DE00 3704 0044 0532 0130 00 and AB12 is not one")).toEqual([]);
  });
});

describe("ruleHelp", () => {
  it("has a field or a fix in English, German and French for every rule the checks can raise", () => {
    const src = readFileSync("src/check.ts", "utf8") + readFileSync("src/lint.ts", "utf8");
    const raised = new Set([...src.matchAll(/"((?:BR|PEPPOL|XML|PDF|VISUAL|PROFILE)-[A-Z0-9-]+)"/g)].map((m) => m[1]!));
    expect(raised.size).toBeGreaterThan(60);
    const missing = [...raised].filter((c) => !RULE_HELP_CODES.includes(c));
    expect(missing).toEqual([]);
    for (const c of RULE_HELP_CODES) {
      const fixes = (["en", "de", "fr"] as const).map((l) => ruleHelp(c, l).fix);
      for (const f of fixes) expect(f, c).toMatch(/\S{3}/);
      expect(new Set(fixes).size, c).toBe(3);
    }
  });
  it("returns nothing for a rule it does not know", () => expect(ruleHelp("BR-NOPE")).toEqual({}));
});

describe.skipIf(!existsSync("dist/cli.js"))("cli lint (built)", () => {
  const run = (...a: string[]) => spawnSync("node", ["dist/cli.js", ...a], { encoding: "utf8" });
  const dir = mkdtempSync(join(tmpdir(), "ik-lint-"));
  writeFileSync(join(dir, "ok.xml"), XR);
  writeFileSync(join(dir, "bad.xml"), XR.replace("<ram:InvoiceCurrencyCode>EUR", "<ram:InvoiceCurrencyCode>ABC"));
  copyFileSync("test/fixtures/base-pdfa3b.pdf", join(dir, "plain.pdf"));
  writeFileSync(join(dir, "notes.txt"), "ignored");
  it("exits 0 for a valid file and 1 when any file fails", () => {
    expect(run("lint", join(dir, "ok.xml")).status).toBe(0);
    const r = run("lint", dir);
    expect(r.status).toBe(1);
    expect(r.stdout + r.stderr).toContain("BR-CL-04");
    expect(r.stdout + r.stderr).toContain("PDF-NO-XML");
    expect(r.stdout + r.stderr).not.toContain("notes.txt");
  });
  it("prints JSON reports and GitHub annotations", () => {
    const j = JSON.parse(run("lint", join(dir, "bad.xml"), "--format", "json").stdout);
    const rep = Array.isArray(j) ? j[0] : j;
    expect(rep.status).toBe("invalid");
    expect(rep.offline).toBe(true);
    expect(run("lint", join(dir, "bad.xml"), "--format", "github").stdout).toMatch(/^::error file=.*bad\.xml,title=BR-CL-04::/m);
  });
  it("prints the fixes in German", () => {
    const en = run("lint", join(dir, "bad.xml")), de = run("lint", join(dir, "bad.xml"), "--lang", "de");
    expect(de.stdout + de.stderr).not.toBe(en.stdout + en.stderr);
  });
  it("refuses a wrong option with exit code 2", () => {
    expect(run("lint").status).toBe(2);
    expect(run("lint", join(dir, "ok.xml"), "--lang", "xx").status).toBe(2);
    expect(run("lint", join(dir, "ok.xml"), "--format", "yaml").status).toBe(2);
  });
});
