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

The fixtures cover standard and reduced rates, zero rated, exempt, reverse charge,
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

UBL 2.1 output: `KOSIT_JAR=... KOSIT_SCENARIOS=... scripts/validate-ubl.sh` writes every fixture in the profiles `ubl-en16931`,
`xrechnung-ubl` and `peppol-bis-billing` (where `checkProfile()` passes) and runs the KoSIT validator on them: the UBL 2.1 XSD and the CEN
EN 16931 UBL schematron for all, plus the XRechnung schematron for `xrechnung-ubl`. The Peppol BIS Billing schematron is not in the KoSIT
configuration, so for `peppol-bis-billing` only the XSD and the EN 16931 rules are checked. It also reads each file back and writes it again
(the bytes must be the same). On 2026-12-27: 26 EN 16931, 25 XRechnung UBL and 25 Peppol files, all accepted.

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
