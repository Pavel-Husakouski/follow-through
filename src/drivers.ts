import { CallModel, CallTool, RawToolResult, System, SystemResources } from './core';
import { Client } from '@modelcontextprotocol/sdk/client';
import { Env, ServerConfig } from './config/env';
import type { Message, MessageCreateParamsNonStreaming } from '@anthropic-ai/sdk/resources';
import Anthropic from '@anthropic-ai/sdk';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio';

export class Drivers implements SystemResources {
    readonly env: Env;
    private readonly mcpClient: Client;
    private readonly anthropic: Anthropic;

    private constructor(env: Env, mcp: Client) {
        this.env = env;
        this.mcpClient = mcp;
        this.anthropic = new Anthropic();
    }

    static async mcpConnect(config: ServerConfig) {
        const transport = new StdioClientTransport({ command: config.command, args: config.args, stderr: 'pipe' });
        const client = new Client({ name: 'runner', version: '1.0.0' }, { capabilities: {} });
        await client.connect(transport);

        const { tools } = await client.listTools();

        return {
            client,
            tools,
        };
    }

    static from(env: Env, mcp: Client): Drivers {
        return new Drivers(env, mcp);
    }

    close(): Promise<void> {
        return this.mcpClient.close();
    }

    async callModel(call: CallModel, system: System): Promise<Message> {
        const message: MessageCreateParamsNonStreaming = call.message;

        call.task.logger.hidden(`[callModel] ${call.task.name} ${JSON.stringify(message, null, 2)}`);

        const stream = this.anthropic.messages.stream(message);

        stream.on('message', (message) => {
            call.task.logger.hidden(`[stream] ${JSON.stringify(message, null, 2)}`);
        });

        return stream.finalMessage();
    }

    async callTool(call: CallTool, system: System): Promise<RawToolResult> {
        call.task.logger.log(`[tool] ${call.name}`);

        try {
            const result = await this.mcpClient.callTool({
                name: call.name,
                arguments: call.args,
            });

            return { content: result.content };
        } catch (err) {
            call.task.logger.error(`[tool error] ${call.name}:`, err);

            return { content: { error: String(err) } };
        }
    }
}
