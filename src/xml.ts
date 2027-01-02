/**
 * A small, strict XML 1.0 reader with no dependencies.
 *
 * It checks well-formedness (one root, matching tags, quoted and unique attributes, valid names, character and
 * entity references, no "]]>" in text, no "--" in comments) and builds a tree. It never fetches anything and never
 * expands entities declared in a DOCTYPE: such references are kept as written, and an external entity declaration
 * is refused. That makes "billion laughs" and XXE files harmless.
 *
 * `toNode()` turns the tree into the plain-object shape the readers use: child elements by local name (namespace
 * prefixes dropped), repeated children as arrays, attributes as "@_name", text as a string, or as "#text" when the
 * element also has attributes or children. Text is never trimmed or converted: the reader decides.
 */

export interface XmlElement {
  /** Qualified name as written, e.g. "ram:ID". */
  name: string;
  /** Name without its prefix, e.g. "ID". */
  local: string;
  /** Attributes by qualified name, values with references resolved. */
  attrs: Record<string, string>;
  children: (XmlElement | string)[];
  line: number;
}

export class XmlError extends Error {
  constructor(msg: string, readonly line: number) {
    super(msg);
    this.name = "XmlError";
  }
}

const PREDEFINED: Record<string, string> = { lt: "<", gt: ">", amp: "&", apos: "'", quot: '"' };
const NAME_START = /[A-Za-z_:\u00C0-\u00D6\u00D8-\u00F6\u00F8-\u02FF\u0370-\u037D\u037F-\u1FFF\u200C\u200D\u2070-\u218F\u2C00-\u2FEF\u3001-\uD7FF\uF900-\uFDCF\uFDF0-\uFFFD\uD800-\uDBFF]/;
const NAME_RE = /^[A-Za-z_:\u00C0-\u00D6\u00D8-\u00F6\u00F8-\u02FF\u0370-\u037D\u037F-\u1FFF\u200C\u200D\u2070-\u218F\u2C00-\u2FEF\u3001-\uD7FF\uF900-\uFDCF\uFDF0-\uFFFD\uD800-\uDFFF][\w.\-:\u00B7\u00C0-\u00D6\u00D8-\u00F6\u00F8-\u037D\u037F-\u1FFF\u200C\u200D\u203F\u2040\u2070-\u218F\u2C00-\u2FEF\u3001-\uD7FF\uF900-\uFDCF\uFDF0-\uFFFD\uD800-\uDFFF]*/;
// Characters XML 1.0 does not allow anywhere (C0 controls other than tab, LF and CR; U+FFFE and U+FFFF).
const BAD_CHAR = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/;

function validCodePoint(cp: number): boolean {
  return cp === 0x9 || cp === 0xa || cp === 0xd || (cp >= 0x20 && cp <= 0xd7ff) || (cp >= 0xe000 && cp <= 0xfffd) || (cp >= 0x10000 && cp <= 0x10ffff);
}

/** Deepest element nesting the reader accepts. */
export const MAX_DEPTH = 256;

class Parser {
  private pos = 0;
  private depth = 0;
  private line = 1;
  /** Entities declared (internally) in the DOCTYPE: their references are kept as written, never expanded. */
  private declared = new Set<string>();

  constructor(private readonly s: string) {}

  fail(msg: string): never {
    throw new XmlError(msg, this.line);
  }

  private advance(n: number): void {
    const end = this.pos + n;
    for (let i = this.pos; i < end; i++) if (this.s.charCodeAt(i) === 10) this.line++;
    this.pos = end;
  }

  private startsWith(t: string): boolean {
    return this.s.startsWith(t, this.pos);
  }

  private skipSpace(): boolean {
    const start = this.pos;
    while (this.pos < this.s.length) {
      const c = this.s.charCodeAt(this.pos);
      if (c === 0x20 || c === 0x9 || c === 0xd) this.pos++;
      else if (c === 0xa) { this.pos++; this.line++; }
      else break;
    }
    return this.pos > start;
  }

  private readName(what: string): string {
    NAME_RE.lastIndex = 0;
    const m = NAME_RE.exec(this.s.slice(this.pos, this.pos + 1024));
    if (!m) this.fail(`Invalid ${what} name`);
    this.pos += m[0].length;
    return m[0];
  }

  /** Index of `t` from the current position, or a failure naming what was left open. */
  private find(t: string, open: string): number {
    const i = this.s.indexOf(t, this.pos);
    if (i < 0) this.fail(`Unclosed ${open}`);
    return i;
  }

