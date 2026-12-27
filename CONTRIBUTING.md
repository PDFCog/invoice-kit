# Contributing to invoice-kit

Thanks for helping. Bug reports, failing invoices and pull requests are all welcome.

## The most useful bug report

An invoice that behaves wrongly, as JSON, with what you expected:

- `check()` passes it but Mustang, KoSIT or another validator rejects the XML. Include the validator's message.
- `check()` rejects it but it is a valid invoice.
- `readCii()` or `extractFromPdf()` fails on a file from another system. Attach the file if you may share it,
  with real names and numbers replaced.

Please remove personal and customer data before posting. Issues are public.

## Setup

```bash
git clone https://github.com/PDFCog/invoice-kit
cd invoice-kit
npm install
npm run build
npm test
```

Node 20 or later.

| Command | What it does |
|---|---|
| `npm run build` | Compiles `src/` to `dist/`. The CLI tests and the examples use `dist/`. |
| `npm test` | Runs the unit tests with Vitest. |
| `npm run typecheck` | Type check without writing files. |
| `npm run schema` | Regenerates `schema/invoice.schema.json`. Run it after changing `src/model.ts`. |
| `node examples/quickstart.mjs` | Runs an example against your build. |

## Layout

| Path | What |
|---|---|
| `src/model.ts` | The `Invoice` types. |
| `src/check.ts` | Totals, the VAT breakdown and the rule check. |
| `src/write.ts` | The CII XML writer. |
| `src/read.ts` | The CII XML reader. |
| `src/embed.ts` | Embedding into and extracting from PDF. |
| `src/cli.ts` | The command line tool. |
| `test/fixtures/` | Valid invoices: standard, zero rated, exempt, reverse charge, intra-community, XRechnung. |
| `scripts/validate-ci.sh` | Runs Mustang, KoSIT and veraPDF over everything the fixtures produce. |

## Pull requests

1. Open an issue first for anything larger than a fix, so we can agree on the shape.
2. Add a test. For a new rule: one invoice that breaks it and one that does not. For a new field: a fixture
   that uses it, and a round trip through `writeCii` and `readCii`.
3. Use the official rule id (`BR-…`, `BR-DE-…`) in new issues, and the business term (`BT-…`) in comments.
4. If you change what the writer outputs, run the external validators: see [docs/validation.md](docs/validation.md).
   A change that makes Mustang, KoSIT or veraPDF reject a fixture will not be merged.
5. Keep runtime dependencies at zero. Dev dependencies (such as `pdf-lib` and `fast-xml-parser`, used only as independent oracles in the tests) are fine.

## Scope

In scope: more of EN 16931 (allowances and charges, prepaid amounts, notes, more payment details), more
profiles, better error messages, reading CII from more systems.

Out of scope for now: UBL syntax, Peppol transport, converting PDFs to PDF/A, and reading invoices that have
no embedded XML.

## License

By contributing you agree that your contribution is licensed under the [MIT License](LICENSE).
