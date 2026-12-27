// Differential check of embedInPdf/extractFromPdf on a folder of PDFs, against an older build (for example the pdf-lib based 0.3.0).
// Usage: node scripts/pdf-corpus.mjs <pdf folder> <this repo> <old build dir with dist/embed.js> <path to pdfjs-dist legacy/build/pdf.mjs>
// Each output is re-read by pdf-lib, by pdf.js (page count) and by pypdf through `pdfdetach -list` when available.
import { readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
const [,, dir, newKit, oldKit, pdfjsPath] = process.argv;
const nw = await import(join(newKit, "dist/index.js"));
const old = await import(join(oldKit, "dist/embed.js"));
const { PDFDocument } = await import(join(newKit, "node_modules/pdf-lib/cjs/index.js")).then((m) => m.default ?? m);
const pdfjs = await import(pdfjsPath);
const XML = '<?xml version="1.0" encoding="UTF-8"?><rsm:CrossIndustryInvoice xmlns:rsm="urn:un:unece:uncefact:data:standard:CrossIndustryInvoice:100"><x>1</x></rsm:CrossIndustryInvoice>';
const files = [];
const walk = (d) => { for (const f of readdirSync(d)) { const p = join(d, f); const s = statSync(p); if (s.isDirectory()) walk(p); else if (/\.pdf$/i.test(f) && s.size < 20e6) files.push(p); } };
walk(dir);
const pages = async (bytes) => { const t = pdfjs.getDocument({ data: bytes.slice(), verbosity: 0, isEvalSupported: false }); try { const d = await t.promise; const n = d.numPages; const att = await d.getAttachments(); return { n, att }; } finally { await t.destroy().catch(() => {}); } };
const c = { files: 0, bothOk: 0, newOnly: 0, oldOnly: 0, bothFail: 0, pdfjsPagesSame: 0, pdfjsPagesDiff: 0, detachNew: 0, detachOld: 0, detachOldOnly: 0, pdflibReads: 0, roundTrip: 0, unreadableBefore: 0 };
const bad = [];
for (const f of files) {
  c.files++;
  const src = new Uint8Array(readFileSync(f));
  let o = null, n = null, nErr = "";
  try { o = await old.embedInPdf(src, XML, { forcePdfaClaim: true }); } catch {}
  try { n = await nw.embedInPdf(src, XML, { forcePdfaClaim: true }); } catch (e) { nErr = e.message; }
  if (o && n) c.bothOk++; else if (n) c.newOnly++; else if (o) { c.oldOnly++; bad.push(`old only: ${f}: ${nErr}`); } else c.bothFail++;
  if (!n) continue;
  try { if ((await nw.extractFromPdf(n)) === XML) c.roundTrip++; else bad.push(`roundtrip: ${f}`); } catch (e) { bad.push(`extract: ${f}: ${e.message}`); }
  try { await PDFDocument.load(n, { ignoreEncryption: true, updateMetadata: false }); c.pdflibReads++; } catch (e) { bad.push(`pdf-lib cannot read output: ${f}: ${e.message}`); }
  const detach = (bytes) => { if (!bytes) return false; writeFileSync("/tmp/_d.pdf", bytes); try { return execFileSync("pdfdetach", ["-list", "/tmp/_d.pdf"], { stdio: ["ignore", "pipe", "ignore"], timeout: 20000 }).toString().includes("factur-x.xml"); } catch { return false; } };
  const dn = detach(n), dold = detach(o);
  if (dn) c.detachNew++; if (dold) c.detachOld++; if (dold && !dn) { c.detachOldOnly++; bad.push(`poppler sees old but not new: ${f}`); }
  let before = null;
  try { before = await pages(src); } catch { c.unreadableBefore++; }
  if (before) {
    try {
      const after = await pages(n);
      if (after.n === before.n) c.pdfjsPagesSame++; else { c.pdfjsPagesDiff++; bad.push(`pages ${before.n} -> ${after.n}: ${f}`); }
    } catch (e) { c.pdfjsPagesDiff++; bad.push(`pdf.js cannot read output: ${f}: ${e.message}`); }
  }
}
console.log(JSON.stringify(c, null, 1));
console.log(bad.slice(0, 60).join("\n"));
