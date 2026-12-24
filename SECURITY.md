# Security policy

## Reporting a vulnerability

Please do not open a public issue for a security problem.

Report it through [private vulnerability reporting](https://github.com/PDFCog/invoice-kit/security/advisories/new)
on GitHub, or by email to <contact@pdfcog.com> with "invoice-kit security" in the subject.

Include what you found, a file or input that shows it, and the version you used. We aim to answer within
three working days and to release a fix for a confirmed problem within thirty days. We will credit you in
the release notes unless you prefer otherwise.

## Supported versions

Fixes are released for the latest published version.

## What to keep in mind when using invoice-kit

- **Inputs can be hostile.** `readCii`, `extractFromPdf` and `embedInPdf` parse XML and PDF files that may
  come from outside your system. The XML parser rejects external entities and does not expand nested ones, and the library
  makes no network requests and writes no files (only the CLI writes, to the path you give it). Still, set
  your own limit on input size before you pass a file in; very large or deeply nested files cost memory.
- **The output is data, not a verdict.** A parsed invoice says what the file claims. Check the seller, the
  bank details and the totals against your own records before you pay it.
- **`check()` is not legal validation.** It implements the rules listed in [docs/rules.md](docs/rules.md).
- **Invoices hold personal and financial data.** The library keeps nothing, but your logs might. Avoid
  logging whole invoices.
