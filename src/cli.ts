#!/usr/bin/env node
/* invoice-kit CLI. Exit codes: 0 ok, 1 invalid, 2 usage. Library is imported lazily (dynamic import). */
import { readFileSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";

const USAGE = `Usage:
  invoice-kit check <invoice.json> [--profile <profile>]
  invoice-kit write <invoice.json> --profile <profile> -o <out.xml>
    (CII: factur-x-en16931, zugferd-en16931, xrechnung; UBL 2.1: ubl-en16931, xrechnung-ubl, peppol-bis-billing)
  invoice-kit read  <file.xml|file.pdf>
    (CII or UBL XML, or a PDF carrying the XML)
  invoice-kit embed <in.pdf> <invoice.json> --profile <cii-profile> -o <out.pdf> [--force-pdfa-claim]
    (CII profiles only; in.pdf must already be PDF/A-3; embed refuses a base that does not claim PDF/A-3 unless --force-pdfa-claim)
  invoice-kit mcp
    (run as an MCP server for AI agents over stdin and stdout)
Exit codes: 0 ok, 1 invalid, 2 usage error`;

const CII_PROFILES = ["factur-x-en16931", "zugferd-en16931", "xrechnung"];
const PROFILES = [...CII_PROFILES, "ubl-en16931", "xrechnung-ubl", "peppol-bis-billing"];
const WRITERS = ["writeInvoice", "writeCii", "writeXml", "toXml"];
class UsageError extends Error {}
class InvalidError extends Error {}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Lib = Record<string, any>;
const lib = async (): Promise<Lib> => (await import("./index.js")) as Lib;

/** Resolve a library function by any of several candidate export names. */
function pick(m: Lib, names: string[], what: string): (...a: unknown[]) => unknown {
  for (const n of names) if (typeof m[n] === "function") return m[n];
  throw new Error(`library does not export ${what} yet (looked for: ${names.join(", ")})`);
}
function loadJson(path: string): unknown {
  try { return JSON.parse(readFileSync(path, "utf8")); }
  catch (e) { throw new InvalidError(`cannot read JSON ${path}: ${(e as Error).message}`); }
}
function printIssues(issues: { rule: string; severity: string; message: string; path?: string }[]) {
  for (const i of issues) console.error(`${i.severity.toUpperCase()} ${i.rule}${i.path ? ` [${i.path}]` : ""}: ${i.message}`);
}
/** Load an invoice and check it; with a profile, that profile's extra rules (e.g. BR-DE for xrechnung) apply too. */
async function loadValid(path: string, profile?: string) {
  const m = await lib();
  const inv = loadJson(path);
  const issues = (profile ? m.checkProfile(inv, profile) : m.check(inv)) as { rule: string; severity: string; message: string; path?: string }[];
  printIssues(issues);
  if (issues.some((i) => i.severity === "error")) throw new InvalidError(`${path}: invoice is invalid`);
  return { m, inv };
}
const out = (o: string | undefined, cmd: string) => { if (!o) throw new UsageError(`${cmd}: -o <output> is required`); return o; };

async function run(argv: string[]): Promise<void> {
  const [cmd, ...rest] = argv;
  if (!cmd) throw new UsageError("missing command");
  if (cmd === "-h" || cmd === "--help") { console.log(USAGE); return; }
  if (cmd === "-v" || cmd === "--version") {
    console.log((JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version: string }).version);
    return;
  }
  if (cmd === "mcp") {
    const { serve } = await import("./mcp.js");
    await serve();
    return;
  }
  let parsed;
  try {
    parsed = parseArgs({ args: rest, allowPositionals: true, options: {
      profile: { type: "string", short: "p" }, output: { type: "string", short: "o" },
      "force-pdfa-claim": { type: "boolean" } } });
  } catch (e) { throw new UsageError((e as Error).message); }
  const { positionals: pos, values } = parsed;
  const need = (n: number) => { if (pos.length !== n) throw new UsageError(`${cmd}: expected ${n} positional argument(s), got ${pos.length}`); };

  switch (cmd) {
    case "check": {
      need(1);
      if (values.profile !== undefined && !PROFILES.includes(values.profile)) throw new UsageError(`check: unknown profile: ${values.profile}`);
      await loadValid(pos[0]!, values.profile);
      console.log("OK");
      return;
    }
    case "write": {
      need(1);
      const o = out(values.output, cmd);
      if (!values.profile) throw new UsageError("write: --profile is required");
      if (!PROFILES.includes(values.profile)) throw new UsageError(`write: unknown profile: ${values.profile}`);
      const { m, inv } = await loadValid(pos[0]!, values.profile);
      const xml = await pick(m, WRITERS, "an XML writer")(inv, values.profile);
      writeFileSync(o, xml as string | Uint8Array);
      return;
    }
    case "read": {
      need(1);
      const m = await lib();
      const buf = readFileSync(pos[0]!);
      let xml: string;
      if (buf.subarray(0, 5).toString("latin1") === "%PDF-") {
        const got = await pick(m, ["extractFromPdf"], "extractFromPdf")(new Uint8Array(buf));
        if (!got) throw new InvalidError(`${pos[0]}: no embedded invoice XML found`);
        xml = got as string;
      } else xml = buf.toString("utf8");
      console.log(JSON.stringify((pick(m, ["readInvoiceXml"], "an XML reader")(xml) as { invoice: unknown }).invoice, null, 2));
      return;
    }
    case "embed": {
      need(2);
      const o = out(values.output, cmd);
      if (!values.profile) throw new UsageError("embed: --profile is required");
      if (!CII_PROFILES.includes(values.profile)) throw new UsageError(`embed: unknown profile: ${values.profile} (embedding writes CII: ${CII_PROFILES.join(", ")})`);
      const { m, inv } = await loadValid(pos[1]!, values.profile);
      // Filename and fx:ConformanceLevel come from the profile (xrechnung -> xrechnung.xml/XRECHNUNG, else factur-x.xml/EN 16931).
      let ep: Record<string, string>;
      try { ep = pick(m, ["embedOptionsForProfile"], "embedOptionsForProfile")(values.profile) as Record<string, string>; }
      catch (e) { throw new UsageError((e as Error).message); }
      const xml = await pick(m, WRITERS, "an XML writer")(inv, values.profile);
      const res = await pick(m, ["embedInPdf"], "embedInPdf")(new Uint8Array(readFileSync(pos[0]!)), xml,
        { ...ep, forcePdfaClaim: values["force-pdfa-claim"] === true });
      writeFileSync(o, res as Uint8Array);
      return;
    }
    default: throw new UsageError(`unknown command: ${cmd}`);
  }
}

run(process.argv.slice(2)).then(
  () => process.exit(0),
  (e: unknown) => {
    const msg = e instanceof Error ? e.message : String(e);
    if (e instanceof UsageError) { console.error(`error: ${msg}\n${USAGE}`); process.exit(2); }
    console.error(`error: ${msg}`);
    process.exit(1);
  },
);
