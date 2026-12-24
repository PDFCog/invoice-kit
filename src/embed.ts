import { PDFDocument, PDFName, PDFString, PDFHexString, PDFDict, PDFArray, PDFRawStream, PDFRef, decodePDFRawStream } from "pdf-lib";
import type { PDFContext } from "pdf-lib";
import { XMLValidator } from "fast-xml-parser";

/**
 * Embed CII XML into a PDF as an associated file (Factur-X / ZUGFeRD / XRechnung) and read it back.
 *
 * WHAT THIS DOES (incremental, non-destructive):
 *  - adds the XML as an embedded file (AFRelationship=Alternative), listed in the catalog /AF array;
 *  - MERGES the embedded file into an existing /Names /EmbeddedFiles name tree (flat or with /Kids), keeping
 *    every attachment already there; a same-named attachment is an error (never silently replaced);
 *  - MERGES into an existing XMP packet: all existing properties are kept as written; only the Factur-X
 *    properties (fx:*) and the Factur-X PDF/A extension schema are added (or, when a previous fx:* block is
 *    already present, its four values are updated). No Metadata stream => a fresh one is created.
 *  - does not touch the /Info dictionary.
 *
 * WHAT THIS DOES NOT DO: it does not convert a PDF to PDF/A. It cannot embed fonts, add OutputIntents or fix
 * anything else in the page content. The caller MUST supply a base PDF that is already PDF/A-3 (or at least
 * PDF/A-2 content-wise); final conformance is verified with veraPDF (scripts/validate-ci.sh), not here.
 *
 * PDF/A IDENTIFICATION POLICY (pdfaid:part / pdfaid:conformance):
 *  - base XMP already claims part 3: the claim (and its conformance letter) is left untouched.
 *  - base does not claim PDF/A-3 (no XMP, no pdfaid, or part 1/2): embedInPdf THROWS, because attaching a
 *    file to a base that is not PDF/A-3 would make an identification we cannot honour. Pass
 *    `forcePdfaClaim: true` to override: part is then rewritten/added as 3 (conformance kept if present,
 *    else B). The result is only conformant if the base content really is PDF/A-3-clean; that is the
 *    caller's responsibility and is exactly what veraPDF should be run to confirm.
 */
export interface EmbedOptions {
  /** "factur-x.xml" (default) or "xrechnung.xml". */
  filename?: string;
  /** fx:ConformanceLevel. Default: "XRECHNUNG" for xrechnung.xml, else "EN 16931". */
  conformance?: string;
  /** Allow writing pdfaid part 3 into a base that does not already claim PDF/A-3. See policy above. */
  forcePdfaClaim?: boolean;
}

const ALLOWED = new Set(["factur-x.xml", "xrechnung.xml"]);
const CONFORMANCE = new Set(["MINIMUM", "BASIC WL", "BASIC", "EN 16931", "EXTENDED", "XRECHNUNG"]);

/** Embedded filename + fx:ConformanceLevel for a writer profile (factur-x-en16931 | zugferd-en16931 | xrechnung). */
export function embedOptionsForProfile(profile: string): Required<Pick<EmbedOptions, "filename" | "conformance">> {
  switch (profile) {
    case "xrechnung": return { filename: "xrechnung.xml", conformance: "XRECHNUNG" };
    case "factur-x-en16931":
    case "zugferd-en16931": return { filename: "factur-x.xml", conformance: "EN 16931" };
    default: throw new Error(`Unknown profile: ${profile}`);
  }
}

const NS_PDFAID = "http://www.aiim.org/pdfa/ns/id/";
const NS_EXT = "http://www.aiim.org/pdfa/ns/extension/";
const NS_FX = "urn:factur-x:pdfa:CrossIndustryDocument:invoice:1p0#";
const FX_PROPS = ["DocumentFileName", "DocumentType", "Version", "ConformanceLevel"] as const;

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const reEsc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function fxValues(filename: string, conformance: string): Record<(typeof FX_PROPS)[number], string> {
  return { DocumentFileName: filename, DocumentType: "INVOICE", Version: "1.0", ConformanceLevel: conformance };
}

