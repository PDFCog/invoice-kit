import { describe, it, expect } from "vitest";
import { PDFDocument, PDFName, PDFDict, PDFArray, PDFHexString, PDFRawStream, decodePDFRawStream } from "pdf-lib";
import { readFileSync, writeFileSync, mkdtempSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { embedInPdf, extractFromPdf, embedOptionsForProfile } from "../src/index.js";

const XML = `<?xml version="1.0" encoding="UTF-8"?><rsm:CrossIndustryInvoice xmlns:rsm="urn:un:unece:uncefact:data:standard:CrossIndustryInvoice:100"><rsm:ExchangedDocument/></rsm:CrossIndustryInvoice>`;
const BASE = new Uint8Array(readFileSync("test/fixtures/base-pdfa3b.pdf"));
const FORCE = { forcePdfaClaim: true };

async function blankPdf() {
  const d = await PDFDocument.create();
  d.addPage();
  return d.save();
}
async function xmpOf(pdf: Uint8Array): Promise<string> {
  const doc = await PDFDocument.load(pdf, { updateMetadata: false });
  const s = doc.catalog.lookup(PDFName.of("Metadata"));
  return s instanceof PDFRawStream ? new TextDecoder().decode(decodePDFRawStream(s).decode()) : "";
}
/** BASE with its XMP packet replaced by `xmp`. */
async function withXmp(xmp: string): Promise<Uint8Array> {
  const doc = await PDFDocument.load(BASE, { updateMetadata: false });
  doc.catalog.set(PDFName.of("Metadata"), doc.context.register(doc.context.stream(new TextEncoder().encode(xmp), { Type: "Metadata", Subtype: "XML" })));
  return doc.save({ useObjectStreams: false });
}
const packet = (descs: string) => `<?xpacket begin="\uFEFF" id="W5M0MpCehiHzreSzNTczkc9d"?>
<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">${descs}</rdf:RDF></x:xmpmeta>
<?xpacket end="w"?>`;
const PDFAID = (part: string) => `<rdf:Description rdf:about="" xmlns:pdfaid="http://www.aiim.org/pdfa/ns/id/"><pdfaid:part>${part}</pdfaid:part><pdfaid:conformance>B</pdfaid:conformance></rdf:Description>`;
const DC = `<rdf:Description rdf:about="" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:xmp="http://ns.adobe.com/xap/1.0/" xmp:CreatorTool="MyTool 1.0"><dc:format>application/pdf</dc:format></rdf:Description>`;
async function attachmentNames(pdf: Uint8Array): Promise<string[]> {
  const doc = await PDFDocument.load(pdf, { updateMetadata: false });
  const out: string[] = [];
  const walk = (n: PDFDict) => {
    const kids = n.lookupMaybe(PDFName.of("Kids"), PDFArray);
    if (kids) for (let i = 0; i < kids.size(); i++) walk(kids.lookup(i, PDFDict));
    const names = n.lookupMaybe(PDFName.of("Names"), PDFArray);
    if (names) for (let i = 0; i < names.size(); i += 2) out.push((names.lookup(i) as PDFHexString).decodeText());
  };
  const t = doc.catalog.lookupMaybe(PDFName.of("Names"), PDFDict)?.lookupMaybe(PDFName.of("EmbeddedFiles"), PDFDict);
  if (t) walk(t);
  return out;
}

describe("embedInPdf / extractFromPdf", () => {
  it("roundtrips the XML (PDF/A-3b base)", async () => {
    const out = await embedInPdf(BASE, XML);
    expect(await extractFromPdf(out)).toBe(XML);
  });
  it("sets AFRelationship=Alternative, /AF and Factur-X XMP", async () => {
    const out = await embedInPdf(BASE, XML);
    const raw = Buffer.from(out).toString("latin1");
    expect(raw).toContain("/AFRelationship /Alternative");
    expect(raw).toContain("/AF ");
    expect(raw).toContain("factur-x.xml");
    const x = await xmpOf(out);
    expect(x).toContain("urn:factur-x:pdfa:CrossIndustryDocument:invoice:1p0#");
    expect(x).toContain("<fx:ConformanceLevel>EN 16931</fx:ConformanceLevel>");
  });
  it("supports xrechnung.xml filename, conformance option, and rejects others", async () => {
    const out = await embedInPdf(BASE, XML, { filename: "xrechnung.xml" });
    expect(await extractFromPdf(out)).toBe(XML);
    expect(await xmpOf(out)).toContain("<fx:ConformanceLevel>XRECHNUNG</fx:ConformanceLevel>");
    expect(await xmpOf(await embedInPdf(BASE, XML, { conformance: "BASIC" }))).toContain("<fx:ConformanceLevel>BASIC</fx:ConformanceLevel>");
    await expect(embedInPdf(BASE, XML, { filename: "evil.xml" })).rejects.toThrow(/filename/);
    await expect(embedInPdf(BASE, XML, { conformance: "WRONG" })).rejects.toThrow(/conformance/);
  });
  it("profile -> filename/conformance mapping", () => {
    expect(embedOptionsForProfile("xrechnung")).toEqual({ filename: "xrechnung.xml", conformance: "XRECHNUNG" });
    expect(embedOptionsForProfile("factur-x-en16931")).toEqual({ filename: "factur-x.xml", conformance: "EN 16931" });
    expect(embedOptionsForProfile("zugferd-en16931")).toEqual({ filename: "factur-x.xml", conformance: "EN 16931" });
    expect(() => embedOptionsForProfile("nope")).toThrow(/Unknown profile/);
  });
  it("preserves non-ASCII content", async () => {
    const x = XML.replace("<rsm:ExchangedDocument/>", "<rsm:ExchangedDocument><n>Müller – 日本</n></rsm:ExchangedDocument>");
    expect(await extractFromPdf(await embedInPdf(BASE, x))).toBe(x);
  });
  it("returns null when there is no attachment", async () => {
    expect(await extractFromPdf(await blankPdf())).toBeNull();
  });
  it("errors on malformed XML", async () => {
    await expect(embedInPdf(BASE, "<a><b></a>")).rejects.toThrow(/Malformed XML/);
  });
  it("errors on non-PDF input", async () => {
    await expect(embedInPdf(new Uint8Array([1, 2, 3]), XML, FORCE)).rejects.toThrow();
  });
});

describe("PDF/A claim policy", () => {
  it("throws for a base with no XMP / no PDF/A claim unless forcePdfaClaim", async () => {
    await expect(embedInPdf(await blankPdf(), XML)).rejects.toThrow(/forcePdfaClaim/);
    const out = await embedInPdf(await blankPdf(), XML, FORCE);
    expect(await extractFromPdf(out)).toBe(XML);
    const x = await xmpOf(out);
    expect(x).toMatch(/<pdfaid:part>3<\/pdfaid:part>/);
  });
  it("throws for a base claiming PDF/A-2 unless forced; force rewrites to part 3", async () => {
    const p2 = await withXmp(packet(PDFAID("2")));
    await expect(embedInPdf(p2, XML)).rejects.toThrow(/PDF\/A-2/);
    const x = await xmpOf(await embedInPdf(p2, XML, FORCE));
    expect(x).toMatch(/<pdfaid:part>3<\/pdfaid:part>/);
    expect(x).not.toMatch(/<pdfaid:part>2/);
  });
  it("throws for XMP without pdfaid; force adds it", async () => {
    const p = await withXmp(packet(DC));
    await expect(embedInPdf(p, XML)).rejects.toThrow(/no pdfaid:part/);
    expect(await xmpOf(await embedInPdf(p, XML, FORCE))).toMatch(/pdfaid:part>3</);
  });
  it("leaves an existing part-3 claim (and its conformance letter) untouched", async () => {
    const p = await withXmp(packet(PDFAID("3").replace("<pdfaid:conformance>B", "<pdfaid:conformance>A")));
    const x = await xmpOf(await embedInPdf(p, XML));
    expect(x).toContain("<pdfaid:conformance>A</pdfaid:conformance>");
  });
});

describe("XMP merge", () => {
  it("keeps all existing properties and the original packet wrapper", async () => {
    const out = await embedInPdf(BASE, XML);
    const x = await xmpOf(out);
    expect(x).toContain("invoice-kit PDF/A-3b base fixture"); // dc:title from the base
    expect(x).toContain("<pdfaid:conformance>B</pdfaid:conformance>");
    expect(x.match(/<pdfaid:part>/g)).toHaveLength(1);
    expect(x.startsWith("<?xpacket begin=")).toBe(true);
    expect(x.trimEnd().endsWith("<?xpacket end=\"w\"?>")).toBe(true);
  });
  it("keeps unrelated schemas and attribute-style properties", async () => {
    const p = await withXmp(packet(PDFAID("3") + DC));
    const x = await xmpOf(await embedInPdf(p, XML));
    expect(x).toContain('xmp:CreatorTool="MyTool 1.0"');
    expect(x).toContain("<dc:format>application/pdf</dc:format>");
  });
  it("merges into an existing pdfaExtension:schemas bag instead of adding a second one", async () => {
    const ext = `<rdf:Description rdf:about="" xmlns:pdfaExtension="http://www.aiim.org/pdfa/ns/extension/" xmlns:pdfaSchema="http://www.aiim.org/pdfa/ns/schema#"><pdfaExtension:schemas><rdf:Bag><rdf:li rdf:parseType="Resource"><pdfaSchema:schema>Other</pdfaSchema:schema><pdfaSchema:namespaceURI>urn:other#</pdfaSchema:namespaceURI><pdfaSchema:prefix>oth</pdfaSchema:prefix></rdf:li></rdf:Bag></pdfaExtension:schemas></rdf:Description>`;
    const x = await xmpOf(await embedInPdf(await withXmp(packet(PDFAID("3") + ext)), XML));
    expect(x.match(/<pdfaExtension:schemas>/g)).toHaveLength(1);
    expect(x).toContain("urn:other#");
    expect(x).toContain("urn:factur-x:pdfa:CrossIndustryDocument:invoice:1p0#</pdfaSchema:namespaceURI>");
  });
  it("is stable when XMP already has the fx block: values updated, not duplicated", async () => {
    const once = await embedInPdf(BASE, XML);
    // second embed of a different name into the already-merged file would add another attachment; check XMP via a fresh merge
    const twice = await embedInPdf(once, XML, { filename: "xrechnung.xml", conformance: "XRECHNUNG" });
    const x = await xmpOf(twice);
    expect(x.match(/<fx:DocumentFileName>/g)).toHaveLength(1);
    expect(x).toContain("<fx:DocumentFileName>xrechnung.xml</fx:DocumentFileName>");
    expect(x.match(/Factur-X PDFA Extension Schema/g)).toHaveLength(1);
  });
});

describe("EmbeddedFiles name tree merge", () => {
  it("keeps existing attachments (flat tree) and keeps names sorted", async () => {
    const doc = await PDFDocument.load(BASE, { updateMetadata: false });
    await doc.attach(new TextEncoder().encode("hi"), "aaa.txt", { mimeType: "text/plain" });
    await doc.attach(new TextEncoder().encode("hello"), "zzz.txt", { mimeType: "text/plain" });
    const out = await embedInPdf(await doc.save({ useObjectStreams: false }), XML);
    const names = await attachmentNames(out);
    expect(names).toEqual([...names].sort());
    expect(names).toEqual(["aaa.txt", "factur-x.xml", "zzz.txt"]);
    expect(await extractFromPdf(out)).toBe(XML);
  });
  it("merges into a /Kids tree and widens /Limits", async () => {
    const doc = await PDFDocument.load(BASE, { updateMetadata: false });
    const ctx = doc.context;
    const leaf = (k: string[], ) => ctx.register(ctx.obj({ Limits: [PDFHexString.fromText(k[0]!), PDFHexString.fromText(k[k.length - 1]!)], Names: k.flatMap((n) => [PDFHexString.fromText(n), ctx.register(ctx.obj({ Type: "Filespec", F: PDFHexString.fromText(n) }))]) }));
    const root = ctx.obj({ Kids: [leaf(["a.txt", "b.txt"]), leaf(["m.txt", "z.txt"])] });
    doc.catalog.set(PDFName.of("Names"), ctx.obj({ EmbeddedFiles: ctx.register(root) }));
    const out = await embedInPdf(await doc.save({ useObjectStreams: false }), XML);
    expect(await attachmentNames(out)).toEqual(["a.txt", "b.txt", "factur-x.xml", "m.txt", "z.txt"]);
    expect(await extractFromPdf(out)).toBe(XML);
    // limits of the kid that received the entry must cover it
    const d2 = await PDFDocument.load(out, { updateMetadata: false });
    const kids = d2.catalog.lookup(PDFName.of("Names"), PDFDict).lookup(PDFName.of("EmbeddedFiles"), PDFDict).lookup(PDFName.of("Kids"), PDFArray);
    const lim = kids.lookup(0, PDFDict).lookup(PDFName.of("Limits"), PDFArray);
    expect((lim.lookup(1) as PDFHexString).decodeText() >= "factur-x.xml" || (kids.lookup(1, PDFDict).lookup(PDFName.of("Limits"), PDFArray).lookup(0) as PDFHexString).decodeText() <= "factur-x.xml").toBe(true);
  });
  it("keeps an existing /AF array and refuses a same-named attachment", async () => {
    const once = await embedInPdf(BASE, XML);
    const af = (await PDFDocument.load(once, { updateMetadata: false })).catalog.lookup(PDFName.of("AF"), PDFArray);
    expect(af.size()).toBe(1);
    await expect(embedInPdf(once, XML)).rejects.toThrow(/already contains an embedded file named factur-x.xml/);
    const two = await embedInPdf(once, XML, { filename: "xrechnung.xml" });
    expect((await PDFDocument.load(two, { updateMetadata: false })).catalog.lookup(PDFName.of("AF"), PDFArray).size()).toBe(2);
    expect(await attachmentNames(two)).toEqual(["factur-x.xml", "xrechnung.xml"]);
  });
  it("does not modify /Info (no pdf-lib Producer injected)", async () => {
    const out = await embedInPdf(BASE, XML);
    expect(Buffer.from(out).toString("latin1")).not.toContain("pdf-lib");
  });
});

// veraPDF: runs when VERAPDF=/path/to/verapdf is set (needs java). CI sets it (STRICT validate job).
const VERAPDF = process.env.VERAPDF;
describe.skipIf(!VERAPDF)("veraPDF PDF/A-3b validation", () => {
  const dir = mkdtempSync(join(tmpdir(), "ik-vera-"));
  const vera = (name: string, bytes: Uint8Array) => {
    const f = join(dir, name);
    writeFileSync(f, bytes);
    const r = spawnSync(VERAPDF!, ["--flavour", "3b", "--format", "text", f], { encoding: "utf8" });
    return { rc: r.status, out: r.stdout };
  };
  it("base fixture is valid PDF/A-3b", () => {
    const r = vera("base.pdf", BASE);
    expect(r.out).toMatch(/^PASS /);
    expect(r.rc).toBe(0);
  });
  it.each(["factur-x.xml", "xrechnung.xml"])("base + embedded %s stays valid PDF/A-3b", async (filename) => {
    const r = vera(`o-${filename}.pdf`, await embedInPdf(BASE, XML, { filename }));
    expect(r.out).toMatch(/^PASS /);
    expect(r.rc).toBe(0);
  });
  it("merge into an existing attachment tree + foreign XMP stays valid", async () => {
    const d0 = await PDFDocument.load(BASE, { updateMetadata: false });
    await d0.attach(new TextEncoder().encode("<a/>"), "other.xml", { mimeType: "text/xml", description: "x" });
    // pdf-lib flushes attachments on save and omits AFRelationship / catalog /AF; add them so the base itself is 3b-clean
    const doc = await PDFDocument.load(await d0.save({ useObjectStreams: false }), { updateMetadata: false });
    const list = doc.catalog.lookup(PDFName.of("Names"), PDFDict).lookup(PDFName.of("EmbeddedFiles"), PDFDict).lookup(PDFName.of("Names"), PDFArray);
    list.lookup(1, PDFDict).set(PDFName.of("AFRelationship"), PDFName.of("Data"));
    doc.catalog.set(PDFName.of("AF"), doc.context.obj([list.get(1)]));
    const base2 = await doc.save({ useObjectStreams: false });
    expect(vera("base2.pdf", base2).out).toMatch(/^PASS /);
    const r = vera("o2.pdf", await embedInPdf(base2, XML));
    expect(r.out).toMatch(/^PASS /);
  });
  it("negative control: a non-PDF/A base forced through embed is rejected by veraPDF", async () => {
    const r = vera("neg.pdf", await embedInPdf(await blankPdf(), XML, FORCE));
    expect(r.out).toMatch(/^FAIL /);
    expect(r.rc).not.toBe(0);
  });
});
