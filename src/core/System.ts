import { setTimeout } from 'timers/promises';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { Tool as McpTool } from '@modelcontextprotocol/sdk/types.js';
import { AgenticTask, TaskState } from './AgenticTask';
import { Env } from '../config/env';
import { isResolved, Logger, DotLogger } from '../utils';
import { SystemCall } from './SystemCall';
import { CallAgent, CallModel, CallTool } from './Calls';

export interface SystemResources {
    mcp: Client;
    tools: McpTool[];
    subTasks?: (name: string, parameters: Record<string, string>) => AgenticTask;
    env: Env;
    logger?: Logger;
}

export class System {
    private constructor(resources: SystemResources) {
        this.resources = resources;
        this.logger = resources.logger ?? new DotLogger();
    }

    static run(resources: SystemResources, initialTasks: AgenticTask[]) {
        const system = new System(resources);

        return system.run(initialTasks);
    }

    protected async onLoopEnd(): Promise<void> {}

    protected readonly MAX_STEPS = 100;

    protected readonly resultMap = new Map<AgenticTask, Promise<any>>();

    protected idCounter = 0;
    protected readonly taskList: AgenticTask<any>[] = [];

    protected resources: SystemResources;
    protected readonly logger: Logger;

    newTask(task: AgenticTask) {
        this.taskList.unshift(task.start(this.idCounter++));
    }

    async run(initialTaskList: AgenticTask[]) {
        let steps = 0;

        for (const task of initialTaskList) {
            this.newTask(task);
        }

        while (true) {
            if (this.taskList.length === 0 && this.resultMap.size === 0) {
                this.logger.log('No tasks to run, exiting.');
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

                const callResult = this.onSystemCall(call);

                this.resultMap.set(task, callResult);
                this.taskList.push(task);
            }

            if (task == null) {
                this.logger.waiting();
            } else {
                steps++;
            }

            if (steps >= this.MAX_STEPS) {
                this.logger.error(`Reached max steps (${this.MAX_STEPS}), stopping.`);
                break;
            }

            // Safety net: yield control briefly to avoid a tight busy-loop
            // while all pending tasks are still awaiting async results.
            await this.onLoopEnd();
        }
    }

    private async nextTask(taskList: AgenticTask<any>[]) {
        for (let i = 0; i < taskList.length; i++) {
            const task = taskList[i];

            if (task.state === TaskState.Ready) {
                taskList.splice(i, 1);
                return task;
            }

            if (task.state === TaskState.Blocked) {
                const stored = this.resultMap.get(task);
                const resolved = await isResolved(stored);

                if (resolved) {
                    taskList.splice(i, 1);
                    return task;
                }
            }
        }

        await setTimeout(this.resources.env.noopDelay);

        return null;
    }

    protected async onSystemCall(call: SystemCall): Promise<any> {
        if (CallTool.isIt(call)) {
            return this.callTool(call);
        } else if (CallModel.isIt(call)) {
            return this.callModel(call as any);
        } else if (CallAgent.isIt(call)) {
            return this.callAgent(call);
        }

        throw new Error(`Unknown system call: ${call.constructor.name}`);
    }

    protected async callModel(call: CallModel) {
        return call.task.callModel(call);
    }

    protected async callTool(call: CallTool): Promise<any> {
        const block = call.message;
        // @ts-ignore
        const path = block.input.path;
        this.logger.log(`[tool] ${block.name}`, { path });

        let content: string;
        try {
            const result = await this.resources.mcp.callTool({
                name: block.name,
                arguments: block.input as Record<string, unknown>,
            });

            content = JSON.stringify(result.content);
        } catch (err) {
            this.logger.error(`[tool error] ${block.name}:`, err);

            content = JSON.stringify({ error: String(err) });
        }

        return { type: 'tool_result', tool_use_id: block.id, content };
    }

    protected async callAgent(call: CallAgent): Promise<any> {
        const { agentName, parameters, toolUseId } = call;

        if (this.resources.subTasks == null) {
            throw new Error('Sub-tasks are not supported in this system');
        }

        const subTask = this.resources.subTasks(agentName, parameters);
        this.newTask(subTask);

        this.logger.log(`[spawn_agent] waiting ← ${agentName}`);
        const result = await subTask.result;
        this.logger.log(`[spawn_agent] done ← ${agentName}`);

        return { type: 'tool_result', tool_use_id: toolUseId, content: JSON.stringify({ result }) };
    }
}
