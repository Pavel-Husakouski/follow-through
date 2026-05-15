import { SystemCall } from './SystemCall';
import { CallModel, RawToolResult, ToolCall } from './Calls';
import { Classification } from './Driver';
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

export type StepInput<TResponse> = TResponse | RawToolResult;

export abstract class AgenticTask<TRequest = any, TResponse = any, TJournalEntry = any, TToolResult = any> {
    private name: string = null;
    protected id: number = null;
    protected _state: TaskState = TaskState.Idle;
    protected coAgenticLoop: Generator<SystemCall, void, StepInput<TResponse>> = null;
    usage: TokenUsage = null;
    readonly logger: Logger;

    protected readonly journal: TJournalEntry[];

    protected constructor(name: string, journal: TJournalEntry[], logger: Logger) {
        this.name = name;
        this.journal = journal;
        this.logger = logger;
    }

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

    protected complete(response: TResponse): void {
        this._resolve(response);
    }

    *agenticLoop(): Generator<SystemCall, void, StepInput<TResponse>> {
        this._state = TaskState.Running;

        while (true) {
            this._state = TaskState.Blocked;
            const message = this.createMessage();
            const response = (yield CallModel.from(this, message)) as TResponse;
            this._state = TaskState.Running;
            this.onModelResponse(response);

            const classification = this.classify(response);
            switch (classification) {
                case Classification.EndTurn:
                    this.onEndTurn(response);
                    this.complete(response);
                    this._state = TaskState.Done;
                    return;
                case Classification.ToolUse: {
                    const calls = this.toSystemCalls(response);
                    const results: TToolResult[] = [];

                    for (const call of calls) {
                        this._state = TaskState.Blocked;
                        const raw = (yield call) as RawToolResult;
                        this._state = TaskState.Running;

                        results.push(this.toToolResult(raw));
                    }
                    this.onToolResults(response, results);
                    continue;
                }
                case Classification.Continue:
                    this.onContinue(response);
                    continue;
                case Classification.Refused: {
                    const reason = this.onRefused(response);
                    this._state = TaskState.Error;
                    this.fail(reason);
                    return;
                }
                case Classification.RetryToolCall:
                    this.onMalformedToolCall(response);
                    continue;
                case Classification.Unexpected:
                    this.onUnexpected(response);
                    this._state = TaskState.Error;
                    this.fail(new Error(`[${this.id}] Unexpected model response`));
                    return;
                default:
                    this.assertExhaustive(classification);
            }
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

    step(value: StepInput<TResponse>) {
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

    protected abstract classify(response: TResponse): Classification;

    protected abstract onUnexpected(response: TResponse): void;

    protected abstract onContinue(response: TResponse): void;

    protected abstract onRefused(response: TResponse): unknown;

    protected abstract onMalformedToolCall(response: TResponse): void;

    protected abstract onToolResults(response: TResponse, results: TToolResult[]): void;

    protected abstract toSystemCalls(response: TResponse): ToolCall[];

    protected abstract onModelResponse(response: TResponse): void;

    protected abstract createMessage(): TRequest;

    protected abstract onEndTurn(response: TResponse): void;

    protected abstract toToolResult(raw: RawToolResult): TToolResult;

    public abstract callModel(call: CallModel): Promise<any>;

    private assertExhaustive(value: never): never {
        throw new Error(`[${this.id}] Unhandled classification: ${String(value)}`);
    }
}
