#!/usr/bin/env node
// check() must never pass what the official rules refuse. Takes a valid XRechnung invoice, changes one field at a time to a wrong or
// hostile value (unknown currency, country, scheme and payment codes, VAT ids without a country, odd dates, control characters ...), and
// for every change that checkProfile() lets through writes the XML (CII and UBL) and runs the official KoSIT validator on it.
// Exit 1 when KoSIT refuses a file that check() passed. Add a line to M for every new field or rule.
//   KOSIT_JAR=/path/validator-*-standalone.jar KOSIT_SCENARIOS=/path/config/scenarios.xml node scripts/check-vs-kosit.mjs [fixture.json]
// Run `npm run build` first.
import { readFileSync, writeFileSync, mkdirSync, rmSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { checkProfile, writeCii, writeUbl } from "../dist/index.js";
import { dirname } from "node:path";
import { tmpdir } from "node:os";
const { KOSIT_JAR, KOSIT_SCENARIOS, JAVA = "java" } = process.env;
if (!KOSIT_JAR || !KOSIT_SCENARIOS) { console.error("FAIL  set KOSIT_JAR and KOSIT_SCENARIOS"); process.exit(2); }
const base = JSON.parse(readFileSync(process.argv[2] ?? new URL("../test/fixtures/xrechnung.json", import.meta.url), "utf8"));
const out = `${tmpdir()}/invoice-kit-check-vs-kosit`; rmSync(out, { recursive: true, force: true }); mkdirSync(out, { recursive: true });
const set = (o, path, v) => { const ks = path.split("."); let c = o; for (const k of ks.slice(0, -1)) c = c[k] ??= {}; if (v === undefined) delete c[ks.at(-1)]; else c[ks.at(-1)] = v; };
const M = [
  ["currency", "ABC"], ["currency", "BGN"], ["currency", "XXX"], ["currency", "USD"],
  ["seller.address.country", "XX"], ["seller.address.country", "de"], ["seller.address.country", "Germany"], ["buyer.address.country", "ZZ"], ["buyer.address.country", "UK"],
  ["lines.0.unitCode", "pieces"], ["lines.0.unitCode", "ZZZ9"], ["lines.0.unitCode", "hur"],
  ["seller.electronicAddress", { id: "x@y.de", scheme: "9999" }], ["seller.electronicAddress", { id: "x@y.de", scheme: "em" }], ["buyer.electronicAddress", { id: "123", scheme: "9958" }],
  ["paymentMeans", { code: "999" }], ["paymentMeans", { code: "ABC" }], ["paymentMeans", { code: "58", iban: "NOT-AN-IBAN" }], ["paymentMeans", { code: "58", iban: "DE00000000000000000000" }], ["paymentMeans", { code: "30" }], ["paymentMeans", { code: "59", iban: "DE89370400440532013000" }], ["paymentMeans", { code: "48" }],
  ["seller.vatId", "123456789"], ["seller.vatId", "XX123456789"], ["seller.vatId", "de123456789"], ["seller.vatId", undefined],
  ["seller.contact.email", "not-an-email"], ["seller.contact.phone", "ab"], ["seller.contact.phone", "1"],
  ["typeCode", "326"], ["typeCode", "384"], ["typeCode", "389"], ["typeCode", "383"], ["typeCode", "381"], ["typeCode", "875"], ["typeCode", "71"], ["typeCode", "386"],
  ["issueDate", "2026-02-30"], ["dueDate", "2020-01-01"], ["deliveryDate", "2099-01-01"],
  ["number", " "], ["number", "A\u0001B"], ["number", "x".repeat(5000)], ["buyerReference", " "],
  ["lines.0.vatRate", 19.123456], ["lines.0.vatRate", -5], ["lines.0.vatRate", 150], ["lines.0.quantity", 0.0000001], ["lines.0.unitPrice", 0.00001], ["lines.0.unitPrice", 33.3333333], ["lines.0.quantity", 1e9],
  ["lines.0.vatCategory", "E"], ["lines.0.vatCategory", "Z"], ["lines.0.vatCategory", "AE"], ["lines.0.vatCategory", "K"], ["lines.0.vatCategory", "G"],
  ["lines.0.exemptionReasonCode", "VATEX-EU-XYZ"], ["lines.0.id", " "], ["lines.0.name", "<script>&\u0000"],
  ["seller.legalId", ""], ["seller.taxRegistration", "12/345/67890"], ["buyer.vatId", "FR12"], ["buyer.legalId", "abc"],
  ["deliveryCountry", "QQ"], ["seller.name", "\u202Eevil"], ["seller.address.postalCode", "x".repeat(300)],
];
const cases = [];
for (const prof of ["xrechnung", "xrechnung-ubl"]) for (const [p, v] of M) {
  const inv = structuredClone(base); set(inv, p, v);
  let errs; try { errs = checkProfile(inv, prof).filter(i => i.severity === "error"); } catch (e) { cases.push({ prof, p, v, crash: String(e) }); continue; }
  if (errs.length) { cases.push({ prof, p, v, refused: errs.map(i => i.rule).join(",") }); continue; }
  let xml; try { xml = prof === "xrechnung" ? writeCii(inv, prof) : writeUbl(inv, { profile: prof }); } catch (e) { cases.push({ prof, p, v, writeThrew: String(e).slice(0, 120) }); continue; }
  const f = `${out}/c${cases.length}.xml`; writeFileSync(f, xml); cases.push({ prof, p, v, file: f });
}
const files = cases.filter(c => c.file).map(c => c.file);
let log = ""; try { log = execFileSync(JAVA, ["-jar", KOSIT_JAR, "-s", KOSIT_SCENARIOS, "-r", dirname(KOSIT_SCENARIOS), "-o", out + "/rep", ...files], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 1e8 }); } catch (e) { log = (e.stdout || "") + (e.stderr || ""); }
let gaps = 0;
for (const c of cases) {
  const show = JSON.stringify(c.v)?.slice(0, 60);
  if (c.file) {
    const name = c.file.split("/").pop().replace(".xml", "");
    let rep = ""; try { rep = readFileSync(`${out}/rep/${name}-report.xml`, "utf8"); } catch {}
    const acc = /<rep:accept>/.test(rep) || /recommendation>accept/i.test(rep);
    const rules = [...new Set([...rep.matchAll(/code="([^"]+)"/g)].map(m => m[1]))].slice(0, 6).join(",") || [...new Set([...rep.matchAll(/\[(BR-[A-Z0-9-]+)\]/g)].map(m => m[1]))].join(",");
    if (!acc) { gaps++; console.log(`GAP   ${c.prof.padEnd(14)} ${c.p} = ${show}  -> check() ok, KoSIT rejects: ${rules || "(see report)"}`); }
    else console.log(`ok    ${c.prof.padEnd(14)} ${c.p} = ${show}  accepted by both`);
  } else console.log(`${c.crash ? "CRASH" : c.writeThrew ? "wthrw" : "refus"} ${c.prof.padEnd(14)} ${c.p} = ${show}  ${c.crash || c.writeThrew || c.refused}`);
}
const crashes = cases.filter((c) => c.crash).length;
console.log(`\n${gaps} gap(s) of ${files.length} written files (${cases.length} cases, ${crashes} crash(es))`);
if (!files.length) { console.log("FAIL  nothing was written"); process.exit(1); }
process.exit(gaps || crashes ? 1 : 0);
