# Changelog

All notable changes to this project are listed here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses
[Semantic Versioning](https://semver.org/). Before 1.0, a minor version may change the API.

## 0.5.0 - 2027-01-02

- `lint(file)` and `invoice-kit lint <file|folder>`: one offline check of an e-invoice file in three layers, with no upload, no
  Java and no account. Layer 1 runs the EN 16931, XRechnung and Peppol rules on the XML (CII or UBL). Layer 2 checks the PDF/A-3
  container of a ZUGFeRD or Factur-X file: attachment name, `/AFRelationship`, the `/AF` list, the PDF/A-3 claim and the Factur-X
  XMP properties against the XML. Layer 3 compares the visible page with the XML: the total, the IBAN and the invoice number
  (`VISUAL-TOTAL-MISMATCH`, `VISUAL-IBAN-MISMATCH`, `VISUAL-NUMBER-MISSING`). Layer 3 needs the page text: pass `pdfText`, or
  install the optional peer `pdfx.js`. Each finding names the rule, the EN 16931 field and a fix in English, German or French
  (`--lang`). `--format github` prints annotations for GitHub Actions; the exit code is 1 when a file fails. See `docs/lint.md`.
- `inspectPdf(pdf)` lists a PDF's attachments and its PDF/A and Factur-X metadata. `ruleHelp(code, lang)` gives the field and the
  fix of a rule. `amountsIn()` and `ibansIn()` read amounts and IBANs out of page text.
- `check()` now refuses the code-list errors the official validators refuse, found by running 132 wrong invoices through `check()` and
  the KoSIT validator side by side (38 files passed `check()` and failed KoSIT; now none): unknown currency (`BR-CL-04`), country
  (`BR-CL-14`, `BR-CL-15`), electronic address scheme (`BR-CL-25`) and payment means code (`BR-CL-16`), a credit transfer without an
  account (`BR-61`), a VAT identifier without its country code (`BR-CO-09`) and an invoice number of spaces only (`BR-2`).
- XRechnung: card payments (48, 54, 55) and direct debit (59) are refused (`BR-DE-24`, `BR-DE-25`) because the model does not carry
  the groups XRechnung requires for them; a wrong IBAN checksum is a `BR-DE-19` warning. `ibanOk()` is exported.
- XML reader: elements nested more than 256 levels deep are refused with an `XmlError` (a 200,000-level file used to end in
  `Maximum call stack size exceeded`).
- The code lists are generated from the official schematron (`scripts/gen-codelists.mjs`, `src/codelists.ts`, configuration
  2026-08-31), and CI fails when they are out of date. `scripts/check-vs-kosit.mjs` repeats the side-by-side run in CI.

## 0.4.0 - 2026-12-29

- `fromPdf(pdf, options)`: any invoice PDF to a checked XRechnung, ZUGFeRD, Factur-X, UBL or Peppol e-invoice. Embedded XML is read
  locally with no network; a plain PDF or scan is read by the PDFCog API (`/api/v1/einvoice/from-pdf`, needs `PDFCOG_API_KEY`), then
  checked and written by this library. `seller`, `buyer`, `vat` and `invoice` fill what the page does not show; status `unsure` lists
  `missing` fields and failed rules and writes no XML. `offline: true` never calls the API. `completeInvoice()` and `FromPdfError` exported.
- CLI: `invoice-kit xrechnung <invoice.pdf>` and `invoice-kit from-pdf <pdf|url> --profile ...`, with `--set field=value`, `--with extra.json`,
  `--json` and `--offline`.
- Agent tool `pdf_to_einvoice` (MCP server and `@pdfcog/invoice-kit/ai`).
- **Zero runtime dependencies.** `pdf-lib` and `fast-xml-parser` are replaced by our own code (`src/pdf.ts`, `src/xml.ts`). The API is unchanged.
  - XML: a strict XML 1.0 reader (well-formedness, line numbers, DOCTYPE entities never expanded, external entities refused). Character
    references such as `&#252;` are now decoded (they were kept as text before).
  - PDF: `embedInPdf()` now appends an incremental update instead of rewriting the file, so every original byte (and any earlier
    signature's byte range) is kept. Reads xref tables, xref streams, hybrid files, object streams, Flate with predictors, ASCIIHex and
    ASCII85. A file with a broken xref, wrong stream lengths or comments in its xref is rebuilt and written whole with a clean xref.
    Encrypted files are refused with a clear message.
  - Checked: the full test suite, KoSIT, Mustang and veraPDF give exactly the results of 0.3.0 on every fixture, and on the 1,135 PDFs of
    the pdf.js test suite embedding works on 1,100 files (pdf-lib: 1,092) with every page kept and the attachment readable by pdf-lib,
    pypdf and pdf.js.

## 0.3.0 - 2026-12-27

- UBL 2.1: `writeUbl(invoice, { profile })` writes an `Invoice`, or a `CreditNote` for credit note type codes (381, 396, 81, 83, ...;
  `CREDIT_NOTE_TYPE_CODES`), for the profiles `ubl-en16931`, `xrechnung-ubl` (CustomizationID
  `urn:cen.eu:en16931:2017#compliant#urn:xeinkauf.de:kosit:xrechnung_3.0`, ProfileID `urn:fdc:peppol.eu:2017:poacc:billing:01:1.0`) and
  `peppol-bis-billing`. Same model, same figures (`writtenFigures`) and decimal rules as `writeCii()`.
- `readUbl()` reads UBL Invoice and CreditNote into the model; `readInvoiceXml()` reads CII or UBL and says which (`detectSyntax()`),
  `ublProfileOf()` names the profile a UBL file declares. `writeInvoice(invoice, profile)` writes any profile.
- `checkProfile()` accepts the UBL profiles: `xrechnung-ubl` has the BR-DE rules of `xrechnung`; `peppol-bis-billing` needs both
  electronic addresses and a buyer reference (PEPPOL-EN16931-R003, R010, R020).
- The CLI `write` and `read`, and the `write_invoice_xml` / `read_invoice` tools take UBL too; `embed` stays CII.
- `scripts/validate-ubl.sh`: KoSIT validator (UBL 2.1 XSD, CEN EN 16931 UBL schematron, XRechnung schematron) on the UBL output of every
  fixture, plus a write -> read -> write round trip. Runs in CI. The Peppol BIS schematron is not part of it.

## 0.2.2 - 2026-12-27

- Republished so the README shows on npmjs.com again (the 0.2.1 page showed no README). No code changes.

## 0.2.1 - 2026-12-27

- `mcpName` in package.json and a `server.json`, so the local MCP server (`npx -y @pdfcog/invoice-kit mcp`) can be listed in the
  official MCP Registry as `io.github.PDFCog/invoice-kit`. No code changes.

## 0.2.0 - 2026-12-26

- A declared tax total within the BR-CO-17 tolerance (one cent per standard-rated row, the grand total following) is now written as declared: the header tax, the grand total, the due amount and the VAT rows all state the caller's figures (the cent is placed on the standard-rated rows in order, so the rows still add up to the header). Outside the tolerance the file still states the computed figures and `check()` reports the error. `writtenFigures()` is exported.
- The reader accepts only XML decimals in amounts and quantities: `0x10`, `1.6e1`, `Infinity` and `1,5` are refused (before, `Number()` read some of them). `+16` and `.5` are valid xs:decimal and still read.
- The typeCode message says "text or a number".
- Declared tax that is not the computed one is written only where it is a rounding: every standard-rated row is the exact tax rounded down or up to the cent. Declared `totals.rows` are written as they are (when each is such a rounding and they add up to the tax total); else rows rounded the way a JavaScript client does (`Math.round`); else each cent of the difference goes on a row where it is a rounding (rows nearest the half cent first, a whole-cent row never). Otherwise `writtenFigures().problem` says why, and `check()` reports BR-CO-14. The tolerance of declared rows read from a file stays at one cent.
- Placing the cent is an exact search over floor and ceil of the signed exact tax of every standard-rated row (a whole-cent row only its value): the rows start as the kit computes them and the fewest move, those nearest the half cent first, ties by line order; credit notes (negative amounts) now work like invoices (before, a credit-note row could be written as -4.53 for an exact -4.515). Validate of an invoice without rows keeps the one-cent-per-row band and a warning; only writing is strict (`writtenFigures().problem`). `due: null` is not declared.
- `check()` warns (BR-CO-16) when `totals.due` is not the grand total (the model has no prepaid amount).
- The reader refuses empty LineTotalAmount, TaxBasisTotalAmount, TaxTotalAmount, GrandTotalAmount and DuePayableAmount, and a no-break space around a number (only XML whitespace is trimmed).

- Money is exact decimal arithmetic (BigInt), not binary floats. Each amount, quantity, price and rate is read from the digits it was written
  with, multiplied exactly and rounded half up (half away from zero for negatives) to the cent once: per line, per VAT category and for the totals.
  VAT of 64.50 at 7 % is 4.52 (it was 4.51), 3 x 0.825 is 2.48 (it was 2.47). `writeCii()` writes those figures.
- `check()`: the sums (BR-CO-10, -13, -15) are compared to the cent on exact values. A declared line net may be the product rounded either way
  to the cent. The tax total may differ from the computed one by one cent for every standard-rated VAT row (a half cent rounded the other way),
  and by nothing for other rows, only when the grand total follows it, and then as a `BR-CO-14` warning; anything else is an error.
- Computed totals and line nets above 1e12 are refused (`MODEL`, and `writeCii()` throws), and no amount is ever written in exponent form.
  `typeCode` given as a JSON number (380) is accepted and written as text.
- Every document type code of the official EN 16931 list is read and checked (875, 876, 877, 386 ...); with the `xrechnung` profile a code outside
  XRechnung's list is a `BR-DE-17` warning, as KoSIT has it. A `typeCode` that is missing, `null` or empty is 380.
- A declared line net within one cent of quantity x unit price is accepted (a warning when it is not the rounded product); further away is an error.
  The schematron has no such equality. The sums stay exact on the declared nets.
- `readCii()` carries each VAT breakdown row in `totals.rows`; `check()` compares each row (one cent of tax for standard-rated rows, none for the others)
  and requires the header tax total to be exactly the sum of the rows (BR-CO-14, BR-CO-17).
- `writeCii()` writes quantity, unit price and VAT rate with every digit of the number (never an exponent form). A finite number is never
  refused for its decimals (0.1 + 0.2, 9.99 / 1.19); only non-finite numbers and magnitudes over the limit are.
- A file with no VAT breakdown row is refused (BR-CO-18); a file without a TypeCode (or an empty one) is refused (BR-02); a `typeCode` that is not text
  is refused; `totals.rows` entries are checked for their fields with a readable message.

## 0.2.0

- AI agents: `invoice-kit mcp` runs an MCP server over stdin and stdout with the tools `check_invoice`,
  `write_invoice_xml`, `read_invoice` and `embed_invoice_pdf`.
- New export `@pdfcog/invoice-kit/ai` with the tool definitions (`tools`, `anthropicTools()`, `openaiTools()`)
  and `runTool()` for model APIs. No new dependencies.
- `check()` compares totals in whole cents (BR-CO-10, -13, -14, -15), so floating point rounding no longer raises false errors.
- Rounding to the cent is half away from zero on the decimal value, so VAT that lands on a half cent (21.50 at 21% is 4.52) is no longer rounded down by floating point error.

## 0.1.1

- `check()` no longer throws on input that does not match the types (parsed JSON with a string where a
  number belongs, `NaN`, a missing address, `null`). It reports each problem as a `MODEL` issue with its path.
- `writeCii()` refuses such an invoice with `Invalid invoice: …`. Before, it could write `NaN` into the XML.
- `BR-3` and the delivery date now need a real calendar date (`2026-02-30` is rejected). New rule `BR-21`:
  each line needs an id.
- `checkProfile()` throws for an unknown profile name.
- `embedInPdf()` and `extractFromPdf()` give one clear error for a damaged PDF.
- For valid invoices nothing changes: every fixture writes byte-identical XML and PDF to 0.1.0.
- `require("@pdfcog/invoice-kit")` now works on Node 22.12 and later. `import` works on every supported version.
- CLI: `invoice-kit --version`. Running it with no command prints the usage once.
- Docs: the README examples now type check as written, and the JSON Schema import shows the import attribute.

## 0.1.0

First public release.

- Typed `Invoice` model for the core of EN 16931, with a JSON Schema.
- `check()` and `checkProfile()`: totals to the cent, VAT categories, exemption reasons, seller and buyer
  identification, and the German `BR-DE` rules for XRechnung.
- `writeCii()`: Cross Industry Invoice XML for Factur-X, ZUGFeRD and XRechnung 3.0.
- `readCii()`: CII XML back into the model.
- `embedInPdf()` and `extractFromPdf()`: hybrid PDF/A-3 invoices.
- `invoice-kit` command line tool: `check`, `write`, `read`, `embed`.
- Output validated with Mustang 2.27.0, the KoSIT validator 1.6.3 and veraPDF 1.28.2.
