#!/usr/bin/env bash
# Local validation of generated e-invoices with the real validators (no skipping: missing tools are failures).
#   MUSTANG_JAR=/path/Mustang-CLI-*.jar                      every fixture, factur-x-en16931 profile; xrechnung profile too where the fixture satisfies checkProfile(xrechnung)
#   KOSIT_JAR=/path/validator-*-standalone.jar  KOSIT_SCENARIOS=/path/scenarios.xml   xrechnung outputs only
#   JAVA=/path/to/java  (optional; defaults to `java` on PATH)
# Usage: scripts/validate-local.sh [outdir]        (runs `npm run build` first unless NO_BUILD=1)
set -u
cd "$(dirname "$0")/.."
OUT="${1:-out/validate-local}"
JAVA="${JAVA:-java}"
fail=0
for v in MUSTANG_JAR KOSIT_JAR KOSIT_SCENARIOS; do
  [ -n "${!v:-}" ] && [ -f "${!v}" ] || { echo "FAIL  $v not set or not a file"; fail=1; }
done
command -v "$JAVA" >/dev/null 2>&1 || [ -x "$JAVA" ] || { echo "FAIL  java not found (set JAVA)"; fail=1; }
[ $fail = 0 ] || exit 2
[ "${NO_BUILD:-0}" = 1 ] || npm run build --silent || { echo "FAIL  build"; exit 2; }
rm -rf "$OUT"; mkdir -p "$OUT"

# Generate: <fixture>.<profile>.xml; xrechnung only when checkProfile(inv,"xrechnung") has no errors.
node --input-type=module - "$OUT" <<'JS' || exit 2
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { check, checkProfile, writeCii } from "./dist/index.js";
const out = process.argv[2];
let bad = 0;
for (const f of readdirSync("test/fixtures").filter((x) => x.endsWith(".json"))) {
  const name = f.replace(/\.json$/, "");
  const inv = JSON.parse(readFileSync(`test/fixtures/${f}`, "utf8"));
  const errs = check(inv).filter((i) => i.severity === "error");
  if (errs.length) { console.log(`FAIL  check ${f}: ${errs.map((i) => i.rule).join(",")}`); bad = 1; continue; }
  writeFileSync(`${out}/${name}.factur-x-en16931.xml`, writeCii(inv, "factur-x-en16931"));
  if (checkProfile(inv, "xrechnung").every((i) => i.severity !== "error")) writeFileSync(`${out}/${name}.xrechnung.xml`, writeCii(inv, "xrechnung"));
  else console.log(`NOTE  ${f}: not XRechnung-capable, skipping xrechnung profile`);
}
process.exit(bad);
JS
[ $? = 0 ] || fail=1

for x in "$OUT"/*.xml; do
  [ -e "$x" ] || { echo "FAIL  nothing generated"; fail=1; break; }
  log="$x.mustang.log"
  "$JAVA" -jar "$MUSTANG_JAR" --action validate --source "$x" >"$log" 2>&1
  if grep -q 'status="invalid"' "$log" || ! grep -q 'status="valid"' "$log"; then echo "FAIL  Mustang $x (see $log)"; fail=1; else echo "OK    Mustang $x"; fi
  case "$x" in *.xrechnung.xml)
    klog="$x.kosit.log"
    "$JAVA" -jar "$KOSIT_JAR" -s "$KOSIT_SCENARIOS" -r "$(dirname "$KOSIT_SCENARIOS")" -o "$OUT/kosit" -h "$x" >"$klog" 2>&1
    rc=$?
    if [ $rc -ne 0 ] || ! grep -q "Acceptable:  1  Rejected:  0" "$klog"; then echo "FAIL  KoSIT $x rc=$rc (see $klog)"; fail=1; else echo "OK    KoSIT $x"; fi ;;
  esac
done
[ $fail = 0 ] && echo "validate-local: PASS" || echo "validate-local: FAIL"
exit $fail
