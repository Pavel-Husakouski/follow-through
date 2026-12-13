import { setTimeout } from 'timers/promises';
import { Schedulable, TaskState } from './AgenticTask.js';
import { isResolved, Logger } from '../utils/index.js';
import { SystemCall } from './SystemCall.js';
import { CallAgent, CallModel, CallTool, RawToolResult } from './Calls.js';
import { TaskFactory } from './TaskFactory.js';
import { FlowStep, interpolateFlow } from './Flow.js';
import { FlowCompiler } from './FlowCompiler.js';
import { FlowRunResult } from './FlowResult.js';

export interface SystemEnv {
    dataPath: string;
    noopDelay: number;
}

export interface SystemResources {
    env: SystemEnv;
    callTool(call: CallTool, system: System): Promise<RawToolResult>;
    callModel(call: CallModel, system: System): Promise<unknown>;
}

interface PendingTask {
    readonly task: Schedulable;
    remaining: number;
}

export class System {
    private constructor(drivers: SystemResources, logger: Logger, factory: TaskFactory) {
        this.drivers = drivers;
        this.logger = logger;
        this.factory = factory;
    }

    static from(drivers: SystemResources, factory: TaskFactory, logger: Logger) {
        const system = new System(drivers, logger, factory);

        return system;
    }

    protected async onLoopEnd(): Promise<void> {}

    protected readonly MAX_STEPS = 1000;

    protected readonly resultMap = new Map<Schedulable, Promise<any>>();

    protected idCounter = 0;
    protected readonly taskList: Schedulable[] = [];
    protected readonly pendingTasks = new Map<Schedulable, PendingTask>();
    protected readonly dependents = new Map<Schedulable, Schedulable[]>();
    protected readonly completed = new Set<Schedulable>();

    drivers: SystemResources;
    protected readonly logger: Logger;
    protected readonly factory: TaskFactory;

    schedule(task: Schedulable, dependsOn: Schedulable[] = []): Schedulable {
        const incomplete = dependsOn.filter((dependency) => !this.completed.has(dependency));

        if (incomplete.length === 0) {
            this.enqueue(task);
            return task;
        }

        this.pendingTasks.set(task, { task, remaining: incomplete.length });

        for (const dependency of incomplete) {
            const dependents = this.dependents.get(dependency) ?? [];

            dependents.push(task);
            this.dependents.set(dependency, dependents);
        }

        return task;
    }

    private enqueue(task: Schedulable) {
        this.taskList.unshift(task.start(this.idCounter++));
    }

    private completeTask(task: Schedulable) {
        if (this.completed.has(task)) return;

        this.completed.add(task);

        const dependents = this.dependents.get(task) ?? [];

        this.dependents.delete(task);

        for (const dependent of dependents) {
            const pending = this.pendingTasks.get(dependent);

            if (pending == null) continue;

            pending.remaining -= 1;

            if (pending.remaining === 0) {
                this.pendingTasks.delete(dependent);
                this.enqueue(dependent);
            }
        }
    }

    createTask(agentName: string, parameters: Record<string, any>, logger: Logger) {
        return this.factory.create(agentName, parameters, logger);
    }

    async spawn(call: CallAgent): Promise<RawToolResult> {
        const subTask = this.createTask(call.agentName, call.parameters, call.task.logger);

        this.schedule(subTask);

        call.task.logger.log(`[spawn_agent] waiting ← ${call.agentName}`);
        const result = await subTask.result;
        call.task.logger.log(`[spawn_agent] done ← ${call.agentName}`);

        return { content: result };
    }

    async runAgentTask(agentName: string, values: Record<string, string>, logger: Logger): Promise<string> {
        const task = this.createTask(agentName, values, logger);

        this.schedule(task);

        logger.log(`[flow] waiting ← ${agentName}`);
        const response = await task.result;
        logger.log(`[flow] done ← ${agentName}`);

        return task.toResultText(response);
    }

    async run(initialTaskList: Schedulable[]) {
        let steps = 0;

        for (const task of initialTaskList) {
            this.schedule(task);
        }

        while (true) {
            if (this.taskList.length === 0 && this.resultMap.size === 0) {
                if (this.pendingTasks.size === 0) {
                    this.logger.log('No tasks to run, exiting.');
                    break;
                }

                throw new Error(`Unresolved task dependencies (${this.pendingTasks.size} pending)`);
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

                if (done === true) {
                    this.completeTask(task);
                    continue;
                }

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

    async runFlow(
        step: FlowStep,
        values: Record<string, string> = {},
        logger: Logger = this.logger,
    ): Promise<FlowRunResult> {
        const flow = interpolateFlow(step, values);
        const compiled = new FlowCompiler(this.drivers.env.dataPath, logger).compile(flow);

        for (const entry of compiled.tasks) {
            this.schedule(entry.task, entry.dependsOn);
        }

        await this.run([]);

        if (compiled.completion.state !== TaskState.Done) {
            throw new Error(`Flow did not complete (${compiled.completion.state})`);
        }

        return compiled.completion.result;
    }

    async runRootFlow(
        step: FlowStep,
        values: Record<string, string> = {},
        logger: Logger = this.logger,
    ): Promise<FlowRunResult> {
        return this.runFlow(step, values, logger);
    }

    private async nextTask(taskList: Schedulable[]) {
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
