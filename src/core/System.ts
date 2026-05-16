import { setTimeout } from 'timers/promises';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { Tool as McpTool } from '@modelcontextprotocol/sdk/types.js';
import { AgenticTask, TaskState } from './AgenticTask';
import { Env } from '../config/env';
import { isResolved, Logger, DotLogger } from '../utils';
import { SystemCall } from './SystemCall';
import { CallAgent, CallModel, CallTool, RawToolResult } from './Calls';

export interface SystemResources {
    mcp: Client;
    tools: McpTool[];
    env: Env;
    logger?: Logger;

    subTasks: (name: string, parameters: Record<string, string>) => AgenticTask;

    callModel(call: CallModel, system: System): Promise<unknown>;
    callTool(call: CallTool, system: System): Promise<RawToolResult>;
    callAgent(call: CallAgent, system: System): Promise<unknown>;
}

export type SystemResourcesInit = Omit<SystemResources, 'callModel' | 'callTool' | 'callAgent'>;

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

    resources: SystemResources;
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

    protected onSystemCall(call: SystemCall): Promise<any> {
        return call.execute(this);
    }
}
