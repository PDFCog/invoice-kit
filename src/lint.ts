/**
 * lint(): one offline check of an e-invoice file, XML or hybrid PDF, in three layers.
 *
 *   1. xml     the invoice itself: well-formed XML, a known syntax and profile, and every rule of check() / checkProfile()
 *   2. pdf     the container of a hybrid PDF: the attached XML, its name and relationship, the PDF/A-3 and Factur-X claims
 *   3. visual  what a person sees on the page against what the XML says: total, IBAN, invoice number
 *
 * Nothing leaves the machine: no upload, no API key, no Java. Layer 3 needs the page text; pass it as `pdfText`, or install the
 * optional package pdfx.js and it is read for you. Every finding carries the rule code, the field and a fix in English, German or French.
 *
 * This is not the official schematron or a PDF/A validator; see docs/validation.md for running KoSIT, Mustang and veraPDF as well.
 */
import { check, checkProfile, ibanOk } from "./check.js";
import { inspectPdf, type PdfContainerInfo } from "./embed.js";
import { detectSyntax, readInvoiceXml, ublProfileOf, type InvoiceSyntax } from "./read-ubl.js";
import { xmlProblem } from "./xml.js";
import { cents, dec } from "./decimal.js";
import { ruleHelp, type Lang } from "./rule-help.js";
import type { Invoice, Profile } from "./model.js";

export type { Lang } from "./rule-help.js";
export type LintLayer = "xml" | "pdf" | "visual";
export type LayerStatus = "pass" | "fail" | "skipped";
export interface LintFinding {
  /** The rule id: an official one (BR-DE-15, BR-CO-15, ...) or one of this kit's (XML-SYNTAX, PDF-NO-XML, VISUAL-TOTAL-MISMATCH, ...). */
  code: string;
  layer: LintLayer;
  severity: "error" | "warning" | "info";
  message: string;
  /** The business term of EN 16931 the finding is about, for example "BT-10 Buyer reference". */
  field?: string;
  /** Path in the invoice model, for example "lines[0].vatRate". */
  path?: string;
  /** What to change, in the language asked for. */
  fix?: string;
}
export interface LintReport {
  file?: string;
  kind: "xml" | "pdf" | "unknown";
  /** valid: no error in any layer that ran. invalid: at least one error. */
  status: "valid" | "invalid";
  syntax?: InvoiceSyntax;
  /** The profile the file declares, when it is one this kit knows. */
  profile?: Profile;
  /** The specification identifier (BT-24) exactly as the file states it. */
  specification?: string;
  layers: Record<LintLayer, LayerStatus>;
  summary: { errors: number; warnings: number };
  findings: LintFinding[];
  totals?: { currency: string; grandTotal: number; taxTotal: number };
  /** Always true: lint() makes no network request. */
  offline: true;
}
export interface LintOptions {
  filename?: string;
  /** Check against this profile instead of the one the file declares. */
  profile?: Profile;
  /** Language of the fixes. Default "en". */
  lang?: Lang;
  /** The visible text of the PDF pages, for layer 3. Without it, pdfx.js is used when installed. `false` skips layer 3. */
  pdfText?: string | false;
}

