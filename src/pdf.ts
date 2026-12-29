/**
 * A small PDF object reader and incremental writer with no dependencies, just enough for invoice attachments.
 *
 * Reading: classic xref tables, xref streams, hybrid files (/XRefStm), object streams, /Prev chains, FlateDecode
 * (with PNG/TIFF predictors), ASCIIHex and ASCII85. A file whose xref is missing or wrong is rebuilt by scanning
 * for "n g obj". Encrypted files are refused.
 *
 * Writing: changes are appended as an incremental update (new objects, new versions of changed objects, an xref
 * section of the same kind as the file's last one, and a trailer with /Prev). The original bytes are kept as they
 * are, so existing content, PDF/A properties and earlier signatures' byte ranges are untouched. A file that had to
 * be rebuilt is written out whole instead, with a fresh xref table.
 */

export class PdfName {
  constructor(readonly name: string) {}
}
export class PdfString {
  constructor(readonly bytes: Uint8Array, readonly hex = false) {}
  /** Decode a PDF text string (UTF-16BE or UTF-8 with a BOM, else PDFDocEncoding, read as Latin-1 here). */
  text(): string {
    const b = this.bytes;
    if (b.length >= 2 && b[0] === 0xfe && b[1] === 0xff) {
      let s = "";
      for (let i = 2; i + 1 < b.length; i += 2) s += String.fromCharCode((b[i]! << 8) | b[i + 1]!);
      return s;
    }
    if (b.length >= 3 && b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf) return new TextDecoder().decode(b.subarray(3));
    let s = "";
    for (const c of b) s += String.fromCharCode(c);
    return s;
  }
  static latin1(s: string): PdfString {
    const out = new Uint8Array(s.length);
    for (let i = 0; i < s.length; i++) {
      const c = s.charCodeAt(i);
      if (c > 0xff) throw new Error("PdfString.latin1: character outside Latin-1");
      out[i] = c;
    }
    return new PdfString(out);
  }
  /** A text string as UTF-16BE with a byte order mark, written in hex. */
  static utf16(s: string): PdfString {
    const out = new Uint8Array(2 + s.length * 2);
    out[0] = 0xfe; out[1] = 0xff;
    for (let i = 0; i < s.length; i++) { const c = s.charCodeAt(i); out[2 + 2 * i] = c >> 8; out[3 + 2 * i] = c & 0xff; }
    return new PdfString(out, true);
  }
  /** "D:YYYYMMDDHHmmSSZ" in UTC. */
  static date(d: Date): PdfString {
    const p = (n: number, w = 2) => String(n).padStart(w, "0");
    return PdfString.latin1(`D:${p(d.getUTCFullYear(), 4)}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())}Z`);
  }
}
export class PdfRef {
  constructor(readonly num: number, readonly gen: number) {}
}
export class PdfDict {
  readonly map = new Map<string, PdfValue>();
  get(key: string): PdfValue | undefined { return this.map.get(key); }
  set(key: string, value: PdfValue): this { this.map.set(key, value); return this; }
  delete(key: string): void { this.map.delete(key); }
  has(key: string): boolean { return this.map.has(key); }
  static of(entries: Record<string, PdfValue>): PdfDict {
    const d = new PdfDict();
    for (const [k, v] of Object.entries(entries)) d.set(k, v);
    return d;
  }
}
export class PdfStream {
  constructor(readonly dict: PdfDict, public raw: Uint8Array) {}
}
export type PdfValue = number | boolean | null | PdfName | PdfString | PdfRef | PdfValue[] | PdfDict | PdfStream;

/** Thrown for a file that cannot be read as a PDF; embed.ts turns it into "Not a readable PDF". */
export class PdfError extends Error {
  constructor(msg: string) { super(msg); this.name = "PdfError"; }
}

export const name = (n: string) => new PdfName(n);
export const isName = (v: unknown, n?: string): v is PdfName => v instanceof PdfName && (n === undefined || v.name === n);
/** A document catalog: /Type /Catalog, or (as some writers leave out /Type) a dictionary with /Pages. */
const isCatalog = (v: unknown): v is PdfDict => v instanceof PdfDict && (isName(v.get("Type"), "Catalog") || (!v.has("Type") && v.get("Pages") instanceof PdfRef));

// ------------------------------------------------------------------------------------------------ lexer
const WS = new Set([0, 9, 10, 12, 13, 32]);
const DELIM = new Set([0x28, 0x29, 0x3c, 0x3e, 0x5b, 0x5d, 0x7b, 0x7d, 0x2f, 0x25]);
/** Delimiters that cannot start a value; seen stray in damaged files and skipped. */
const STRAY = new Set([0x29, 0x7b, 0x7d]);
const isRegular = (c: number) => !WS.has(c) && !DELIM.has(c);
const latin1 = (b: Uint8Array, from = 0, to = b.length) => {
  let s = "";
  for (let i = from; i < to; i += 8192) s += String.fromCharCode(...b.subarray(i, Math.min(to, i + 8192)));
  return s;
};
const ascii = (s: string) => { const o = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) o[i] = s.charCodeAt(i) & 0xff; return o; };

class Lexer {
  pos: number;
  constructor(readonly b: Uint8Array, pos = 0) { this.pos = pos; }

