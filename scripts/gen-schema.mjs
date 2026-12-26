#!/usr/bin/env node
// Hand-written JSON Schema (draft 2020-12) mirroring src/model.ts -> schema/invoice.schema.json.
// Keep in sync with model.ts; test/schema.test.ts guards the fixtures. `--check` fails if the file is stale.
import { writeFileSync, readFileSync, mkdirSync, existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const outFile = resolve(root, "schema/invoice.schema.json");
const date = { type: "string", pattern: "^\\d{4}-\\d{2}-\\d{2}$" };
const amount = { type: "number" };

const party = {
  type: "object",
  additionalProperties: false,
  required: ["name", "address"],
  properties: {
    name: { type: "string", minLength: 1 },
    vatId: { type: "string" },
    taxRegistration: { type: "string" },
    address: {
      type: "object", additionalProperties: false, required: ["country"],
      properties: {
        street: { type: "string" }, city: { type: "string" }, postalCode: { type: "string" },
        country: { type: "string", pattern: "^[A-Z]{2}$", description: "ISO 3166-1 alpha-2" },
      },
    },
    email: { type: "string" },
    legalId: { type: "string" },
    contact: {
      type: "object", additionalProperties: false,
      description: "BG-6 seller contact / BG-9 buyer contact; seller contact is required for XRechnung",
      properties: { name: { type: "string" }, phone: { type: "string" }, email: { type: "string" } },
    },
    electronicAddress: {
      type: "object", additionalProperties: false, required: ["id", "scheme"],
      description: "BT-34 / BT-49 endpoint id + EAS scheme; required for XRechnung",
      properties: { id: { type: "string", minLength: 1 }, scheme: { type: "string", minLength: 1 } },
    },
  },
};
const line = {
  type: "object", additionalProperties: false,
  required: ["id", "name", "quantity", "unitPrice", "vatCategory", "vatRate"],
  properties: {
    id: { type: "string", minLength: 1 },
    name: { type: "string", minLength: 1 },
    quantity: amount,
    unitCode: { type: "string", description: "UN/ECE Rec 20, default C62" },
    unitPrice: { ...amount, description: "net" },
    vatCategory: { enum: ["S", "Z", "E", "AE", "K", "G", "O"] },
    vatRate: { ...amount, minimum: 0, description: "percent" },
    lineNet: { ...amount, description: "derived if absent" },
    exemptionReason: { type: "string", description: "BT-120; needed for E, AE, K, G, O unless a code is given" },
    exemptionReasonCode: { type: "string", description: "BT-121, e.g. VATEX-EU-IC" },
  },
};
const schema = {
  $schema: "https://json-schema.org/draft/2020-12/schema",
  $id: "https://invoice-kit.local/schema/invoice.schema.json",
  title: "Invoice",
  type: "object",
  additionalProperties: false,
  required: ["number", "issueDate", "currency", "seller", "buyer", "lines"],
  properties: {
    number: { type: "string", minLength: 1 },
    issueDate: { ...date, description: "YYYY-MM-DD" },
    dueDate: date,
    deliveryDate: { ...date, description: "BT-72; defaults to issueDate when written" },
    deliveryCountry: { type: "string", pattern: "^[A-Z]{2}$", description: "BT-80; required for category K" },
    deliveryCity: { type: "string", description: "BT-77; XRechnung requires it with deliveryCountry" },
    deliveryPostalCode: { type: "string", description: "BT-78; XRechnung requires it with deliveryCountry" },
    typeCode: { anyOf: [{ type: "string" }, { type: "number" }], description: "UNTDID 1001 document type code (380 invoice, 381 credit note, 384, 389, 326, 383 ... any code of the EN 16931 list); missing, null or empty is 380" },
    currency: { type: "string", pattern: "^[A-Z]{3}$", description: "ISO 4217" },
    buyerReference: { type: "string" },
    seller: party,
    buyer: party,
    lines: { type: "array", minItems: 1, items: line },
    paymentMeans: {
      type: "object", additionalProperties: false, required: ["code"],
      properties: { code: { type: "string" }, iban: { type: "string" }, bic: { type: "string" } },
    },
    totals: {
      type: "object", additionalProperties: false,
      required: ["lineNet", "taxBasis", "taxTotal", "grandTotal"],
      properties: {
        lineNet: amount, taxBasis: amount, taxTotal: amount, grandTotal: amount, due: amount,
        rows: {
          type: "array",
          description: "Optional. The VAT breakdown rows you computed: written as they are when each is the exact tax of its row rounded down or up to the cent and they add up to taxTotal.",
          items: {
            type: "object", additionalProperties: false, required: ["category", "rate", "basis", "tax"],
            properties: { category: { enum: ["S", "Z", "E", "AE", "K", "G", "O"] }, rate: amount, basis: amount, tax: amount, exemptionReason: { type: "string" }, exemptionReasonCode: { type: "string" } },
          },
        },
      },
    },
  },
};

const text = JSON.stringify(schema, null, 2) + "\n";
if (process.argv.includes("--check")) {
  const cur = existsSync(outFile) ? readFileSync(outFile, "utf8") : "";
  if (cur !== text) { console.error("schema/invoice.schema.json is stale; run npm run schema"); process.exit(1); }
} else {
  mkdirSync(dirname(outFile), { recursive: true });
  writeFileSync(outFile, text);
  console.log("wrote", outFile);
}