const CII_GUIDELINES: [RegExp, Profile | null, string][] = [
  [/xrechnung_(\d+\.\d+)/, "xrechnung", ""],
  [/^urn:cen\.eu:en16931:2017$/, "factur-x-en16931", ""],
  [/^urn:cen\.eu:en16931:2017#conformant#urn:(factur-x\.eu|zugferd\.de):\S+:extended$/, null, "EXTENDED"],
  [/^urn:cen\.eu:en16931:2017#compliant#urn:(factur-x\.eu|zugferd\.de):\S+:basic$/, null, "BASIC"],
  [/^urn:(factur-x\.eu|zugferd\.de):\S+:basicwl$/, null, "BASIC WL"],
  [/^urn:(factur-x\.eu|zugferd\.de):\S+:minimum$/, null, "MINIMUM"],
];
const specificationOf = (xml: string, syntax: InvoiceSyntax): string | undefined =>
  (syntax === "ubl"
    ? /<(?:[\w.-]+:)?CustomizationID[^>]*>\s*([^<]+?)\s*</.exec(xml)
    : /GuidelineSpecifiedDocumentContextParameter[^>]*>\s*<(?:[\w.-]+:)?ID[^>]*>\s*([^<]+?)\s*</.exec(xml))?.[1];

/** Every number printed in a text, as cents. "1.234,56", "1,234.56", "1 234,56", "1'234.56" and "1234" are all read. */
export function amountsIn(text: string): Set<bigint> {
  const out = new Set<bigint>();
  for (const m of text.matchAll(/\d(?:[\d.,'\u00a0\u202f\u2009 ]*\d)?/g)) {
    // A space only joins groups of three digits ("1 234,56"), so that two numbers next to each other stay two.
    for (const tok of m[0].split(/[\u00a0\u202f\u2009 ](?!\d{3}(?:\D|$))/)) {
      const t = tok.replace(/[\u00a0\u202f\u2009 ']/g, "");
      const d = /^(\d{1,3}(?:[.,]\d{3})*|\d+)(?:[.,](\d{1,2}))?$/.exec(t);
      if (!d) continue;
      const whole = d[1]!.replace(/[.,]/g, "");
      if (whole.length > 13) continue;
      out.add(BigInt(whole) * 100n + BigInt((d[2] ?? "").padEnd(2, "0") || "0"));
      // "1.234" may be a thousand or a decimal with three places; also keep the plain reading of a bare group number.
      if (d[2] === undefined && /[.,]/.test(d[1]!)) { const parts = d[1]!.split(/[.,]/); if (parts.length === 2) out.add(BigInt(parts[0]!) * 100n + BigInt(parts[1]!.slice(0, 2))); }
    }
  }
  return out;
}
const squash = (s: string) => s.replace(/[\s\u00a0\u202f\u2009]+/g, "").toUpperCase();
/** Every valid IBAN printed in a text (with or without spaces). */
export function ibansIn(text: string): string[] {
  const found = new Set<string>();
  for (const m of text.toUpperCase().matchAll(/[A-Z]{2}\d{2}(?:[ \u00a0]?[A-Z0-9]){11,30}/g)) {
    const all = m[0].replace(/[ \u00a0]/g, "");
    // The match may run into the next word; take the longest prefix that is a valid IBAN.
    for (let n = Math.min(all.length, 34); n >= 15; n--) if (ibanOk(all.slice(0, n))) { found.add(all.slice(0, n)); break; }
  }
  return [...found];
}

async function pageText(pdf: Uint8Array): Promise<string | null> {
  try {
    const spec = "pdfx.js"; // optional: only used when the caller has it installed
    const mod = (await import(spec)) as { text?: (src: Uint8Array) => Promise<string> };
    return typeof mod.text === "function" ? await mod.text(pdf) : null;
  } catch { return null; }
}

/** Check one e-invoice file offline. Never throws for a bad file: what is wrong is in `findings`. */
export async function lint(input: Uint8Array | string, options: LintOptions = {}): Promise<LintReport> {
  const lang: Lang = options.lang ?? "en";
  const findings: LintFinding[] = [];
  const layers: Record<LintLayer, LayerStatus> = { xml: "skipped", pdf: "skipped", visual: "skipped" };
  const add = (layer: LintLayer, severity: LintFinding["severity"], code: string, message: string, path?: string) => {
    const help = ruleHelp(code, lang);
    findings.push({ code, layer, severity, message, ...(help.field ? { field: help.field } : {}), ...(path ? { path } : {}), ...(help.fix ? { fix: help.fix } : {}) });
  };
  const report: LintReport = { ...(options.filename ? { file: options.filename } : {}), kind: "unknown", status: "valid", layers, summary: { errors: 0, warnings: 0 }, findings, offline: true };
  const done = (): LintReport => {
    for (const l of ["xml", "pdf", "visual"] as const) if (findings.some((f) => f.layer === l && f.severity === "error")) layers[l] = "fail";
    report.summary = { errors: findings.filter((f) => f.severity === "error").length, warnings: findings.filter((f) => f.severity === "warning").length };
    report.status = report.summary.errors ? "invalid" : "valid";
    return report;
  };

  let xml: string | null = null;
  let pdf: Uint8Array | null = null;
  let container: PdfContainerInfo | null = null;
  if (typeof input === "string") xml = input;
  else if (input instanceof Uint8Array) {
    const head = new TextDecoder("latin1").decode(input.subarray(0, 1024));
    if (head.includes("%PDF-")) pdf = input;
    else xml = new TextDecoder().decode(input).replace(/^\uFEFF/, "");
  } else { add("xml", "error", "FILE-UNREADABLE", "The input must be XML text or the bytes of a file"); return done(); }

  // Layer 2: the PDF container.
  if (pdf) {
    report.kind = "pdf";
    try { container = await inspectPdf(pdf); }
    catch (e) { add("pdf", "error", "PDF-UNREADABLE", (e as Error).message); return done(); }
    layers.pdf = "pass";
    const xmls = container.attachments.filter((a) => /\.xml$/i.test(a.name));
    const known = xmls.filter((a) => ["factur-x.xml", "xrechnung.xml", "zugferd-invoice.xml"].includes(a.name.toLowerCase()));
    const att = known[0] ?? xmls.find((a) => a.xml !== undefined && detectSyntax(a.xml) !== null);
    if (!att) add("pdf", "error", "PDF-NO-XML", xmls.length ? `The PDF carries ${xmls.map((a) => a.name).join(", ")}, none of which is an e-invoice` : "The PDF carries no invoice XML, so it is a plain PDF and not an e-invoice");
    else {
      if (known.length > 1) add("pdf", "error", "PDF-XML-AMBIGUOUS", `The PDF carries ${known.length} invoice XML files (${known.map((a) => a.name).join(", ")}); a receiver cannot know which one counts`);
      if (!known.length) add("pdf", "error", "PDF-XML-NAME", `The invoice XML is attached as "${att.name}"; the standard names are factur-x.xml and xrechnung.xml`);
      else if (att.name.toLowerCase() === "zugferd-invoice.xml") add("pdf", "warning", "PDF-XML-NAME", `"${att.name}" is the name of ZUGFeRD 2.0; since ZUGFeRD 2.1 the file is named factur-x.xml`);
      else if (att.name !== att.name.toLowerCase()) add("pdf", "warning", "PDF-XML-NAME", `The attachment is named "${att.name}"; the standard spells it in lower case`);
      if (!att.afRelationship) add("pdf", "error", "PDF-AF-RELATIONSHIP", "The attached XML has no /AFRelationship, which PDF/A-3 requires");
      else if (!["Alternative", "Data", "Source"].includes(att.afRelationship)) add("pdf", "error", "PDF-AF-RELATIONSHIP", `/AFRelationship is ${att.afRelationship}; Factur-X and ZUGFeRD allow Alternative, Data or Source`);
      if (!att.inCatalogAf) add("pdf", "error", "PDF-AF-LIST", "The attached XML is not listed in the document's /AF array, which PDF/A-3 requires for an associated file");
      if (!container.hasXmp) add("pdf", "error", "PDF-NOT-PDFA3", "The PDF has no XMP metadata, so it does not declare PDF/A-3");
      else {
        if (container.pdfaPart !== "3") add("pdf", "error", "PDF-NOT-PDFA3", container.pdfaPart ? `The PDF declares PDF/A-${container.pdfaPart}; a hybrid invoice must be PDF/A-3` : "The XMP metadata does not declare PDF/A (pdfaid:part is missing); a hybrid invoice must be PDF/A-3");
        const fx = container.fx;
        const missing = (["DocumentFileName", "DocumentType", "Version", "ConformanceLevel"] as const).filter((k) => !fx[k]);
        if (missing.length) add("pdf", "error", "PDF-XMP-FACTURX", `The XMP metadata lacks the Factur-X properties ${missing.join(", ")}`);
        if (fx.DocumentFileName && fx.DocumentFileName !== att.name) add("pdf", "error", "PDF-XMP-FILENAME", `The XMP names the invoice file "${fx.DocumentFileName}", but the attachment is "${att.name}"`);
        if (fx.DocumentType && fx.DocumentType !== "INVOICE") add("pdf", "warning", "PDF-XMP-FACTURX", `fx:DocumentType is "${fx.DocumentType}"; it must be INVOICE`);
      }
      if (att.xml === undefined) add("pdf", "error", "PDF-XML-UNREADABLE", `The attachment ${att.name} could not be read`);
      else xml = att.xml.replace(/^\uFEFF/, "");
    }
  }

  // Layer 1: the XML.
  let invoice: Invoice | null = null;
  if (xml !== null) {
    if (!pdf) report.kind = "xml";
    layers.xml = "pass";
    const problem = xmlProblem(xml);
    const syntax = problem ? null : detectSyntax(xml);
    if (problem) add("xml", "error", "XML-SYNTAX", `The XML is not well formed: ${problem.msg} (line ${problem.line})`);
    else if (!syntax) add("xml", "error", "XML-NOT-INVOICE", "The XML is neither a UN/CEFACT CrossIndustryInvoice (CII) nor a UBL Invoice or CreditNote");
    else {
      report.syntax = syntax;
      const spec = specificationOf(xml, syntax);
      if (spec) report.specification = spec;
      let declared: Profile | undefined = syntax === "ubl" ? ublProfileOf(xml) : undefined;
      let below: string | null = null;
      if (!spec) add("xml", "error", "BR-01", "The invoice has no specification identifier (BT-24)");
      else if (syntax === "cii") for (const [re, profile, level] of CII_GUIDELINES) if (re.test(spec)) { declared = profile ?? undefined; if (!profile) below = level; break; }
      const xr = spec ? /xrechnung_(\d+)\.(\d+)/.exec(spec) : null;
      if (xr && xr[1] !== "3") add("xml", "error", "BR-DE-21", `The invoice declares XRechnung ${xr[1]}.${xr[2]}; XRechnung 3.0 is the version in force`);
      else if (xr && !declared) declared = syntax === "ubl" ? "xrechnung-ubl" : "xrechnung";
      if (below === "MINIMUM" || below === "BASIC WL") add("xml", "error", "PROFILE-NOT-AN-INVOICE", `The ${below} profile carries no invoice lines and is not an invoice under EN 16931; it does not meet the German e-invoice rules`);
      else if (below) add("xml", "info", "PROFILE-NOT-CHECKED", `The ${below} profile is read with the EN 16931 core rules only; fields outside the core are not checked`);
      else if (spec && !declared) add("xml", "warning", "PROFILE-UNKNOWN", `The specification identifier "${spec.slice(0, 120)}" is not one this kit knows; only the EN 16931 core rules were checked`);
      const profile = options.profile ?? declared;
      if (profile) report.profile = profile;
      if (options.profile && declared && options.profile !== declared && !(options.profile.startsWith("xrechnung") && declared.startsWith("xrechnung")))
        add("xml", "warning", "PROFILE-MISMATCH", `Checked as ${options.profile}, but the file declares ${declared}`);
      try {
        invoice = readInvoiceXml(xml).invoice;
        const issues = profile ? checkProfile(invoice, profile) : check(invoice);
        for (const i of issues) add("xml", i.severity, i.rule, i.message, i.path);
        const t = invoice.totals;
        if (t) report.totals = { currency: invoice.currency, grandTotal: t.grandTotal, taxTotal: t.taxTotal };
      } catch (e) { add("xml", "error", "XML-UNREADABLE", `The invoice could not be read: ${(e as Error).message}`); }
      if (container && profile && container.fx.ConformanceLevel) {
        const want = profile.startsWith("xrechnung") ? "XRECHNUNG" : below ?? "EN 16931";
        const have = container.fx.ConformanceLevel.toUpperCase().replace(/_/g, " ");
        if (have !== want && !(want === "EN 16931" && have === "EN16931")) add("pdf", "error", "PDF-XMP-PROFILE", `The XMP declares the profile ${container.fx.ConformanceLevel}, but the XML is ${want}`);
      }
    }
  }

  // Layer 3: the visible page against the XML.
  if (pdf && invoice && options.pdfText !== false) {
    const text = typeof options.pdfText === "string" ? options.pdfText : await pageText(pdf);
    if (text === null) add("visual", "info", "VISUAL-NOT-CHECKED", "The visible page was not compared with the XML: pass pdfText, or install the optional package pdfx.js");
    else if (text.replace(/\s+/g, "").length < 20) add("visual", "warning", "VISUAL-NO-TEXT", "The page has no selectable text (a scan or an image), so it cannot be compared with the XML");
    else {
      layers.visual = "pass";
      const printed = amountsIn(text);
      const grand = invoice.totals?.grandTotal;
      if (grand !== undefined && printed.size && !printed.has(cents(dec(grand)))) add("visual", "error", "VISUAL-TOTAL-MISMATCH", `The XML charges ${grand.toFixed(2)} ${invoice.currency}, but that amount is not printed anywhere on the page`, "totals.grandTotal");
      const iban = invoice.paymentMeans?.iban ? squash(invoice.paymentMeans.iban) : "";
      const onPage = ibansIn(text);
      if (iban && onPage.length && !onPage.includes(iban)) add("visual", "error", "VISUAL-IBAN-MISMATCH", `The page prints the IBAN ${onPage.join(", ")}, but the XML pays to ${iban}`, "paymentMeans.iban");
      if (invoice.number && !squash(text).includes(squash(invoice.number))) add("visual", "warning", "VISUAL-NUMBER-MISSING", `The invoice number ${invoice.number} of the XML is not printed on the page`, "number");
    }
  }
  return done();
}
