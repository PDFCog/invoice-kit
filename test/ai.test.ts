import { describe, it, expect } from "vitest";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { anthropicTools, openaiTools, runTool, tools } from "../src/ai.js";
import { handle } from "../src/mcp.js";

const full = resolve("test/fixtures/full.json");
const minimal = resolve("test/fixtures/minimal.json");

describe("ai tools", () => {
  it("exports the same tools in every shape", () => {
    expect(tools.map((t) => t.name)).toEqual(["check_invoice", "write_invoice_xml", "read_invoice", "embed_invoice_pdf", "pdf_to_einvoice"]);
    expect(anthropicTools()[0]).toHaveProperty("input_schema");
    expect(openaiTools()[0]).toMatchObject({ type: "function", function: { name: "check_invoice" } });
  });
  it("check_invoice by object, by path and with a profile", async () => {
    const inv = JSON.parse(readFileSync(full, "utf8"));
    expect(await runTool("check_invoice", { invoice: inv })).toMatchObject({ valid: true });
    expect(await runTool("check_invoice", { path: minimal, profile: "xrechnung" })).toMatchObject({ valid: false });
  });
  it("write_invoice_xml then read_invoice round trips; refuses invalid input", async () => {
    const w = await runTool("write_invoice_xml", { path: full, profile: "xrechnung" });
    expect(w.xml).toContain("CrossIndustryInvoice");
    const r = await runTool("read_invoice", { base64: Buffer.from(w.xml as string).toString("base64") });
    expect(r).toMatchObject({ found: true, invoice: { number: "RE-2026-0042" } });
    const bad = await runTool("write_invoice_xml", { path: minimal, profile: "xrechnung" });
    expect(bad.valid).toBe(false);
    expect(bad.xml).toBeUndefined();
  });
  it("wrong arguments throw", async () => {
    await expect(runTool("nope", {})).rejects.toThrow(/unknown tool/);
    await expect(runTool("check_invoice", {})).rejects.toThrow(/give invoice or path/);
    await expect(runTool("check_invoice", { path: "relative.json" })).rejects.toThrow(/absolute/);
    await expect(runTool("write_invoice_xml", { path: full, profile: "x" })).rejects.toThrow(/profile/);
  });
  it("embed_invoice_pdf never overwrites", async () => {
    const out = join(mkdtempSync(join(tmpdir(), "ik-ai-")), "o.pdf");
    writeFileSync(out, "x");
    await expect(runTool("embed_invoice_pdf", { pdfPath: resolve("invoice.pdf"), invoicePath: full, profile: "xrechnung", outputPath: out })).rejects.toThrow(/already exists/);
    await expect(runTool("embed_invoice_pdf", { pdfPath: out, invoicePath: full, profile: "xrechnung", outputPath: out })).rejects.toThrow(/differ/);
  });
});

describe("mcp handler", () => {
  it("discovers, lists and calls", async () => {
    expect((await handle({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18" } }))?.result).toMatchObject({ protocolVersion: "2025-06-18", serverInfo: { name: "invoice-kit" } });
    expect(await handle({ jsonrpc: "2.0", method: "notifications/initialized" })).toBeUndefined();
    const list = (await handle({ jsonrpc: "2.0", id: 2, method: "tools/list" }))?.result as { tools: unknown[] };
    expect(list.tools).toHaveLength(5);
    const call = (await handle({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "check_invoice", arguments: { path: minimal, profile: "xrechnung" } } }))?.result as { isError: boolean; content: { text: string }[] };
    expect(call.isError).toBe(false);
    expect(call.content[0]!.text).toMatch(/^INVALID: .*BR-DE-2/);
    const bad = (await handle({ jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "check_invoice", arguments: {} } }))?.result as { isError: boolean };
    expect(bad.isError).toBe(true);
    expect((await handle({ jsonrpc: "2.0", id: 5, method: "nope" }))?.error).toMatchObject({ code: -32601 });
  });
});

describe.skipIf(!existsSync("dist/cli.js"))("invoice-kit mcp (built, stdio)", () => {
  it("answers over stdin and stdout", async () => {
    const child = spawn("node", ["dist/cli.js", "mcp"]);
    let out = "";
    child.stdout.on("data", (d) => (out += d));
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" })}\nnot json\n`);
    child.stdin.end();
    await new Promise((r) => child.on("close", r));
    const lines = out.trim().split("\n").map((l) => JSON.parse(l));
    expect(lines).toHaveLength(2);
    expect(lines.find((l) => l.id === 1).result.tools).toHaveLength(5);
    expect(lines.find((l) => l.id === null).error.code).toBe(-32700);
  });
});
