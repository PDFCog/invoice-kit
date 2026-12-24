# The invoice model

One plain object describes an invoice. The TypeScript types are in [`src/model.ts`](../src/model.ts) and a
JSON Schema is in [`schema/invoice.schema.json`](../schema/invoice.schema.json) (also `import schema from "@pdfcog/invoice-kit/schema" with { type: "json" }`).

Conventions:

- **Amounts** are numbers in major units: `19.99`, not `1999`. Totals are rounded to the cent.
- **Dates** are `YYYY-MM-DD` strings, and must be real dates.
- **Text** is written as given. When a file is read back, spaces at the start and end of a value are dropped.
- **Countries** are ISO 3166-1 alpha-2 (`DE`), **currencies** ISO 4217 (`EUR`), **units** UN/ECE Rec 20 (`HUR`, `C62`).
- The **BT** and **BG** numbers are the business terms of EN 16931, so you can match a field to the standard.

## `Invoice`

| Field | Type | Required | EN 16931 | Notes |
|---|---|---|---|---|
| `number` | string | yes | BT-1 | Invoice number. |
| `issueDate` | string | yes | BT-2 | |
| `currency` | string | yes | BT-5 | One currency for the whole invoice. |
| `seller` | [`Party`](#party) | yes | BG-4 | |
| `buyer` | [`Party`](#party) | yes | BG-7 | |
| `lines` | [`InvoiceLine[]`](#invoiceline) | yes | BG-25 | At least one. |
| `typeCode` | `"380"` \| `"381"` \| `"384"` \| `"389"` | no | BT-3 | Invoice, credit note, corrected invoice, self-billed invoice. Default `380`. |
| `dueDate` | string | no | BT-9 | |
| `buyerReference` | string | no | BT-10 | Required for XRechnung (the Leitweg-ID). |
| `deliveryDate` | string | no | BT-72 | Written as the issue date when absent. |
| `deliveryCountry` | string | no | BT-80 | Required for category `K`. |
| `deliveryCity`, `deliveryPostalCode` | string | no | BT-77, BT-78 | XRechnung needs both when `deliveryCountry` is given. |
| `paymentMeans` | `{ code, iban?, bic? }` | no | BG-16 | `code` is UNTDID 4461, for example `58` for a SEPA credit transfer. Required for XRechnung. |
| `totals` | `{ lineNet, taxBasis, taxTotal, grandTotal, due? }` | no | BG-22 | Optional. See [Totals](#totals). |

## `Party`

| Field | Type | Required | EN 16931 (seller / buyer) | Notes |
|---|---|---|---|---|
| `name` | string | yes | BT-27 / BT-44 | |
| `address.country` | string | yes | BT-40 / BT-55 | |
| `address.street`, `address.city`, `address.postalCode` | string | no | BT-35, 37, 38 / BT-50, 52, 53 | City and post code are required for XRechnung. |
| `vatId` | string | no | BT-31 / BT-48 | With the country prefix: `DE123456789`. |
| `taxRegistration` | string | no | BT-32 | Seller only: the local tax number. |
| `legalId` | string | no | BT-30 / BT-47 | Company registration number. |
| `contact` | `{ name?, phone?, email? }` | no | BG-6 / BG-9 | All three are required for the seller in XRechnung. |
| `electronicAddress` | `{ id, scheme }` | no | BT-34 / BT-49 | `scheme` is from the EAS code list: `EM` for email, `0204` for a Leitweg-ID, `9930` for a German VAT number. Required for XRechnung. |
| `email` | string | no | BT-34 / BT-49 | Shortcut for `electronicAddress` with scheme `EM`. Ignored when `electronicAddress` is set. |

A seller needs a `vatId`, a `taxRegistration` or a `legalId`; which one depends on the VAT categories used.
`check()` tells you.

## `InvoiceLine`

| Field | Type | Required | EN 16931 | Notes |
|---|---|---|---|---|
| `id` | string | yes | BT-126 | |
| `name` | string | yes | BT-153 | |
| `quantity` | number | yes | BT-129 | |
| `unitPrice` | number | yes | BT-146 | Net price of one unit. Never negative; use `typeCode: "381"` for a credit note. |
| `vatCategory` | `S` `Z` `E` `AE` `K` `G` `O` | yes | BT-151 | See below. |
| `vatRate` | number | yes | BT-152 | Percent. `0` for every category except `S`. |
| `unitCode` | string | no | BT-130 | Default `C62` (one piece). |
| `lineNet` | number | no | BT-131 | Computed as `quantity × unitPrice` when absent; checked when given. |
| `exemptionReason` | string | no | BT-120 | Text. Needed (or the code) for `E`, `AE`, `K`, `G`, `O`. |
| `exemptionReasonCode` | string | no | BT-121 | For example `VATEX-EU-IC`. |

### VAT categories

| Code | Meaning | Rate | Also needs |
|---|---|---|---|
| `S` | Standard rate | above 0 | Seller VAT id or tax registration. |
| `Z` | Zero rated | 0 | Seller VAT id or tax registration. |
| `E` | Exempt | 0 | An exemption reason. |
| `AE` | Reverse charge | 0 | An exemption reason, and the buyer's VAT id or legal id. |
| `K` | Intra-community supply | 0 | An exemption reason, both VAT ids, and `deliveryCountry`. |
| `G` | Export outside the EU | 0 | An exemption reason and the seller's VAT id. |
| `O` | Not subject to VAT | none | An exemption reason. Cannot be mixed with other categories, and VAT ids are left out of the output. |

Working invoices for `S`, `Z`, `E`, `AE` and `K` are in [`test/fixtures/`](../test/fixtures).

## Totals

You do not have to send totals. `writeCii` computes them from the lines:

```ts
import { computeBreakdown, computeTotals } from "@pdfcog/invoice-kit";

computeTotals(invoice);    // { lineNet: 1050, taxBasis: 1050, taxTotal: 193.5, grandTotal: 1243.5 }
computeBreakdown(invoice); // [ { category: "S", rate: 19, basis: 1000, tax: 190 },
                           //   { category: "S", rate: 7,  basis: 50,   tax: 3.5 } ]
```

If you do send `totals`, `check()` compares them with the computed values and reports any difference above
one cent (`BR-CO-10`, `BR-CO-13`, `BR-CO-14`, `BR-CO-15`). This is a good way to catch a mismatch between
your billing system and the invoice you are about to send. The written XML always uses the computed totals;
only `totals.due` is taken from you, for an invoice that is partly paid.

## A complete invoice

```json
{
  "number": "RE-2026-0042",
  "issueDate": "2026-02-01",
  "dueDate": "2026-03-03",
  "currency": "EUR",
  "buyerReference": "04011000-12345-34",
  "seller": {
    "name": "Acme GmbH",
    "vatId": "DE123456789",
    "legalId": "HRB 1234",
    "address": { "street": "Hauptstr. 1", "city": "Berlin", "postalCode": "10115", "country": "DE" },
    "contact": { "name": "Erika Mustermann", "phone": "+49 30 1234567", "email": "billing@acme.example" },
    "electronicAddress": { "id": "billing@acme.example", "scheme": "EM" }
  },
  "buyer": {
    "name": "Beispiel AG",
    "vatId": "DE987654321",
    "address": { "street": "Nebenweg 2", "city": "Hamburg", "postalCode": "20095", "country": "DE" },
    "electronicAddress": { "id": "einkauf@beispiel.example", "scheme": "EM" }
  },
  "lines": [
    { "id": "1", "name": "Consulting", "quantity": 10, "unitCode": "HUR", "unitPrice": 100, "vatCategory": "S", "vatRate": 19 },
    { "id": "2", "name": "Books", "quantity": 2, "unitPrice": 25, "vatCategory": "S", "vatRate": 7 }
  ],
  "paymentMeans": { "code": "58", "iban": "DE89370400440532013000", "bic": "COBADEFFXXX" }
}
```

This one passes `checkProfile(invoice, "xrechnung")`, so it can be written in all three profiles.
