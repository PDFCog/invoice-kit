import { describe, it, expect } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdtempSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
describe.skipIf(!existsSync("dist/cli.js"))("cli (built)", () => {
  const run = (...a: string[]) => spawnSync("node", ["dist/cli.js", ...a], { encoding: "utf8" });
  it("check ok -> 0", () => expect(run("check", "test/fixtures/full.json").status).toBe(0));
  it("--version prints the package version", () => {
    const r = run("--version");
    expect(r.status).toBe(0);
    expect(r.stdout.trim()).toMatch(/^\d+\.\d+\.\d+$/);
  });
  it("usage -> 2", () => { expect(run().status).toBe(2); expect(run("nope").status).toBe(2); expect(run("write", "x.json").status).toBe(2); });
  it("check --profile applies the profile's rules", () => {
    expect(run("check", "test/fixtures/minimal.json").status).toBe(0);
    const r = run("check", "test/fixtures/minimal.json", "--profile", "xrechnung");
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("BR-DE-2");
    expect(run("check", "test/fixtures/full.json", "--profile", "xrechnung").status).toBe(0);
    expect(run("check", "test/fixtures/full.json", "--profile", "nope").status).toBe(2);
  });
  it("write refuses an invoice that breaks the profile's rules", () => {
    const o = join(mkdtempSync(join(tmpdir(), "ik-")), "o.xml");
    const r = run("write", "test/fixtures/minimal.json", "--profile", "xrechnung", "-o", o);
    expect(r.status).toBe(1);
    expect(existsSync(o)).toBe(false);
  });
  it("invalid -> 1", () => expect(run("check", "package.json").status).toBe(1));
  it("write produces XML", () => {
    const o = join(mkdtempSync(join(tmpdir(), "ik-")), "o.xml");
    expect(run("write", "test/fixtures/full.json", "--profile", "xrechnung", "-o", o).status).toBe(0);
    expect(readFileSync(o, "utf8")).toContain("CrossIndustryInvoice");
    const r = run("read", o);
    expect(r.status).toBe(0);
    expect(JSON.parse(r.stdout).number).toBe("RE-2026-0042");
  });
  it("write --profile xrechnung-ubl produces UBL that read understands; embed refuses a UBL profile", () => {
    const o = join(mkdtempSync(join(tmpdir(), "ik-")), "o.xml");
    expect(run("write", "test/fixtures/full.json", "--profile", "xrechnung-ubl", "-o", o).status).toBe(0);
    expect(readFileSync(o, "utf8")).toContain('<Invoice xmlns="urn:oasis:names:specification:ubl:schema:xsd:Invoice-2"');
    const r = run("read", o);
    expect(r.status).toBe(0);
    expect(JSON.parse(r.stdout).number).toBe("RE-2026-0042");
    expect(run("embed", "test/fixtures/base-pdfa3b.pdf", "test/fixtures/full.json", "--profile", "xrechnung-ubl", "-o", o + ".pdf").status).toBe(2);
  });
  describe("embed", () => {
    const tmp = mkdtempSync(join(tmpdir(), "ik-embed-"));
    const embed = (profile: string, ...extra: string[]) => {
      const o = join(tmp, `o-${profile}-${extra.length}.pdf`);
      const r = run("embed", "test/fixtures/base-pdfa3b.pdf", "test/fixtures/full.json", "--profile", profile, "-o", o, ...extra);
      return { r, o };
    };
    const meta = (o: string) => {
      const raw = readFileSync(o).toString("latin1");
      return { raw, name: /factur-x\.xml|xrechnung\.xml/.exec(raw)?.[0] };
    };
    it("xrechnung -> xrechnung.xml + XRECHNUNG", () => {
      const { r, o } = embed("xrechnung");
      expect(r.status).toBe(0);
      const { raw } = meta(o);
      expect(raw).toContain("xrechnung.xml");
      expect(raw).not.toContain("factur-x.xml</fx:DocumentFileName>");
      expect(raw).toContain("<fx:DocumentFileName>xrechnung.xml</fx:DocumentFileName>");
      expect(raw).toContain("<fx:ConformanceLevel>XRECHNUNG</fx:ConformanceLevel>");
      const back = run("read", o);
      expect(back.status).toBe(0);
      expect(JSON.parse(back.stdout).number).toBe("RE-2026-0042");
    });
    it.each(["factur-x-en16931", "zugferd-en16931"])("%s -> factur-x.xml + EN 16931", (p) => {
      const { r, o } = embed(p);
      expect(r.status).toBe(0);
      const { raw } = meta(o);
      expect(raw).toContain("<fx:DocumentFileName>factur-x.xml</fx:DocumentFileName>");
      expect(raw).toContain("<fx:ConformanceLevel>EN 16931</fx:ConformanceLevel>");
      expect(raw).not.toContain("xrechnung.xml");
    });
    it("refuses a base that is not PDF/A-3 unless --force-pdfa-claim", async () => {
      const { PDFDocument } = await import("pdf-lib");
      const d = await PDFDocument.create(); d.addPage();
      const plain = join(tmp, "plain.pdf");
      writeFileSync(plain, await d.save());
      const o = join(tmp, "plain-out.pdf");
      const bad = run("embed", plain, "test/fixtures/full.json", "--profile", "xrechnung", "-o", o);
      expect(bad.status).toBe(1);
      expect(bad.stderr).toMatch(/PDF\/A/);
      const ok = run("embed", plain, "test/fixtures/full.json", "--profile", "xrechnung", "-o", o, "--force-pdfa-claim");
      expect(ok.status).toBe(0);
    });
    it("unknown profile -> usage error 2", () => expect(embed("nope").r.status).toBe(2));
  });
});
