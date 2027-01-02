import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { XMLParser, XMLValidator } from "fast-xml-parser"; // dev-only oracle: the reader must agree with it
import { parseXml, toNode, xmlProblem, XmlError } from "../src/xml.js";
import { writeCii, writeUbl, readCii, readUbl } from "../src/index.js";
import type { Invoice } from "../src/index.js";

const oracle = (xml: string) =>
  new XMLParser({ ignoreAttributes: false, attributeNamePrefix: "@_", removeNSPrefix: true, parseTagValue: false, parseAttributeValue: false, trimValues: false, processEntities: true }).parse(xml);
const ours = (xml: string) => { const r = parseXml(xml); return { [r.local]: toNode(r) }; };
/** The oracle without its "?xml" declaration entry and namespace attributes. */
function clean(x: unknown): unknown {
  if (Array.isArray(x)) return x.map(clean);
  if (x && typeof x === "object") {
    const o: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(x)) if (k !== "?xml" && !k.startsWith("@_xmlns")) o[k] = clean(v);
    return o;
  }
  return x;
}

const fixtures = readdirSync("test/fixtures").filter((f) => f.endsWith(".json")).map((f) => JSON.parse(readFileSync(`test/fixtures/${f}`, "utf8")) as Invoice);
const documents: string[] = [];
for (const inv of fixtures) {
  for (const p of ["factur-x-en16931", "xrechnung"] as const) try { documents.push(writeCii(inv, p)); } catch { /* fixture not valid for this profile */ }
  try { documents.push(writeUbl(inv)); } catch { /* not valid as UBL */ }
}

describe("own XML reader agrees with fast-xml-parser", () => {
  it("on every document the writers produce", () => {
    expect(documents.length).toBeGreaterThan(30);
    for (const d of documents) expect(ours(d)).toEqual(clean(oracle(d)));
  });
  it("on pretty-printed documents, CDATA, comments, references and attributes", () => {
    const d = `<?xml version="1.0"?>\n<!-- head -->\n<r:Root xmlns:r="urn:x" a="1 &amp; 2" b='&#x41;&#66;'>\n  <r:ID schemeID="0088">001</r:ID>\n  <r:Note><![CDATA[a < b & "c"]]></r:Note>\n  <r:Empty/>\n  <r:Empty2 unit="C62"/>\n  <r:Rep>1</r:Rep><r:Rep>2</r:Rep><!-- mid --><r:Rep>3</r:Rep>\n  <?pi data?>\n  <r:Text>  spaced\ttext&#10;&lt;x&gt; </r:Text>\n</r:Root>`;
    const a = ours(d) as { Root: Record<string, unknown> };
    const b = clean(oracle(d)) as { Root: Record<string, unknown> };
    for (const k of ["ID", "Note", "Empty", "Empty2", "Rep", "@_a"]) expect(a.Root[k]).toEqual(b.Root[k]);
    // fast-xml-parser leaves character references such as &#10; undecoded; XML requires decoding them.
    expect(b.Root.Text).toBe("  spaced\ttext&#10;<x> ");
    expect(a.Root.Text).toBe("  spaced\ttext\n<x> ");
    expect(a.Root["@_b"]).toBe("AB");
    expect(a.Root.Note).toBe('a < b & "c"');
    expect(a.Root.Rep).toEqual(["1", "2", "3"]);
  });
});

describe("own XML reader is strict", () => {
  const bad: [string, RegExp][] = [
    ["<a><b></a>", /does not match/],
    ["<a>", /Unclosed/],
    ["<a></a><b/>", /one root/],
    ["text<a/>", /before the root/],
    ["<a/>text", /after the root/],
    ['<a x="1" x="2"/>', /Duplicate attribute/],
    ["<a x=1/>", /quoted/],
    ['<a x="<"/>', /not allowed/],
    ["<a>&bogus;</a>", /Undefined entity/],
    ["<a>& b</a>", /Unescaped/],
    ["<a>&#0;</a>", /character reference/],
    ["<a>&#xD800;</a>", /character reference/],
    ["<a>]]></a>", /not allowed in text/],
    ["<a><!-- x -- y --></a>", /comment/],
    ["<1a/>", /Invalid element name/],
    ["<a>\u0001</a>", /Invalid character/],
    ["", /No root/],
    ['<a/><?xml version="1.0"?>', /very start/],
  ];
  for (const [doc, re] of bad) {
    it(`refuses ${JSON.stringify(doc).slice(0, 30)}`, () => {
      expect(() => parseXml(doc)).toThrow(XmlError);
      expect(() => parseXml(doc)).toThrow(re);
      expect(xmlProblem(doc)).not.toBeNull();
    });
  }
  it("fast-xml-parser also refuses the malformed cases it can see", () => {
    for (const doc of ["<a><b></a>", "<a>", '<a x="1" x="2"/>', "<a x=1/>"]) expect(XMLValidator.validate(doc)).not.toBe(true);
  });
  it("reports the line of the problem", () => {
    expect(xmlProblem("<a>\n<b>\n</a>")).toEqual({ msg: expect.stringMatching(/does not match/), line: 3 });
  });
  it("keeps DOCTYPE entities unexpanded and refuses external ones", () => {
    const r = parseXml(`<!DOCTYPE a [<!ENTITY e "boom">]><a>&e;</a>`);
    expect(r.children).toEqual(["&e;"]);
    expect(() => parseXml(`<!DOCTYPE a [<!ENTITY e SYSTEM "file:///etc/passwd">]><a>&e;</a>`)).toThrow(/External entities/);
    expect(() => parseXml(`<!DOCTYPE a [<!ENTITY % p PUBLIC "x" "http://x">]><a/>`)).toThrow(/External entities/);
  });
  it("readers give the standard error", () => {
    expect(() => readCii("<a><b></a>")).toThrow(/^Malformed XML: .* \(line 1\)$/);
    expect(() => readUbl("<Invoice>")).toThrow(/^Malformed XML/);
  });
});

describe("character references in invoices", () => {
  it("are decoded (fast-xml-parser left them as text)", () => {
    const inv = fixtures.find((f) => f.seller?.name)!;
    const xml = writeCii(inv, "factur-x-en16931").replace(`<ram:Name>${inv.seller.name}</ram:Name>`, `<ram:Name>M&#252;ller &amp; S&#xF6;hne</ram:Name>`);
    expect(xml).toContain("M&#252;ller");
    expect(readCii(xml).seller.name).toBe("Müller & Söhne");
  });
});

describe("hostile nesting", () => {
  it("refuses very deep nesting with a clear error instead of exhausting the stack", () => {
    const deep = "<a>".repeat(200_000) + "</a>".repeat(200_000);
    expect(() => parseXml(deep)).toThrow(XmlError);
    expect(() => parseXml(deep)).toThrow(/nested more than 256 levels/);
    expect(() => readCii(deep)).toThrow(/nested more than 256 levels/);
    expect(() => readUbl(deep)).toThrow(/nested more than 256 levels/);
  });
  it("still reads 256 levels, and a sibling after a deep branch", () => {
    const ok = "<r>" + "<a>".repeat(255) + "</a>".repeat(255) + "<b/></r>";
    expect(() => parseXml(ok)).not.toThrow();
    expect(() => parseXml("<a>".repeat(257) + "</a>".repeat(257))).toThrow(/nested more than/);
  });
});