  parse(): XmlElement {
    if (this.s.charCodeAt(0) === 0xfeff) this.pos = 1;
    if (this.startsWith("<?xml") && /[\s?]/.test(this.s[this.pos + 5] ?? "")) {
      const end = this.find("?>", "XML declaration");
      const decl = this.s.slice(this.pos, end);
      if (!/^<\?xml\s+version\s*=\s*(["'])1\.[0-9]+\1/.test(decl)) this.fail("Invalid XML declaration");
      this.advance(end + 2 - this.pos);
    }
    let root: XmlElement | undefined;
    let doctype = false;
    for (;;) {
      this.skipSpace();
      if (this.pos >= this.s.length) break;
      if (this.startsWith("<!--")) { this.comment(); continue; }
      if (this.startsWith("<?")) { this.pi(); continue; }
      if (this.startsWith("<!DOCTYPE")) {
        if (doctype || root) this.fail("Unexpected DOCTYPE");
        doctype = true;
        this.doctype();
        continue;
      }
      if (this.startsWith("<")) {
        if (root) this.fail("Only one root element is allowed");
        root = this.element();
        continue;
      }
      this.fail(root ? "Text after the root element" : "Text before the root element");
    }
    if (!root) this.fail("No root element");
    return root;
  }

  private comment(): void {
    const end = this.find("-->", "comment");
    const body = this.s.slice(this.pos + 4, end);
    if (body.includes("--") || body.endsWith("-")) this.fail('"--" is not allowed inside a comment');
    if (BAD_CHAR.test(body)) this.fail("Invalid character in comment");
    this.advance(end + 3 - this.pos);
  }

  private pi(): void {
    this.advance(2);
    const target = this.readName("processing instruction");
    if (target.toLowerCase() === "xml") this.fail("The XML declaration is only allowed at the very start");
    const end = this.find("?>", "processing instruction");
    this.advance(end + 2 - this.pos);
  }

  private doctype(): void {
    this.advance(9);
    if (!this.skipSpace()) this.fail("Invalid DOCTYPE");
    this.readName("DOCTYPE");
    // External ID or internal subset, scanned with quotes respected.
    let depth = 0;
    while (this.pos < this.s.length) {
      const c = this.s[this.pos]!;
      if (c === '"' || c === "'") {
        const end = this.s.indexOf(c, this.pos + 1);
        if (end < 0) this.fail("Unclosed DOCTYPE");
        this.advance(end + 1 - this.pos);
        continue;
      }
      if (c === "[") { depth++; this.pos++; continue; }
      if (c === "]") { depth--; this.pos++; continue; }
      if (depth > 0 && this.startsWith("<!--")) { this.comment(); continue; }
      if (depth > 0 && this.startsWith("<!ENTITY")) { this.entityDecl(); continue; }
      if (c === ">" && depth === 0) { this.pos++; return; }
      this.advance(1);
    }
    this.fail("Unclosed DOCTYPE");
  }

  private entityDecl(): void {
    const start = this.pos;
    let end = this.pos + 8;
    let quote = "";
    for (; end < this.s.length; end++) {
      const c = this.s[end]!;
      if (quote) { if (c === quote) quote = ""; }
      else if (c === '"' || c === "'") quote = c;
      else if (c === ">") break;
    }
    if (end >= this.s.length) this.fail("Unclosed ENTITY declaration");
    const decl = this.s.slice(start, end + 1);
    const m = /^<!ENTITY\s+(%\s+)?([^\s]+)\s+([\s\S]*)>$/.exec(decl);
    if (!m) this.fail("Invalid ENTITY declaration");
    const rest = m[3]!.trim();
    if (/^(SYSTEM|PUBLIC)\b/.test(rest)) this.fail("External entities are not supported");
    if (!m[1]) this.declared.add(m[2]!);
    this.advance(end + 1 - this.pos);
  }

  /** Resolve character and predefined references; keep references to DOCTYPE-declared entities as written. */
  private text(raw: string, where: string): string {
    if (BAD_CHAR.test(raw)) this.fail(`Invalid character in ${where}`);
    if (!raw.includes("&")) return raw;
    return raw.replace(/&([^;&\s<]*)(;?)/g, (whole, ref: string, semi: string) => {
      if (!semi) this.fail(`Unescaped "&" in ${where}`);
      if (ref.startsWith("#")) {
        const cp = /^#x[0-9A-Fa-f]+$/.test(ref) ? parseInt(ref.slice(2), 16) : /^#[0-9]+$/.test(ref) ? parseInt(ref.slice(1), 10) : NaN;
        if (!validCodePoint(cp)) this.fail(`Invalid character reference &${ref};`);
        return String.fromCodePoint(cp);
      }
      if (ref in PREDEFINED) return PREDEFINED[ref]!;
      if (this.declared.has(ref)) return whole;
      return this.fail(`Undefined entity &${ref};`);
    });
  }

  private element(): XmlElement {
    // An invoice nests about ten levels deep. A limit keeps a hostile file from exhausting the call stack.
    if (++this.depth > MAX_DEPTH) this.fail(`Elements are nested more than ${MAX_DEPTH} levels deep`);
    try { return this.elementBody(); } finally { this.depth--; }
  }

  private elementBody(): XmlElement {
    const line = this.line;
    this.pos++; // <
    if (!NAME_START.test(this.s[this.pos] ?? "")) this.fail("Invalid element name");
    const name = this.readName("element");
    const attrs: Record<string, string> = {};
    for (;;) {
      const spaced = this.skipSpace();
      if (this.startsWith("/>")) {
        this.pos += 2;
        return { name, local: localName(name), attrs, children: [], line };
      }
      if (this.startsWith(">")) { this.pos++; break; }
      if (this.pos >= this.s.length) this.fail(`Unclosed tag <${name}>`);
      if (!spaced) this.fail(`Expected whitespace before an attribute of <${name}>`);
      const an = this.readName("attribute");
      this.skipSpace();
      if (this.s[this.pos] !== "=") this.fail(`Attribute ${an} has no value`);
      this.pos++;
      this.skipSpace();
      const q = this.s[this.pos];
      if (q !== '"' && q !== "'") this.fail(`Attribute ${an} value must be quoted`);
      const end = this.s.indexOf(q, this.pos + 1);
      if (end < 0) this.fail(`Unclosed attribute value of ${an}`);
      const rawValue = this.s.slice(this.pos + 1, end);
      if (rawValue.includes("<")) this.fail(`"<" is not allowed in the value of ${an}`);
      if (Object.prototype.hasOwnProperty.call(attrs, an)) this.fail(`Duplicate attribute ${an}`);
      // Attribute-value normalisation: literal tab, CR and LF become spaces (references are kept).
      attrs[an] = this.text(rawValue.replace(/\r\n|[\t\r\n]/g, " "), "attribute value");
      this.advance(end + 1 - this.pos);
    }
    const el: XmlElement = { name, local: localName(name), attrs, children: [], line };
    let buf = "";
    const flush = () => { if (buf) { el.children.push(buf); buf = ""; } };
    for (;;) {
      const lt = this.s.indexOf("<", this.pos);
      if (lt < 0) this.fail(`Unclosed element <${name}>`);
      if (lt > this.pos) {
        const raw = this.s.slice(this.pos, lt);
        if (raw.includes("]]>")) this.fail('"]]>" is not allowed in text');
        buf += this.text(raw.replace(/\r\n?/g, "\n"), "text");
        this.advance(lt - this.pos);
      }
      if (this.startsWith("</")) {
        this.pos += 2;
        const close = this.readName("closing tag");
        if (close !== name) this.fail(`Closing tag </${close}> does not match <${name}>`);
        this.skipSpace();
        if (this.s[this.pos] !== ">") this.fail(`Invalid closing tag </${close}>`);
        this.pos++;
        flush();
        return el;
      }
      if (this.startsWith("<![CDATA[")) {
        const end = this.find("]]>", "CDATA section");
        const body = this.s.slice(this.pos + 9, end);
        if (BAD_CHAR.test(body)) this.fail("Invalid character in CDATA section");
        buf += body.replace(/\r\n?/g, "\n");
        this.advance(end + 3 - this.pos);
        continue;
      }
      if (this.startsWith("<!--")) { this.comment(); continue; }
      if (this.startsWith("<?")) { this.pi(); continue; }
      if (this.startsWith("<!")) this.fail("Unexpected markup declaration");
      flush();
      el.children.push(this.element());
    }
  }
}

const localName = (q: string) => (q.includes(":") ? q.slice(q.indexOf(":") + 1) : q);

/** Parse a document. Throws XmlError (with a line number) when it is not well-formed. */
export function parseXml(xml: string): XmlElement {
  if (typeof xml !== "string") throw new Error("The invoice XML must be a string");
  return new Parser(xml).parse();
}

/** null when well-formed, else the problem and its line. */
export function xmlProblem(xml: string): { msg: string; line: number } | null {
  try { parseXml(xml); return null; }
  catch (e) {
    if (e instanceof XmlError) return { msg: e.message, line: e.line };
    throw e;
  }
}

/** Parse and throw the readers' standard "Malformed XML" error. */
export function parseStrict(xml: string): XmlElement {
  try { return parseXml(xml); }
  catch (e) {
    if (e instanceof XmlError) {
      // DOCTYPE safety refusals keep their own words.
      if (/^External entities/.test(e.message)) throw new Error(e.message);
      throw new Error(`Malformed XML: ${e.message} (line ${e.line})`);
    }
    throw e;
  }
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type XmlNode = any;

/** The plain-object view used by readCii() and readUbl(). */
export function toNode(el: XmlElement): XmlNode {
  const attrs = Object.entries(el.attrs).filter(([k]) => k !== "xmlns" && !k.startsWith("xmlns:"));
  const elems = el.children.filter((c): c is XmlElement => typeof c !== "string");
  const text = el.children.filter((c): c is string => typeof c === "string").join("");
  if (elems.length === 0 && attrs.length === 0) return text;
  const out: Record<string, XmlNode> = Object.create(null);
  for (const [k, v] of attrs) out[`@_${localName(k)}`] = v;
  for (const c of elems) {
    const v = toNode(c);
    const prev = out[c.local];
    if (prev === undefined) out[c.local] = v;
    else if (Array.isArray(prev) && (prev as { __many?: true }).__many) prev.push(v);
    else { const a = [prev, v] as XmlNode[] & { __many?: true }; Object.defineProperty(a, "__many", { value: true }); out[c.local] = a; }
  }
  if (elems.length === 0 ? text !== "" : text.trim() !== "") out["#text"] = text;
  return out;
}

/** Parse strictly and return { [rootLocalName]: node }. */
export function parseToNodes(xml: string): XmlNode {
  const root = parseStrict(xml);
  return { [root.local]: toNode(root) };
}
