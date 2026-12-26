// Drives `invoice-kit mcp` with the official MCP SDK client. Copy this file to a folder where the SDK is installed (ESM
// resolves packages from the script folder), then: npm i @modelcontextprotocol/sdk && node mcp-sdk-check.mjs /path/to/invoice-kit
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { resolve } from 'node:path';

const root = resolve(process.argv[2] ?? '.');
const client = new Client({ name: 'invoice-kit-check', version: '1.0.0' });
await client.connect(new StdioClientTransport({ command: 'node', args: [resolve(root, 'dist/cli.js'), 'mcp'] }));
const { tools } = await client.listTools();
const names = tools.map((t) => t.name).sort();
console.log('tools:', names.join(', '));
const bad = await client.callTool({ name: 'check_invoice', arguments: { path: resolve(root, 'test/fixtures/minimal.json'), profile: 'xrechnung' } });
const good = await client.callTool({ name: 'write_invoice_xml', arguments: { path: resolve(root, 'test/fixtures/full.json'), profile: 'xrechnung' } });
const err = await client.callTool({ name: 'check_invoice', arguments: {} });
const fail = [];
if (names.length !== 4) fail.push('expected 4 tools');
if (bad.structuredContent?.valid !== false) fail.push('minimal+xrechnung should be invalid');
if (!good.structuredContent?.xml?.includes('CrossIndustryInvoice')) fail.push('write_invoice_xml gave no XML');
if (!err.isError) fail.push('missing args should be isError');
await client.close();
if (fail.length) { console.error('FAIL', fail); process.exit(1); }
console.log('OK: official SDK client listed, called and got errors as expected');
