/**
 * Tool definitions so an LLM or agent can call invoice-kit. Plain objects in the shapes the model APIs and
 * the Model Context Protocol expect; no extra dependencies. Import from "@pdfcog/invoice-kit/ai".
 */
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { isAbsolute, resolve } from "node:path";
import { check, checkProfile, type Issue } from "./check.js";
import { embedInPdf, embedOptionsForProfile, extractFromPdf } from "./embed.js";
import type { CiiProfile, Invoice, Profile } from "./model.js";
import { readInvoiceXml } from "./read-ubl.js";
import { writeCii } from "./write.js";
import { writeInvoice } from "./write-ubl.js";

const CII_PROFILES: CiiProfile[] = ["factur-x-en16931", "zugferd-en16931", "xrechnung"];
const PROFILES: Profile[] = [...CII_PROFILES, "ubl-en16931", "xrechnung-ubl", "peppol-bis-billing"];

export interface ToolDefinition {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

const invoiceProp = {
  type: "object",
  description:
    "The invoice as JSON in the invoice-kit model (number, issueDate, currency, seller, buyer, lines, ...). " +
    "Amounts are numbers in major units. The schema is at @pdfcog/invoice-kit/schema.",
};
const profileProp = {
  type: "string",
  enum: PROFILES,
  description: "Target format. CII: factur-x-en16931, zugferd-en16931, xrechnung. UBL 2.1: ubl-en16931, xrechnung-ubl, peppol-bis-billing. " +
    "xrechnung and xrechnung-ubl add the German BR-DE rules (buyerReference, seller contact, electronic addresses); peppol-bis-billing needs both electronic addresses and a buyerReference.",
};
const ciiProfileProp = { ...profileProp, enum: CII_PROFILES, description: "Target format of the embedded XML (CII): factur-x-en16931, zugferd-en16931 or xrechnung." };
const pathProp = (what: string) => ({ type: "string", description: `Absolute path of ${what}.` });

export const tools: ToolDefinition[] = [
  {
    name: "check_invoice",
    description:
      "Check an invoice against EN 16931: line and total arithmetic, VAT breakdown, VAT ids, IBAN, and with a profile " +
      "that profile's extra rules. Returns valid and a list of issues, each with a rule id, severity and the field path. " +
      "Call it before write_invoice_xml and fix every error it names.",
    inputSchema: {
      type: "object",
      properties: { invoice: invoiceProp, path: pathProp("a JSON file holding the invoice, instead of invoice"), profile: profileProp },
      additionalProperties: false,
    },
  },
  {
    name: "write_invoice_xml",
    description:
      "Turn a valid invoice into e-invoice XML: UN/CEFACT CII (Factur-X, ZUGFeRD, XRechnung) or UBL 2.1 (EN 16931, XRechnung UBL, Peppol BIS Billing; a credit note type code writes a UBL CreditNote). Refuses an invoice that " +
      "breaks the profile's rules and returns those issues instead. Returns the XML text.",
    inputSchema: {
      type: "object",
      properties: { invoice: invoiceProp, path: pathProp("a JSON file holding the invoice, instead of invoice"), profile: profileProp },
      required: ["profile"],
      additionalProperties: false,
    },
  },
  {
    name: "read_invoice",
    description:
      "Read an e-invoice into the invoice-kit model: a CII or UBL XML file, or a Factur-X/ZUGFeRD PDF that carries the XML. " +
      "It does not read plain PDFs or scans; for those use the PDFCog API (pdf_parse_document). Returns the invoice and the check issues.",
    inputSchema: {
      type: "object",
      properties: { path: pathProp("an .xml or .pdf file"), base64: { type: "string", description: "The file content, base64 encoded, instead of path." } },
      additionalProperties: false,
    },
  },
  {
    name: "embed_invoice_pdf",
    description:
      "Write the invoice XML into a PDF that is already PDF/A-3, producing a Factur-X, ZUGFeRD or XRechnung hybrid invoice. " +
      "Writes a new file at outputPath and never overwrites the input. Refuses a base PDF that does not claim PDF/A-3.",
    inputSchema: {
      type: "object",
      properties: {
        pdfPath: pathProp("the PDF/A-3 base PDF"),
        invoice: invoiceProp,
        invoicePath: pathProp("a JSON file holding the invoice, instead of invoice"),
        profile: ciiProfileProp,
        outputPath: pathProp("the new PDF to write"),
      },
      required: ["pdfPath", "profile", "outputPath"],
      additionalProperties: false,
    },
  },
];

/** Tools in the shape of the Claude Messages API (`tools: anthropicTools()`). */
export function anthropicTools() {
  return tools.map(({ name, description, inputSchema }) => ({ name, description, input_schema: inputSchema }));
}

/** Tools in the shape of OpenAI-style chat completions (`tools: openaiTools()`). */
export function openaiTools() {
  return tools.map(({ name, description, inputSchema }) => ({
    type: "function" as const,
    function: { name, description, parameters: inputSchema },
  }));
}

type Args = Record<string, unknown>;

function absolute(args: Args, key: string): string {
  const p = args[key];
  if (typeof p !== "string" || !isAbsolute(p)) throw new TypeError(`invoice-kit: ${key} must be an absolute file path`);
  return p;
}
function profileOf(args: Args, required: boolean, allowed: readonly Profile[] = PROFILES): Profile | undefined {
  const p = args.profile;
  if (p === undefined && !required) return undefined;
  if (typeof p !== "string" || !allowed.includes(p as Profile)) throw new TypeError(`invoice-kit: profile must be one of ${allowed.join(", ")}`);
  return p as Profile;
}
function invoiceOf(args: Args, pathKey = "path"): Invoice {
  if (args.invoice !== undefined) {
    if (args.invoice === null || typeof args.invoice !== "object" || Array.isArray(args.invoice)) throw new TypeError("invoice-kit: invoice must be an object");
    return args.invoice as Invoice;
  }
  if (args[pathKey] === undefined) throw new TypeError(`invoice-kit: give invoice or ${pathKey}`);
  const file = absolute(args, pathKey);
  try {
    return JSON.parse(readFileSync(file, "utf8")) as Invoice;
  } catch (e) {
    throw new TypeError(`invoice-kit: cannot read invoice JSON ${file}: ${(e as Error).message}`);
  }
}
const run = (inv: Invoice, profile?: Profile): Issue[] => (profile ? checkProfile(inv, profile) : check(inv));
const hasError = (issues: Issue[]) => issues.some((i) => i.severity === "error");

/**
 * Run a tool call the model made. Returns a JSON-safe result to send back as the tool result.
 * Throws a TypeError for an unknown tool or wrong arguments; problems with the invoice itself come back as issues.
 */
export async function runTool(name: string, args: unknown): Promise<Record<string, unknown>> {
  if (args === null || typeof args !== "object" || Array.isArray(args)) throw new TypeError("invoice-kit: tool arguments must be an object");
  const a = args as Args;
  switch (name) {
    case "check_invoice": {
      const issues = run(invoiceOf(a), profileOf(a, false));
      return { valid: !hasError(issues), issues };
    }
    case "write_invoice_xml": {
      const profile = profileOf(a, true)!;
      const inv = invoiceOf(a);
      const issues = run(inv, profile);
      if (hasError(issues)) return { valid: false, issues };
      return { valid: true, issues, xml: writeInvoice(inv, profile) };
    }
    case "read_invoice": {
      let buf: Buffer;
      if (typeof a.base64 === "string") buf = Buffer.from(a.base64, "base64");
      else buf = readFileSync(absolute(a, "path"));
      let xml: string;
      if (buf.subarray(0, 5).toString("latin1") === "%PDF-") {
        const got = await extractFromPdf(new Uint8Array(buf));
        if (!got) return { found: false, message: "No embedded invoice XML found in this PDF. It is a plain PDF; use the PDFCog API to read it." };
        xml = got;
      } else xml = buf.toString("utf8");
      const { syntax, invoice } = readInvoiceXml(xml);
      return { found: true, syntax, invoice, issues: check(invoice) };
    }
    case "embed_invoice_pdf": {
      const profile = profileOf(a, true, CII_PROFILES) as CiiProfile;
      const pdfPath = absolute(a, "pdfPath");
      const outputPath = absolute(a, "outputPath");
      if (resolve(outputPath) === resolve(pdfPath)) throw new TypeError("invoice-kit: outputPath must differ from pdfPath");
      if (existsSync(outputPath)) throw new TypeError(`invoice-kit: ${outputPath} already exists; choose a new outputPath`);
      const inv = invoiceOf(a, "invoicePath");
      const issues = run(inv, profile);
      if (hasError(issues)) return { valid: false, issues };
      const bytes = await embedInPdf(new Uint8Array(readFileSync(pdfPath)), writeCii(inv, profile), embedOptionsForProfile(profile));
      writeFileSync(outputPath, bytes, { flag: "wx" });
      return { valid: true, issues, outputPath, bytes: bytes.length };
    }
    default:
      throw new TypeError(`invoice-kit: unknown tool ${name}`);
  }
}
