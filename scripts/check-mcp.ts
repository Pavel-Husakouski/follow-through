import { config } from 'dotenv';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import type { Tool } from '@modelcontextprotocol/sdk/types.js';
import { loadEnv } from '../src/config/env.js';

const __dirname = import.meta.dirname;
config({ path: path.resolve(__dirname, '../.env') });

const env = loadEnv(process.env);
const server = env.mcpConfig.filesystem;

const transport = new StdioClientTransport({
  command: server.command,
  args: server.args,
  stderr: 'pipe',
});

const client = new Client({ name: 'check', version: '1.0.0' }, { capabilities: {} });
await client.connect(transport);

const { tools } = await client.listTools();
console.log('Available tools:');
tools.forEach((t: Tool) => console.log(' -', t.name));

await client.close();
