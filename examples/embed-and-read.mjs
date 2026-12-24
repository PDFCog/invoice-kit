// Attach the XML to a PDF/A-3 file (a hybrid Factur-X / ZUGFeRD invoice), then read it back.
// Run from the repo root after `npm run build`:  node examples/embed-and-read.mjs
import { readFileSync, writeFileSync } from "node:fs";
import { embedInPdf, embedOptionsForProfile, extractFromPdf, readCii, writeCii } from "@pdfcog/invoice-kit";

const invoice = JSON.parse(readFileSync(new URL("./invoice.json", import.meta.url), "utf8"));
const profile = "factur-x-en16931";

// The base PDF must already be PDF/A-3. This one is the small fixture the tests use.
const base = readFileSync(new URL("../test/fixtures/base-pdfa3b.pdf", import.meta.url));

const pdf = await embedInPdf(new Uint8Array(base), writeCii(invoice, profile), embedOptionsForProfile(profile));
writeFileSync("invoice.pdf", pdf);
console.log(`wrote invoice.pdf (${pdf.length} bytes)`);

// Any Factur-X, ZUGFeRD or XRechnung PDF can be read the same way.
const xml = await extractFromPdf(pdf);
const back = readCii(xml);
console.log(back.number, back.seller.name, "->", back.buyer.name, back.totals);
