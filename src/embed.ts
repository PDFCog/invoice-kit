import { PdfDoc, PdfDict, PdfError, PdfRef, PdfStream, PdfString, isName, name } from "./pdf.js";
import type { PdfValue } from "./pdf.js";
import { xmlProblem } from "./xml.js";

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
  const ok = xmlProblem(existing.replace(/<\?xpacket[^?]*\?>/g, ""));
  if (ok) throw new Error(`Existing XMP is not well-formed XML: ${ok.msg}`);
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

  const done = xmlProblem(x.replace(/<\?xpacket[^?]*\?>/g, ""));
  if (done) throw new Error(`Internal error: merged XMP is not well-formed (${done.msg})`);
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
/** An object reached through the tree, with the indirect object that holds it (to be rewritten when it changes). */
interface Held<T> { value: T; owner: PdfRef }

async function hold(doc: PdfDoc, v: PdfValue | undefined, owner: PdfRef): Promise<Held<PdfValue> | undefined> {
  if (v === undefined) return undefined;
  if (v instanceof PdfRef) return { value: await doc.resolve(v), owner: v };
  return { value: v, owner };
}
const keyText = (o: PdfValue | undefined): string | undefined => (o instanceof PdfString ? o.text() : undefined);

async function collectNames(doc: PdfDoc, node: PdfDict, out: string[] = [], depth = 0): Promise<string[]> {
  if (depth > 32) throw new Error("EmbeddedFiles name tree is too deep");
  const kids = await doc.resolve(node.get("Kids") ?? null);
  if (Array.isArray(kids)) for (const k of kids) { const kd = await doc.resolve(k); if (kd instanceof PdfDict) await collectNames(doc, kd, out, depth + 1); }
  const names = await doc.resolve(node.get("Names") ?? null);
  if (Array.isArray(names)) for (let i = 0; i + 1 < names.length; i += 2) { const k = keyText(await doc.resolve(names[i]!)); if (k !== undefined) out.push(k); }
  return out;
}

/** Records every indirect object the insertion changes, so the update rewrites exactly those. */
class Touched {
  private readonly map = new Map<number, PdfRef>();
  add(ref: PdfRef): void { this.map.set(ref.num, ref); }
  /** Objects are changed in place, so each touched object's current value is what gets written. */
  async apply(doc: PdfDoc): Promise<void> { for (const ref of this.map.values()) doc.update(ref, await doc.getObject(ref.num)); }
}

async function widenLimits(doc: PdfDoc, node: Held<PdfDict>, key: string, touched: Touched): Promise<void> {
  const lim = await hold(doc, node.value.get("Limits"), node.owner);
  if (!lim || !Array.isArray(lim.value) || lim.value.length < 2) return;
  const arr = lim.value;
  const lo = keyText(await doc.resolve(arr[0]!)), hi = keyText(await doc.resolve(arr[1]!));
  let changed = false;
  if (lo === undefined || key < lo) { arr[0] = PdfString.utf16(key); changed = true; }
  if (hi === undefined || key > hi) { arr[1] = PdfString.utf16(key); changed = true; }
  if (changed) touched.add(lim.owner);
}

async function insertIntoTree(doc: PdfDoc, node: Held<PdfDict>, key: string, value: PdfRef, touched: Touched, depth = 0): Promise<void> {
  if (depth > 32) throw new Error("EmbeddedFiles name tree is too deep");
  const kidsH = await hold(doc, node.value.get("Kids"), node.owner);
  if (kidsH && Array.isArray(kidsH.value) && kidsH.value.length > 0) {
    const kids = kidsH.value;
    let pick = 0;
    for (let i = 0; i < kids.length; i++) {
      const kd = await doc.resolve(kids[i]!);
      const lim = kd instanceof PdfDict ? await doc.resolve(kd.get("Limits") ?? null) : null;
      const lo = Array.isArray(lim) ? keyText(await doc.resolve(lim[0] ?? null)) : undefined;
      if (lo !== undefined && lo <= key) pick = i;
    }
    const kid = await hold(doc, kids[pick], kidsH.owner);
    if (!kid || !(kid.value instanceof PdfDict)) throw new Error("EmbeddedFiles /Kids entry is not a dictionary");
    await insertIntoTree(doc, { value: kid.value, owner: kid.owner }, key, value, touched, depth + 1);
    await widenLimits(doc, node, key, touched);
    return;
  }
  let namesH = await hold(doc, node.value.get("Names"), node.owner);
  if (!namesH || !Array.isArray(namesH.value)) { namesH = { value: [], owner: node.owner }; node.value.set("Names", namesH.value); }
  const names = namesH.value as PdfValue[];
  let at = names.length;
  for (let i = 0; i + 1 < names.length; i += 2) {
    const k = keyText(await doc.resolve(names[i]!));
    if (k !== undefined && k > key) { at = i; break; }
  }
  names.splice(at, 0, PdfString.utf16(key), value);
  touched.add(namesH.owner);
  await widenLimits(doc, node, key, touched);
}

