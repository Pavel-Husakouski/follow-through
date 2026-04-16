import Anthropic from '@anthropic-ai/sdk';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StepByStep } from './core/StepByStep';
import { ContentBlockParam, Message, MessageParam, ToolUseBlock } from '@anthropic-ai/sdk/resources.js';
import { CallModel, CallTool } from './SystemCall';
import { SystemCall } from './core/SystemCall';
import { System } from './core/System';

export interface SystemResources {
    mcp: Client;
    anthropic: Anthropic;
}

export class MainSystem extends System {
    private anthropic;
    private mcp;

    private constructor(resources: SystemResources) {
        super();
        this.mcp = resources.mcp;
        this.anthropic = resources.anthropic;
    }
    static run(resources: SystemResources, tasks: StepByStep[]) {
        const system = new MainSystem(resources);
        const coroutines = tasks.map((t) => t.step());

        return system.run(coroutines);
    }

    protected onCall(call: SystemCall): Promise<any> {
        if (CallTool.isIt(call)) {
            return this.callTool(call);
        } else if (CallModel.isIt<Message>(call)) {
            return this.callModel(call as any);
        }

        throw new Error(`Unknown system call: ${call.constructor.name}`);
    }

    protected async callModel(call: CallModel): Promise<Message> {
        const stream = this.anthropic.messages.stream(call.message);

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
                const result = await this.mcp.callTool({
                    name: toolBlock.name,
                    arguments: toolBlock.input as Record<string, unknown>,
                });
                content = JSON.stringify(result.content);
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
}
