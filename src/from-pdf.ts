/**
 * Ordinary invoice PDF in, checked e-invoice out.
 *
 * A PDF that already carries invoice XML (ZUGFeRD, Factur-X, XRechnung) is read here, with no network.
 * Any other PDF (a plain invoice from an accounting tool, or a scan) is read by the PDFCog API
 * (POST /api/v1/einvoice/from-pdf, one request of your plan; https://pdfcog.com/pricing/). Either way the
 * invoice is checked and the XML written HERE, by this library's own rules and writers, so what you send
 * never depends on trusting a server's XML.
 *
 * Nothing is guessed: when a required field is missing or a rule fails the answer is status "unsure"
 * with `missing` and `issues`, and no XML. Add what is missing through `seller`, `buyer`, `vat` and
 * `invoice` (for example the Leitweg-ID as invoice.buyerReference) and call again.
 */
import { checkProfile, type Issue } from "./check.js";
import { extractFromPdf } from "./embed.js";
import type { Invoice, Party, Profile, VatCategory } from "./model.js";
import { readInvoiceXml } from "./read-ubl.js";
import { writeInvoice } from "./write-ubl.js";

export const DEFAULT_API = "https://api.pdfcog.com";

export interface FromPdfOptions {
  /** The e-invoice to write. Default "xrechnung" (CII). */
  profile?: Profile;
  /** Merged into the seller (an ordinary PDF rarely shows everything XRechnung needs). */
  seller?: Partial<Party> & Record<string, unknown>;
  /** Merged into the buyer as read. */
  buyer?: Partial<Party> & Record<string, unknown>;
  /** One VAT category and rate applied to every line. */
  vat?: { category?: VatCategory; rate?: number; exemptionReason?: string; exemptionReasonCode?: string };
  /** Other invoice fields, such as buyerReference (Leitweg-ID) or paymentMeans. */
  invoice?: Partial<Invoice> & Record<string, unknown>;
  /** PDFCog API key for PDFs without embedded XML. Default: the PDFCOG_API_KEY environment variable. */
  apiKey?: string;
  /** Default https://api.pdfcog.com (or PDFCOG_BASE_URL). */
  baseUrl?: string;
  /** A fetch to use instead of the global one. */
  fetch?: typeof fetch;
  /** Milliseconds to wait for the API, jobs included (default 120 000). */
  timeoutMs?: number;
  /** Never call the API: PDFs without embedded XML then answer with status "needs_api". */
  offline?: boolean;
}

export interface FromPdfResult {
  /** "valid": XML written and every rule passed. "unsure": something is missing or a rule failed (no XML). "needs_api": offline and the PDF has no XML. */
  status: "valid" | "unsure" | "needs_api";
  profile: Profile;
  /** Where the invoice data came from. */
  source: "embedded-xml" | "pdfcog-api" | "none";
  /** The e-invoice XML, when status is "valid". */
  xml: string | null;
  /** The invoice as read and completed with your options. */
  invoice: Invoice | null;
  /** Field paths that are still empty, such as "seller.vatId" or "buyerReference". */
  missing: string[];
  /** Rule results from this library's check (errors and warnings). */
  issues: Issue[];
  /** Notes worth showing a person: OCR was used, totals on the page did not add up, defaults applied. */
  notes: string[];
  /** The API's own answer, when it was called (status, readFrom, derived, validatedBy, ...), without its XML. */
  api?: Record<string, unknown>;
}

export class FromPdfError extends Error {
  constructor(message: string, readonly code: string, readonly status = 0) {
    super(message);
    this.name = "FromPdfError";
  }
}