  skip(): void {
    const b = this.b;
    for (;;) {
      while (this.pos < b.length && WS.has(b[this.pos]!)) this.pos++;
      if (b[this.pos] === 0x25) { while (this.pos < b.length && b[this.pos] !== 10 && b[this.pos] !== 13) this.pos++; continue; }
      return;
    }
  }

  /** The next bare token (number or keyword) without consuming it, or "" at a delimiter. */
  peekToken(): string {
    this.skip();
    let e = this.pos;
    while (e < this.b.length && isRegular(this.b[e]!)) e++;
    return latin1(this.b, this.pos, e);
  }

  token(): string {
    const t = this.peekToken();
    this.pos += t.length;
    return t;
  }

  expect(kw: string): void {
    const t = this.token();
    if (t !== kw) throw new PdfError(`expected "${kw}" at byte ${this.pos}, found "${t.slice(0, 20)}"`);
  }

  value(depth = 0): PdfValue {
    if (depth > 200) throw new PdfError("objects nested too deeply");
    this.skip();
    const b = this.b;
    if (this.pos >= b.length) throw new PdfError("unexpected end of file");
    const c = b[this.pos]!;
    if (c === 0x2f) return this.name();
    if (c === 0x28) return this.literal();
    if (c === 0x3c) {
      if (b[this.pos + 1] === 0x3c) return this.dict(depth);
      return this.hex();
    }
    if (c === 0x5b) {
      this.pos++;
      const arr: PdfValue[] = [];
      for (;;) {
        this.skip();
        if (b[this.pos] === 0x5d) { this.pos++; return arr; }
        if (this.pos >= b.length) throw new PdfError("unclosed array");
        if (STRAY.has(b[this.pos]!)) { this.pos++; continue; } // tolerated, as other readers do
        arr.push(this.value(depth + 1));
      }
    }
    const t = this.token();
    if (t === "") throw new PdfError(`unexpected character at byte ${this.pos}`);
    if (t === "true") return true;
    if (t === "false") return false;
    if (t === "null") return null;
    if (/^[+-]?(\d+\.?\d*|\.\d+)$/.test(t)) {
      if (/^\d+$/.test(t)) {
        // n g R ?
        const save = this.pos;
        const g = this.peekToken();
        if (/^\d+$/.test(g)) {
          this.pos += g.length;
          if (this.peekToken() === "R") { this.pos += 1; return new PdfRef(Number(t), Number(g)); }
        }
        this.pos = save;
      }
      return Number(t);
    }
    throw new PdfError(`unexpected token "${t.slice(0, 20)}"`);
  }

  private name(): PdfName {
    this.pos++;
    let s = "";
    while (this.pos < this.b.length && isRegular(this.b[this.pos]!)) {
      const c = this.b[this.pos]!;
      if (c === 0x23 && /^[0-9A-Fa-f]{2}$/.test(String.fromCharCode(this.b[this.pos + 1] ?? 0, this.b[this.pos + 2] ?? 0))) {
        s += String.fromCharCode(parseInt(String.fromCharCode(this.b[this.pos + 1]!, this.b[this.pos + 2]!), 16));
        this.pos += 3;
      } else { s += String.fromCharCode(c); this.pos++; }
    }
    return new PdfName(s);
  }

  private literal(): PdfString {
    const b = this.b;
    this.pos++;
    const out: number[] = [];
    let depth = 1;
    while (this.pos < b.length) {
      const c = b[this.pos++]!;
      if (c === 0x5c) {
        const n = b[this.pos++];
        if (n === undefined) break;
        const map: Record<number, number> = { 0x6e: 10, 0x72: 13, 0x74: 9, 0x62: 8, 0x66: 12, 0x28: 0x28, 0x29: 0x29, 0x5c: 0x5c };
        if (n in map) out.push(map[n]!);
        else if (n >= 0x30 && n <= 0x37) {
          let v = n - 0x30;
          for (let k = 0; k < 2 && b[this.pos]! >= 0x30 && b[this.pos]! <= 0x37; k++) v = v * 8 + (b[this.pos++]! - 0x30);
          out.push(v & 0xff);
        } else if (n === 13) { if (b[this.pos] === 10) this.pos++; }
        else if (n === 10) { /* line continuation */ }
        else out.push(n);
        continue;
      }
      if (c === 0x28) depth++;
      else if (c === 0x29 && --depth === 0) return new PdfString(Uint8Array.from(out));
      out.push(c);
    }
    throw new PdfError("unclosed string");
  }

  private hex(): PdfString {
    this.pos++;
    let s = "";
    while (this.pos < this.b.length && this.b[this.pos] !== 0x3e) {
      const c = this.b[this.pos++]!;
      if (!WS.has(c)) s += String.fromCharCode(c);
    }
    if (this.pos >= this.b.length) throw new PdfError("unclosed hex string");
    this.pos++;
    if (!/^[0-9A-Fa-f]*$/.test(s)) throw new PdfError("invalid hex string");
    if (s.length % 2) s += "0";
    const out = new Uint8Array(s.length / 2);
    for (let i = 0; i < out.length; i++) out[i] = parseInt(s.slice(2 * i, 2 * i + 2), 16);
    return new PdfString(out, true);
  }