// ---------------------------------------------------------------- public API
/** A damaged PDF gives callers one clear error instead of a parser detail. */
async function readable<T>(pdf: unknown, work: () => Promise<T>): Promise<T> {
  if (!(pdf instanceof Uint8Array)) throw new Error("The PDF must be given as a Uint8Array (a Node Buffer works)");
  try { return await work(); }
  catch (err) {
    if (err instanceof PdfError || err instanceof TypeError || err instanceof RangeError) {
      if (err instanceof PdfError && /encrypted/.test(err.message)) throw new Error(`Not a readable PDF: ${err.message}`);
      throw new Error(`Not a readable PDF: the file is damaged or incomplete (${err.message})`);
    }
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
  const valid = xmlProblem(xml);
  if (valid) throw new Error(`Malformed XML: ${valid.msg} (line ${valid.line})`);

  const doc = await PdfDoc.load(pdf);
  const catalogRef = doc.rootRef;
  const catalog = await doc.resolve(catalogRef);
  if (!(catalog instanceof PdfDict)) throw new PdfError("/Root is not a dictionary");
  const touched = new Touched();

  // XMP first: it may throw (PDF/A policy) before anything is modified.
  const md = await doc.resolve(catalog.get("Metadata") ?? null);
  let existingXmp: string | null = null;
  if (md instanceof PdfStream) {
    const raw = await doc.decode(md);
    if ((raw[0] === 0xfe && raw[1] === 0xff) || (raw[0] === 0xff && raw[1] === 0xfe)) throw new Error("Existing XMP is UTF-16; cannot merge");
    existingXmp = new TextDecoder("utf-8").decode(raw);
  }
  const merged = mergeXmp(existingXmp, filename, conformance, opts.forcePdfaClaim ?? false);

  // Embedded file + filespec
  const bytes = new TextEncoder().encode(xml);
  const efRef = doc.add(new PdfStream(PdfDict.of({
    Type: name("EmbeddedFile"),
    Subtype: name("text/xml"),
    Params: PdfDict.of({ Size: bytes.length, ModDate: PdfString.date(new Date()) }),
  }), bytes));
  const fsRef = doc.add(PdfDict.of({
    Type: name("Filespec"),
    F: PdfString.latin1(filename),
    UF: PdfString.utf16(filename),
    Desc: PdfString.latin1("Factur-X invoice data"),
    AFRelationship: name("Alternative"),
    EF: PdfDict.of({ F: efRef, UF: efRef }),
  }));

  // Names -> EmbeddedFiles name tree (merge, never overwrite)
  let namesH = await hold(doc, catalog.get("Names"), catalogRef);
  if (!namesH || !(namesH.value instanceof PdfDict)) {
    const ref = doc.add(new PdfDict());
    catalog.set("Names", ref);
    namesH = { value: await doc.resolve(ref), owner: ref };
  }
  const namesDict = namesH.value as PdfDict;
  const treeH = await hold(doc, namesDict.get("EmbeddedFiles"), namesH.owner);
  if (treeH && treeH.value instanceof PdfDict) {
    if ((await collectNames(doc, treeH.value)).includes(filename)) throw new Error(`PDF already contains an embedded file named ${filename}`);
    await insertIntoTree(doc, { value: treeH.value, owner: treeH.owner }, filename, fsRef, touched);
  } else {
    namesDict.set("EmbeddedFiles", doc.add(PdfDict.of({ Names: [PdfString.utf16(filename), fsRef] })));
    touched.add(namesH.owner);
  }

  // Catalog /AF
  const afH = await hold(doc, catalog.get("AF"), catalogRef);
  if (afH && Array.isArray(afH.value)) { afH.value.push(fsRef); touched.add(afH.owner); }
  else catalog.set("AF", [fsRef]);

  // XMP (uncompressed, as PDF/A requires for the Metadata stream)
  catalog.set("Metadata", doc.add(new PdfStream(PdfDict.of({ Type: name("Metadata"), Subtype: name("XML") }), new TextEncoder().encode(merged))));

  touched.add(catalogRef);
  await touched.apply(doc);
  return doc.save();
}

/** Returns the embedded factur-x.xml / xrechnung.xml as text, or null if the PDF has no such attachment. */
export function extractFromPdf(pdf: Uint8Array): Promise<string | null> {
  return readable(pdf, () => extractRaw(pdf));
}
async function extractRaw(pdf: Uint8Array): Promise<string | null> {
  const doc = await PdfDoc.load(pdf);
  const catalog = await doc.resolve(doc.rootRef);
  if (!(catalog instanceof PdfDict)) return null;
  const names = await doc.resolve(catalog.get("Names") ?? null);
  const tree = names instanceof PdfDict ? await doc.resolve(names.get("EmbeddedFiles") ?? null) : null;
  if (!(tree instanceof PdfDict)) return null;
  const walk = async (node: PdfDict, depth: number): Promise<string | null> => {
    if (depth > 32) return null;
    const list = await doc.resolve(node.get("Names") ?? null);
    if (Array.isArray(list)) {
      for (let i = 0; i + 1 < list.length; i += 2) {
        const spec = await doc.resolve(list[i + 1]!);
        if (!(spec instanceof PdfDict)) continue;
        const nm = keyText(await doc.resolve(spec.get("UF") ?? null)) ?? keyText(await doc.resolve(spec.get("F") ?? null));
        if (!nm || !ALLOWED.has(nm.toLowerCase())) continue;
        const ef = await doc.resolve(spec.get("EF") ?? null);
        const stream = ef instanceof PdfDict ? await doc.resolve(ef.get("F") ?? null) : null;
        if (!(stream instanceof PdfStream)) continue;
        return new TextDecoder().decode(await doc.decode(stream));
      }
    }
    const kids = await doc.resolve(node.get("Kids") ?? null);
    if (Array.isArray(kids)) for (const k of kids) {
      const kd = await doc.resolve(k);
      const r = kd instanceof PdfDict ? await walk(kd, depth + 1) : null;
      if (r !== null) return r;
    }
    return null;
  };
  return walk(tree, 0);
}


/** One file attached to a PDF, as inspectPdf() reports it. */
export interface PdfAttachmentInfo {
  /** The file name (UF, else F). */
  name: string;
  /** /AFRelationship of the file specification (Alternative, Data, Source, ...), when present. */
  afRelationship?: string;
  /** The file specification is listed in the catalog /AF array, as PDF/A-3 requires for an associated file. */
  inCatalogAf: boolean;
  /** The attached bytes as text when the name ends in .xml (at most 20 MB), else undefined. */
  xml?: string;
}
/** What a PDF says about itself as an e-invoice container. */
export interface PdfContainerInfo {
  attachments: PdfAttachmentInfo[];
  /** Whether the document has an XMP metadata stream at all. */
  hasXmp: boolean;
  /** pdfaid:part and pdfaid:conformance of the XMP ("3" and "B" for PDF/A-3b). */
  pdfaPart?: string;
  pdfaConformance?: string;
  /** The Factur-X / ZUGFeRD properties of the XMP (fx:DocumentFileName, fx:DocumentType, fx:Version, fx:ConformanceLevel). */
  fx: { DocumentFileName?: string; DocumentType?: string; Version?: string; ConformanceLevel?: string };
}

/** Read the e-invoice container facts of a PDF without changing it: every attachment with its relationship, and the XMP claims.
 *  Works offline. This reads what the file declares; it is not a full PDF/A validation (use veraPDF for that). */
export function inspectPdf(pdf: Uint8Array): Promise<PdfContainerInfo> {
  return readable(pdf, async () => {
    const doc = await PdfDoc.load(pdf);
    const catalog = await doc.resolve(doc.rootRef);
    const info: PdfContainerInfo = { attachments: [], hasXmp: false, fx: {} };
    if (!(catalog instanceof PdfDict)) return info;
    const afRaw = await doc.resolve(catalog.get("AF") ?? null);
    const afRefs = new Set<string>();
    if (Array.isArray(afRaw)) for (const r of afRaw) if (r instanceof PdfRef) afRefs.add(`${r.num} ${r.gen}`);
    const names = await doc.resolve(catalog.get("Names") ?? null);
    const tree = names instanceof PdfDict ? await doc.resolve(names.get("EmbeddedFiles") ?? null) : null;
    const walk = async (node: PdfDict, depth: number): Promise<void> => {
      if (depth > 32 || info.attachments.length >= 64) return;
      const list = await doc.resolve(node.get("Names") ?? null);
      if (Array.isArray(list)) for (let i = 0; i + 1 < list.length && info.attachments.length < 64; i += 2) {
        const raw = list[i + 1]!;
        const spec = await doc.resolve(raw);
        if (!(spec instanceof PdfDict)) continue;
        const nm = keyText(await doc.resolve(spec.get("UF") ?? null)) ?? keyText(await doc.resolve(spec.get("F") ?? null)) ?? keyText(await doc.resolve(list[i]!)) ?? "";
        const rel = await doc.resolve(spec.get("AFRelationship") ?? null);
        const att: PdfAttachmentInfo = { name: nm, inCatalogAf: raw instanceof PdfRef && afRefs.has(`${raw.num} ${raw.gen}`) };
        if (isName(rel)) att.afRelationship = rel.name;
        if (/\.xml$/i.test(nm)) {
          const ef = await doc.resolve(spec.get("EF") ?? null);
          const stream = ef instanceof PdfDict ? await doc.resolve(ef.get("F") ?? ef.get("UF") ?? null) : null;
          if (stream instanceof PdfStream) {
            try { const bytes = await doc.decode(stream); if (bytes.length <= 20 * 1024 * 1024) att.xml = new TextDecoder().decode(bytes); } catch { /* an unreadable attachment is reported without its text */ }
          }
        }
        info.attachments.push(att);
      }
      const kids = await doc.resolve(node.get("Kids") ?? null);
      if (Array.isArray(kids)) for (const k of kids) { const kd = await doc.resolve(k); if (kd instanceof PdfDict) await walk(kd, depth + 1); }
    };
    if (tree instanceof PdfDict) await walk(tree, 0);
    const meta = await doc.resolve(catalog.get("Metadata") ?? null);
    if (meta instanceof PdfStream) {
      let xmp = "";
      try { xmp = new TextDecoder().decode(await doc.decode(meta)); } catch { /* unreadable XMP counts as none */ }
      if (xmp) {
        info.hasXmp = true;
        // A property is written as an element (<pdfaid:part>3</pdfaid:part>) or as an attribute (pdfaid:part="3").
        const prop = (prefixed: string): string | undefined => {
          const n = prefixed.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
          return (new RegExp(`<${n}>\\s*([^<]*?)\\s*</${n}>`).exec(xmp) ?? new RegExp(`\\s${n}\\s*=\\s*["']([^"']*)["']`).exec(xmp) ?? [])[1];
        };
        info.pdfaPart = prop("pdfaid:part");
        info.pdfaConformance = prop("pdfaid:conformance");
        // The Factur-X namespace may be bound to any prefix; fx and zf are the ones in use.
        const bound = /xmlns:([A-Za-z_][\w.-]*)\s*=\s*["']urn:(?:factur-x|zugferd|ferd):pdfa:CrossIndustryDocument:invoice:[0-9]p[0-9]#["']/.exec(xmp);
        const pre = bound ? bound[1]! : "fx";
        for (const k of FX_PROPS) { const v = prop(`${pre}:${k}`); if (v !== undefined) info.fx[k] = v; }
      }
    }
    return info;
  });
}
