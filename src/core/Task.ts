import { SystemCall } from './SystemCall';
import { Driver } from './Driver';

export enum TaskState {
    Idle = 'idle',
    Running = 'running',
    Ready = 'ready',
    Blocked = 'blocked',
    Done = 'done',
    Error = 'error',
}

export abstract class Task<TRequest = any, TResponse = any, TJournalEntry = any> {
    private name: string = null;
    protected _state: TaskState = TaskState.Idle;

    protected readonly journal: TJournalEntry[];

    protected constructor(name: string, journal: TJournalEntry[] = []) {
        this.name = name;
        this.journal = journal;
    }

    abstract get driver(): Driver;

    get state(): TaskState {
        return this._state;
    }

    private _resolve!: (value: TResponse) => void;
    private _reject!: (reason: unknown) => void;

    readonly result: Promise<TResponse> = new Promise<TResponse>((res, rej) => {
        this._resolve = res;
        this._reject = rej;
    });

    protected complete(value: TResponse): void {
        this._resolve(value);
    }

    protected fail(reason: unknown): void {
        this._reject(reason);
    }

    abstract step(value: TResponse): IteratorYieldResult<SystemCall> | IteratorReturnResult<void>;

    abstract start(id: number): this;
}
