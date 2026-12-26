// Mustang and this kit must agree on the half-cent VAT cases: run scripts/validate-local.sh first (it writes out/validate-local), with MUSTANG_JAR set.
// For each case: exact totals (both accept), the tax one cent low with the grand total following (BR-CO-17 tolerance: both accept), the grand total
// one cent off and the tax alone one cent off (both refuse). Prints one line per variant and exits 1 on a disagreement.
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { check, readCii } from "../dist/index.js";
mkdirSync(new URL("../out/agree", import.meta.url), { recursive: true });
const cases = { "halfcent-vat-64-50-at-7": ["4.52", "69.02", "4.51", "69.01"], "halfcent-vat-42-50-at-19": ["8.08", "50.58", "8.07", "50.57"], "halfcent-vat-21-50-at-21": ["4.52", "26.02", "4.51", "26.01"], "halfcent-vat-73-at-5-5": ["4.02", "77.02", "4.01", "77.01"] };
const mustang = (f) => { try { const o = execFileSync(process.env.JAVA || "java", ["-jar", process.env.MUSTANG_JAR, "--action", "validate", "--source", f], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }); return /status="valid"/.test(o) && !/status="invalid"/.test(o); } catch (e) { return false; } };
const kit = (xml) => { const inv = readCii(xml); return check(inv).filter((i) => i.severity === "error" && i.rule !== "BR-6" && !/^BR-(S-02|CO-26|9|11|7)/.test(i.rule)).map((i) => i.rule); };
let bad = 0;
for (const [name, [tax, grand, tax1, grand1]] of Object.entries(cases)) {
  const xml = readFileSync(new URL(`../out/validate-local/${name}.factur-x-en16931.xml`, import.meta.url), "utf8");
  const variants = {
    exact: xml,
    "tax one cent low, grand follows": xml.split(`>${tax}<`).join(`>${tax1}<`).split(`>${grand}<`).join(`>${grand1}<`),
    "grand one cent off": xml.split(`>${grand}<`).join(`>${(Number(grand) + 0.01).toFixed(2)}<`),
    "tax one cent low only": xml.split(`>${tax}<`).join(`>${tax1}<`),
  };
  for (const [v, x] of Object.entries(variants)) { const f = new URL(`../out/agree/${name}-${v.replace(/\W+/g, "_")}.xml`, import.meta.url).pathname; writeFileSync(f, x); const m = mustang(f); const k = kit(x); console.log(`${name} | ${v} | Mustang ${m ? "valid" : "invalid"} | kit ${k.length ? "refuses " + k.join(",") : "accepts"}`); if (m !== (k.length === 0)) bad = 1; }
}

process.exit(bad);
