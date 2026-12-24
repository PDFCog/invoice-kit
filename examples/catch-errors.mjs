// See what check() and checkProfile() report for a broken invoice.
// Run from the repo root after `npm run build`:  node examples/catch-errors.mjs
import { readFileSync } from "node:fs";
import { check, checkProfile } from "@pdfcog/invoice-kit";

const invoice = JSON.parse(readFileSync(new URL("./invoice.json", import.meta.url), "utf8"));

// 1. A reverse-charge line with a VAT rate, and totals that do not add up.
const broken = structuredClone(invoice);
broken.lines[0].vatCategory = "AE";
broken.totals = { lineNet: 1050, taxBasis: 1050, taxTotal: 193.5, grandTotal: 1200 };
console.log("EN 16931 core:");
for (const i of check(broken)) console.log(`  ${i.severity} ${i.rule} [${i.path}]: ${i.message}`);

// 2. The same valid invoice, held to the German XRechnung rules.
console.log("XRechnung:");
for (const i of checkProfile(invoice, "xrechnung")) console.log(`  ${i.severity} ${i.rule} [${i.path}]: ${i.message}`);
