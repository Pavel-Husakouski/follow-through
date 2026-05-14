import { SystemCall } from './SystemCall';
import { Driver } from './Driver';
import { CallModel } from './Calls';
import { Logger } from '../utils';

export enum TaskState {
    Idle = 'idle',
    Running = 'running',
    Ready = 'ready',
    Blocked = 'blocked',
    Done = 'done',
    Error = 'error',
}

export interface TokenUsage {
    input: number;
    output: number;
    total: number;
    [extra: string]: number;
}

export type StepInput<TResponse, TToolResult> = TResponse | TToolResult;

export abstract class AgenticTask<TRequest = any, TResponse = any, TJournalEntry = any, TToolResult = any> {
    private name: string = null;
    protected id: number = null;
    protected _state: TaskState = TaskState.Idle;
    protected coAgenticLoop: Generator<SystemCall, void, StepInput<TResponse, TToolResult>> = null;
    usage: TokenUsage = null;
    readonly logger: Logger;

    protected readonly journal: TJournalEntry[];

    protected constructor(name: string, journal: TJournalEntry[], logger: Logger) {
        this.name = name;
        this.journal = journal;
        this.logger = logger;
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

    protected fail(reason: unknown): void {
        this._reject(reason);
    }

    *agenticLoop(): Generator<SystemCall, void, StepInput<TResponse, TToolResult>> {
        this.onInitUsage();
        this._state = TaskState.Running;

        while (true) {
            this._state = TaskState.Blocked;
            const message = this.createMessage();
            const response = (yield CallModel.from(this, message)) as TResponse;
            this._state = TaskState.Running;
            this.onModelResponse(response);

            if (this.isEndTurn(response)) {
                this.onEndTurn(response);
                this._state = TaskState.Done;

                break;
            }

            if (this.isToolUse(response)) {
                const calls = this.toSystemCalls(response);
                const results: TToolResult[] = [];

                for (const call of calls) {
                    this._state = TaskState.Blocked;
                    const result = (yield call) as TToolResult;
                    this._state = TaskState.Running;

                    results.push(result);
                }
                this.onToolResults(response, results);

                continue;
            }
            this.onUnexpectedResponse(response);
        }
    }

    start(id: number): this {
        if (this.coAgenticLoop != null) {
            throw new Error(`[${this.id}] Pipeline broken - task has begun already!`);
        }

        this.id = id;
        this._state = TaskState.Ready;
        this.coAgenticLoop = this.agenticLoop();

        return this;
    }

    step(value: StepInput<TResponse, TToolResult>) {
        if (this.coAgenticLoop == null) {
            throw new Error(`[${this.id}] Pipeline broken - task has not been started!`);
        }

        try {
            return this.coAgenticLoop.next(value);
        } catch (e) {
            this._state = TaskState.Error;
            this.fail(e);
            throw e;
        }
    }

    journalJson() {
        return JSON.stringify(this.journal, null, 2);
    }

    protected abstract onInitUsage(): void;

    protected abstract isEndTurn(response: TResponse): any;

    protected abstract onUnexpectedResponse(response: TResponse): void;

    protected abstract onToolResults(response: TResponse, results: TToolResult[]): void;

    protected abstract toSystemCalls(response: TResponse): SystemCall[];

    protected abstract isToolUse(response: TResponse): boolean;

    protected abstract onModelResponse(response: TResponse): void;

    protected abstract createMessage(): TRequest;

    protected onEndTurn(response: TResponse): void {
        this._resolve(response);
    }

    public abstract callModel(call: CallModel): Promise<any>;
}
