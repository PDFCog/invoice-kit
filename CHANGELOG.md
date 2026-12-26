# Changelog

All notable changes to this project are listed here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses
[Semantic Versioning](https://semver.org/). Before 1.0, a minor version may change the API.

## Unreleased

- Money is exact decimal arithmetic (BigInt), not binary floats. Each amount, quantity, price and rate is read from the digits it was written
  with, multiplied exactly and rounded half up (half away from zero for negatives) to the cent once: per line, per VAT category and for the totals.
  VAT of 64.50 at 7 % is 4.52 (it was 4.51), 3 x 0.825 is 2.48 (it was 2.47). `writeCii()` writes those figures.
- `check()`: the sums (BR-CO-10, -13, -15) are compared to the cent on exact values. A declared line net may be the product rounded either way
  to the cent. The tax total may differ from the computed one by one cent for every standard-rated VAT row (a half cent rounded the other way),
  and by nothing for other rows, only when the grand total follows it, and then as a `BR-CO-14` warning; anything else is an error.
- Computed totals and line nets above 1e12 are refused (`MODEL`, and `writeCii()` throws), and no amount is ever written in exponent form.
  `typeCode` given as a JSON number (380) is accepted and written as text.
- Document type codes 326 (partial invoice) and 383 (debit note) are accepted.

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