/** The <rdf:li> describing the Factur-X extension schema (declares its own namespaces). */
function extensionSchemaLi(rdf: string): string {
  const props = FX_PROPS.map((n) =>
    `<${rdf}:li ${rdf}:parseType="Resource"><pdfaProperty:name>${n}</pdfaProperty:name><pdfaProperty:valueType>Text</pdfaProperty:valueType><pdfaProperty:category>external</pdfaProperty:category><pdfaProperty:description>${n}</pdfaProperty:description></${rdf}:li>`).join("");
  return `<${rdf}:li ${rdf}:parseType="Resource" xmlns:pdfaSchema="http://www.aiim.org/pdfa/ns/schema#" xmlns:pdfaProperty="http://www.aiim.org/pdfa/ns/property#"><pdfaSchema:schema>Factur-X PDFA Extension Schema</pdfaSchema:schema><pdfaSchema:namespaceURI>${NS_FX}</pdfaSchema:namespaceURI><pdfaSchema:prefix>fx</pdfaSchema:prefix><pdfaSchema:property><${rdf}:Seq>${props}</${rdf}:Seq></pdfaSchema:property></${rdf}:li>`;
}

const RDF_NS = 'xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"';

function freshXmp(vals: ReturnType<typeof fxValues>): string {
  return `<?xpacket begin="\uFEFF" id="W5M0MpCehiHzreSzNTczkc9d"?>
<x:xmpmeta xmlns:x="adobe:ns:meta/">
 <rdf:RDF ${RDF_NS}>
  <rdf:Description rdf:about="" xmlns:pdfaid="${NS_PDFAID}"><pdfaid:part>3</pdfaid:part><pdfaid:conformance>B</pdfaid:conformance></rdf:Description>
  ${fxDescription("rdf", vals)}
  ${extDescription("rdf")}
 </rdf:RDF>
</x:xmpmeta>
<?xpacket end="w"?>`;
}
const fxDescription = (rdf: string, v: ReturnType<typeof fxValues>) =>
  `<${rdf}:Description ${rdf}:about="" xmlns:fx="${NS_FX}">${FX_PROPS.map((n) => `<fx:${n}>${esc(v[n])}</fx:${n}>`).join("")}</${rdf}:Description>`;
const extDescription = (rdf: string) =>
  `<${rdf}:Description ${rdf}:about="" xmlns:pdfaExtension="${NS_EXT}"><pdfaExtension:schemas><${rdf}:Bag>${extensionSchemaLi(rdf)}</${rdf}:Bag></pdfaExtension:schemas></${rdf}:Description>`;

function prefixFor(xmp: string, ns: string): string | undefined {
  return new RegExp(`xmlns:([\\w.-]+)\\s*=\\s*["']${reEsc(ns)}["']`).exec(xmp)?.[1];
}

/**
 * Merge Factur-X metadata into an existing XMP packet by textual insertion, so everything already there
 * (dc:, xmp:, pdf:, other extension schemas, PDF/A id, packet wrapper and padding) survives byte-for-byte.
 */
