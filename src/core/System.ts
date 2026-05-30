import { setTimeout } from 'timers/promises';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { AgenticTask, TaskState } from './AgenticTask';
import { Env } from '../config/env';
import { isResolved, Logger } from '../utils';
import { SystemCall } from './SystemCall';
import { CallAgent, CallModel, CallTool, RawToolResult } from './Calls';

export interface SystemResourcesInit {
    mcp: Client;
    env: Env;
    logger?: Logger;

    subTasks: (caller: AgenticTask, name: string, parameters: Record<string, string>) => AgenticTask;
}

export interface SystemResources extends SystemResourcesInit {
    callTool(call: CallTool, system: System): Promise<RawToolResult>;
    callAgent(call: CallAgent, system: System): Promise<RawToolResult>;
    callModel(call: CallModel, system: System): Promise<unknown>;
}

export class System {
    private constructor(drivers: SystemResources, logger: Logger) {
        this.drivers = drivers;
        this.logger = logger;
    }

    static run(drivers: SystemResources, logger: Logger, initialTasks: AgenticTask[]) {
        const system = new System(drivers, logger);

        return system.run(initialTasks);
    }

    protected async onLoopEnd(): Promise<void> {}

    protected readonly MAX_STEPS = 1000;

    protected readonly resultMap = new Map<AgenticTask, Promise<any>>();

    protected idCounter = 0;
    protected readonly taskList: AgenticTask<any>[] = [];

    drivers: SystemResources;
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

        await setTimeout(this.drivers.env.noopDelay);

        return null;
    }

    protected onSystemCall(call: SystemCall): Promise<any> {
        return call.execute(this);
    }
}
