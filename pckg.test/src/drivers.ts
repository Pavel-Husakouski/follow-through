import type { CallModel, CallTool, RawToolResult, SystemResources } from '@beeff/follow-through';
import type { System } from '@beeff/follow-through';
import type { ProviderTask } from '@beeff/follow-through';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import type { ChatCompletion, ChatCompletionCreateParamsNonStreaming } from 'openai/resources/chat';
import type { Env, ServerConfig } from './config/env.js';

export class Drivers implements SystemResources {
    readonly env: Env;
    private readonly mcpClient: Client;

    private constructor(env: Env, mcp: Client) {
        this.env = env;
        this.mcpClient = mcp;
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

    async callModel(call: CallModel, _system: System): Promise<ChatCompletion> {
        const message = call.message as ChatCompletionCreateParamsNonStreaming;

        call.task.logger.hidden(`[callModel] ${call.task.name} ${JSON.stringify(message, null, 2)}`);

        const task = call.task as ProviderTask;
        const { apiKey, baseUrl } = task.slotConfig;

        const response = await fetch(`${baseUrl}/chat/completions`, {
            method: 'POST',
            headers: {
                'content-type': 'application/json',
                authorization: `Bearer ${apiKey}`,
            },
            body: JSON.stringify(message),
        });

        if (!response.ok) {
            const body = await response.text();
            throw new Error(`Model call failed (${response.status}): ${body}`);
        }

        const completion = (await response.json()) as ChatCompletion;

        call.task.logger.hidden(`[response] ${JSON.stringify(completion, null, 2)}`);

        return completion;
    }

    async callTool(call: CallTool, _system: System): Promise<RawToolResult> {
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
