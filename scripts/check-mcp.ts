import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import type { Tool } from '@modelcontextprotocol/sdk/types.js';
import { readFileSync } from 'fs';

interface ServerConfig {
  name: string;
  command: string;
  args: string[];
}

interface McpServersConfig {
  filesystem: ServerConfig;
}

const config: McpServersConfig = JSON.parse(readFileSync('./config/mcp-servers.json', { encoding: 'utf8' }));
const server = config.filesystem;

const transport = new StdioClientTransport({
  command: server.command,
  args: server.args,
});

const client = new Client({ name: 'check', version: '1.0.0' }, { capabilities: {} });
await client.connect(transport);

const { tools } = await client.listTools();
console.log('Available tools:');
tools.forEach((t: Tool) => console.log(' -', t.name));

await client.close();

