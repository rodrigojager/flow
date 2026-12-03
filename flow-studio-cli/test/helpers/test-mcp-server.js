'use strict';

/**
 * A stdio MCP server for tests, built on the low-level SDK server. Tools:
 * - `echo` ({ text, times? }): text result `text` repeated `times` times, joined by spaces;
 * - `sum` ({ a, b }): structured result `{ sum }` of the two numbers (strings are parsed);
 * - `env` ({ name }): text result with the value of env variable `name` (or "unset");
 * - `fail` ({}): an `isError` result.
 * Each start appends one line to the file named by TEST_MCP_STARTS (when set), so tests can count server starts.
 */
const fs = require('node:fs');
const { Server } = require('@modelcontextprotocol/sdk/server/index.js');
const { StdioServerTransport } = require('@modelcontextprotocol/sdk/server/stdio.js');
const { CallToolRequestSchema, ListToolsRequestSchema } = require('@modelcontextprotocol/sdk/types.js');

if (process.env.TEST_MCP_STARTS) fs.appendFileSync(process.env.TEST_MCP_STARTS, `${process.pid}\n`);

const TOOLS = [
    { name: 'echo', description: 'Repeats a text', inputSchema: { type: 'object', properties: { text: { type: 'string' }, times: { type: 'string' } }, required: ['text'] } },
    { name: 'sum', description: 'Adds two numbers', inputSchema: { type: 'object', properties: { a: { type: 'string' }, b: { type: 'string' } }, required: ['a', 'b'] } },
    { name: 'env', description: 'Reads an env variable', inputSchema: { type: 'object', properties: { name: { type: 'string' } }, required: ['name'] } },
    { name: 'fail', description: 'Always fails', inputSchema: { type: 'object', properties: {} } }
];

const server = new Server({ name: 'flow-test-mcp', version: '1.0.0' }, { capabilities: { tools: {} } });

server.setRequestHandler(ListToolsRequestSchema, async () => ({ tools: TOOLS }));

server.setRequestHandler(CallToolRequestSchema, async request => {
    const args = request.params.arguments || {};
    switch (request.params.name) {
        case 'echo': {
            const times = Number(args.times || 1);
            return { content: [{ type: 'text', text: Array.from({ length: times }, () => String(args.text)).join(' ') }] };
        }
        case 'sum':
            return { content: [{ type: 'text', text: 'ok' }], structuredContent: { sum: Number(args.a) + Number(args.b) } };
        case 'env':
            return { content: [{ type: 'text', text: process.env[String(args.name)] || 'unset' }] };
        case 'fail':
            return { isError: true, content: [{ type: 'text', text: 'the test tool failed on purpose' }] };
        default:
            return { isError: true, content: [{ type: 'text', text: `unknown tool ${request.params.name}` }] };
    }
});

server.connect(new StdioServerTransport()).catch(error => {
    process.stderr.write(`${error && error.stack || error}\n`);
    process.exit(1);
});
