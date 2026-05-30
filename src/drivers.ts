import {
    AgenticTask,
    CallAgent,
    CallModel,
    CallTool,
    RawToolResult,
    System,
    SystemResources,
    SystemResourcesInit,
} from './core';
import { Client } from '@modelcontextprotocol/sdk/client';
import { Logger } from './utils';
import { Env } from './config/env';
import type { Message, MessageCreateParamsNonStreaming } from '@anthropic-ai/sdk/resources';
import Anthropic from '@anthropic-ai/sdk';

export class Drivers implements SystemResources {
    mcp: Client;
    env: Env;
    logger: Logger;
    anthropic: Anthropic;

    constructor(args: SystemResourcesInit) {
        this.mcp = args.mcp;
        this.env = args.env;
        this.logger = args.logger;
        this.subTasks = args.subTasks;
        this.anthropic = new Anthropic();
    }

    subTasks: (caller: AgenticTask, name: string, parameters: Record<string, string>) => AgenticTask;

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

    async callAgent(call: CallAgent, system: System): Promise<RawToolResult> {
        const { agentName, parameters } = call;

        if (this.subTasks == null) {
            throw new Error('Sub-tasks are not supported in this system');
        }

        const subTask = this.subTasks(call.task, agentName, parameters);
        system.newTask(subTask);

        call.task.logger.log(`[spawn_agent] waiting ← ${agentName}`);
        const result = await subTask.result;
        call.task.logger.log(`[spawn_agent] done ← ${agentName}`);

        return { content: result };
    }
}
