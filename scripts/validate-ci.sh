#!/usr/bin/env bash
# Validate generated e-invoice artifacts with external validators.
#   Mustang CLI  (XML + PDF)   : MUSTANG_JAR=/path/Mustang-CLI.jar   (needs java)
#   veraPDF      (PDF/A-3)     : VERAPDF=/path/verapdf               (or `verapdf` on PATH)
#   KoSIT        (XRechnung XML): KOSIT_JAR=/path/validator-*-standalone.jar KOSIT_SCENARIOS=/path/<config dir>/scenarios.xml
#                                 (the config dir containing scenarios.xml is passed as -r repository)
# Tools that are absent are SKIPPED with a message, unless STRICT=1 (set in CI) which makes that a failure.
# Inputs: fixtures test/fixtures/*.json -> XML via dist/cli.js (profiles in $PROFILES), and
#         PDFs test/fixtures/*.pdf -> embedded via `embed` and validated too.
# Usage: scripts/validate-ci.sh [outdir]   (run `npm run build` first)
set -u
cd "$(dirname "$0")/.."
OUT="${1:-out/validate}"
PROFILES="${PROFILES:-factur-x-en16931 xrechnung}"
STRICT="${STRICT:-0}"
CLI="node dist/cli.js"
mkdir -p "$OUT"
fail=0; ran=0

skip() { # tool, reason
  echo "SKIP  $1: $2"
  if [ "$STRICT" = "1" ]; then echo "FAIL  $1 required (STRICT=1)"; fail=1; fi
}

[ -f dist/cli.js ] || { echo "dist/cli.js missing; run 'npm run build' first" >&2; exit 2; }

# ---- 1. generate artifacts -------------------------------------------------
xmls=(); pdfs=()
for j in test/fixtures/*.json; do
  [ -e "$j" ] || continue
  base="$(basename "$j" .json)"
  for p in $PROFILES; do
    # Fixtures that are EN 16931-only (lack data XRechnung requires) skip the xrechnung profile.
    if [ "$p" = xrechnung ]; then case " ${XRECHNUNG_SKIP:-minimal intra-community} " in *" $base "*) continue ;; esac; fi
    x="$OUT/$base.$p.xml"
    if $CLI write "$j" --profile "$p" -o "$x"; then xmls+=("$x"); else echo "FAIL  generate $x"; fail=1; fi
    for pdf in test/fixtures/*.pdf; do
      [ -e "$pdf" ] || continue
      o="$OUT/$base.$(basename "$pdf" .pdf).$p.pdf"
      if $CLI embed "$pdf" "$j" --profile "$p" -o "$o"; then pdfs+=("$o"); else echo "FAIL  generate $o"; fail=1; fi
    done
  done
done
echo "Generated ${#xmls[@]} XML and ${#pdfs[@]} PDF file(s) in $OUT"
if [ ${#xmls[@]} -eq 0 ] && [ ${#pdfs[@]} -eq 0 ]; then
  echo "FAIL  nothing was generated"; exit 1
fi

have_java=1; command -v java >/dev/null 2>&1 || have_java=0

# ---- 2. Mustang ---------------------------------------------------------------
if [ -z "${MUSTANG_JAR:-}" ] || [ ! -f "${MUSTANG_JAR:-}" ]; then skip Mustang "MUSTANG_JAR not set/found"
elif [ $have_java = 0 ]; then skip Mustang "java not found"
else
  for f in "${xmls[@]}" "${pdfs[@]}"; do
    ran=1
    log="$f.mustang.log"
    java -jar "$MUSTANG_JAR" --action validate --source "$f" >"$log" 2>&1
    # Mustang prints <summary status="valid|invalid"/>; exit code alone is unreliable across versions.
    if grep -q 'status="invalid"' "$log" || ! grep -q 'status="valid"' "$log"; then echo "FAIL  Mustang $f (see $log)"; fail=1
    else echo "OK    Mustang $f"; fi
  done
fi

# ---- 3. veraPDF ---------------------------------------------------------------
VP="${VERAPDF:-$(command -v verapdf || true)}"
if [ -z "$VP" ] || [ ! -x "$VP" ]; then skip veraPDF "VERAPDF not set and verapdf not on PATH"
elif [ ${#pdfs[@]} -eq 0 ]; then echo "SKIP  veraPDF: no PDFs generated (add test/fixtures/*.pdf)"
else
  for f in "${pdfs[@]}"; do
    ran=1
    "$VP" --flavour 3b --format text "$f" >"$f.verapdf.log" 2>&1
    if [ $? -ne 0 ] || grep -q '^FAIL' "$f.verapdf.log"; then echo "FAIL  veraPDF $f (see $f.verapdf.log)"; fail=1
    else echo "OK    veraPDF $f"; fi
  done
fi

# ---- 4. KoSIT -----------------------------------------------------------------
# Correct CLI form:  java -jar validator.jar -s scenarios.xml -r <config dir containing scenarios.xml> -o <outdir> <file>
# (-h would write an HTML report, it is not "help"). Exit code 0 = accepted, 1 = rejected; we also require the
# report to say <rep:accept>, so a crash that happens to exit 0 cannot pass.
if [ -z "${KOSIT_JAR:-}" ] || [ ! -f "${KOSIT_JAR:-}" ] || [ -z "${KOSIT_SCENARIOS:-}" ] || [ ! -f "${KOSIT_SCENARIOS:-}" ]; then
  skip KoSIT "KOSIT_JAR / KOSIT_SCENARIOS not set/found"
elif [ $have_java = 0 ]; then skip KoSIT "java not found"
else
  KOSIT_REPO="$(cd "$(dirname "$KOSIT_SCENARIOS")" && pwd)"
  mkdir -p "$OUT/kosit"
  for f in "${xmls[@]}"; do
    case "$f" in *.xrechnung.xml) ;; *) continue ;; esac   # KoSIT config validates XRechnung only
    ran=1
    rep="$OUT/kosit/$(basename "$f" .xml)-report.xml"
    rm -f "$rep"
    java -jar "$KOSIT_JAR" -s "$KOSIT_SCENARIOS" -r "$KOSIT_REPO" -o "$OUT/kosit" "$f" >"$f.kosit.log" 2>&1
    rc=$?
    if [ $rc -ne 0 ] || [ ! -f "$rep" ] || ! grep -q '<rep:accept' "$rep"; then echo "FAIL  KoSIT $f rc=$rc (see $f.kosit.log, $rep)"; fail=1; else echo "OK    KoSIT $f"; fi
  done
fi

[ $ran = 0 ] && echo "NOTE  no external validator ran"
[ $fail = 0 ] && echo "validate-ci: PASS" || echo "validate-ci: FAIL"
exit $fail
