# Changelog

All notable changes to this project are listed here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses
[Semantic Versioning](https://semver.org/). Before 1.0, a minor version may change the API.

## 0.1.1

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
