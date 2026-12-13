import type { System } from './System.js';
import { TaskState } from './AgenticTask.js';
import { TaskBase } from './TaskBase.js';
import { SystemCall } from './SystemCall.js';
import { FlowLeaf, FlowOp, FlowValue } from './Flow.js';
import { FlowOutputs, FlowRunResult } from './FlowResult.js';
import { CallOp } from './OpTask.js';
import { OpContext, OpInputs, OpOutputs } from './FlowOps.js';
import { Logger } from '../utils/index.js';

export interface FlowAgentResult {
    readonly text: string;
}

export class FlowRun {
    readonly outputs = new Map<string, FlowOutputs>();
    stopped = false;
    reason?: string;

    stop(reason: string): void {
        this.stopped = true;
        this.reason = reason;
    }

    result(): FlowRunResult {
        const result: FlowRunResult = {
            stopped: this.stopped,
            outputs: Object.fromEntries(this.outputs),
        };

        if (this.reason !== undefined) {
            result.reason = this.reason;
        }

        return result;
    }
}

export class CallFlowAgent extends SystemCall {
    protected constructor(
        public readonly agent: string,
        public readonly values: Record<string, string>,
        public readonly logger: Logger,
    ) {
        super();
    }

    static from(agent: string, values: Record<string, string>, logger: Logger) {
        return new CallFlowAgent(agent, values, logger);
    }

    execute(system: System): Promise<string> {
        return system.runAgentTask(this.agent, this.values, this.logger);
    }
}

export class FlowOpTask extends TaskBase<OpOutputs, OpOutputs> {
    constructor(
        readonly flowOp: FlowOp,
        readonly run: FlowRun,
        readonly context: OpContext,
    ) {
        super();
    }

    protected *taskLoop(): Generator<SystemCall, void, OpOutputs> {
        if (this.run.stopped) {
            this._state = TaskState.Done;
            this.complete({});
            return;
        }

        const inputs = resolveArgs(this.flowOp.args, this.run.outputs);

        this.context.logger.log(`[flow] ${this.flowOp.id ?? this.flowOp.op}: op ${this.flowOp.op}`);
        this._state = TaskState.Blocked;

        const outputs = yield CallOp.from(this.flowOp, inputs, this.context);

        if (this.flowOp.id != null) {
            this.run.outputs.set(this.flowOp.id, outputs);
        }

        this._state = TaskState.Done;
        this.complete(outputs);
    }
}

export class FlowAgentTask extends TaskBase<FlowAgentResult, string> {
    constructor(
        readonly agentStep: FlowLeaf,
        readonly run: FlowRun,
        readonly logger: Logger,
    ) {
        super();
    }

    protected *taskLoop(): Generator<SystemCall, void, string> {
        if (this.run.stopped) {
            this._state = TaskState.Done;
            this.complete({ text: '' });
            return;
        }

        const values = resolveParameters(this.agentStep.parameters, this.run.outputs);

        this.logger.log(`[flow] ${this.agentStep.id ?? this.agentStep.agent}: agent ${this.agentStep.agent}`);
        this._state = TaskState.Blocked;

        const text = yield CallFlowAgent.from(this.agentStep.agent, values, this.logger);

        if (this.agentStep.stopWhen != null && text.includes(this.agentStep.stopWhen)) {
            this.run.stop(this.agentStep.stopWhen);
        }

        this._state = TaskState.Done;
        this.complete({ text });
    }
}

export class FlowCompleteTask extends TaskBase<FlowRunResult> {
    constructor(readonly run: FlowRun) {
        super();
    }

    protected *taskLoop(): Generator<SystemCall, void, FlowRunResult> {
        this._state = TaskState.Done;
        this.complete(this.run.result());
    }
}

function resolveArgs(args: Record<string, FlowValue>, outputs: Map<string, FlowOutputs>): OpInputs {
    return Object.fromEntries(Object.entries(args).map(([key, value]) => [key, resolveValue(value, outputs)]));
}

function resolveParameters(
    parameters: Record<string, FlowValue<'string'>>,
    outputs: Map<string, FlowOutputs>,
): Record<string, string> {
    return Object.fromEntries(
        Object.entries(parameters).map(([key, value]) => {
            const resolved = resolveValue(value, outputs);

            return [key, typeof resolved === 'string' ? resolved : JSON.stringify(resolved)];
        }),
    );
}

function resolveValue(value: FlowValue, outputs: Map<string, FlowOutputs>): string | string[] {
    if (typeof value === 'string') return value;

    const match = /^([^.]+)\.([^.]+)$/.exec(value.ref);

    if (match == null) {
        throw new Error(`Malformed flow reference: ${value.ref}`);
    }

    const stepId = match[1];
    const output = match[2];
    const stepOutputs = outputs.get(stepId);

    if (stepOutputs == null) {
        throw new Error(`Unresolved flow reference: ${value.ref}`);
    }

    const resolved = stepOutputs[output];

    if (resolved === undefined) {
        throw new Error(`Flow step "${stepId}" has no output "${output}"`);
    }

    return resolved;
}