  private dict(depth: number): PdfDict {
    this.pos += 2;
    const d = new PdfDict();
    for (;;) {
      this.skip();
      if (this.b[this.pos] === 0x3e && this.b[this.pos + 1] === 0x3e) { this.pos += 2; return d; }
      if (this.pos >= this.b.length) throw new PdfError("unclosed dictionary");
      const c = this.b[this.pos]!;
      if (STRAY.has(c) || c === 0x5d || (c === 0x3e && this.b[this.pos + 1] !== 0x3e)) { this.pos++; continue; } // tolerated stray delimiter
      const k = this.value(depth + 1);
      if (!(k instanceof PdfName)) continue; // a value without a key: dropped, as other readers do
      this.skip();
      if (this.b[this.pos] === 0x3e && this.b[this.pos + 1] === 0x3e) { d.set(k.name, null); continue; }
      d.set(k.name, this.value(depth + 1));
    }
  }
}

// ------------------------------------------------------------------------------------------------ filters
async function inflate(data: Uint8Array): Promise<Uint8Array> {
  const run = async (format: "deflate" | "deflate-raw", input: Uint8Array): Promise<{ out: Uint8Array; ok: boolean }> => {
    const chunks: Uint8Array[] = [];
    let ok = true;
    try {
      const ds = new DecompressionStream(format);
      const writer = ds.writable.getWriter();
      writer.write(input as Uint8Array<ArrayBuffer>).catch(() => undefined);
      writer.close().catch(() => undefined);
      const reader = ds.readable.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        chunks.push(value);
      }
    } catch { ok = false; }
    let n = 0;
    for (const c of chunks) n += c.length;
    const out = new Uint8Array(n);
    let o = 0;
    for (const c of chunks) { out.set(c, o); o += c.length; }
    return { out, ok };
  };
  const a = await run("deflate", data);
  if (a.ok) return a.out;
  // A bad checksum or a missing end is common in real files: keep what decoded, or try without the zlib header.
  const b = data.length > 2 ? await run("deflate-raw", data.subarray(2)) : { out: new Uint8Array(0), ok: false };
  const best = b.out.length > a.out.length ? b.out : a.out;
  if (best.length === 0) throw new PdfError("damaged FlateDecode stream");
  return best;
}

function unpredict(data: Uint8Array, parms: PdfDict | undefined): Uint8Array {
  const pred = typeof parms?.get("Predictor") === "number" ? (parms!.get("Predictor") as number) : 1;
  if (pred <= 1) return data;
  const colors = (parms!.get("Colors") as number) || 1;
  const bpc = (parms!.get("BitsPerComponent") as number) || 8;
  const columns = (parms!.get("Columns") as number) || 1;
  const bpp = Math.max(1, Math.ceil((colors * bpc) / 8));
  const rowLen = Math.ceil((colors * bpc * columns) / 8);
  if (pred === 2) {
    if (bpc !== 8) throw new PdfError("TIFF predictor with other than 8 bits is not supported");
    const out = data.slice();
    for (let r = 0; r + rowLen <= out.length; r += rowLen) for (let i = bpp; i < rowLen; i++) out[r + i] = (out[r + i]! + out[r + i - bpp]!) & 0xff;
    return out;
  }
  const rows = Math.floor(data.length / (rowLen + 1));
  const out = new Uint8Array(rows * rowLen);
  const prev = new Uint8Array(rowLen);
  for (let r = 0; r < rows; r++) {
    const type = data[r * (rowLen + 1)]!;
    const src = data.subarray(r * (rowLen + 1) + 1, (r + 1) * (rowLen + 1));
    const row = out.subarray(r * rowLen, (r + 1) * rowLen);
    for (let i = 0; i < rowLen; i++) {
      const a = i >= bpp ? row[i - bpp]! : 0, b = prev[i]!, c = i >= bpp ? prev[i - bpp]! : 0;
      let v = src[i]!;
      if (type === 1) v += a;
      else if (type === 2) v += b;
      else if (type === 3) v += (a + b) >> 1;
      else if (type === 4) { const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c); v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c; }
      row[i] = v & 0xff;
    }
    prev.set(row);
  }
  return out;
}

