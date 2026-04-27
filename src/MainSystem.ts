import Anthropic from '@anthropic-ai/sdk';
import { setTimeout } from 'timers/promises';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { Tool as McpTool } from '@modelcontextprotocol/sdk/types.js';
import { ContentBlockParam, Message, MessageParam, ToolUseBlock } from '@anthropic-ai/sdk/resources.js';
import { CallModel, CallTool } from './Calls';
import { SystemCall } from './core/SystemCall';
import { System } from './core/System';
import { Task } from './core/Task';
import { doNothing } from './utils';
import { Env } from './config/env';

export interface SystemResources {
    mcp: Client;
    anthropic: Anthropic;
    tools: McpTool[];
    subTasks?: (name: string, parameters: Record<string, string>) => Task;
    env: Env;
}

export class MainSystem extends System {
    private resources: SystemResources;
    private constructor(resources: SystemResources) {
        super();

        this.resources = resources;
    }

    static run(resources: SystemResources, initialTasks: Task[]) {
        const system = new MainSystem(resources);

        return system.run(initialTasks);
    }

    protected async onLoopEnd(): Promise<void> {
        await setTimeout(this.resources.env.safetyNetDelayMs);
    }

    protected async onCall(call: SystemCall): Promise<any> {
        if (CallTool.isIt(call)) {
            const response = await this.callTool(call);

            doNothing();

            return response;
        } else if (CallModel.isIt(call)) {
            const response = await this.callModel(call as any);

            doNothing();

            return response;
        }

        throw new Error(`Unknown system call: ${call.constructor.name}`);
    }

    protected async callModel(call: CallModel): Promise<Message> {
        const stream = this.resources.anthropic.messages.stream(call.message);
        stream.on('text', (text: string) => process.stdout.write(text));
        return stream.finalMessage();
    }

    protected async callTool(call: CallTool): Promise<Array<ContentBlockParam>> {
        const results: MessageParam['content'] = [];

        for (const block of call.message.content) {
            if (block.type !== 'tool_use') {
                continue;
            }

            const toolBlock = block as ToolUseBlock;
            console.log(`[tool] ${toolBlock.name}`, toolBlock.input);

            let content: string;
            try {
                if (this.isSpawnAgent(toolBlock)) {
                    const result = await this.spawnAgent(toolBlock.input as Record<string, unknown>);

                    content = JSON.stringify(result);
                } else {
                    const result = await this.resources.mcp.callTool({
                        name: toolBlock.name,
                        arguments: toolBlock.input as Record<string, unknown>,
                    });

                    content = JSON.stringify(result.content);
                }
            } catch (err) {
                console.error(`[tool error] ${toolBlock.name}:`, err);

                content = JSON.stringify({ error: String(err) });
            }

            results.push({
                type: 'tool_result',
                tool_use_id: toolBlock.id,
                content,
            });
        }

        return results;
    }

    private isSpawnAgent(toolBlock: ToolUseBlock): boolean {
        return toolBlock.name === this.resources.env.builtInTools.spawnAgent.name;
    }

    private async spawnAgent(input: Record<string, unknown>): Promise<unknown> {
        const agentName = input['agent'] as string;
        const parameters = (input['parameters'] ?? {}) as Record<string, string>;

        if (this.resources.subTasks == null) {
            throw new Error('Sub-tasks are not supported in this system');
        }

        this.newTask(this.resources.subTasks(agentName, parameters));

        console.log(`[spawn_agent] done ← ${agentName}`);

        return { ok: true, agent: agentName };
    }
}
