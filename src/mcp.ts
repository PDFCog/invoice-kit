/**
 * A Model Context Protocol server over stdin and stdout (`invoice-kit mcp`), so Claude, Cursor and other
 * agents can check, write and read e-invoices. Speaks the 2025-2026 stdio revisions; no extra dependencies.
 */
import { createInterface } from "node:readline";
import { readFileSync } from "node:fs";
import type { Readable, Writable } from "node:stream";
import { tools, runTool } from "./ai.js";

const MODERN = ["2026-07-28"];
const LEGACY = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
const VERSION_KEY = "io.modelcontextprotocol/protocolVersion";
const INSTRUCTIONS =
  "Use check_invoice to find what is wrong with an invoice before writing it, fix every error it names, then " +
  "write_invoice_xml (Factur-X, ZUGFeRD, XRechnung CII, or UBL: EN 16931, XRechnung UBL, Peppol BIS Billing) or embed_invoice_pdf. read_invoice reads e-invoices only; " +
  "plain PDFs and scans are read by the PDFCog MCP server at https://api.pdfcog.com/mcp (pdf_parse_document).";

const serverInfo = {
  name: "invoice-kit",
  version: (JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version: string }).version,
};
const meta = { "io.modelcontextprotocol/serverInfo": serverInfo };
const capabilities = { tools: {} };

type Message = { jsonrpc?: string; id?: unknown; method?: unknown; params?: Record<string, unknown>; result?: unknown; error?: unknown };
type Reply = Record<string, unknown> | undefined;

function failure(id: unknown, code: number, message: string, data?: unknown): Record<string, unknown> {
  return { jsonrpc: "2.0", id, error: { code, message, ...(data ? { data } : {}) } };
}

/** Answer one JSON-RPC message. Returns the reply, or undefined when none is due. */
export async function handle(message: unknown): Promise<Reply> {
  if (message === null || typeof message !== "object" || Array.isArray(message) || typeof (message as Message).method !== "string") {
    if (message && typeof message === "object" && ("result" in message || "error" in message)) return undefined;
    return failure((message as Message | null)?.id ?? null, -32600, "Invalid request");
  }
  const { id, method, params = {} } = message as Message & { method: string };
  if (id === undefined || id === null) return undefined; // a notification
  const reply = (result: Record<string, unknown>) => ({ jsonrpc: "2.0", id, result: { resultType: "complete", ...result, _meta: meta } });

  const requested = (params as { _meta?: Record<string, unknown> })._meta?.[VERSION_KEY];
  if (requested !== undefined && !MODERN.includes(requested as string)) {
    return failure(id, -32022, "Unsupported protocol version", { supported: MODERN, requested });
  }
  switch (method) {
    case "server/discover":
      return reply({ supportedVersions: MODERN, capabilities, instructions: INSTRUCTIONS, ttlMs: 3_600_000, cacheScope: "public" });
    case "initialize":
      return reply({
        protocolVersion: LEGACY.includes(params.protocolVersion as string) ? params.protocolVersion : LEGACY[0],
        capabilities,
        serverInfo,
        instructions: INSTRUCTIONS,
      });
    case "ping":
      return reply({});
    case "tools/list":
      return reply({ tools, ttlMs: 3_600_000, cacheScope: "public" });
    case "tools/call":
      return reply(await call(params as { name?: string; arguments?: unknown }));
    default:
      return failure(id, -32601, `Method not found: ${method}`);
  }
}

async function call({ name, arguments: args = {} }: { name?: string; arguments?: unknown }) {
  try {
    const result = await runTool(String(name), args);
    const verdict =
      result.valid === false
        ? `INVALID: ${(result.issues as { rule: string; message: string }[]).filter((i) => (i as { severity?: string }).severity === "error").map((i) => `${i.rule} (${i.message})`).join("; ")}.`
        : "OK.";
    return { content: [{ type: "text", text: `${verdict}\n${JSON.stringify(result)}` }], structuredContent: result, isError: false };
  } catch (error) {
    // The model can read this and try again, for example with a corrected path.
    return { content: [{ type: "text", text: (error as Error).message }], isError: true };
  }
}

/** Serve until the input closes. One JSON message per line, as the stdio transport requires. */
export function serve(input: Readable = process.stdin, output: Writable = process.stdout): Promise<void> {
  const pending = new Set<Promise<void>>();
  const lines = createInterface({ input, crlfDelay: Infinity });
  lines.on("line", (line) => {
    if (!line.trim()) return;
    let message: unknown;
    try {
      message = JSON.parse(line);
    } catch {
      output.write(`${JSON.stringify(failure(null, -32700, "Parse error"))}\n`);
      return;
    }
    const work: Promise<void> = handle(message)
      .catch(() => failure((message as Message | null)?.id ?? null, -32603, "Internal error"))
      .then((answer) => {
        if (answer) output.write(`${JSON.stringify(answer)}\n`);
        pending.delete(work);
      });
    pending.add(work);
  });
  return new Promise((done) => lines.on("close", () => void Promise.all(pending).then(() => done())));
}
