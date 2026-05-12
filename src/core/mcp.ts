import { ServerConfig } from '../config/env';
import { Client } from '@modelcontextprotocol/sdk/client';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio';

export async function mcpConnect(config: ServerConfig) {
    const transport = new StdioClientTransport({ command: config.command, args: config.args, stderr: 'pipe' });
    const client = new Client({ name: 'runner', version: '1.0.0' }, { capabilities: {} });
    await client.connect(transport);

    const { tools } = await client.listTools();

    return {
        client,
        tools,
    };
}
