# Rules that `check()` enforces

`check(invoice)` returns a list of issues. An empty list means none of the rules below is broken.

```ts
interface Issue {
  rule: string;                    // the official rule id, for example "BR-CO-15"
  severity: "error" | "warning";
  message: string;                 // plain English
  path?: string;                   // the field, for example "lines[0].vatRate"
}
```

Rule ids are those of EN 16931 (`BR-…`), the German CIUS (`BR-DE-…`) and Peppol (`PEPPOL-EN16931-…`), so a
message from invoice-kit can be looked up in the standard, and matches what the official validators report.

> [!NOTE]
> This is a hand-written implementation of the rules below, not the official schematron. It is meant to
> give fast, readable errors before you write a file. The XML it lets through is verified against the
> official validators in the tests; see [validation.md](validation.md).

## Core rules: `check(invoice)`

### Shape of the input

An invoice often arrives as parsed JSON, where the TypeScript types promise nothing. `check()` looks at the
shape first and reports every problem with the rule id `MODEL`, which is invoice-kit's own and not part of
EN 16931. When there is a `MODEL` issue, the rules below are not run.

| Rule | What is checked |
|---|---|
| `MODEL` | The invoice, the parties, their addresses and each line are objects; `lines` is an array. |
| `MODEL` | Text fields are strings. Quantities, prices, rates and totals are finite numbers, at most 1,000,000,000,000. |
| `MODEL` | `vatCategory` and `typeCode` are known codes, and `dueDate` is a real date. |

`check()` never throws. `writeCii()` throws `Invalid invoice: …` for an invoice with a `MODEL` issue, so a
value such as `NaN` or `"100"` can never end up in a file.

### Required fields

| Rule | What is checked |
|---|---|
| `BR-2` | Invoice number is present (not only spaces). |
| `BR-3` | Issue date is a real date, written `YYYY-MM-DD`. |
| `BR-5`, `BR-CL-04` | Currency is three capital letters, and a code of ISO 4217 as EN 16931 lists it (`BGN` and `ANG` are gone, `XCG` is in). |
| `BR-6`, `BR-7` | Seller name and buyer name are present. |
| `BR-9`, `BR-11` | Seller country and buyer country are present. |
| `BR-CL-14`, `BR-CL-15` | Seller, buyer and delivery country are ISO 3166-1 alpha-2 codes in capitals (`DE`, not `de`, `Germany` or `UK`). |
| `BR-CL-25` | An electronic address scheme is a code of the EAS list (`EM`, `0204`, `9930`, ...). |
| `BR-CL-16`, `BR-61` | A payment means code is from UNTDID 4461, and a credit transfer (30, 58) names the account to pay to. |
| `BR-CO-09` | A VAT identifier starts with its country code (`EL` for Greece). |
| `BR-16` | There is at least one line. |
| `BR-21` | Each line has an id. |
| `BR-22` | Line quantity is above 0 (not applied to credit notes, `typeCode` 381). |
| `BR-25` | Each line has a name. |
| `BR-27` | Unit price is not negative. |
| `BT-80` | Delivery country, when given, is a two-letter code. |

### Arithmetic

| Rule | What is checked |
|---|---|
| `BR-CO-10` | A given `lineNet` equals quantity × unit price, and `totals.lineNet` equals the sum of the lines. |
| `BR-CO-13` | `totals.taxBasis` matches. |
| `BR-CO-14` | `totals.taxTotal` equals the sum of the VAT breakdown. |
| `BR-CO-15` | `totals.grandTotal` equals net plus VAT. |

The tolerance is one cent. Totals are only checked when you supply them.

### VAT categories

| Rule | Category | What is checked |
|---|---|---|
| `BR-S-05` | `S` | Rate is above 0. |
| `BR-S-10`, `BR-Z-10` | `S`, `Z` | No exemption reason or code. |
| `BR-Z-05`, `BR-E-05`, `BR-AE-05`, `BR-IC-05`, `BR-G-05` | `Z`, `E`, `AE`, `K`, `G` | Rate is 0. |
| `BR-O-05` | `O` | No rate. |
| `BR-E-10`, `BR-AE-10`, `BR-IC-10`, `BR-G-10`, `BR-O-10` | `E`, `AE`, `K`, `G`, `O` | An exemption reason or reason code is given. |
| `BR-E-08`, `BR-AE-08`, `BR-IC-08`, `BR-G-08`, `BR-O-08` | `E`, `AE`, `K`, `G`, `O` | All lines of the category share one reason and code. |
| `BR-O-11` | `O` | Not combined with any other category. |

### Who must be identified

| Rule | What is checked |
|---|---|
| `BR-CO-26` | Seller has a legal registration id or a VAT id. |
| `BR-S-02` | Categories `S`, `Z`, `E`: seller has a VAT id or tax registration. |
| `BR-AE-02` | Reverse charge: seller has a VAT id or tax registration; buyer has a VAT id or legal id. |
| `BR-IC-02` | Intra-community supply: seller and buyer both have a VAT id. |
| `BR-IC-11`, `BR-IC-12` | Intra-community supply: delivery date is well formed, and the delivery country is given. |
| `BR-G-02` | Export: seller has a VAT id. |
| `BR-O-02` | Warning: VAT ids are left out of the output for category `O`. |

## XRechnung rules: `checkProfile(invoice, "xrechnung")`

`checkProfile` runs everything above and then the rules of one profile. It throws for a profile name it
does not know. The two Factur-X / ZUGFeRD
profiles add nothing. `xrechnung` adds:

| Rule | What is checked |
|---|---|
| `BR-DE-1` | Payment instructions (`paymentMeans`) are present. |
| `BR-DE-2` | Seller contact is present. |
| `BR-DE-3`, `BR-DE-4` | Seller city and post code. |
| `BR-DE-5`, `BR-DE-6`, `BR-DE-7` | Seller contact name, phone and email. |
| `BR-DE-8`, `BR-DE-9` | Buyer city and post code. |
| `BR-DE-10`, `BR-DE-11` | Deliver-to city and post code, when a delivery country is given. |
| `BR-DE-14` | Every VAT breakdown has a rate, so category `O` cannot be used. |
| `BR-DE-15` | Buyer reference (the Leitweg-ID) is present. |
| `BR-DE-23` | A SEPA credit transfer (`58`) has an IBAN. |
| `PEPPOL-EN16931-R020`, `R010` | Seller and buyer electronic address. |

## Using the result

```ts
const issues = checkProfile(invoice, "xrechnung");
const errors = issues.filter((i) => i.severity === "error");
if (errors.length) {
  return res.status(422).json({ errors });   // each one names the field to fix
}
```

Missing a rule you need? [Open an issue](https://github.com/PDFCog/invoice-kit/issues) with an invoice that
should fail.
