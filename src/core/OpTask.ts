import type { System } from './System';
import { Schedulable, TaskState } from './AgenticTask';
import { SystemCall } from './SystemCall';
import { FlowOp } from './Flow';
import { flowOps, OpContext, OpInputs, OpOutputs } from './FlowOps';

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

export class OpTask implements Schedulable {
    private _state = TaskState.Idle;
    private _resolve!: (value: OpOutputs) => void;
    private _reject!: (reason: unknown) => void;
    private loop: Generator<SystemCall, void, OpOutputs>;

    readonly result: Promise<OpOutputs> = new Promise<OpOutputs>((resolve, reject) => {
        this._resolve = resolve;
        this._reject = reject;
    });

    constructor(
        readonly name: string,
        readonly op: FlowOp,
        readonly inputs: OpInputs,
        readonly context: OpContext,
    ) {}

    get state(): TaskState {
        return this._state;
    }

    start(id: number): this {
        if (this.loop != null) {
            throw new Error(`[${id}] task has begun already`);
        }

        this._state = TaskState.Ready;
        this.loop = this.opLoop();

        return this;
    }

    step(value: any) {
        if (this.loop == null) {
            throw new Error(`[${this.name}] task has not been started`);
        }

        try {
            return this.loop.next(value);
        } catch (error) {
            this._state = TaskState.Error;
            this._reject(error);
            throw error;
        }
    }

    private *opLoop(): Generator<SystemCall, void, OpOutputs> {
        this._state = TaskState.Blocked;

        const outputs = yield CallOp.from(this.op, this.inputs, this.context);

        this._state = TaskState.Done;
        this._resolve(outputs);
    }
}
