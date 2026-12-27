import { describe, it, expect, beforeAll } from "vitest";
import { PDFDocument } from "pdf-lib";
import { readFileSync, mkdtempSync, writeFileSync, readFileSync as rf, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { embedInPdf, embedOptionsForProfile, fromPdf, FromPdfError, completeInvoice, writeCii, checkProfile } from "../src/index.js";
import { runTool, tools } from "../src/ai.js";
import type { Invoice } from "../src/model.js";

const BASE = new Uint8Array(readFileSync("test/fixtures/base-pdfa3b.pdf"));
const XR: Invoice = JSON.parse(readFileSync("test/fixtures/xrechnung.json", "utf8"));
let PLAIN: Uint8Array;
beforeAll(async () => {
  const doc = await PDFDocument.create();
  doc.addPage().drawText("Invoice 1001  Total 119.00 EUR");
  PLAIN = await doc.save(); // a plain PDF: no embedded XML
});

/** A fake PDFCog API: answers /einvoice/from-pdf with the given invoice, as the real one does (merged, with missing). */
function fakeApi(answer: (body: Record<string, unknown>) => Record<string, unknown>, opts: { job?: boolean; status?: number } = {}) {
  const calls: { path: string; body?: Record<string, unknown>; auth?: string }[] = [];
  const f = (async (url: string, init: RequestInit = {}) => {
    const path = new URL(url).pathname;
    const body = typeof init.body === "string" ? JSON.parse(init.body) : undefined;
    calls.push({ path, body, auth: (init.headers as Record<string, string>)?.Authorization });
    const j = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { "content-type": "application/json" } });
    if (path === "/api/v1/einvoice/from-pdf") {
      if (opts.status) return j({ error: "Limit reached.", code: "rate_limited" }, opts.status);
      return opts.job ? j({ jobId: "job_123456" }, 202) : j(answer(body!));
    }
    if (path === "/api/v1/jobs/job_123456") return j({ status: "ready" });
    if (path === "/api/v1/jobs/job_123456/result") return j(answer(calls[0]!.body!));
    return j({ error: "no route" }, 404);
  }) as unknown as typeof fetch;
  return { f, calls };
}

describe("fromPdf", () => {
  it("reads embedded XML locally, with no API call, and rewrites it in the asked profile", async () => {
    const hybrid = await embedInPdf(BASE, writeCii(XR, "xrechnung"), embedOptionsForProfile("xrechnung"));
    const { f, calls } = fakeApi(() => ({}));
    const r = await fromPdf(hybrid, { profile: "xrechnung", fetch: f, apiKey: "" });
    expect(calls).toHaveLength(0);
    expect(r.source).toBe("embedded-xml");
    expect(r.status).toBe("valid");
    expect(r.xml).toContain("CrossIndustryInvoice");
    const ubl = await fromPdf(hybrid, { profile: "xrechnung-ubl" });
    expect(ubl.status).toBe("valid");
    expect(ubl.xml).toContain("<Invoice");
  });

  it("sends a plain PDF to the API, then checks and writes locally", async () => {
    const { f, calls } = fakeApi((b) => ({ status: "valid", profile: b.profile, invoice: XR, missing: [], xml: "<from-server/>", readWarnings: ["The page was read by OCR: check every value."] }));
    const r = await fromPdf(PLAIN, { apiKey: "pdfcog_test", fetch: f, invoice: { buyerReference: "991-1234-56" } });
    expect(calls[0]!.path).toBe("/api/v1/einvoice/from-pdf");
    expect(calls[0]!.auth).toBe("Bearer pdfcog_test");
    expect(calls[0]!.body!.profile).toBe("xrechnung");
    expect(calls[0]!.body!.invoice).toEqual({ buyerReference: "991-1234-56" });
    expect((calls[0]!.body!.file as { base64: string }).base64.length).toBeGreaterThan(100);
    expect(r.source).toBe("pdfcog-api");
    expect(r.status).toBe("valid");
    expect(r.xml).not.toBe("<from-server/>"); // the XML is always written here
    expect(r.xml).toContain("CrossIndustryInvoice");
    expect(r.notes[0]).toMatch(/OCR/);
    expect(r.api && "xml" in r.api).toBe(false);
  });

  it("passes on what the API found missing and writes no XML", async () => {
    const partial = { ...XR, buyerReference: undefined, seller: { ...XR.seller, vatId: undefined } };
    const { f } = fakeApi(() => ({ status: "unsure", invoice: partial, missing: ["buyerReference", "seller.vatId"], xml: null }));
    const r = await fromPdf(PLAIN, { apiKey: "k", fetch: f });
    expect(r.status).toBe("unsure");
    expect(r.xml).toBeNull();
    expect(r.missing).toEqual(expect.arrayContaining(["buyerReference", "seller.vatId"]));
    expect(r.issues.some((i) => i.severity === "error")).toBe(true);
  });

  it("does not trust a server that says valid when the local rules fail", async () => {
    const broken = { ...XR, lines: XR.lines.map((l) => ({ ...l, lineNet: 1 })) };
    const { f } = fakeApi(() => ({ status: "valid", invoice: broken, missing: [], xml: "<x/>" }));
    const r = await fromPdf(PLAIN, { apiKey: "k", fetch: f });
    expect(r.status).toBe("unsure");
    expect(r.xml).toBeNull();
  });

  it("follows a job, and reads links by url", async () => {
    const { f, calls } = fakeApi(() => ({ status: "valid", invoice: XR, missing: [] }), { job: true });
    const r = await fromPdf({ url: "https://example.com/i.pdf" }, { apiKey: "k", fetch: f });
    expect(calls[0]!.body!.url).toBe("https://example.com/i.pdf");
    expect(r.status).toBe("valid");
  });

  it("explains a missing key, API errors, offline mode and non-PDFs", async () => {
    const old = process.env.PDFCOG_API_KEY;
    delete process.env.PDFCOG_API_KEY;
    await expect(fromPdf(PLAIN, {})).rejects.toMatchObject({ code: "no_api_key" });
    process.env.PDFCOG_API_KEY = old;
    const { f } = fakeApi(() => ({}), { status: 429 });
    await expect(fromPdf(PLAIN, { apiKey: "k", fetch: f })).rejects.toMatchObject({ code: "rate_limited", status: 429 });
    expect((await fromPdf(PLAIN, { offline: true })).status).toBe("needs_api");
    await expect(fromPdf(new TextEncoder().encode("hello"), {})).rejects.toBeInstanceOf(FromPdfError);
  });

  it("completeInvoice merges seller, buyer, vat and invoice fields", () => {
    const inv = completeInvoice(XR, { seller: { vatId: "DE999999999" }, vat: { category: "Z" }, invoice: { buyerReference: "X-1" } });
    expect(inv.seller.vatId).toBe("DE999999999");
    expect(inv.seller.name).toBe(XR.seller.name);
    expect(inv.lines.every((l) => l.vatCategory === "Z")).toBe(true);
    expect(inv.buyerReference).toBe("X-1");
    expect(XR.buyerReference).not.toBe("X-1"); // the input is not changed
    expect(checkProfile(completeInvoice(XR, {}), "xrechnung").filter((i) => i.severity === "error")).toHaveLength(0);
  });
});

