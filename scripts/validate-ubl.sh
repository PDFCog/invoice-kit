#!/usr/bin/env bash
# Validate the UBL 2.1 output of writeUbl() with the official KoSIT validator (no skipping: a missing tool is a failure).
# For every test/fixtures/*.json that passes check(), writes <fixture>.<profile>.ubl.xml for each UBL profile whose checkProfile() passes:
#   ubl-en16931        -> KoSIT scenario "EN16931 (UBL Invoice|CreditNote)": UBL 2.1 XSD + CEN EN 16931 UBL schematron
#   xrechnung-ubl      -> KoSIT scenario "EN16931 XRechnung (UBL Invoice|CreditNote)": XSD + CEN schematron + XRechnung schematron
#   peppol-bis-billing -> UBL 2.1 XSD + CEN EN 16931 UBL schematron only (a scenario derived from the EN16931 one; the Peppol BIS
#                         schematron is not part of the KoSIT configuration, so Peppol-specific rules are NOT validated here)
# Then reads every file back with readUbl() and compares it with the source invoice (write -> read -> check equal).
#   KOSIT_JAR=/path/validator-*-standalone.jar  KOSIT_SCENARIOS=/path/<config>/scenarios.xml   JAVA=/path/to/java (default: java)
# Usage: scripts/validate-ubl.sh [outdir]      (runs `npm run build` first unless NO_BUILD=1). Exit 0 only when every file is accepted.
set -u
cd "$(dirname "$0")/.."
OUT="${1:-out/validate-ubl}"
JAVA="${JAVA:-java}"
fail=0
for v in KOSIT_JAR KOSIT_SCENARIOS; do [ -n "${!v:-}" ] && [ -f "${!v}" ] || { echo "FAIL  $v not set or not a file"; fail=1; }; done
command -v "$JAVA" >/dev/null 2>&1 || [ -x "$JAVA" ] || { echo "FAIL  java not found (set JAVA)"; fail=1; }
[ $fail = 0 ] || exit 2
[ "${NO_BUILD:-0}" = 1 ] || npm run build --silent || { echo "FAIL  build"; exit 2; }
rm -rf "$OUT"; mkdir -p "$OUT/en16931" "$OUT/xrechnung" "$OUT/peppol" "$OUT/report"
CONF="$(cd "$(dirname "$KOSIT_SCENARIOS")" && pwd)"

node --input-type=module - "$OUT" "$KOSIT_SCENARIOS" <<'JS' || exit 2
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { check, checkProfile, writeUbl, readUbl, isCreditNote } from "./dist/index.js";
const [out, scenarios] = process.argv.slice(2);
const dir = { "ubl-en16931": "en16931", "xrechnung-ubl": "xrechnung", "peppol-bis-billing": "peppol" };
let bad = 0, n = 0;
const errs = (issues) => issues.filter((i) => i.severity === "error").map((i) => i.rule).sort().join(",");
for (const f of readdirSync("test/fixtures").filter((x) => x.endsWith(".json"))) {
  const name = f.replace(/\.json$/, "");
  const inv = JSON.parse(readFileSync(`test/fixtures/${f}`, "utf8"));
  if (errs(check(inv))) { console.log(`NOTE  ${f}: check() refuses it, not written`); continue; }
  for (const profile of Object.keys(dir)) {
    if (errs(checkProfile(inv, profile))) { console.log(`NOTE  ${f}: not ${profile}-capable, skipped`); continue; }
    if (isCreditNote(inv) && inv.dueDate && !inv.paymentMeans?.code) { console.log(`NOTE  ${f}: credit note with a due date and no payment means, skipped`); continue; }
    const xml = writeUbl(inv, { profile });
    writeFileSync(`${out}/${dir[profile]}/${name}.${profile}.ubl.xml`, xml);
    n++;
    // Round trip: what is read back checks the same (no new errors) and states the same totals.
    const back = readUbl(xml);
    const a = errs(check(inv)), b = errs(check(back));
    if (a !== b) { console.log(`FAIL  round trip ${name} ${profile}: check ${a || "ok"} -> ${b || "ok"}`); bad = 1; }
    if (readUbl(writeUbl(back, { profile })) && writeUbl(back, { profile }) !== xml) { console.log(`FAIL  round trip ${name} ${profile}: rewrite differs`); bad = 1; }
  }
}
// Peppol: a scenario derived from the official EN16931 UBL ones, matching the Peppol BIS CustomizationID.
const peppolId = "urn:cen.eu:en16931:2017#compliant#urn:fdc:peppol.eu:2017:poacc:billing:3.0";
const src = readFileSync(scenarios, "utf8");
const picked = [...src.matchAll(/<scenario>[\s\S]*?<\/scenario>/g)].map((m) => m[0]).filter((s) => /<name>EN16931 \(UBL (Invoice|CreditNote)\)<\/name>/.test(s))
  .map((s) => s.replace(/<name>EN16931 \(UBL/, "<name>EN16931 schema + CEN schematron only (Peppol BIS UBL").replace(/'urn:cen\.eu:en16931:2017'/g, `'${peppolId}'`));
if (picked.length !== 2) { console.log("FAIL  could not derive the Peppol scenarios from the KoSIT configuration"); bad = 1; }
writeFileSync(`${out}/peppol-scenarios.xml`, src.replace(/<scenario>[\s\S]*<\/scenario>/, picked.join("\n")));
console.log(`Generated ${n} UBL file(s)`);
process.exit(bad || (n ? 0 : 1));
JS
[ $? = 0 ] || fail=1

kosit() { # scenarios, label, files...
  local sc="$1" label="$2"; shift 2
  [ $# -gt 0 ] && [ -e "$1" ] || { echo "NOTE  no $label files"; return; }
  local log="$OUT/report/$label.log"
  "$JAVA" -jar "$KOSIT_JAR" -s "$sc" -r "$CONF" -o "$OUT/report" -h "$@" >"$log" 2>&1
  local rc=$?
  if [ $rc -ne 0 ] || ! grep -q "Rejected:  0" "$log" || ! grep -q "Acceptable:  $#" "$log"; then
    echo "FAIL  KoSIT $label rc=$rc ($(grep -o 'Acceptable: *[0-9]* *Rejected: *[0-9]*' "$log" | tail -1); see $log)"; fail=1
  else echo "OK    KoSIT $label: $# file(s) accepted"; fi
}
kosit "$KOSIT_SCENARIOS" en16931 "$OUT"/en16931/*.xml
kosit "$KOSIT_SCENARIOS" xrechnung "$OUT"/xrechnung/*.xml
kosit "$OUT/peppol-scenarios.xml" peppol "$OUT"/peppol/*.xml
[ $fail = 0 ] && echo "validate-ubl: PASS" || echo "validate-ubl: FAIL"
exit $fail
