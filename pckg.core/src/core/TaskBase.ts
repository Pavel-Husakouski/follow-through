import { Schedulable, TaskState } from './AgenticTask.js';
import { SystemCall } from './SystemCall.js';

export abstract class TaskBase<TResult = any, TNext = any> implements Schedulable {
    protected _state = TaskState.Idle;
    private _resolve!: (value: TResult) => void;
    private _reject!: (reason: unknown) => void;
    private loop: Generator<SystemCall, void, TNext>;

    readonly result: Promise<TResult> = new Promise<TResult>((resolve, reject) => {
        this._resolve = resolve;
        this._reject = reject;
    });

    get state(): TaskState {
        return this._state;
    }

    start(id: number): this {
        if (this.loop != null) {
            throw new Error(`[${id}] task has begun already`);
        }

        this._state = TaskState.Ready;
        this.loop = this.taskLoop();

        return this;
    }

    step(value: any) {
        if (this.loop == null) {
            throw new Error(`[${this.constructor.name}] task has not been started`);
        }

        try {
            return this.loop.next(value);
        } catch (error) {
            this._state = TaskState.Error;
            this._reject(error);
            throw error;
        }
    }

    protected complete(value: TResult): void {
        this._resolve(value);
    }

    protected abstract taskLoop(): Generator<SystemCall, void, TNext>;
}
