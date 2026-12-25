# PDF/A-3 and embedding

A Factur-X or ZUGFeRD invoice is a hybrid: a PDF that a person reads, with the invoice XML attached for
software. The standard requires the PDF to be **PDF/A-3**, the archival flavour of PDF that allows
attachments.

## What `embedInPdf` does

```ts
import { embedInPdf, embedOptionsForProfile, writeCii } from "@pdfcog/invoice-kit";

const xml = writeCii(invoice, "factur-x-en16931");
const out = await embedInPdf(pdfBytes, xml, embedOptionsForProfile("factur-x-en16931"));
```

- Adds the XML as an embedded file with the relationship `Alternative`, listed in the document's `/AF` array.
- Merges it into the existing attachments. Nothing already attached is removed. An attachment with the same
  name is an error, never a silent replacement.
- Merges the Factur-X properties and their PDF/A extension schema into the existing XMP metadata. Every
  property that was there stays as written.
- Leaves the pages and the `/Info` dictionary alone.

| Option | Default | Values |
|---|---|---|
| `filename` | `factur-x.xml` | `factur-x.xml`, `xrechnung.xml` |
| `conformance` | `EN 16931`, or `XRECHNUNG` for `xrechnung.xml` | `MINIMUM`, `BASIC WL`, `BASIC`, `EN 16931`, `EXTENDED`, `XRECHNUNG` |
| `forcePdfaClaim` | `false` | See below. |

`embedOptionsForProfile(profile)` returns the right `filename` and `conformance` for a writer profile.

## What it does not do

It does not convert a PDF to PDF/A-3. It cannot embed fonts, add an output intent or repair transparency.
Those belong to whatever produces your PDF.

So the base PDF must already be PDF/A-3:

| Base PDF | What happens |
|---|---|
| Its XMP metadata claims PDF/A-3 | The XML is attached. The claim and its conformance letter are left untouched. |
| No XMP, no PDF/A claim, or a claim of part 1 or 2 | `embedInPdf` throws. |

The reason for throwing: after embedding, the file must say it is PDF/A-3. Writing that claim onto a file
we have not checked would be a statement that may be false, and a receiver's validator would reject it.

If you know the content of your base is PDF/A-3 clean and only the claim is missing, pass
`forcePdfaClaim: true` (CLI: `--force-pdfa-claim`). The part is then written as 3, keeping the conformance
letter if there is one and using `B` otherwise. Verify the result with [veraPDF](https://verapdf.org/).

## Getting a PDF/A-3 base

Many tools that create PDFs can produce PDF/A-3. Two common routes:

- **LibreOffice**: export as PDF and choose the archive option PDF/A-3b.
- **Ghostscript**: convert an existing PDF with `-dPDFA=3` and a PDF/A definition file.

Browsers and most HTML-to-PDF tools write ordinary PDF, so their output needs converting first. Whatever
you use, check one of its files with [veraPDF](https://verapdf.org/) before you rely on it.

The repository has a small generator for the fixture the tests use:
[`scripts/make-pdfa3b-fixture.mjs`](../scripts/make-pdfa3b-fixture.mjs). It writes about the smallest
file veraPDF accepts as PDF/A-3b, which is useful when you want to see what the identification looks like.

## Reading

```ts
import { extractFromPdf, readCii } from "@pdfcog/invoice-kit";

const xml = await extractFromPdf(pdfBytes);   // string, or null when the PDF carries no invoice
if (xml) console.log(readCii(xml));
```

`extractFromPdf` looks for an attachment named `factur-x.xml` or `xrechnung.xml`. It does not need the PDF
to be valid PDF/A. A file that is damaged or is not a PDF makes both functions throw an error that says so.