const env = (k: string): string | undefined => (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env?.[k] || undefined;
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

function mergeDeep<T>(base: T, extra: unknown): T {
  if (!isObj(extra)) return base;
  const out: Record<string, unknown> = { ...(isObj(base) ? base : {}) };
  for (const [k, v] of Object.entries(extra)) {
    if (v === undefined) continue;
    out[k] = isObj(v) && isObj(out[k]) ? mergeDeep(out[k], v) : v;
  }
  return out as T;
}

/** Apply the caller's seller, buyer, vat and invoice fields to an invoice read locally. */
export function completeInvoice(inv: Invoice, o: Pick<FromPdfOptions, "seller" | "buyer" | "vat" | "invoice">): Invoice {
  let out: Invoice = mergeDeep(inv, o.invoice ?? {});
  if (o.seller) out = { ...out, seller: mergeDeep(out.seller, o.seller) };
  if (o.buyer) out = { ...out, buyer: mergeDeep(out.buyer, o.buyer) };
  if (o.vat && Array.isArray(out.lines)) {
    const category = o.vat.category ?? "S";
    out = {
      ...out,
      lines: out.lines.map((l) => ({
        ...l,
        vatCategory: category,
        vatRate: category === "O" ? 0 : o.vat!.rate ?? l.vatRate ?? 0,
        ...(o.vat!.exemptionReason !== undefined ? { exemptionReason: o.vat!.exemptionReason } : {}),
        ...(o.vat!.exemptionReasonCode !== undefined ? { exemptionReasonCode: o.vat!.exemptionReasonCode } : {}),
      })),
    };
  }
  return out;
}

/** Core fields that are still empty, as paths (the profile rules in checkProfile() report the rest). */
export function missingFields(inv: Partial<Invoice> | null | undefined): string[] {
  const miss: string[] = [];
  const empty = (v: unknown) => v === undefined || v === null || v === "";
  if (!inv) return ["invoice"];
  for (const k of ["number", "issueDate", "currency"] as const) if (empty(inv[k])) miss.push(k);
  for (const role of ["seller", "buyer"] as const) {
    const p = inv[role] as Partial<Party> | undefined;
    if (!p) { miss.push(role); continue; }
    if (empty(p.name)) miss.push(`${role}.name`);
    if (empty(p.address?.country)) miss.push(`${role}.address.country`);
  }
  if (!Array.isArray(inv.lines) || !inv.lines.length) miss.push("lines");
  else {
    if (inv.lines.some((l) => empty(l.vatCategory))) miss.push("lines[].vatCategory");
    if (inv.lines.some((l) => typeof l.vatRate !== "number")) miss.push("lines[].vatRate");
  }
  return miss;
}

/** Check and write locally. Never throws on a bad invoice: problems become status "unsure". */
function finish(invoice: Invoice, profile: Profile, source: FromPdfResult["source"], notes: string[], missingFromApi: string[] = [], api?: Record<string, unknown>): FromPdfResult {
  const missing = [...new Set([...missingFromApi, ...missingFields(invoice)])];
  let issues: Issue[] = [];
  try {
    issues = checkProfile(invoice, profile);
  } catch (err) {
    issues = [{ rule: "INPUT", severity: "error", message: (err as Error).message } as Issue];
  }
  const errors = issues.filter((i) => i.severity === "error");
  let xml: string | null = null;
  if (!missing.length && !errors.length) {
    try {
      xml = writeInvoice(invoice, profile);
    } catch (err) {
      issues = [...issues, { rule: "WRITE", severity: "error", message: (err as Error).message } as Issue];
    }
  }
  return { status: xml ? "valid" : "unsure", profile, source, xml, invoice, missing, issues, notes, ...(api ? { api } : {}) };
}

async function callApi(body: Record<string, unknown>, o: FromPdfOptions): Promise<Record<string, unknown>> {
  const key = o.apiKey ?? env("PDFCOG_API_KEY");
  if (!key) {
    throw new FromPdfError(
      "This PDF carries no invoice XML, so it has to be read by the PDFCog API: pass apiKey or set PDFCOG_API_KEY. " +
        "A 7-day trial key needs no sign-up: npx pdfcog trial (or https://pdfcog.com/signup/).",
      "no_api_key",
    );
  }
  const base = (o.baseUrl ?? env("PDFCOG_BASE_URL") ?? DEFAULT_API).replace(/\/+$/, "");
  const f = (o.fetch ?? globalThis.fetch).bind(globalThis);
  const deadline = Date.now() + (o.timeoutMs ?? 120_000);
  const headers = { Authorization: `Bearer ${key}`, Accept: "application/json", "Content-Type": "application/json", "User-Agent": "invoice-kit" };
  const req = async (method: string, path: string, payload?: unknown) => {
    let res: Response;
    try {
      res = await f(base + path, { method, headers, body: payload === undefined ? undefined : JSON.stringify(payload), redirect: "manual" });
    } catch (err) {
      throw new FromPdfError(`Could not reach PDFCog: ${String((err as Error)?.cause ?? (err as Error)?.message ?? err)}`, "network_error");
    }
    if (res.status >= 300 && res.status < 400) throw new FromPdfError(`PDFCog answered with a redirect (${res.status}); not followed.`, "redirect_refused", res.status);
    const text = await res.text();
    let data: unknown;
    try {
      data = JSON.parse(text);
    } catch {
      data = { error: text.slice(0, 200) };
    }
    if (!res.ok) {
      const d = isObj(data) ? data : {};
      throw new FromPdfError(String(d.error ?? `PDFCog answered HTTP ${res.status}.`), String(d.code ?? "http_error"), res.status);
    }
    return { status: res.status, data: isObj(data) ? data : {} };
  };
  let { status, data } = await req("POST", "/api/v1/einvoice/from-pdf", body);
  if (status === 202) {
    const jobId = String(data.jobId ?? "");
    for (;;) {
      if (Date.now() > deadline) throw new FromPdfError(`Still reading after ${Math.round((o.timeoutMs ?? 120_000) / 1000)} s (job ${jobId}). Try again later.`, "still_running");
      await new Promise((r) => setTimeout(r, 1000));
      const view = (await req("GET", `/api/v1/jobs/${encodeURIComponent(jobId)}`)).data;
      if (view.status === "ready") {
        data = (await req("GET", `/api/v1/jobs/${encodeURIComponent(jobId)}/result`)).data;
        break;
      }
      if (view.status === "failed" || view.status === "cancelled") throw new FromPdfError(String(view.error ?? "The job failed."), String(view.code ?? view.status));
    }
  }
  return data;
}

const toBase64 = (b: Uint8Array) => {
  const B = (globalThis as { Buffer?: { from(b: Uint8Array): { toString(e: string): string } } }).Buffer;
  if (B) return B.from(b).toString("base64");
  let s = "";
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
  return btoa(s);
};

/**
 * Turn an invoice PDF into a checked e-invoice (XRechnung by default).
 *
 * ```ts
 * import { readFile } from "node:fs/promises";
 * import { fromPdf } from "@pdfcog/invoice-kit";
 *
 * const r = await fromPdf(await readFile("invoice.pdf"), {
 *   profile: "xrechnung",
 *   seller: { vatId: "DE123456789", electronicAddress: { id: "billing@acme.de", scheme: "EM" } },
 *   invoice: { buyerReference: "04011000-12345-34" },
 * });
 * if (r.status === "valid") await writeFile("invoice.xml", r.xml);
 * else console.log("Still needed:", r.missing, r.issues);
 * ```
 *
 * @param pdf the PDF's bytes, or { url } of a public PDF (read by the API)
 */
export async function fromPdf(pdf: Uint8Array | ArrayBuffer | { url: string }, options: FromPdfOptions = {}): Promise<FromPdfResult> {
  const profile: Profile = options.profile ?? "xrechnung";
  const notes: string[] = [];
  if (!("url" in pdf)) {
    const bytes = pdf instanceof Uint8Array ? pdf : new Uint8Array(pdf);
    if (bytes.length < 5 || String.fromCharCode(...bytes.subarray(0, 5)) !== "%PDF-") throw new FromPdfError("That is not a PDF (it does not start with %PDF-).", "not_pdf");
    let xml: string | null = null;
    try {
      xml = await extractFromPdf(bytes);
    } catch {
      xml = null; // unreadable attachments: fall through to the page
    }
    if (xml) {
      try {
        const { syntax, invoice } = readInvoiceXml(xml);
        notes.push(`Read from the ${syntax.toUpperCase()} XML embedded in the PDF; no API call was made.`);
        return finish(completeInvoice(invoice, options), profile, "embedded-xml", notes);
      } catch (err) {
        notes.push(`The embedded XML could not be read (${(err as Error).message}); the page was read instead.`);
      }
    }
    if (options.offline) {
      return { status: "needs_api", profile, source: "none", xml: null, invoice: null, missing: [], issues: [], notes: [...notes, "This PDF has no invoice XML; reading its page needs the PDFCog API (offline is set)."] };
    }
    pdf = bytes;
  } else if (options.offline) {
    return { status: "needs_api", profile, source: "none", xml: null, invoice: null, missing: [], issues: [], notes: ["A link is read by the PDFCog API (offline is set)."] };
  }
  const body: Record<string, unknown> = { profile };
  if ("url" in pdf) body.url = pdf.url;
  else body.file = { base64: toBase64(pdf as Uint8Array), name: "invoice.pdf" };
  for (const k of ["seller", "buyer", "vat", "invoice"] as const) if (options[k]) body[k] = options[k];
  const answer = await callApi(body, options);
  const { xml: _apiXml, invoice, ...api } = answer;
  if (!isObj(invoice)) throw new FromPdfError("PDFCog's answer had no invoice.", "bad_answer");
  if (Array.isArray(answer.readWarnings)) notes.push(...answer.readWarnings.map(String));
  const apiMissing = Array.isArray(answer.missing) ? answer.missing.map(String) : [];
  // The API already merged seller, buyer, vat and invoice into what it read; checks and XML are this library's own.
  return finish(invoice as unknown as Invoice, profile, "pdfcog-api", notes, apiMissing, api);
}
