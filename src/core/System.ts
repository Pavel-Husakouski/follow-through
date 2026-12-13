import { setTimeout } from 'timers/promises';
import { Schedulable, TaskState } from './AgenticTask';
import { Env } from '../config/env';
import { isResolved, Logger } from '../utils';
import { SystemCall } from './SystemCall';
import { CallAgent, CallModel, CallTool, RawToolResult } from './Calls';
import { TaskFactory } from './TaskFactory';
import { FlowLeaf, FlowNode, FlowOp, FlowStep, FlowValue, interpolateFlow, isFlowNode, isFlowOp } from './Flow';
import { flowOps, OpOutputs } from './FlowOps';

export interface SystemResources {
    env: Env;
    callTool(call: CallTool, system: System): Promise<RawToolResult>;
    callModel(call: CallModel, system: System): Promise<unknown>;
}

export interface FlowRunResult {
    stopped: boolean;
    reason?: string;
    outputs: Record<string, OpOutputs>;
}

interface FlowRunContext {
    outputs: Map<string, OpOutputs>;
    logger: Logger;
}

class FlowStopError extends Error {
    constructor(readonly reason: string) {
        super(reason);
        this.name = 'FlowStopError';
    }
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
    protected pendingFlows = 0;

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

    async run(initialTaskList: Schedulable[]) {
        let steps = 0;

        for (const task of initialTaskList) {
            this.schedule(task);
        }

        while (true) {
            if (this.taskList.length === 0 && this.resultMap.size === 0 && this.pendingFlows === 0) {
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
        this.pendingFlows += 1;

        const context: FlowRunContext = { outputs: new Map(), logger };

        try {
            const flow = interpolateFlow(step, values);

            await this.runFlowStep(flow, context, 'flow');

            return { stopped: false, outputs: outputsToRecord(context.outputs) };
        } catch (error) {
            if (error instanceof FlowStopError) {
                return { stopped: true, reason: error.reason, outputs: outputsToRecord(context.outputs) };
            }

            throw error;
        } finally {
            this.pendingFlows -= 1;
        }
    }

    async runRootFlow(
        step: FlowStep,
        values: Record<string, string> = {},
        logger: Logger = this.logger,
    ): Promise<FlowRunResult> {
        const flow = this.runFlow(step, values, logger);
        const settled = flow.then(
            (result) => ({ result }),
            (error) => ({ error }),
        );

        await this.run([]);

        const outcome = await settled;

        if ('error' in outcome) {
            throw outcome.error;
        }

        return outcome.result;
    }

    private async runFlowStep(step: FlowStep, context: FlowRunContext, path: string): Promise<void> {
        if (isFlowNode(step)) {
            await this.runFlowNode(step, context, path);
            return;
        }

        if (isFlowOp(step)) {
            await this.runFlowOp(step, context, path);
            return;
        }

        await this.runFlowAgent(step, context, path);
    }

    private async runFlowNode(node: FlowNode, context: FlowRunContext, path: string): Promise<void> {
        if (node.flow === 'sequence') {
            context.logger.log(`[flow] ${path}: sequence (${node.steps.length})`);

            for (let index = 0; index < node.steps.length; index++) {
                const child = node.steps[index];

                await this.runFlowStep(child, context, `${path}/${child.id ?? index}`);
            }

            return;
        }

        context.logger.log(`[flow] ${path}: parallel (${node.branches.length})`);

        const branchOutputs = await Promise.all(
            node.branches.map(async (branch, index) => {
                const branchContext: FlowRunContext = {
                    outputs: new Map(context.outputs),
                    logger: context.logger,
                };

                await this.runFlowStep(branch, branchContext, `${path}/${branch.id ?? index}`);

                return branchContext.outputs;
            }),
        );

        for (const outputs of branchOutputs) {
            for (const [id, output] of outputs) {
                context.outputs.set(id, output);
            }
        }
    }

    private async runFlowOp(op: FlowOp, context: FlowRunContext, path: string): Promise<void> {
        const definition = flowOps[op.op];

        if (definition == null) {
            throw new Error(`Unknown flow op: ${op.op}`);
        }

        const inputs = Object.fromEntries(
            Object.entries(op.args).map(([key, value]) => [key, this.resolveFlowValue(value, context)]),
        ) as Record<string, string | string[]>;

        context.logger.log(`[flow] ${path}: op ${op.op}`);

        const outputs = await definition.execute(inputs, {
            dataPath: this.drivers.env.dataPath,
            logger: context.logger,
        });

        if (op.id != null) {
            context.outputs.set(op.id, outputs);
        }
    }

    private async runFlowAgent(leaf: FlowLeaf, context: FlowRunContext, path: string): Promise<void> {
        const values = Object.fromEntries(
            Object.entries(leaf.parameters).map(([key, value]) => [key, this.resolveFlowString(value, context)]),
        );

        context.logger.log(`[flow] ${path}: agent ${leaf.agent}`);

        const task = this.createTask(leaf.agent, values, context.logger);

        this.schedule(task);

        const response = await task.result;
        const text = task.toResultText(response);

        if (leaf.stopWhen != null && text.includes(leaf.stopWhen)) {
            throw new FlowStopError(leaf.stopWhen);
        }
    }

    private resolveFlowValue(value: FlowValue, context: FlowRunContext): string | string[] {
        if (typeof value === 'string') return value;

        const match = /^([^.]+)\.([^.]+)$/.exec(value.ref);

        if (match == null) {
            throw new Error(`Malformed flow reference: ${value.ref}`);
        }

        const stepId = match[1];
        const output = match[2];
        const outputs = context.outputs.get(stepId);

        if (outputs == null) {
            throw new Error(`Unresolved flow reference: ${value.ref}`);
        }

        const resolved = outputs[output];

        if (resolved === undefined) {
            throw new Error(`Flow step "${stepId}" has no output "${output}"`);
        }

        return resolved;
    }

    private resolveFlowString(value: FlowValue, context: FlowRunContext): string {
        const resolved = this.resolveFlowValue(value, context);

        return typeof resolved === 'string' ? resolved : JSON.stringify(resolved);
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

function outputsToRecord(outputs: Map<string, OpOutputs>): Record<string, OpOutputs> {
    return Object.fromEntries(outputs);
}
