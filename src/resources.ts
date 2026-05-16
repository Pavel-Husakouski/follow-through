import type {
    AgenticTask,
    CallAgent,
    CallModel,
    CallTool,
    Driver,
    RawToolResult,
    System,
    SystemResources,
    SystemResourcesInit,
} from './core';
import { Client } from '@modelcontextprotocol/sdk/client';
import { Tool } from '@modelcontextprotocol/sdk/types';
import { Logger } from './utils';
import { Env } from './config/env';

export class Resources implements SystemResources {
    mcp: Client;
    tools: Tool[];
    env: Env;
    logger: Logger;

    constructor(args: SystemResourcesInit) {
        this.mcp = args.mcp;
        this.tools = args.tools;
        this.env = args.env;
        this.logger = args.logger;
        this.subTasks = args.subTasks;
    }

    subTasks: (name: string, parameters: Record<string, string>) => AgenticTask;

    async callModel(call: CallModel, system: System): Promise<unknown> {
        const driver = call.task.driver;

        return driver.callModel(call);
    }

    async callTool(call: CallTool, system: System): Promise<RawToolResult> {
        this.logger.log(`[tool] ${call.name}`);

        try {
            const result = await this.mcp.callTool({
                name: call.name,
                arguments: call.args,
            });

            return { call, content: result.content };
        } catch (err) {
            this.logger.error(`[tool error] ${call.name}:`, err);

            return { call, content: { error: String(err) } };
        }
    }

    async callAgent(call: CallAgent, system: System): Promise<RawToolResult> {
        const { agentName, parameters } = call;

        if (this.subTasks == null) {
            throw new Error('Sub-tasks are not supported in this system');
        }

        const subTask = this.subTasks(agentName, parameters);
        system.newTask(subTask);

        this.logger.log(`[spawn_agent] waiting ← ${agentName}`);
        const result = await subTask.result;
        this.logger.log(`[spawn_agent] done ← ${agentName}`);

        return { call, content: result };
    }
}
