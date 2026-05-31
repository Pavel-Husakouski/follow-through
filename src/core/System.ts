import { setTimeout } from 'timers/promises';
import { AgenticTask, TaskState } from './AgenticTask';
import { Env } from '../config/env';
import { BufferedLogger, isResolved, Logger } from '../utils';
import { SystemCall } from './SystemCall';
import { CallAgent, CallModel, CallTool, RawToolResult } from './Calls';
import { TaskFactory } from './TaskFactory';

export interface SystemResources {
    env: Env;
    callTool(call: CallTool, system: System): Promise<RawToolResult>;
    callModel(call: CallModel, system: System): Promise<unknown>;
}

export class System {
    private constructor(drivers: SystemResources, logger: Logger, factory: TaskFactory) {
        this.drivers = drivers;
        this.logger = logger;
        this.factory = factory;
    }

    static from(drivers: SystemResources, logger: Logger, factory: TaskFactory) {
        const system = new System(drivers, logger, factory);

        return system;
    }

    protected async onLoopEnd(): Promise<void> {}

    protected readonly MAX_STEPS = 1000;

    protected readonly resultMap = new Map<AgenticTask, Promise<any>>();

    protected idCounter = 0;
    protected readonly taskList: AgenticTask[] = [];

    drivers: SystemResources;
    protected readonly logger: Logger;
    protected readonly factory: TaskFactory;

    newTask(task: AgenticTask) {
        this.taskList.unshift(task.start(this.idCounter++));
    }

    async spawn(call: CallAgent): Promise<RawToolResult> {
        const subTask = this.factory.create(call.agentName, call.parameters, call.task.logger);
        this.newTask(subTask);

        call.task.logger.log(`[spawn_agent] waiting ← ${call.agentName}`);
        const result = await subTask.result;
        call.task.logger.log(`[spawn_agent] done ← ${call.agentName}`);

        return { content: result };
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

    create(rootAgentName: string, parameters: Record<string, any>, rootLogger: BufferedLogger) {
        return this.factory.create(rootAgentName, parameters, rootLogger);
    }
}