function asciiHex(data: Uint8Array): Uint8Array {
  let s = latin1(data).replace(/\s+/g, "");
  const end = s.indexOf(">");
  if (end >= 0) s = s.slice(0, end);
  if (!/^[0-9A-Fa-f]*$/.test(s)) throw new PdfError("invalid ASCIIHexDecode data");
  if (s.length % 2) s += "0";
  const out = new Uint8Array(s.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(s.slice(2 * i, 2 * i + 2), 16);
  return out;
}

function ascii85(data: Uint8Array): Uint8Array {
  let s = latin1(data).replace(/\s+/g, "");
  if (s.startsWith("<~")) s = s.slice(2);
  const end = s.indexOf("~>");
  if (end >= 0) s = s.slice(0, end);
  const out: number[] = [];
  let group: number[] = [];
  const emit = (g: number[], n: number) => {
    let v = 0;
    for (const d of g) v = v * 85 + d;
    const bytes = [(v >>> 24) & 0xff, (v >>> 16) & 0xff, (v >>> 8) & 0xff, v & 0xff];
    out.push(...bytes.slice(0, n));
  };
  for (const ch of s) {
    if (ch === "z" && group.length === 0) { out.push(0, 0, 0, 0); continue; }
    const d = ch.charCodeAt(0) - 33;
    if (d < 0 || d > 84) throw new PdfError("invalid ASCII85Decode data");
    group.push(d);
    if (group.length === 5) { emit(group, 4); group = []; }
  }
  if (group.length) { const n = group.length - 1; while (group.length < 5) group.push(84); emit(group, n); }
  return Uint8Array.from(out);
}

// ------------------------------------------------------------------------------------------------ document
/** Highest object number PDF readers accept (ISO 32000 implementation limit). */
const MAX_OBJ = 8_388_607;
interface XrefEntry { type: 1 | 2; offset: number; gen: number; stm?: number; idx?: number }

export class PdfDoc {
  private readonly xref = new Map<number, XrefEntry>();
  private readonly cache = new Map<number, PdfValue>();
  private readonly objStmCache = new Map<number, Map<number, PdfValue>>();
  trailer = new PdfDict();
  /** Offset of the last xref section, and whether it is a stream. */
  private lastXref = -1;
  private lastIsStream = false;
  /** The xref was missing or wrong and was rebuilt by scanning. */
  rebuilt = false;
  /** Some objects could not be read while rebuilding (for example an object stream with an unsupported filter). */
  private incomplete = false;
  private readonly changed = new Map<number, { gen: number; value: PdfValue }>();
  private nextNum = 1;

  private constructor(readonly bytes: Uint8Array) {}

  static async load(bytes: Uint8Array): Promise<PdfDoc> {
    if (!(bytes instanceof Uint8Array)) throw new Error("The PDF must be given as a Uint8Array (a Node Buffer works)");
    const head = latin1(bytes, 0, Math.min(bytes.length, 1024));
    if (head.indexOf("%PDF-") < 0) throw new PdfError("no %PDF- header");
    const doc = new PdfDoc(bytes);
    try {
      await doc.readXref();
      if (!(doc.trailer.get("Root") instanceof PdfRef)) throw new PdfError("trailer has no /Root");
      const root = await doc.resolve(doc.trailer.get("Root")!);
      if (!isCatalog(root)) throw new PdfError("/Root is not a document catalog");
      // An xref entry that does not point at its object means the file was edited carelessly: appending to it
      // would keep it broken for other readers, so such a file is rewritten whole, with a fresh xref.
      if (!(await doc.xrefIsSound())) await doc.rebuild();
    } catch (e) {
      if (!(e instanceof PdfError)) throw e;
      await doc.rebuild();
    }
    if (doc.trailer.has("Encrypt")) throw new PdfError("the PDF is encrypted; encrypted PDFs are not supported");
    let max = 0;
    for (const n of doc.xref.keys()) max = Math.max(max, n);
    const size = doc.trailer.get("Size");
    doc.nextNum = Math.max(max + 1, typeof size === "number" && size <= MAX_OBJ + 1 ? size : 0, 1);
    return doc;
  }

  // ---------------------------------------------------------------- xref
  private async readXref(): Promise<void> {
    const b = this.bytes;
    const tail = latin1(b, Math.max(0, b.length - 4096));
    const at = tail.lastIndexOf("startxref");
    if (at < 0) throw new PdfError("no startxref");
    const m = /^startxref\s+(\d+)/.exec(tail.slice(at));
    if (!m) throw new PdfError("invalid startxref");
    const first = Number(m[1]);
    const seen = new Set<number>();
    let offset: number | undefined = first;
    let firstSection = true;
    while (offset !== undefined) {
      if (seen.has(offset) || seen.size > 1000) throw new PdfError("xref /Prev loop");
      seen.add(offset);
      const { trailer, isStream } = await this.readSection(offset);
      if (firstSection) { this.trailer = trailer; this.lastXref = offset; this.lastIsStream = isStream; firstSection = false; }
      const stm = trailer.get("XRefStm");
      if (typeof stm === "number" && !isStream && !seen.has(stm)) { seen.add(stm); await this.readSection(stm); }
      const prev = trailer.get("Prev");
      offset = typeof prev === "number" ? prev : undefined;
    }
  }

  private setEntry(num: number, e: XrefEntry | null): void {
    if (num < 1 || num > MAX_OBJ) return;
    // The newest section is read first: an entry already present (or freed) wins.
    if (this.xref.has(num) || this.freed.has(num)) return;
    if (e === null) this.freed.add(num);
    else this.xref.set(num, e);
  }
  private readonly freed = new Set<number>();

  private async readSection(offset: number): Promise<{ trailer: PdfDict; isStream: boolean }> {
    const lx = new Lexer(this.bytes, offset);
    if (lx.peekToken() === "xref") {
      lx.token();
      for (;;) {
        const t = lx.peekToken();
        if (t === "trailer") { lx.token(); break; }
        if (!/^\d+$/.test(t)) throw new PdfError("invalid xref table");
        const start = Number(lx.token());
        const count = Number(lx.token());
        if (!Number.isFinite(count) || count < 0 || count > 10_000_000) throw new PdfError("invalid xref subsection");
        for (let i = 0; i < count; i++) {
          const offT = lx.token(), genT = lx.token(), kind = lx.token();
          const off = Number(offT), gen = Number(genT);
          if (offT.length !== 10 || genT.length !== 5) this.badXref = true;
          if (kind === "n") this.setEntry(start + i, { type: 1, offset: off, gen });
          else if (kind === "f") this.setEntry(start + i, null);
          else throw new PdfError("invalid xref entry");
        }
      }
      // Comments or other text inside the table: tolerated here, but strict readers stop at it.
      if (latin1(this.bytes, offset, lx.pos).includes("%")) this.badXref = true;
      const trailer = lx.value();
      if (!(trailer instanceof PdfDict)) throw new PdfError("invalid trailer");
      return { trailer, isStream: false };
    }
    const obj = await this.parseObjectAt(offset);
    const st = obj.value;
    if (!(st instanceof PdfStream) || !isName(st.dict.get("Type"), "XRef")) throw new PdfError("startxref does not point to an xref");
    const data = await this.decode(st);
    const w = st.dict.get("W");
    if (!Array.isArray(w) || w.length < 3 || !w.every((x) => typeof x === "number")) throw new PdfError("invalid xref stream /W");
    const [w0, w1, w2] = w as number[];
    const size = st.dict.get("Size") as number;
    const index = (Array.isArray(st.dict.get("Index")) ? st.dict.get("Index") : [0, size]) as number[];
    const rec = w0! + w1! + w2!;
    let p = 0;
    const field = (n: number, dflt: number) => { if (n === 0) return dflt; let v = 0; for (let i = 0; i < n; i++) v = v * 256 + data[p++]!; return v; };
    for (let k = 0; k + 1 < index.length; k += 2) {
      const start = index[k]!, count = index[k + 1]!;
      for (let i = 0; i < count; i++) {
        if (p + rec > data.length) throw new PdfError("xref stream is short");
        const type = field(w0!, 1), f2 = field(w1!, 0), f3 = field(w2!, 0);
        if (type === 1) this.setEntry(start + i, { type: 1, offset: f2, gen: f3 });
        else if (type === 2) this.setEntry(start + i, { type: 2, offset: 0, gen: 0, stm: f2, idx: f3 });
        else if (type === 0) this.setEntry(start + i, null);
      }
    }
    return { trailer: st.dict, isStream: true };
  }

  /** Every xref entry points at its object, every object parses, and every stream's /Length is right. */
  private async xrefIsSound(): Promise<boolean> {
    for (const [num, e] of this.xref) {
      if (e.type !== 1) continue;
      try {
        const r = await this.parseObjectAt(e.offset);
        if (r.num !== num) return false;
      } catch (err) {
        if (err instanceof PdfError) return false;
        throw err;
      }
    }
    return !this.badLength && !this.badXref;
  }
  private badLength = false;
  private badXref = false;

  /** Rebuild the xref by scanning the file for "n g obj" (last definition wins) and the trailer or catalog. */
  private async rebuild(): Promise<void> {
    this.rebuilt = true;
    this.xref.clear(); this.freed.clear(); this.cache.clear(); this.objStmCache.clear();
    const s = latin1(this.bytes);
    const re = /(?:^|[\s>\]})])(\d{1,10})\s+(\d{1,5})\s+obj\b/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(s))) {
      const at = m.index + m[0].search(/\d/);
      if (Number(m[1]) >= 1 && Number(m[1]) <= MAX_OBJ) this.xref.set(Number(m[1]), { type: 1, offset: at, gen: Number(m[2]) });
    }
    if (this.xref.size === 0) throw new PdfError("no objects found");
    // Objects inside object streams (only where no plain definition exists).
    for (const [num, e] of [...this.xref]) {
      let v: PdfValue;
      try { v = (await this.parseObjectAt(e.offset)).value; } catch { continue; }
      if (v instanceof PdfStream && isName(v.dict.get("Type"), "ObjStm")) {
        try {
          const nums = await this.objStmIndex(num, v);
          nums.forEach((n, idx) => { if (n >= 1 && n <= MAX_OBJ && !this.xref.has(n)) this.xref.set(n, { type: 2, offset: 0, gen: 0, stm: num, idx }); });
        } catch { this.incomplete = true; /* objects in it cannot be read */ }
      }
    }
    this.trailer = new PdfDict();
    const t = s.lastIndexOf("trailer");
    if (t >= 0) {
      try { const v = new Lexer(this.bytes, t + 7).value(); if (v instanceof PdfDict) this.trailer = v; } catch { /* ignore */ }
    }
    const given = this.trailer.get("Root");
    if (!(given instanceof PdfRef) || !isCatalog(await this.resolve(given).catch(() => null))) {
      this.trailer.delete("Root");
      for (const [num, e] of this.xref) {
        try {
          const v = await this.getObject(num);
          if (v instanceof PdfStream && isName(v.dict.get("Type"), "XRef")) { for (const [k, x] of v.dict.map) if (["Info", "ID"].includes(k) && !this.trailer.has(k)) this.trailer.set(k, x); }
          if (isCatalog(v)) this.trailer.set("Root", new PdfRef(num, e.gen)); // the last catalog in the file wins
        } catch { /* skip */ }
      }
    }
    if (!(this.trailer.get("Root") instanceof PdfRef)) throw new PdfError("no document catalog found");
  }

  // ---------------------------------------------------------------- objects
  private async parseObjectAt(offset: number): Promise<{ num: number; gen: number; value: PdfValue }> {
    const lx = new Lexer(this.bytes, offset);
    const n = lx.token(), g = lx.token();
    if (!/^\d+$/.test(n) || !/^\d+$/.test(g)) throw new PdfError(`no object at byte ${offset}`);
    lx.expect("obj");
    let value = lx.value();
    if (value instanceof PdfDict && lx.peekToken() === "stream") {
      lx.token();
      const b = this.bytes;
      if (b[lx.pos] === 13 && b[lx.pos + 1] === 10) lx.pos += 2;
      else if (b[lx.pos] === 10 || b[lx.pos] === 13) lx.pos += 1;
      const start = lx.pos;
      let len = value.get("Length");
      if (len instanceof PdfRef) {
        if (len.num === Number(n)) len = undefined;
        else { try { len = await this.resolve(len); } catch { len = undefined; } }
      }
      let end = typeof len === "number" && len >= 0 ? start + len : -1;
      const endsWell = (e: number) => e >= start && e <= b.length && /^\s*endstream/.test(latin1(b, e, Math.min(b.length, e + 32)));
      if (!endsWell(end)) {
        this.badLength = true;
        const s = latin1(b, start, Math.min(b.length, start + Math.max(0, typeof len === "number" ? len : 0) + 65536 * 16));
        let i = s.indexOf("endstream");
        if (i < 0) { const all = latin1(b, start); i = all.indexOf("endstream"); if (i < 0) throw new PdfError("stream without endstream"); }
        end = start + i;
        if (b[end - 1] === 10) end--;
        if (b[end - 1] === 13) end--;
      }
      value = new PdfStream(value, b.subarray(start, end));
    }
    return { num: Number(n), gen: Number(g), value };
  }

  private async objStmIndex(stmNum: number, st: PdfStream): Promise<number[]> {
    const objs = await this.loadObjStm(stmNum, st);
    return [...objs.keys()];
  }

  private async loadObjStm(stmNum: number, st?: PdfStream): Promise<Map<number, PdfValue>> {
    const cached = this.objStmCache.get(stmNum);
    if (cached) return cached;
    const s = st ?? (await this.getObject(stmNum));
    if (!(s instanceof PdfStream)) throw new PdfError(`object stream ${stmNum} is not a stream`);
    const data = await this.decode(s);
    const n = s.dict.get("N"), first = s.dict.get("First");
    if (typeof n !== "number" || typeof first !== "number") throw new PdfError("invalid object stream");
    const lx = new Lexer(data, 0);
    const pairs: [number, number][] = [];
    for (let i = 0; i < n; i++) pairs.push([Number(lx.token()), Number(lx.token())]);
    const out = new Map<number, PdfValue>();
    for (const [num, off] of pairs) {
      if (!Number.isFinite(num) || !Number.isFinite(off)) throw new PdfError("invalid object stream index");
      const v = new Lexer(data, first + off).value();
      out.set(num, v);
    }
    this.objStmCache.set(stmNum, out);
    return out;
  }

  async getObject(num: number): Promise<PdfValue> {
    const ch = this.changed.get(num);
    if (ch) return ch.value;
    if (this.cache.has(num)) return this.cache.get(num)!;
    const e = this.xref.get(num);
    let v: PdfValue = null;
    if (e?.type === 1) {
      let r: { num: number; value: PdfValue } | undefined;
      try { r = await this.parseObjectAt(e.offset); } catch (err) { if (!(err instanceof PdfError)) throw err; }
      if (!r || r.num !== num) {
        // Offsets counted from a junk prefix before %PDF- are a common error.
        const shift = latin1(this.bytes, 0, 1024).indexOf("%PDF-");
        if (shift > 0) r = await this.parseObjectAt(e.offset + shift).catch(() => undefined);
        if (!r || r.num !== num) {
          const at = this.scanned().get(num);
          if (at !== undefined) r = await this.parseObjectAt(at).catch(() => undefined);
        }
        if (!r || r.num !== num) throw new PdfError(`object ${num} is not where the xref says`);
      }
      v = r.value;
    } else if (e?.type === 2) {
      const objs = await this.loadObjStm(e.stm!);
      v = objs.get(num) ?? null;
    }
    this.cache.set(num, v);
    return v;
  }

  /** The bytes of object `num` from "n g obj" to "endobj", when it is a plain object in the file. */
  private rawObject(num: number): Uint8Array | undefined {
    const e = this.xref.get(num);
    if (e?.type !== 1) return undefined;
    const s = latin1(this.bytes, e.offset, Math.min(this.bytes.length, e.offset + 4 * 1024 * 1024));
    if (!new RegExp(`^${num}\\s+\\d+\\s+obj\\b`).test(s)) return undefined;
    const end = s.indexOf("endobj");
    if (end < 0) return undefined;
    return this.bytes.slice(e.offset, e.offset + end + 6);
  }

  private scanIndex?: Map<number, number>;
  /** Where each "n g obj" is in the file (last one wins), for xref entries that point to the wrong place. */
  private scanned(): Map<number, number> {
    if (this.scanIndex) return this.scanIndex;
    const idx = new Map<number, number>();
    const s = latin1(this.bytes);
    const re = /(?:^|[\s>\]})])(\d{1,10})\s+(\d{1,5})\s+obj\b/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(s))) idx.set(Number(m[1]), m.index + m[0].search(/\d/));
    this.scanIndex = idx;
    return idx;
  }

  async resolve(v: PdfValue, depth = 0): Promise<PdfValue> {
    if (!(v instanceof PdfRef)) return v;
    if (depth > 32) throw new PdfError("reference chain too long");
    return this.resolve(await this.getObject(v.num), depth + 1);
  }

  async decode(st: PdfStream): Promise<Uint8Array> {
    const f = await this.resolve(st.dict.get("Filter") ?? null);
    const p = await this.resolve(st.dict.get("DecodeParms") ?? st.dict.get("DP") ?? null);
    const filters = (Array.isArray(f) ? f : f === null ? [] : [f]) as PdfValue[];
    const parms = (Array.isArray(p) ? p : [p]) as PdfValue[];
    let data = st.raw;
    for (let i = 0; i < filters.length; i++) {
      const fl = filters[i];
      const parm = parms[i] instanceof PdfDict ? (parms[i] as PdfDict) : undefined;
      const fname = fl instanceof PdfName ? fl.name : "";
      if (fname === "FlateDecode" || fname === "Fl") data = unpredict(await inflate(data), parm);
      else if (fname === "ASCIIHexDecode" || fname === "AHx") data = asciiHex(data);
      else if (fname === "ASCII85Decode" || fname === "A85") data = ascii85(data);
      else throw new PdfError(`unsupported stream filter ${fname || "?"}`);
    }
    return data;
  }

  // ---------------------------------------------------------------- changes
  get rootRef(): PdfRef { return this.trailer.get("Root") as PdfRef; }

  /** Register a new indirect object. */
  add(value: PdfValue): PdfRef {
    const ref = new PdfRef(this.nextNum++, 0);
    this.changed.set(ref.num, { gen: 0, value });
    return ref;
  }

  /** Record that an existing indirect object was changed (its new value is written on save). */
  update(ref: PdfRef, value: PdfValue): void {
    this.changed.set(ref.num, { gen: ref.gen, value });
  }

  /** Write the changes: an incremental update, or the whole file when its xref had to be rebuilt. */
  async save(): Promise<Uint8Array> {
    return this.rebuilt ? this.saveWhole() : this.saveIncremental();
  }

  private trailerFor(size: number, prev?: number): PdfDict {
    const t = new PdfDict();
    const skip = new Set(["Prev", "XRefStm", "Size", "Type", "W", "Index", "Length", "Filter", "DecodeParms", "DL"]);
    for (const [k, v] of this.trailer.map) if (!skip.has(k)) t.set(k, v);
    t.set("Size", size);
    if (prev !== undefined) t.set("Prev", prev);
    return t;
  }

  private saveIncremental(): Uint8Array {
    const parts: Uint8Array[] = [this.bytes];
    let offset = this.bytes.length;
    const push = (u: Uint8Array) => { parts.push(u); offset += u.length; };
    const last = this.bytes[this.bytes.length - 1];
    if (last !== 10 && last !== 13) push(ascii("\n"));
    const offsets = new Map<number, { off: number; gen: number }>();
    for (const [num, { gen, value }] of [...this.changed].sort((a, b) => a[0] - b[0])) {
      offsets.set(num, { off: offset, gen });
      push(objectBytes(num, gen, value));
    }
    if (this.lastIsStream) {
      const xnum = this.nextNum++;
      offsets.set(xnum, { off: offset, gen: 0 });
      const nums = [...offsets.keys()].sort((a, b) => a - b);
      const index: number[] = [];
      for (const n of nums) {
        if (index.length && index[index.length - 2]! + index[index.length - 1]! === n) index[index.length - 1]!++;
        else index.push(n, 1);
      }
      const data = new Uint8Array(nums.length * 7);
      nums.forEach((n, i) => {
        const { off, gen } = offsets.get(n)!;
        data[i * 7] = 1;
        data[i * 7 + 1] = (off >>> 24) & 0xff; data[i * 7 + 2] = (off >>> 16) & 0xff; data[i * 7 + 3] = (off >>> 8) & 0xff; data[i * 7 + 4] = off & 0xff;
        data[i * 7 + 5] = (gen >> 8) & 0xff; data[i * 7 + 6] = gen & 0xff;
      });
      const dict = this.trailerFor(this.nextNum, this.lastXref);
      dict.set("Type", name("XRef")).set("W", [1, 4, 2]).set("Index", index);
      const xoff = offset;
      push(objectBytes(xnum, 0, new PdfStream(dict, data)));
      push(ascii(`startxref\n${xoff}\n%%EOF\n`));
    } else {
      const xoff = offset;
      let s = "xref\n";
      const nums = [...offsets.keys()].sort((a, b) => a - b);
      for (let i = 0; i < nums.length;) {
        let j = i;
        while (j + 1 < nums.length && nums[j + 1] === nums[j]! + 1) j++;
        s += `${nums[i]} ${j - i + 1}\n`;
        for (let k = i; k <= j; k++) {
          const { off, gen } = offsets.get(nums[k]!)!;
          s += `${String(off).padStart(10, "0")} ${String(gen).padStart(5, "0")} n\r\n`;
        }
        i = j + 1;
      }
      push(ascii(s));
      push(concat([ascii("trailer\n"), serialize(this.trailerFor(this.nextNum, this.lastXref)), ascii(`\nstartxref\n${xoff}\n%%EOF\n`)]));
    }
    return concat(parts);
  }

  private async saveWhole(): Promise<Uint8Array> {
    const header = /%PDF-\d\.\d/.exec(latin1(this.bytes, 0, 1024))?.[0] ?? "%PDF-1.7";
    const parts: Uint8Array[] = [ascii(`${header}\n%\u00e2\u00e3\u00cf\u00d3\n`)];
    let offset = parts[0]!.length;
    const offsets = new Map<number, { off: number; gen: number }>();
    // Rewriting a file with objects we could not read would silently drop them: refuse instead.
    if (this.incomplete) throw new PdfError("the file is damaged and part of it uses compression this reader does not support");
    const nums = new Set<number>([...this.xref.keys(), ...this.changed.keys()]);
    for (const num of [...nums].sort((a, b) => a - b)) {
      let v: PdfValue;
      // A "n g obj" match that does not parse is not an object (text inside a stream, or a torn one): leave it out.
      try { v = await this.getObject(num); } catch (e) {
        if (!(e instanceof PdfError)) throw e;
        // An object this reader cannot parse is copied as it is, so readers that can still use it keep it.
        const raw = this.rawObject(num);
        if (raw) { offsets.set(num, { off: offset, gen: this.xref.get(num)?.gen ?? 0 }); parts.push(raw, ascii("\n")); offset += raw.length + 1; }
        continue;
      }
      if (v instanceof PdfStream && (isName(v.dict.get("Type"), "ObjStm") || isName(v.dict.get("Type"), "XRef"))) continue;
      const gen = this.changed.get(num)?.gen ?? this.xref.get(num)?.gen ?? 0;
      const e = this.xref.get(num);
      const g = e?.type === 2 ? 0 : gen;
      offsets.set(num, { off: offset, gen: g });
      const u = objectBytes(num, g, v);
      parts.push(u);
      offset += u.length;
    }
    const size = Math.max(this.nextNum, ...offsets.keys()) + 1;
    let s = `xref\n0 ${size}\n0000000000 65535 f\r\n`;
    for (let n = 1; n < size; n++) {
      const o = offsets.get(n);
      s += o ? `${String(o.off).padStart(10, "0")} ${String(o.gen).padStart(5, "0")} n\r\n` : "0000000000 00000 f\r\n";
    }
    const xoff = offset;
    parts.push(ascii(s), ascii("trailer\n"), serialize(this.trailerFor(size)), ascii(`\nstartxref\n${xoff}\n%%EOF\n`));
    return concat(parts);
  }
}