export function mergeXmp(existing: string | null, filename: string, conformance: string, forcePdfaClaim = false): string {
  const vals = fxValues(filename, conformance);
  if (existing === null) {
    if (!forcePdfaClaim) throw new Error("Base PDF has no XMP metadata, so it does not claim PDF/A-3; refusing to add a PDF/A-3 claim (pass forcePdfaClaim to override)");
    return freshXmp(vals);
  }
  const ok = XMLValidator.validate(existing.replace(/<\?xpacket[^?]*\?>/g, ""));
  if (ok !== true) throw new Error(`Existing XMP is not well-formed XML: ${ok.err.msg}`);
  let x = existing;

  // ---- PDF/A identification ----
  const idP = prefixFor(x, NS_PDFAID);
  let claimedPart: string | undefined;
  let partRe: RegExp | undefined;
  if (idP) {
    const el = new RegExp(`(<${reEsc(idP)}:part\\s*>)\\s*(\\d+)\\s*(</${reEsc(idP)}:part\\s*>)`);
    const at = new RegExp(`(${reEsc(idP)}:part\\s*=\\s*)(["'])(\\d+)\\2`);
    const m1 = el.exec(x), m2 = at.exec(x);
    if (m1) { claimedPart = m1[2]; partRe = el; }
    else if (m2) { claimedPart = m2[3]; partRe = at; }
  }
  if (claimedPart !== "3") {
    if (!forcePdfaClaim) {
      throw new Error(claimedPart
        ? `Base PDF claims PDF/A-${claimedPart}, not PDF/A-3; refusing to rewrite the claim (pass forcePdfaClaim to override)`
        : "Base PDF XMP has no pdfaid:part, so it does not claim PDF/A; refusing to add a PDF/A-3 claim (pass forcePdfaClaim to override)");
    }
    if (claimedPart && partRe) {
      x = x.replace(partRe, (...m: string[]) => (partRe!.source.startsWith("(<") ? `${m[1]}3${m[3]}` : `${m[1]}${m[2]}3${m[2]}`));
    } else {
      x = insertDescription(x, `<RDF:Description RDF:about="" xmlns:pdfaid="${NS_PDFAID}"><pdfaid:part>3</pdfaid:part><pdfaid:conformance>B</pdfaid:conformance></RDF:Description>`);
    }
  }

  // ---- fx properties ----
  const fxP = prefixFor(x, NS_FX);
  if (fxP) {
    for (const n of FX_PROPS) {
      const re = new RegExp(`(<${reEsc(fxP)}:${n}\\s*>)[^<]*(</${reEsc(fxP)}:${n}\\s*>)`);
      if (!re.test(x)) throw new Error(`Existing XMP declares the Factur-X namespace but lacks fx:${n}; cannot merge`);
      x = x.replace(re, (_m, a: string, b: string) => `${a}${esc(vals[n])}${b}`);
    }
  } else {
    x = insertDescription(x, fxDescription("RDF", vals));
  }

  // ---- PDF/A extension schema for fx ----
  const alreadyDeclared = new RegExp(`:namespaceURI\\s*>\\s*${reEsc(NS_FX)}\\s*<`).test(x);
  if (!alreadyDeclared) {
    const extP = prefixFor(x, NS_EXT);
    const schemas = extP ? new RegExp(`<${reEsc(extP)}:schemas\\b[^>]*>[\\s\\S]*?</${reEsc(extP)}:schemas\\s*>`).exec(x) : null;
    if (schemas) {
      const bag = /<\/([\w.-]+):Bag\s*>(?![\s\S]*<\/[\w.-]+:Bag\s*>)/.exec(schemas[0]);
      if (!bag) throw new Error("Existing XMP has a pdfaExtension:schemas that is not an rdf:Bag; cannot merge");
      const merged = schemas[0].slice(0, bag.index) + extensionSchemaLi(bag[1]!) + schemas[0].slice(bag.index);
      x = x.slice(0, schemas.index) + merged + x.slice(schemas.index + schemas[0].length);
    } else if (extP) {
      throw new Error("Existing XMP uses the PDF/A extension namespace in an unsupported form; cannot merge");
    } else {
      x = insertDescription(x, extDescription("RDF"));
    }
  }

  const done = XMLValidator.validate(x.replace(/<\?xpacket[^?]*\?>/g, ""));
  if (done !== true) throw new Error(`Internal error: merged XMP is not well-formed (${done.err.msg})`);
  return x;
}

/** Insert an rdf:Description (written with placeholder prefix RDF) before the closing rdf:RDF tag. */
function insertDescription(xmp: string, block: string): string {
  const close = /<\/([\w.-]+):RDF\s*>/.exec(xmp);
  if (!close) throw new Error("Existing XMP has no rdf:RDF element; cannot merge");
  const rdf = close[1]!;
  return xmp.slice(0, close.index) + block.replace(/RDF:/g, `${rdf}:`) + "\n" + xmp.slice(close.index);
}

// ---------------------------------------------------------------- name tree helpers
const keyText = (o: unknown): string | undefined => (o instanceof PDFString || o instanceof PDFHexString ? o.decodeText() : undefined);

function collectNames(node: PDFDict, out: string[] = [], depth = 0): string[] {
  if (depth > 32) throw new Error("EmbeddedFiles name tree is too deep");
  const kids = node.lookupMaybe(PDFName.of("Kids"), PDFArray);
  if (kids) for (let i = 0; i < kids.size(); i++) { const k = kids.lookupMaybe(i, PDFDict); if (k) collectNames(k, out, depth + 1); }
  const names = node.lookupMaybe(PDFName.of("Names"), PDFArray);
  if (names) for (let i = 0; i + 1 < names.size(); i += 2) { const k = keyText(names.lookup(i)); if (k !== undefined) out.push(k); }
  return out;
}

