import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { PDFDocument } from "pdf-lib"; // dev-only: makes inputs and reads the outputs independently
import { PdfDoc, PdfDict, PdfStream, PdfString, PdfRef, name, serialize } from "../src/pdf.js";
import { embedInPdf, extractFromPdf } from "../src/index.js";

const XML = `<?xml version="1.0" encoding="UTF-8"?><rsm:CrossIndustryInvoice xmlns:rsm="urn:un:unece:uncefact:data:standard:CrossIndustryInvoice:100"><rsm:ExchangedDocument/></rsm:CrossIndustryInvoice>`;
const FORCE = { forcePdfaClaim: true };
const enc = (s: string) => new TextEncoder().encode(s);
const latin1 = (b: Uint8Array) => Buffer.from(b).toString("latin1");

async function pdfLibFile(useObjectStreams: boolean, pages = 2): Promise<Uint8Array> {
  const d = await PDFDocument.create();
  for (let i = 0; i < pages; i++) d.addPage().drawText(`page ${i + 1}`);
  return d.save({ useObjectStreams });
}
/** A hand-written classic PDF; offsets computed so the xref is exact. */
function handPdf(objs: string[], trailer = "/Root 1 0 R", junk = ""): Uint8Array {
  let s = `${junk}%PDF-1.7\n%\u00e2\u00e3\u00cf\u00d3\n`;
  const offs: number[] = [];
  objs.forEach((o, i) => { offs.push(s.length - junk.length); s += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const x = s.length - junk.length;
  s += `xref\n0 ${objs.length + 1}\n0000000000 65535 f\r\n` + offs.map((o) => `${String(o).padStart(10, "0")} 00000 n\r\n`).join("");
  s += `trailer\n<< /Size ${objs.length + 1} ${trailer} >>\nstartxref\n${x}\n%%EOF\n`;
  return Uint8Array.from(s, (c) => c.charCodeAt(0));
}
const SIMPLE = ["<< /Type /Catalog /Pages 2 0 R >>", "<< /Type /Pages /Kids [3 0 R] /Count 1 >>", "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] >>"];

describe("incremental update", () => {
  it("keeps every original byte and appends one update (classic xref table)", async () => {
    const src = handPdf(SIMPLE);
    const out = await embedInPdf(src, XML, FORCE);
    expect(Buffer.from(out.subarray(0, src.length)).equals(Buffer.from(src))).toBe(true);
    const tail = latin1(out.subarray(src.length));
    expect(tail).toMatch(/\nxref\n/);
    expect(tail).toMatch(/\/Prev \d+/);
    expect(await extractFromPdf(out)).toBe(XML);
    const d = await PDFDocument.load(out);
    expect(d.getPageCount()).toBe(1);
  });
  it("writes an xref stream after a file that ends with one", async () => {
    const src = await pdfLibFile(true);
    expect(latin1(src)).toContain("/ObjStm");
    const out = await embedInPdf(src, XML, FORCE);
    expect(Buffer.from(out.subarray(0, src.length)).equals(Buffer.from(src))).toBe(true);
    const tail = latin1(out.subarray(src.length));
    expect(tail).toContain("/Type /XRef");
    expect(tail).not.toMatch(/\nxref\n/);
    expect(await extractFromPdf(out)).toBe(XML);
    expect((await PDFDocument.load(out)).getPageCount()).toBe(2);
  });
  it("can embed again into its own output with a different name, and refuses the same name", async () => {
    const once = await embedInPdf(await pdfLibFile(false), XML, FORCE);
    const twice = await embedInPdf(once, XML, { filename: "xrechnung.xml", conformance: "XRECHNUNG" });
    expect(latin1(twice)).toContain("xrechnung.xml");
    await expect(embedInPdf(once, XML)).rejects.toThrow(/already contains/);
  });
});

describe("damaged and unusual files", () => {
  it("rebuilds a file whose startxref is wrong and writes it whole", async () => {
    const src = latin1(handPdf(SIMPLE)).replace(/startxref\n\d+/, "startxref\n9");
    const out = await embedInPdf(Uint8Array.from(src, (c) => c.charCodeAt(0)), XML, FORCE);
    expect((latin1(out).match(/%%EOF/g) ?? []).length).toBe(1);
    expect(await extractFromPdf(out)).toBe(XML);
    expect((await PDFDocument.load(out)).getPageCount()).toBe(1);
  });
  it("rebuilds a file with junk before %PDF-", async () => {
    const out = await embedInPdf(handPdf(SIMPLE, "/Root 1 0 R", "JUNK JUNK\n"), XML, FORCE);
    expect(await extractFromPdf(out)).toBe(XML);
  });
  it("rewrites a file whose stream /Length is wrong, with the right length", async () => {
    const objs = [...SIMPLE, "<< /Length 3 >>\nstream\nhello world\nendstream"];
    const out = await embedInPdf(handPdf(objs), XML, FORCE);
    expect(latin1(out)).toContain("/Length 11");
    expect(await extractFromPdf(out)).toBe(XML);
  });
  it("tolerates stray delimiters inside a dictionary", async () => {
    const objs = ["<< /Type /Catalog /Pages 2 0 R ) >>", SIMPLE[1]!, SIMPLE[2]!];
    expect(await extractFromPdf(await embedInPdf(handPdf(objs), XML, FORCE))).toBe(XML);
  });
  it("finds the catalog when the trailer's /Root points elsewhere", async () => {
    const objs = ["<< /Producer (x) >>", SIMPLE[1]!, SIMPLE[2]!, "<< /Type /Catalog /Pages 2 0 R >>"];
    const out = await embedInPdf(handPdf(objs, "/Root 1 0 R"), XML, FORCE);
    expect(await extractFromPdf(out)).toBe(XML);
  });
  it("refuses encrypted files with a clear message", async () => {
    const src = handPdf(SIMPLE, "/Root 1 0 R /Encrypt << /Filter /Standard >>");
    await expect(embedInPdf(src, XML, FORCE)).rejects.toThrow(/Not a readable PDF: .*encrypted/);
    await expect(extractFromPdf(src)).rejects.toThrow(/encrypted/);
  });
  it("ignores impossible object numbers", async () => {
    const s = latin1(handPdf(SIMPLE)).replace("%%EOF\n", "%%EOF\n2147483647 0 obj << /Root 1 0 R >> endobj\n");
    const out = await embedInPdf(Uint8Array.from(s, (c) => c.charCodeAt(0)), XML, FORCE);
    expect(out.length).toBeLessThan(10_000);
  });
  it("gives one clear error for files that are not PDFs", async () => {
    await expect(extractFromPdf(enc("%PDF-1.7\n"))).rejects.toThrow(/Not a readable PDF/);
    await expect(extractFromPdf(enc("hello"))).rejects.toThrow(/Not a readable PDF/);
  });
});

describe("reader", () => {
  it("reads strings, names, numbers, refs and nested objects, and writes them back", async () => {
    const objs = [...SIMPLE.slice(0, 3), String.raw`<< /S (a\(b\)c\\ \101\n) /H <48656C6C6F> /N /A#20B /R 2 0 R /F -1.5 /A [1 2.25 true false null] /D << /K /V >> >>`];
    const doc = await PdfDoc.load(handPdf(objs));
    const d = (await doc.getObject(4)) as PdfDict;
    expect((d.get("S") as PdfString).text()).toBe("a(b)c\\ A\n");
    expect((d.get("H") as PdfString).text()).toBe("Hello");
    expect(d.get("N")).toEqual(name("A B"));
    expect(d.get("R")).toEqual(new PdfRef(2, 0));
    expect(d.get("F")).toBe(-1.5);
    expect(d.get("A")).toEqual([1, 2.25, true, false, null]);
    expect(latin1(serialize(d))).toBe(String.raw`<< /S (a\(b\)c\\ A\012) /H <48656C6C6F> /N /A#20B /R 2 0 R /F -1.5 /A [1 2.25 true false null] /D << /K /V >> >>`);
  });
  it("decodes Flate with a PNG predictor (as xref streams use) and ASCIIHex", async () => {
    const { deflateSync } = await import("node:zlib");
    // two rows of 3 bytes, "Up" filter on the second row
    const raw = Uint8Array.from([0, 1, 2, 3, 2, 1, 1, 1]);
    const flate = deflateSync(raw);
    const doc = await PdfDoc.load(handPdf(SIMPLE));
    const st = new PdfStream(PdfDict.of({ Filter: [name("ASCIIHexDecode"), name("FlateDecode")], DecodeParms: [null, PdfDict.of({ Predictor: 12, Columns: 3 })] }), enc(Buffer.from(flate).toString("hex") + ">"));
    expect([...(await doc.decode(st))]).toEqual([1, 2, 3, 2, 3, 4]);
  });
  it("reads UTF-16 text strings", () => {
    expect(PdfString.utf16("Größe").text()).toBe("Größe");
    expect(PdfString.date(new Date(Date.UTC(2027, 0, 2, 3, 4, 5))).text()).toBe("D:20270102030405Z");
  });
});
