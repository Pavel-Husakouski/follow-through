import type { System } from './System.js';
import { TaskState } from './AgenticTask.js';
import { TaskBase } from './TaskBase.js';
import { SystemCall } from './SystemCall.js';
import { FlowOp } from './Flow.js';
import { flowOps, OpContext, OpInputs, OpOutputs } from './FlowOps.js';

export class CallOp extends SystemCall {
    protected constructor(
        public readonly op: FlowOp,
        public readonly inputs: OpInputs,
        public readonly context: OpContext,
    ) {
        super();
    }

    static from(op: FlowOp, inputs: OpInputs, context: OpContext) {
        return new CallOp(op, inputs, context);
    }

    execute(_system: System): Promise<OpOutputs> {
        const definition = flowOps[this.op.op];

        if (definition == null) {
            throw new Error(`Unknown flow op: ${this.op.op}`);
        }

        return definition.execute(this.inputs, this.context);
    }
}

export class OpTask extends TaskBase<OpOutputs, OpOutputs> {
    constructor(
        readonly name: string,
        readonly op: FlowOp,
        readonly inputs: OpInputs,
        readonly context: OpContext,
    ) {
        super();
    }

    protected *taskLoop(): Generator<SystemCall, void, OpOutputs> {
        this._state = TaskState.Blocked;

        const outputs = yield CallOp.from(this.op, this.inputs, this.context);

        this._state = TaskState.Done;
        this.complete(outputs);
    }
}
