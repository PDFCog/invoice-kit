# lint: an offline check of e-invoice files

`lint(input, options)` and `invoice-kit lint <file|folder>...` check a finished e-invoice file on the machine it runs on.
It makes no network request, needs no Java and no account, and never throws for a bad file: everything it finds is in
`findings`. The report carries `offline: true`.

It is a fast first check for development, CI and incoming files. It is not a certificate. The official validators
(KoSIT for XRechnung, Mustang and veraPDF for hybrid PDFs) stay the reference; see [validation.md](validation.md) for how this
kit is compared with them in CI.

## Layers

| Layer | Runs on | What it checks |
| --- | --- | --- |
| `xml` | XML files and the XML inside a hybrid PDF | Well-formed XML, that it is a CII or UBL invoice, every rule of [rules.md](rules.md) for the profile the file declares (or the one you pass as `profile`). |
| `pdf` | PDF files | That the PDF carries exactly one invoice XML under a standard name, its `/AFRelationship`, its entry in the document's `/AF` list, the PDF/A-3 claim in the XMP, and that the Factur-X XMP properties are complete and agree with the attachment and the XML. |
| `visual` | PDF files, when the page text is available | That the total of the XML is printed on the page, that an IBAN printed on the page is the IBAN of the XML, and that the invoice number is printed. |

Each layer reports `pass`, `fail` or `skipped`. `status` is `invalid` when any layer has an error.

What the `pdf` layer does not do: it does not check fonts, colour spaces or transparency. That is full PDF/A validation and
needs veraPDF.

What the `visual` layer does not do: it does not read scans (no OCR; a page without text gives the warning `VISUAL-NO-TEXT`
and the layer stays `skipped`), and it compares three facts, not every line. Pass the page text as `pdfText`, or install the
optional peer dependency `pdfx.js` and it is read for you. Without either, the finding `VISUAL-NOT-CHECKED` (info) says so;
`--strict-visual` turns a PDF whose page was not compared into a failure.

## Findings

```ts
interface LintFinding {
  code: string;                       // BR-DE-15, BR-CL-04, PDF-AF-LIST, VISUAL-TOTAL-MISMATCH ...
  layer: "xml" | "pdf" | "visual";
  severity: "error" | "warning" | "info";
  message: string;                    // what is wrong in this file (English)
  field?: string;                     // the EN 16931 business term, "BT-10 Buyer reference"
  path?: string;                      // where in the invoice model, "lines[0].vatRate"
  fix?: string;                       // what to change, in English, German or French (options.lang)
}
```

`ruleHelp(code, lang)` returns the field and the fix of any code; `RULE_HELP_CODES` lists all of them.

## Codes of this kit

The rule ids of EN 16931, XRechnung and Peppol are listed in [rules.md](rules.md). The other codes are:

| Code | Severity | Meaning |
| --- | --- | --- |
| `XML-SYNTAX` | error | The XML is not well-formed, uses a DTD or entity, or is nested too deep. |
| `XML-NOT-INVOICE` | error | The root element is neither a CII nor a UBL invoice. |
| `XML-UNREADABLE` | error | The invoice could not be read into the model. |
| `PROFILE-NOT-AN-INVOICE` | error | MINIMUM and BASIC WL are not invoices under EN 16931 (and not under German VAT law). |
| `PROFILE-NOT-CHECKED` | info | A profile checked with the core rules only. |
| `PROFILE-UNKNOWN` | warning | The specification identifier is not one this kit knows. |
| `PROFILE-MISMATCH` | warning | The profile passed differs from the one the file declares. |
| `PDF-UNREADABLE` | error | The PDF is damaged or encrypted. |
| `PDF-NO-XML` | error | A plain PDF: no invoice XML attached. |
| `PDF-XML-AMBIGUOUS` | error | More than one invoice XML attached. |
| `PDF-XML-NAME` | error or warning | The attachment has a non-standard or outdated name. |
| `PDF-XML-UNREADABLE` | error | The attachment could not be decoded. |
| `PDF-AF-RELATIONSHIP` | error | `/AFRelationship` is missing or not Alternative, Data or Source. |
| `PDF-AF-LIST` | error | The attachment is not in the document's `/AF` list. |
| `PDF-NOT-PDFA3` | error | The XMP does not claim PDF/A-3. |
| `PDF-XMP-FACTURX` | error or warning | Factur-X XMP properties are missing or wrong. |
| `PDF-XMP-FILENAME` | error | The XMP names another file than the attachment. |
| `PDF-XMP-PROFILE` | error | The XMP declares another profile than the XML. |
| `VISUAL-NOT-CHECKED` | info | No page text was available. |
| `VISUAL-NO-TEXT` | warning | The page is a scan or an image. |
| `VISUAL-TOTAL-MISMATCH` | error | The total of the XML is not printed on the page. |
| `VISUAL-IBAN-MISMATCH` | error | The page prints another IBAN than the XML pays to. |
| `VISUAL-NUMBER-MISSING` | warning | The invoice number of the XML is not on the page. |

## In CI

```yaml
- run: npx @pdfcog/invoice-kit lint out/invoices --format github --strict-visual
```

Exit code 0 means every file passed, 1 that at least one failed, 2 a wrong option.