describe("pdf_to_einvoice tool and CLI", () => {
  it("is listed for agents and reports offline needs", async () => {
    expect(tools.some((t) => t.name === "pdf_to_einvoice")).toBe(true);
    const dir = mkdtempSync(join(tmpdir(), "ik-"));
    const hybrid = await embedInPdf(BASE, writeCii(XR, "xrechnung"), embedOptionsForProfile("xrechnung"));
    const pdfPath = join(dir, "h.pdf");
    writeFileSync(pdfPath, hybrid);
    const out = join(dir, "out.xml");
    const r = await runTool("pdf_to_einvoice", { path: pdfPath, outputPath: out });
    expect(r.status).toBe("valid");
    expect(existsSync(out)).toBe(true);
    expect(String(r.xml)).toMatch(/written to/);
  });

  it("invoice-kit xrechnung writes the XML from a hybrid PDF and exits 1 when unsure", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ik-"));
    const hybrid = await embedInPdf(BASE, writeCii(XR, "xrechnung"), embedOptionsForProfile("xrechnung"));
    writeFileSync(join(dir, "h.pdf"), hybrid);
    const cli = ["--import", "tsx", "src/cli.ts"];
    const hasTsx = existsSync("node_modules/tsx");
    const cmd = hasTsx ? cli : ["dist/cli.js"];
    if (!hasTsx && !existsSync("dist/cli.js")) return;
    const ok = spawnSync(process.execPath, [...cmd, "xrechnung", join(dir, "h.pdf"), "-o", join(dir, "x.xml")], { encoding: "utf8" });
    expect(ok.status, ok.stderr).toBe(0);
    expect(rf(join(dir, "x.xml"), "utf8")).toContain("CrossIndustryInvoice");
    const bad = spawnSync(process.execPath, [...cmd, "xrechnung", join(dir, "h.pdf"), "--set", "buyerReference=", "-o", join(dir, "y.xml")], { encoding: "utf8" });
    expect(bad.status).toBe(1);
    expect(bad.stderr).toMatch(/buyerReference|BR-DE/);
    writeFileSync(join(dir, "plain.pdf"), PLAIN);
    const off = spawnSync(process.execPath, [...cmd, "xrechnung", join(dir, "plain.pdf"), "--offline"], { encoding: "utf8" });
    expect(off.status).toBe(1);
    expect(off.stderr).toMatch(/needs_api/);
  });
});
