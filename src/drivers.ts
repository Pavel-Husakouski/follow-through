import { CallModel, CallTool, RawToolResult, System, SystemResources } from './core';
import { Client } from '@modelcontextprotocol/sdk/client';
import { Env } from './config/env';
import type { Message, MessageCreateParamsNonStreaming } from '@anthropic-ai/sdk/resources';
import Anthropic from '@anthropic-ai/sdk';

export class Drivers implements SystemResources {
    readonly env: Env;
    private readonly mcp: Client;
    private readonly anthropic: Anthropic;

    private constructor(env: Env, mcp: Client) {
        this.env = env;
        this.mcp = mcp;
        this.anthropic = new Anthropic();
    }

    static from(env: Env, mcp: Client): Drivers {
        return new Drivers(env, mcp);
    }

    close(): Promise<void> {
        return this.mcp.close();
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
            const result = await this.mcp.callTool({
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
