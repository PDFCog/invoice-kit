<div align="center">

<img src="https://pdfcog.com/logo-512.png" width="88" alt="PDFCog logo">

# invoice-kit

**A Node.js and TypeScript library for e-invoices: write, read and check Factur-X, ZUGFeRD and XRechnung (EN 16931).**

[![npm](https://img.shields.io/npm/v/%40pdfcog%2Finvoice-kit?color=cb3837&logo=npm)](https://www.npmjs.com/package/@pdfcog/invoice-kit)
[![CI](https://github.com/PDFCog/invoice-kit/actions/workflows/ci.yml/badge.svg)](https://github.com/PDFCog/invoice-kit/actions/workflows/ci.yml)
[![types](https://img.shields.io/badge/types-included-3178c6?logo=typescript&logoColor=white)](src/model.ts)
[![node](https://img.shields.io/badge/node-%E2%89%A5%2020-339933?logo=nodedotjs&logoColor=white)](package.json)
[![validated](https://img.shields.io/badge/validated-Mustang%20%C2%B7%20KoSIT%20%C2%B7%20veraPDF-success)](docs/validation.md)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

[Quick start](#quick-start) · [Examples](#examples) · [CLI](#cli) · [Invoice model](docs/invoice-model.md) · [Rules](docs/rules.md) · [Validation](docs/validation.md)

</div>

---

Give it a plain invoice object. It tells you which EN 16931 rule the invoice breaks, writes the XML
that tax authorities and accounting systems accept, and attaches that XML to your PDF. It reads those
files back into the same object.

- **Zero dependencies.** Its own strict XML reader and its own PDF reader and writer, so `npm i` adds one package. No Java, no native code, no network calls (the one opt-in exception is `fromPdf()` on a PDF with no XML, below).
- **Any invoice PDF to XRechnung.** `fromPdf()` and `invoice-kit xrechnung invoice.pdf` turn an ordinary invoice PDF into a checked XRechnung, ZUGFeRD or Peppol file.
- **Fully typed.** One `Invoice` type in, the same type out, plus a JSON Schema for other languages.
- **Checked by the real validators.** Every profile is run through Mustang, the KoSIT validator and veraPDF.

<div align="center">
<img src="assets/cli.svg" width="860" alt="invoice-kit on the command line: check an invoice, check it against XRechnung, embed it in a PDF and read it back">
</div>

## Quick start

```bash
npm install @pdfcog/invoice-kit
```

```ts
import { check, writeCii, type Invoice } from "@pdfcog/invoice-kit";

const invoice: Invoice = {
  number: "INV-2026-001",
  issueDate: "2026-02-01",
  currency: "EUR",
  seller: { name: "Acme GmbH", vatId: "DE123456789", address: { country: "DE" } },
  buyer: { name: "Client SAS", address: { country: "FR" } },
  lines: [
    { id: "1", name: "Consulting", quantity: 10, unitPrice: 100, vatCategory: "S", vatRate: 19 },
  ],
};

const issues = check(invoice);                      // [] means no EN 16931 rule is broken
const xml = writeCii(invoice, "factur-x-en16931");  // totals and VAT breakdown are computed for you
```

That XML is a complete Factur-X / ZUGFeRD invoice with a net total of 1000.00, VAT of 190.00 and
1190.00 due. No install? Try the CLI with `npx`:

```bash
curl -O https://raw.githubusercontent.com/PDFCog/invoice-kit/main/examples/invoice.json
npx @pdfcog/invoice-kit check invoice.json
npx @pdfcog/invoice-kit write invoice.json --profile factur-x-en16931 -o factur-x.xml
```

The package is an ES module with its own types. Use `import`; on Node 22.12 and later `require()` works too.

## From any invoice PDF to XRechnung

Most invoices start life as an ordinary PDF from an accounting tool, or as a scan. `fromPdf()` turns one into a checked e-invoice:

```ts
import { readFile, writeFile } from "node:fs/promises";
import { fromPdf } from "@pdfcog/invoice-kit";

const r = await fromPdf(await readFile("invoice.pdf"), {
  profile: "xrechnung",                                     // or zugferd-en16931, factur-x-en16931, xrechnung-ubl, peppol-bis-billing
  seller: { vatId: "DE123456789", electronicAddress: { id: "billing@acme.de", scheme: "EM" } },
  invoice: { buyerReference: "04011000-12345-34" },        // the Leitweg-ID
});
if (r.status === "valid") await writeFile("invoice.xml", r.xml);
else console.log("Still needed:", r.missing, r.issues);   // nothing is guessed
```

```bash
invoice-kit xrechnung invoice.pdf -o invoice.xml --set buyerReference=04011000-12345-34 --set seller.vatId=DE123456789
```

- **A PDF that already carries XML** (ZUGFeRD, Factur-X) is read here, offline, and rewritten in the profile you ask for.
- **Any other PDF or scan** is read by the [PDFCog API](https://pdfcog.com/pdf-api/einvoice-from-pdf/) with your `PDFCOG_API_KEY` (one request; `npx pdfcog trial` makes a 7-day key with no sign-up). Only the reading happens there: the rules are checked and the XML is written by this library, so a server never decides what you send.
- **Nothing is guessed.** A missing Leitweg-ID, VAT id or address comes back as status `unsure` with the field paths. Add them and run again. Pass `offline: true` to never call the API.

## What you get

| You want to | Use |
|---|---|
| **Check** | `check(invoice)` never throws. It returns every broken rule with its official id (`BR-CO-15`, `BR-AE-10`, …), a message and the path of the field. `checkProfile(invoice, "xrechnung")` adds the German `BR-DE` rules. |
| **Write** | `writeCii(invoice, profile)` writes UN/CEFACT Cross Industry Invoice XML for Factur-X, ZUGFeRD and XRechnung 3.0. |
| **Read** | `readCii(xml)` parses that XML back into the `Invoice` type. |
| **Embed** | `embedInPdf(pdf, xml)` attaches the XML to a PDF/A-3 file with the Factur-X metadata, keeping every existing attachment and metadata property. |
| **Extract** | `extractFromPdf(pdf)` pulls `factur-x.xml` or `xrechnung.xml` out of a hybrid PDF. |
| **Totals** | `computeTotals(invoice)` and `computeBreakdown(invoice)` give the totals and the VAT breakdown, rounded to the cent. |
| **CLI** | `invoice-kit check / write / read / embed`, with exit codes made for scripts and CI. |
| **JSON Schema** | [`schema/invoice.schema.json`](schema/invoice.schema.json), also exported as `@pdfcog/invoice-kit/schema`. |

## Examples

Each one is a file in [`examples/`](examples) that you can run as is. The output shown is the real output.
The `invoice` in them is [`examples/invoice.json`](examples/invoice.json): the quick start invoice with
addresses and a second line (two books at 25.00, 7 % VAT).

### Catch a broken invoice before it leaves

```ts
import { check, checkProfile } from "@pdfcog/invoice-kit";

// A reverse-charge line that still carries a VAT rate, and totals that do not add up.
invoice.lines[0].vatCategory = "AE";
invoice.totals = { lineNet: 1050, taxBasis: 1050, taxTotal: 193.5, grandTotal: 1200 };

for (const i of check(invoice)) console.log(`${i.severity} ${i.rule} [${i.path}]: ${i.message}`);
```

```text
error BR-AE-05 [lines[0].vatRate]: VAT category AE requires a VAT rate of 0 (and tax amount 0), got 19
error BR-AE-10 [lines[].exemptionReason]: VAT category AE needs an exemption reason (BT-120) or reason code (BT-121)
error BR-AE-02 [buyer.vatId]: Reverse charge needs the buyer VAT id or legal registration id
error BR-CO-14 [totals.taxTotal]: Tax total 3.5 != 193.5
error BR-CO-15 [totals.grandTotal]: Grand total 1053.5 != 1200
```

Hold the original, valid invoice to the German public-sector rules with `checkProfile(invoice, "xrechnung")`:

```text
error BR-DE-15 [buyerReference]: Buyer reference (BT-10) is required
error BR-DE-2 [seller.contact]: Seller contact (BG-6) is required
error PEPPOL-EN16931-R020 [seller.electronicAddress]: Seller electronic address (BT-34: id + scheme) is required
error PEPPOL-EN16931-R010 [buyer.electronicAddress]: Buyer electronic address (BT-49: id + scheme) is required
```

Full file: [`examples/catch-errors.mjs`](examples/catch-errors.mjs)

### Make a hybrid PDF, then read it back

A Factur-X or ZUGFeRD invoice is a normal PDF a person can read, with the XML attached for machines.

```ts
import { readFileSync, writeFileSync } from "node:fs";
import { embedInPdf, embedOptionsForProfile, extractFromPdf, readCii, writeCii } from "@pdfcog/invoice-kit";

const profile = "factur-x-en16931";
const base = readFileSync("invoice-pdfa3.pdf"); // your invoice PDF, already PDF/A-3

const pdf = await embedInPdf(
  new Uint8Array(base),
  writeCii(invoice, profile),
  embedOptionsForProfile(profile),
);
writeFileSync("invoice.pdf", pdf);

// Reading works on any Factur-X, ZUGFeRD or XRechnung PDF.
const xml = await extractFromPdf(pdf);            // null when the PDF carries no invoice
if (!xml) throw new Error("no invoice XML in this PDF");
const back = readCii(xml);
console.log(back.number, back.seller.name, "->", back.buyer.name, back.totals);
```

```text
INV-2026-001 Acme GmbH -> Client SAS {
  lineNet: 1050,
  taxBasis: 1050,
  taxTotal: 193.5,
  grandTotal: 1243.5,
  due: 1243.5
}
```

Full file: [`examples/embed-and-read.mjs`](examples/embed-and-read.mjs)

> [!IMPORTANT]
> `embedInPdf` attaches the XML. It does not convert a PDF to PDF/A-3, and it refuses a base PDF that does
> not already claim PDF/A-3 rather than write a claim that may be false. See [PDF/A-3 and embedding](docs/pdf-a3.md).


### UBL 2.1 (XRechnung UBL, Peppol BIS Billing)

The same `Invoice` object can be written as UBL 2.1. A credit note type code (381 and the other UNTDID 1001 credit codes) writes a
UBL `CreditNote`, anything else an `Invoice`:

```ts
import { writeUbl, readUbl, readInvoiceXml, checkProfile } from "@pdfcog/invoice-kit";

checkProfile(invoice, "xrechnung-ubl");                      // the BR-DE rules, as for "xrechnung"
const xml = writeUbl(invoice, { profile: "xrechnung-ubl" }); // or "ubl-en16931", "peppol-bis-billing"
const back = readUbl(xml);                                   // UBL -> the same Invoice model
const { syntax } = readInvoiceXml(xml);                      // "cii" or "ubl", from the root element
```

`writeInvoice(invoice, profile)` picks the writer from the profile. The figures and the decimal rules are those of `writeCii()`.
`scripts/validate-ubl.sh` runs the KoSIT validator on the UBL output of every fixture (see [docs/validation.md](docs/validation.md)).

## Lint an e-invoice file offline

`lint` checks a finished file, XML or hybrid PDF, on your machine. Nothing is uploaded, there is no Java to install and no
account to create, so it is safe for real customer invoices and fast enough for every commit.

```bash
npx @pdfcog/invoice-kit lint invoices/ --lang de
```

```
FAIL  invoices/2026-0042.pdf  (factur-x-en16931)
  ERROR VISUAL-TOTAL-MISMATCH (BT-112 Total with VAT): The XML charges 1243.50 EUR, but that amount is not printed anywhere on the page
    Fix: Seite und XML müssen denselben Gesamtbetrag zeigen. Erzeugen Sie PDF und XML erneut aus derselben Rechnung; ändern Sie keines von beiden nachträglich.
ok    invoices/2026-0043.xml  (xrechnung)
2 file(s) checked offline, 1 with errors
```

It runs three layers and says which one failed:

| Layer | What it checks |
| --- | --- |
| `xml` | The EN 16931 rules, the code lists, and the XRechnung and Peppol rules of the profile the file declares (CII and UBL). |
| `pdf` | The PDF/A-3 container of a ZUGFeRD or Factur-X file: one invoice XML under a standard name, `/AFRelationship`, the `/AF` list, the PDF/A-3 claim, and Factur-X XMP that agrees with the XML. |
| `visual` | That the page a person reads shows what the XML charges: the total, the IBAN and the invoice number. A different IBAN on the page is a known fraud pattern. |

```ts
import { lint } from "@pdfcog/invoice-kit";

const report = await lint(bytes, { lang: "fr" });
report.status;          // "valid" | "invalid"
report.layers;          // { xml: "pass", pdf: "pass", visual: "fail" }
report.findings[0];     // { code, layer, severity, message, field, path, fix }
```

The `visual` layer needs the page text. Install the optional [`pdfx.js`](https://www.npmjs.com/package/pdfx.js) and it is read
for you, or pass it yourself as `pdfText`. In GitHub Actions, `--format github` turns findings into annotations and the exit
code fails the job. `lint` is a fast first check, not a certificate: before go-live, also run the official validators
([docs/validation.md](docs/validation.md)). Details and every code: [docs/lint.md](docs/lint.md).

## CLI

```text
invoice-kit check <invoice.json> [--profile <profile>]
invoice-kit write <invoice.json> --profile <profile> -o <out.xml>
invoice-kit read  <file.xml|file.pdf>
invoice-kit lint  <file|folder>... [--profile <profile>] [--lang en|de|fr] [--format text|json|github] [--strict-visual]
invoice-kit embed <in.pdf> <invoice.json> --profile <profile> -o <out.pdf> [--force-pdfa-claim]
invoice-kit xrechnung <invoice.pdf> [-o <out.xml>] [--set field=value ...] [--with extra.json] [--json] [--offline]
invoice-kit from-pdf <invoice.pdf|https://...> --profile <profile> [same options]
invoice-kit mcp                (MCP server for AI agents, see below)
invoice-kit --help | --version
```

| Exit code | Meaning |
|---|---|
| `0` | Done. For `check`: no rule is broken. |
| `1` | The invoice is invalid, or the file could not be read. Each broken rule is printed to stderr. |
| `2` | The command was used the wrong way. |

`write` and `embed` check the invoice first and refuse one that breaks a rule, so a bad invoice never
becomes a file. `read` prints the invoice as JSON, from XML or straight from a PDF.

## Use it from an AI agent

invoice-kit runs as an MCP server, so Claude, Cursor and other agents can check, write and read e-invoices
without you writing glue code. No extra dependencies.

```json
{ "mcpServers": { "invoice-kit": { "command": "npx", "args": ["-y", "@pdfcog/invoice-kit", "mcp"] } } }
```

It is listed in the [MCP Registry](https://registry.modelcontextprotocol.io) as `io.github.PDFCog/invoice-kit`.

Tools: `check_invoice` (EN 16931 arithmetic, VAT, IBAN, profile rules, each issue with a rule id and field path),
`write_invoice_xml`, `read_invoice` and `embed_invoice_pdf`. It reads and writes local files, so it needs no upload.

To give the same tools to a model API directly:

```ts
import { anthropicTools, openaiTools, runTool } from "@pdfcog/invoice-kit/ai";

const response = await anthropic.messages.create({ model, tools: anthropicTools(), messages });
// for each tool_use block: const result = await runTool(block.name, block.input);
```

`read_invoice` only reads invoices that already carry XML. For plain PDFs and scans, connect the hosted
[PDFCog MCP server](https://pdfcog.com/docs/ai-onboarding/) (`https://api.pdfcog.com/mcp`) next to it.

## Profiles

| Profile | What it writes | Embedded as |
|---|---|---|
| `factur-x-en16931` | Factur-X 1.0, EN 16931 (Comfort) profile | `factur-x.xml` |
| `zugferd-en16931` | ZUGFeRD 2.x, EN 16931 profile. The same XML as Factur-X. | `factur-x.xml` |
| `xrechnung` | XRechnung 3.0 in CII syntax, with the `BR-DE` rules | `xrechnung.xml` |

## The invoice model

One plain object: `number`, `issueDate`, `currency`, `seller`, `buyer` and `lines`, plus optional due date,
delivery details, payment details and totals. Amounts are numbers in major units (`19.99`), dates are
`YYYY-MM-DD`, and VAT categories use the standard codes:

| Code | Meaning | Code | Meaning |
|---|---|---|---|
| `S` | Standard rate | `K` | Intra-community supply |
| `Z` | Zero rated | `G` | Export outside the EU |
| `E` | Exempt | `O` | Not subject to VAT |
| `AE` | Reverse charge | | |

Every field, with its EN 16931 business term, is in [docs/invoice-model.md](docs/invoice-model.md).
Working invoices for the common cases are in [`test/fixtures/`](test/fixtures).

## Tested against the real validators

The library's own `check()` is fast and runs anywhere, but it is not the official schematron. So every
fixture is also written in every profile and run through the validators that the receiving side uses:

| Validator | What it checks | Result |
|---|---|---|
| [Mustang](https://www.mustangproject.org/) 2.27.0 | EN 16931 and Factur-X / ZUGFeRD rules, on XML and on PDF | 24 of 24 files valid |
| [KoSIT validator](https://github.com/itplr-kosit/validator) 1.6.3 with the XRechnung 3.0.2 configuration | XRechnung, the official German rule set | 5 of 5 accepted |
| [veraPDF](https://verapdf.org/) 1.28.2 | PDF/A-3b conformance of the hybrid PDFs | 12 of 12 pass |

All three run in [CI](.github/workflows/ci.yml) on every push. How to run them yourself: [docs/validation.md](docs/validation.md).

## Choosing a Node.js e-invoice library

There are several good open-source options for ZUGFeRD, Factur-X and XRechnung in Node.js. Pick the one that matches your job:

- **invoice-kit** (MIT): one typed `Invoice` object in and out. It writes CII XML, embeds it into a PDF/A-3, reads
  e-invoices back into the same object and tells you which EN 16931 rule an invoice breaks. Its output is checked
  against Mustang, the KoSIT validator and veraPDF in CI. Since 0.3.0 it also writes and reads UBL 2.1 (EN 16931, XRechnung UBL,
  Peppol BIS Billing); the UBL output is checked with the KoSIT validator.
- **[@e-invoice-eu/core](https://www.npmjs.com/package/@e-invoice-eu/core)** (WTFPL): the most used Node.js option. Choose
  it if you want to generate invoices from spreadsheet data.
- **[node-zugferd](https://github.com/jslno/node-zugferd)** (MIT) and
  **[@stackforge-eu/factur-x](https://jsr.io/@stackforge-eu/factur-x)** (EUPL-1.2): other libraries that build CII XML
  and embed it into a PDF.

## What it does not do

This is version 0.1. It covers the core of EN 16931 that most invoices use, and says no clearly to the rest.

- **Reading ordinary PDFs and scans by itself.** On its own, invoice-kit reads the XML inside an e-invoice. For a
  plain PDF or a scan, `fromPdf()` asks the [PDFCog API](#need-to-read-ordinary-pdfs-or-scans) to read the page.
- **Converting a PDF to PDF/A-3.** Bring a PDF/A-3 file; most PDF generators can produce one.
- **Peppol delivery.** It writes Peppol BIS Billing UBL, but it does not send it through an access point, and the Peppol BIS
  schematron itself is not run in CI (the EN 16931 UBL schematron is).
- **Document-level allowances and charges, prepaid amounts, several currencies.** Not modelled yet.
- **The other Factur-X profiles** (Minimum, Basic WL, Basic, Extended). The writer produces EN 16931.
- **Official schematron validation.** `check()` implements the rules listed in [docs/rules.md](docs/rules.md).
  For a legal guarantee, run the official validators as well.

## Need to read ordinary PDFs or scans?

The hosted [PDFCog API](https://pdfcog.com) reads invoice PDFs and scans into a draft of this same invoice model, and
offers these functions as endpoints for teams that do not run Node:

| | |
|---|---|
| [Invoice parser](https://pdfcog.com/invoice-parser-api/) | An invoice PDF or scan in, fields and line items out as JSON, with a totals check. |
| [`einvoice/create`](https://pdfcog.com/pdf-api/einvoice-create/) · [`embed`](https://pdfcog.com/pdf-api/einvoice-embed/) · [`extract`](https://pdfcog.com/pdf-api/einvoice-extract/) · [`validate`](https://pdfcog.com/pdf-api/einvoice-validate/) | invoice-kit over HTTP, from any language. |
| [MCP server](https://pdfcog.com/docs/mcp/) | The same tools for Claude, Cursor and other AI agents. |

There is a free plan. Apart from `fromPdf()` on a PDF without XML, the library never calls the API and works fully offline.

## Contributing

Bug reports with a failing invoice are the most useful thing you can send. See [CONTRIBUTING.md](CONTRIBUTING.md)
for setup, tests and how to run the validators.

```bash
git clone https://github.com/PDFCog/invoice-kit && cd invoice-kit
npm install && npm run build && npm test
```

## Security

invoice-kit parses XML and PDF files that may come from strangers. To report a vulnerability, please use
[private vulnerability reporting](https://github.com/PDFCog/invoice-kit/security/advisories/new) and not a
public issue. Details are in [SECURITY.md](SECURITY.md).

## License

[MIT](LICENSE) © PDFCog. Factur-X, ZUGFeRD and XRechnung are the standards of their respective owners;
this project is not affiliated with them.
