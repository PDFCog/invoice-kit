#!/usr/bin/env node
// Generates test/fixtures/base-pdfa3b.pdf: a minimal, deterministic, text-free single-page PDF that claims
// PDF/A-3b. It is written by hand (no third-party PDF content) so it is covered by this repo's licence.
// Why text-free: PDF/A-3b needs every font embedded and (for device colours) an OutputIntent with an ICC
// profile; a blank page needs neither, which keeps the fixture tiny and licence-clean.
// Verify with: verapdf --flavour 3b test/fixtures/base-pdfa3b.pdf   (see scripts/validate-ci.sh)
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const out = process.argv[2] ?? join(dirname(fileURLToPath(import.meta.url)), "..", "test", "fixtures", "base-pdfa3b.pdf");

const xmp = `<?xpacket begin="\uFEFF" id="W5M0MpCehiHzreSzNTczkc9d"?>
<x:xmpmeta xmlns:x="adobe:ns:meta/">
 <rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
  <rdf:Description rdf:about="" xmlns:pdfaid="http://www.aiim.org/pdfa/ns/id/">
   <pdfaid:part>3</pdfaid:part>
   <pdfaid:conformance>B</pdfaid:conformance>
  </rdf:Description>
  <rdf:Description rdf:about="" xmlns:dc="http://purl.org/dc/elements/1.1/">
   <dc:title><rdf:Alt><rdf:li xml:lang="x-default">invoice-kit PDF/A-3b base fixture</rdf:li></rdf:Alt></dc:title>
  </rdf:Description>
 </rdf:RDF>
</x:xmpmeta>
<?xpacket end="w"?>`;

const objs = [
  "<< /Type /Catalog /Pages 2 0 R /Metadata 4 0 R >>",
  "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
  "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << >> >>",
];
const xmpBytes = Buffer.from(xmp, "utf8");
const parts = [Buffer.from("%PDF-1.7\n%\xE2\xE3\xCF\xD3\n", "latin1")];
const offsets = [];
let pos = parts[0].length;
const add = (b) => { const buf = Buffer.isBuffer(b) ? b : Buffer.from(b, "latin1"); parts.push(buf); pos += buf.length; };
objs.forEach((o, i) => { offsets.push(pos); add(`${i + 1} 0 obj\n${o}\nendobj\n`); });
offsets.push(pos);
add(`4 0 obj\n<< /Type /Metadata /Subtype /XML /Length ${xmpBytes.length} >>\nstream\n`);
add(xmpBytes);
add("\nendstream\nendobj\n");
const xrefPos = pos;
const n = offsets.length + 1;
let xref = `xref\n0 ${n}\n0000000000 65535 f \n`;
for (const o of offsets) xref += `${String(o).padStart(10, "0")} 00000 n \n`;
const id = "<496e766f6963652d4b69742d504446412d3362><496e766f6963652d4b69742d504446412d3362>";
add(xref + `trailer\n<< /Size ${n} /Root 1 0 R /ID [${id}] >>\nstartxref\n${xrefPos}\n%%EOF\n`);
writeFileSync(out, Buffer.concat(parts));
console.log(`wrote ${out} (${pos} bytes)`);
