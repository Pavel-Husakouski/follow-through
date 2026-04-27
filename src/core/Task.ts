import { SystemCall } from './SystemCall';

export enum TaskState {
    Idle = 'idle',
    Running = 'running',
    Waiting = 'waiting',
    Done = 'done',
    Error = 'error',
}

export abstract class Task<TRequest = any, TResponse = any> {
    protected _state: TaskState = TaskState.Idle;

    get state(): TaskState {
        return this._state;
    }
    abstract next(value: TResponse): IteratorYieldResult<SystemCall> | IteratorReturnResult<void>;

    abstract start(id: number): this;
}