function widenLimits(ctx: PDFContext, node: PDFDict, key: string): void {
  const lim = node.lookupMaybe(PDFName.of("Limits"), PDFArray);
  if (!lim || lim.size() < 2) return;
  const lo = keyText(lim.lookup(0)), hi = keyText(lim.lookup(1));
  if (lo === undefined || key < lo) lim.set(0, PDFHexString.fromText(key));
  if (hi === undefined || key > hi) lim.set(1, PDFHexString.fromText(key));
  void ctx;
}

function insertIntoTree(ctx: PDFContext, node: PDFDict, key: string, value: PDFRef, depth = 0): void {
  if (depth > 32) throw new Error("EmbeddedFiles name tree is too deep");
  const kids = node.lookupMaybe(PDFName.of("Kids"), PDFArray);
  if (kids && kids.size() > 0) {
    let pick = 0;
    for (let i = 0; i < kids.size(); i++) {
      const lim = kids.lookupMaybe(i, PDFDict)?.lookupMaybe(PDFName.of("Limits"), PDFArray);
      const lo = lim ? keyText(lim.lookup(0)) : undefined;
      if (lo !== undefined && lo <= key) pick = i;
    }
    const kid = kids.lookupMaybe(pick, PDFDict);
    if (!kid) throw new Error("EmbeddedFiles /Kids entry is not a dictionary");
    insertIntoTree(ctx, kid, key, value, depth + 1);
    widenLimits(ctx, node, key);
    return;
  }
  let names = node.lookupMaybe(PDFName.of("Names"), PDFArray);
  if (!names) { names = ctx.obj([]); node.set(PDFName.of("Names"), names); }
  let at = names.size();
  for (let i = 0; i + 1 < names.size(); i += 2) {
    const k = keyText(names.lookup(i));
    if (k !== undefined && k > key) { at = i; break; }
  }
  names.insert(at, value);
  names.insert(at, PDFHexString.fromText(key));
  widenLimits(ctx, node, key);
}