// ------------------------------------------------------------------------------------------------ writer

function concat(parts: Uint8Array[]): Uint8Array {
  let n = 0;
  for (const p of parts) n += p.length;
  const out = new Uint8Array(n);
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
}

const NAME_SAFE = (c: number) => c > 0x20 && c < 0x7f && c !== 0x23 && !DELIM.has(c);

function serializeTo(v: PdfValue, out: string[]): void {
  if (v === null) out.push("null");
  else if (typeof v === "boolean") out.push(v ? "true" : "false");
  else if (typeof v === "number") {
    if (!Number.isFinite(v)) throw new Error("PDF numbers must be finite");
    out.push(Number.isInteger(v) ? String(v) : v.toFixed(6).replace(/\.?0+$/, ""));
  } else if (v instanceof PdfName) {
    let s = "/";
    for (let i = 0; i < v.name.length; i++) {
      const c = v.name.charCodeAt(i);
      s += NAME_SAFE(c) ? v.name[i] : `#${c.toString(16).padStart(2, "0").toUpperCase()}`;
    }
    out.push(s);
  } else if (v instanceof PdfString) {
    if (v.hex) {
      let s = "<";
      for (const c of v.bytes) s += c.toString(16).padStart(2, "0").toUpperCase();
      out.push(s + ">");
    } else {
      let s = "(";
      for (const c of v.bytes) {
        if (c === 0x28 || c === 0x29 || c === 0x5c) s += "\\" + String.fromCharCode(c);
        else if (c < 0x20 || c > 0x7e) s += "\\" + c.toString(8).padStart(3, "0");
        else s += String.fromCharCode(c);
      }
      out.push(s + ")");
    }
  } else if (v instanceof PdfRef) out.push(`${v.num} ${v.gen} R`);
  else if (Array.isArray(v)) {
    out.push("[");
    v.forEach((x, i) => { if (i) out.push(" "); serializeTo(x, out); });
    out.push("]");
  } else if (v instanceof PdfDict) {
    out.push("<<");
    for (const [k, x] of v.map) { out.push(" "); serializeTo(name(k), out); out.push(" "); serializeTo(x, out); }
    out.push(" >>");
  } else if (v instanceof PdfStream) {
    throw new Error("a stream can only be written as an indirect object");
  }
}

export function serialize(v: PdfValue): Uint8Array {
  const out: string[] = [];
  serializeTo(v, out);
  return ascii(out.join(""));
}

function objectBytes(num: number, gen: number, v: PdfValue): Uint8Array {
  if (v instanceof PdfStream) {
    const d = new PdfDict();
    for (const [k, x] of v.dict.map) d.set(k, x);
    d.set("Length", v.raw.length);
    return concat([ascii(`${num} ${gen} obj\n`), serialize(d), ascii("\nstream\n"), v.raw, ascii("\nendstream\nendobj\n")]);
  }
  return concat([ascii(`${num} ${gen} obj\n`), serialize(v), ascii("\nendobj\n")]);
}
