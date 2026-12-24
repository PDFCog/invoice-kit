import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { Ajv2020 } from "ajv/dist/2020.js";
import { check, checkProfile, type Invoice } from "../src/index.js";

const schema = JSON.parse(readFileSync("schema/invoice.schema.json", "utf8"));
const validate = new Ajv2020({ allErrors: true, strict: true }).compile(schema);
const dir = "test/fixtures";
const fixtures = readdirSync(dir).filter((f) => f.endsWith(".json"));

describe("invoice JSON Schema", () => {
  it("has fixtures", () => expect(fixtures.length).toBeGreaterThan(0));
  for (const f of fixtures) {
    const inv = JSON.parse(readFileSync(`${dir}/${f}`, "utf8"));
    it(`${f} validates against schema`, () => {
      expect(validate(inv), JSON.stringify(validate.errors)).toBe(true);
    });
    it(`${f} passes check()`, () => expect(check(inv as Invoice).filter((i) => i.severity === "error")).toEqual([]));
  }
  it("full.json and xrechnung.json are valid XRechnung inputs", () => {
    for (const f of ["full.json", "xrechnung.json"]) {
      const inv = JSON.parse(readFileSync(`${dir}/${f}`, "utf8"));
      expect(checkProfile(inv as Invoice, "xrechnung").filter((i) => i.severity === "error"), f).toEqual([]);
    }
  });
  it("rejects bad documents", () => {
    expect(validate({ number: "x" })).toBe(false);
    const bad = JSON.parse(readFileSync(`${dir}/minimal.json`, "utf8"));
    bad.lines[0].vatCategory = "X";
    expect(validate(bad)).toBe(false);
    bad.lines[0].vatCategory = "S"; bad.issueDate = "15/01/2026";
    expect(validate(bad)).toBe(false);
  });
});