// ---------------------------------------------------------------- public API
/** A damaged PDF can make the PDF parser fail deep inside with a TypeError; callers get one clear error instead. */
async function readable<T>(pdf: unknown, work: () => Promise<T>): Promise<T> {
  if (!(pdf instanceof Uint8Array)) throw new Error("The PDF must be given as a Uint8Array (a Node Buffer works)");
  try { return await work(); }
  catch (err) {
    if (err instanceof TypeError || err instanceof RangeError) throw new Error(`Not a readable PDF: the file is damaged or incomplete (${err.message})`);
    throw err;
  }
}
export function embedInPdf(pdf: Uint8Array, xml: string, opts: EmbedOptions = {}): Promise<Uint8Array> {
  if (typeof xml !== "string") throw new Error("The invoice XML must be a string");
  return readable(pdf, () => embedRaw(pdf, xml, opts));
}
async function embedRaw(pdf: Uint8Array, xml: string, opts: EmbedOptions): Promise<Uint8Array> {
  const filename = opts.filename ?? "factur-x.xml";
  if (!ALLOWED.has(filename)) throw new Error(`filename must be one of: ${[...ALLOWED].join(", ")}`);
  const conformance = opts.conformance ?? (filename === "xrechnung.xml" ? "XRECHNUNG" : "EN 16931");
  if (!CONFORMANCE.has(conformance)) throw new Error(`conformance must be one of: ${[...CONFORMANCE].join(", ")}`);
  const valid = XMLValidator.validate(xml);
  if (valid !== true) throw new Error(`Malformed XML: ${valid.err.msg} (line ${valid.err.line})`);

  const doc = await PDFDocument.load(pdf, { updateMetadata: false });
  const ctx = doc.context;
  const catalog = doc.catalog;

  // XMP first: it may throw (PDF/A policy) before anything is modified.
  const mdObj = catalog.lookup(PDFName.of("Metadata"));
  const mdStream = mdObj instanceof PDFRawStream ? mdObj : undefined;
  let existingXmp: string | null = null;
  if (mdStream) {
    const raw = decodePDFRawStream(mdStream).decode();
    if ((raw[0] === 0xfe && raw[1] === 0xff) || (raw[0] === 0xff && raw[1] === 0xfe)) throw new Error("Existing XMP is UTF-16; cannot merge");
    existingXmp = new TextDecoder("utf-8").decode(raw);
  }
  const merged = mergeXmp(existingXmp, filename, conformance, opts.forcePdfaClaim ?? false);

  // Embedded file + filespec
  const bytes = new TextEncoder().encode(xml);
  const efRef = ctx.register(ctx.stream(bytes, {
    Type: "EmbeddedFile",
    Subtype: "text/xml",
    Params: ctx.obj({ Size: bytes.length, ModDate: PDFString.fromDate(new Date()) }),
  }));
  const fsRef = ctx.register(ctx.obj({
    Type: "Filespec",
    F: PDFString.of(filename),
    UF: PDFHexString.fromText(filename),
    Desc: PDFString.of("Factur-X invoice data"),
    AFRelationship: "Alternative",
    EF: { F: efRef, UF: efRef },
  }));

  // Names -> EmbeddedFiles name tree (merge, never overwrite)
  let namesDict = catalog.lookupMaybe(PDFName.of("Names"), PDFDict);
  if (!namesDict) { namesDict = ctx.obj({}); catalog.set(PDFName.of("Names"), ctx.register(namesDict)); }
  const tree = namesDict.lookupMaybe(PDFName.of("EmbeddedFiles"), PDFDict);
  if (tree) {
    if (collectNames(tree).includes(filename)) throw new Error(`PDF already contains an embedded file named ${filename}`);
    insertIntoTree(ctx, tree, filename, fsRef);
  } else {
    namesDict.set(PDFName.of("EmbeddedFiles"), ctx.register(ctx.obj({ Names: [PDFHexString.fromText(filename), fsRef] })));
  }

  // Catalog /AF
  const af = catalog.lookupMaybe(PDFName.of("AF"), PDFArray);
  if (af) af.push(fsRef); else catalog.set(PDFName.of("AF"), ctx.obj([fsRef]));

  // XMP (uncompressed, as PDF/A requires for the Metadata stream)
  catalog.set(PDFName.of("Metadata"), ctx.register(ctx.stream(new TextEncoder().encode(merged), { Type: "Metadata", Subtype: "XML" })));

  return doc.save({ useObjectStreams: false });
}

/** Returns the embedded factur-x.xml / xrechnung.xml as text, or null if the PDF has no such attachment. */
export function extractFromPdf(pdf: Uint8Array): Promise<string | null> {
  return readable(pdf, () => extractRaw(pdf));
}
async function extractRaw(pdf: Uint8Array): Promise<string | null> {
  const doc = await PDFDocument.load(pdf, { updateMetadata: false });
  const tree = doc.catalog.lookupMaybe(PDFName.of("Names"), PDFDict)?.lookupMaybe(PDFName.of("EmbeddedFiles"), PDFDict);
  if (!tree) return null;
  const walk = (node: PDFDict, depth: number): string | null => {
    if (depth > 32) return null;
    const list = node.lookupMaybe(PDFName.of("Names"), PDFArray);
    if (list) {
      for (let i = 0; i + 1 < list.size(); i += 2) {
        const spec = list.lookupMaybe(i + 1, PDFDict);
        if (!spec) continue;
        const name = keyText(spec.lookup(PDFName.of("UF"))) ?? keyText(spec.lookup(PDFName.of("F")));
        if (!name || !ALLOWED.has(name.toLowerCase())) continue;
        const stream = spec.lookupMaybe(PDFName.of("EF"), PDFDict)?.lookup(PDFName.of("F"));
        if (!(stream instanceof PDFRawStream)) continue;
        return new TextDecoder().decode(decodePDFRawStream(stream).decode());
      }
    }
    const kids = node.lookupMaybe(PDFName.of("Kids"), PDFArray);
    if (kids) for (let i = 0; i < kids.size(); i++) {
      const k = kids.lookupMaybe(i, PDFDict);
      const r = k ? walk(k, depth + 1) : null;
      if (r !== null) return r;
    }
    return null;
  };
  return walk(tree, 0);
}
