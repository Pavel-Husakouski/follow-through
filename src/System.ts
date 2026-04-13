import Anthropic from '@anthropic-ai/sdk';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StepByStep } from './StepByStep';
import { ContentBlockParam, Message, MessageParam, ToolUseBlock } from '@anthropic-ai/sdk/resources.js';
import { CallModel, ToolUse } from './SystemCall';

export interface SystemResources {
    mcp: Client;
    anthropic: Anthropic;
}

export class System {
    private static readonly MAX_STEPS = 50;
    private anthropic;
    private mcp;

    private constructor(resources: SystemResources) {
        this.mcp = resources.mcp;
        this.anthropic = resources.anthropic;
    }

    static run(resources: SystemResources, tasks: StepByStep[]) {
        const system = new System(resources);
        const taskList = tasks.map((t) => t.step());

        return system.run(taskList);
    }

    async run(taskList: AsyncGenerator[]) {
        let steps = 0;
        let resultMap = new Map<AsyncGenerator, Promise<any>>();

        while (true) {
            if (steps++ >= System.MAX_STEPS) {
                console.error(`Reached max steps (${System.MAX_STEPS}), stopping.`);
                break;
            }

            const task = taskList.shift();

            if (!task) {
                break;
            }

            const callResult = await getDel(resultMap, task);
            const result = await task.next(callResult);

            if (result.done === true) {
                continue;
            }

            if (result.value instanceof ToolUse) {
                const callResult = this.toolUse(result.value.response);

                resultMap.set(task, callResult);
            } else if (result.value instanceof CallModel) {
                const callResult = this.callModel(result.value.message);

                resultMap.set(task, callResult);
            }

            taskList.push(task);
        }
    }

    private async callModel(message: Anthropic.Messages.MessageStreamParams): Promise<Message> {
        const stream = this.anthropic.messages.stream(message);

        stream.on('text', (text: string) => process.stdout.write(text));

        return stream.finalMessage();
    }

    private async toolUse(response: Anthropic.Messages.Message): Promise<Array<ContentBlockParam>> {
        const results: MessageParam['content'] = [];

        for (const block of response.content) {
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

function getDel(map: Map<AsyncGenerator, any>, key: AsyncGenerator) {
    if (!map.has(key)) {
        return undefined;
    }

    return map.get(key);
}
