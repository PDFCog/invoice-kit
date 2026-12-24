# Validation

invoice-kit is tested in two layers.

**Unit tests** (`npm test`) cover the model, the rule check, the writer, the reader, embedding, the CLI and
the JSON Schema. They need nothing but Node.

**External validators** check what the library writes against the tools that receivers use. Every fixture
in [`test/fixtures/`](../test/fixtures) is written in every profile it qualifies for, embedded into a
PDF/A-3b base, and validated:

| Validator | Version | Used on | Result |
|---|---|---|---|
| [Mustang](https://www.mustangproject.org/) | 2.27.0 | Every XML file and every hybrid PDF | 24 of 24 valid |
| [KoSIT validator](https://github.com/itplr-kosit/validator) + [XRechnung configuration](https://github.com/itplr-kosit/validator-configuration-xrechnung) | 1.6.3, configuration 3.0.2 (2026-08-31) | Every XRechnung XML | 5 of 5 accepted |
| [veraPDF](https://verapdf.org/) | 1.28.2 | Every hybrid PDF, flavour 3b | 12 of 12 pass |

The fixtures cover each VAT category: standard and reduced rates, zero rated, exempt, reverse charge,
intra-community supply, and a full XRechnung invoice.

## Run them yourself

You need Java 11 or later and the three tools. Then:

```bash
npm run build

export MUSTANG_JAR=/path/to/Mustang-CLI-2.27.0.jar
export KOSIT_JAR=/path/to/validator-1.6.3-standalone.jar
export KOSIT_SCENARIOS=/path/to/xrechnung-config/scenarios.xml
export VERAPDF=/path/to/verapdf

STRICT=1 scripts/validate-ci.sh out/validate
```

A validator that is not installed is skipped with a message. `STRICT=1` turns a skipped validator into a
failure, so a green run means all three really ran.

For a quicker XML-only run (Mustang and KoSIT, no PDFs): `scripts/validate-local.sh`.

Where to get the tools:

| Tool | Download |
|---|---|
| Mustang CLI | <https://github.com/ZUGFeRD/mustangproject/releases> |
| KoSIT validator | <https://github.com/itplr-kosit/validator/releases> |
| XRechnung configuration | <https://github.com/itplr-kosit/validator-configuration-xrechnung/releases> |
| veraPDF | <https://verapdf.org/software/> |

## What this proves, and what it does not

It proves that the invoices in the fixtures, written by this library, are accepted by these validators at
these versions.

It does not prove that every invoice you can build is valid. `check()` implements the rules in
[rules.md](rules.md), which is a subset of EN 16931. If an invoice passes `check()` and an official validator
still rejects it, that is a bug in invoice-kit: please [open an issue](https://github.com/PDFCog/invoice-kit/issues)
with the invoice JSON.
