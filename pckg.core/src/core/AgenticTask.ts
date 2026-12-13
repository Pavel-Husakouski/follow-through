import { SystemCall } from './SystemCall.js';
import { CallAgent, CallBatch, CallModel, CallTool, RawToolResult, ToolCall } from './Calls.js';
import { Logger } from '../utils/index.js';
import { StopReason } from './Definitions.js';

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
    cacheCreation: number;
    cacheRead: number;
    tokensProcessed: number;
    [extra: string]: number;
}

export type StepInput<TResponse> = TResponse | RawToolResult[];

export interface Schedulable {
    readonly state: TaskState;
    readonly result: Promise<any>;
    start(id: number): this;
    step(value: any): IteratorResult<SystemCall, any>;
}

export abstract class AgenticTask<TRequest = any, TResponse = any, TJournalEntry = any> implements Schedulable {
    name: string = null;
    protected id: number = null;
    protected _state: TaskState = TaskState.Idle;
    protected coAgenticLoop: Generator<SystemCall, void, StepInput<TResponse>> = null;
    usage: TokenUsage = null;
    readonly logger: Logger;

    readonly journal: TJournalEntry[];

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
            const message = this.createRequest();
            const response = (yield CallModel.from(this, message)) as TResponse;
            this._state = TaskState.Running;
            this.onModelResponse(response);

            const stopReason = this.toStopReason(response);
            switch (stopReason) {
                case StopReason.EndTurn:
                    this.onEndTurn(response);
                    this.complete(response);
                    this._state = TaskState.Done;
                    return;
                case StopReason.ToolUse: {
                    const calls = this.toToolCalls(response);

                    this._state = TaskState.Blocked;
                    const raws = (yield CallBatch.from(calls)) as RawToolResult[];
                    this._state = TaskState.Running;

                    this.onBatchToolResult(calls, raws);
                    continue;
                }
                case StopReason.Continue:
                    this.onContinue(response);
                    continue;
                case StopReason.Refused: {
                    const reason = this.toRefuseReason(response);
                    this._state = TaskState.Error;
                    this.fail(reason);
                    return;
                }
                case StopReason.RetryToolCall:
                    this.onMalformedToolCall(response);
                    continue;
                case StopReason.Unexpected:
                    this.onUnexpected(response);
                    this._state = TaskState.Error;
                    this.fail(new Error(`[${this.id}] Unexpected model response`));
                    return;
                default:
                    this.unexpectedStopReason(stopReason);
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

    protected abstract toStopReason(response: TResponse): StopReason;

    protected abstract toRefuseReason(response: TResponse): unknown;

    protected abstract toToolCalls(response: TResponse): ToolCall[];

    protected abstract onUnexpected(response: TResponse): void;

    protected abstract onContinue(response: TResponse): void;

    protected abstract onMalformedToolCall(response: TResponse): void;

    protected abstract onBatchToolResult(calls: ToolCall[], results: RawToolResult[]): void;

    protected abstract onModelResponse(response: TResponse): void;

    protected abstract onEndTurn(response: TResponse): void;

    protected abstract createRequest(): TRequest;

    abstract createCallTool(id: string, name: string, input: unknown): CallTool;

    abstract createCallAgent(id: string, agentName: string, parameters: Record<string, string>): CallAgent;

    abstract toToolResultEntry(toolUseId: string, content: unknown): any;

    abstract toAgentResultEntry(toolUseId: string, content: unknown): any;

    abstract toResultText(response: TResponse): string;

    private unexpectedStopReason(value: never): never {
        throw new Error(`[${this.id}] Unhandled stop reason: ${String(value)}`);
    }
}
