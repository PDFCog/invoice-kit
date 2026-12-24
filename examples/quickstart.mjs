// Check an invoice, compute its totals and write Factur-X XML.
// Run from the repo root after `npm run build`:  node examples/quickstart.mjs
import { readFileSync, writeFileSync } from "node:fs";
import { check, computeTotals, writeCii } from "@pdfcog/invoice-kit";

const invoice = JSON.parse(readFileSync(new URL("./invoice.json", import.meta.url), "utf8"));

const errors = check(invoice).filter((issue) => issue.severity === "error");
if (errors.length) {
  for (const e of errors) console.error(`${e.rule} [${e.path}]: ${e.message}`);
  process.exit(1);
}

console.log(computeTotals(invoice));

const xml = writeCii(invoice, "factur-x-en16931");
writeFileSync("factur-x.xml", xml);
console.log(`wrote factur-x.xml (${xml.length} bytes)`);
