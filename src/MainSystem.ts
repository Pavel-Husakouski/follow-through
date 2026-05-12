import Anthropic from '@anthropic-ai/sdk';
import { setTimeout } from 'timers/promises';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { Tool as McpTool } from '@modelcontextprotocol/sdk/types.js';
import { RunOptions, System } from './core/System';
import { Task } from './core/Task';
import { Env } from './config/env';
import { doNothing, isResolved } from './utils';
import { SystemCall } from './core/SystemCall';
import { CallAgent, CallModel, CallTool } from './Calls';
import { ContentBlockParam, Message } from '@anthropic-ai/sdk/resources';

export interface SystemResources {
    mcp: Client;
    anthropic: Anthropic;
    tools: McpTool[];
    subTasks?: (name: string, parameters: Record<string, string>) => Task;
    env: Env;
}

export class MainSystem extends System {
    private constructor(resources: SystemResources) {
        super();

        this.resources = resources;
    }

    static run(resources: SystemResources, initialTasks: Task[]) {
        const system = new MainSystem(resources);

        return system.run(initialTasks);
    }

    protected async onLoopEnd(): Promise<void> {}

    protected readonly MAX_STEPS = 100;

    protected readonly resultMap = new Map<Task, Promise<any>>();

    protected idCounter = 0;
    protected readonly taskList: Task<any>[] = [];

    protected resources: SystemResources;

    newTask(task: Task) {
        this.taskList.unshift(task.start(this.idCounter++));
    }

    async run(initialTaskList: Task[], options: RunOptions = {}) {
        let steps = 0;

        for (const task of initialTaskList) {
            this.newTask(task);
        }

        while (true) {
            if (this.taskList.length === 0 && this.resultMap.size === 0) {
                console.log('No tasks to run, exiting.');
                break;
            }

            const task = await this.nextTask(this.taskList);

            if (task != null) {
                const stored = this.resultMap.get(task);
                let result: any = undefined;

                if (stored !== undefined) {
                    console.assert((await isResolved(stored)) === true, 'Task result should be resolved at this point');

                    result = await stored;

                    this.resultMap.delete(task);
                }

                const { done, value: call } = task.step(result);

                if (done === true) continue;

                const callResult = this.onCall(call);

                this.resultMap.set(task, callResult);
                this.taskList.push(task);
            }

            if (task == null) {
                console.log('\nStarved, no tasks to run. Waiting for new tasks...');
            } else {
                steps++;
            }

            if (steps >= this.MAX_STEPS) {
                console.error(`Reached max steps (${this.MAX_STEPS}), stopping.`);
                break;
            }

            // Safety net: yield control briefly to avoid a tight busy-loop
            // while all pending tasks are still awaiting async results.
            await this.onLoopEnd();
        }
    }

    private async nextTask(taskList: Task<any>[]) {
        for (let i = 0; i < taskList.length; i++) {
            const task = taskList[i];

            if (task.state !== 'waiting') {
                continue;
            }

            const stored = this.resultMap.get(task);

            if (stored === undefined) {
                taskList.splice(i, 1);
                return task;
            }

            const resolved = await isResolved(stored);

            if (resolved) {
                taskList.splice(i, 1);
                return task;
            }
        }

        await setTimeout(this.resources.env.noopDelay);

        return null;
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
        } else if (CallAgent.isIt(call)) {
            return this.callAgent(call);
        }

        throw new Error(`Unknown system call: ${call.constructor.name}`);
    }

    protected async callModel(call: CallModel): Promise<Message> {
        const stream = this.resources.anthropic.messages.stream(call.message);
        //stream.on('text', (text: string) => process.stdout.write(text));
        return stream.finalMessage().then((message) => {
            console.log(`[model] usage:`, { input: message.usage.input_tokens, output: message.usage.output_tokens });

            return message;
        });
    }

    protected async callTool(call: CallTool): Promise<ContentBlockParam> {
        const block = call.message;
        // @ts-ignore
        const path = block.input.path;
        console.log(`[tool] ${block.name}`, { path });

        let content: string;
        try {
            const result = await this.resources.mcp.callTool({
                name: block.name,
                arguments: block.input as Record<string, unknown>,
            });

            content = JSON.stringify(result.content);
        } catch (err) {
            console.error(`[tool error] ${block.name}:`, err);

            content = JSON.stringify({ error: String(err) });
        }

        return { type: 'tool_result', tool_use_id: block.id, content };
    }

    protected async callAgent(call: CallAgent): Promise<ContentBlockParam> {
        const { agentName, parameters, toolUseId } = call;

        if (this.resources.subTasks == null) {
            throw new Error('Sub-tasks are not supported in this system');
        }

        const subTask = this.resources.subTasks(agentName, parameters);
        this.newTask(subTask);

        console.log(`[spawn_agent] waiting ← ${agentName}`);
        const result = await subTask.result;
        console.log(`[spawn_agent] done ← ${agentName}`);

        return { type: 'tool_result', tool_use_id: toolUseId, content: JSON.stringify({ result }) };
    }
}
