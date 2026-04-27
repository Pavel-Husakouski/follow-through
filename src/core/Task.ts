import { SystemCall } from './SystemCall';
import { CallModel, CallTool } from '../Calls';

export enum TaskState {
    Idle = 'idle',
    Running = 'running',
    Waiting = 'waiting',
    Done = 'done',
    Error = 'error',
}

export abstract class Task<TRequest = any, TResponse = any> {
    private id: number = null;
    private _state: TaskState = TaskState.Idle;
    protected initialMessage = 'Execute your task.';
    protected coroutine: Generator<SystemCall, void, TResponse> = null;

    get state(): TaskState {
        return this._state;
    }

    abstract onInit(): void;

    abstract onResponse(message: TResponse): void;

    abstract onUsage(usage: TResponse): void;

    *step(): Generator<SystemCall, void, TResponse> {
        this._state = TaskState.Running;
        this.onInit();

        while (true) {
            this._state = TaskState.Waiting;
            const response: TResponse = yield CallModel.from(this.createMessage());
            this._state = TaskState.Running;

            this.onResponse(response);
            this.onUsage(response);

            if (this.isEndTurn(response)) {
                this.onEndTurn(response);
                this._state = TaskState.Done;

                break;
            }

            if (this.isToolUse(response)) {
                this._state = TaskState.Waiting;
                const results = yield CallTool.from(response);
                this._state = TaskState.Running;

                this.onToolUse(response, results);

                continue;
            }

            this.onUnexpectedResponse(response);
        }
    }

    abstract onEndTurn(response: TResponse): void;

    abstract isEndTurn(response: TResponse): boolean;

    abstract isToolUse(response: TResponse): boolean;

    abstract onToolUse(response: TResponse, results: any): void;

    abstract createMessage(): TRequest;

    abstract onUnexpectedResponse(response: TResponse): never;

    start(id: number): this {
        if (this.coroutine != null) {
            throw new Error(`[${this.id}] Pipeline broke - task has begun already!`);
        }

        this.id = id;
        this._state = TaskState.Waiting;
        this.coroutine = this.step();

        return this;
    }

    next(value: TResponse) {
        if (this.coroutine == null) {
            throw new Error(`[${this.id}] Pipeline broke - task has not been started!`);
        }

        try {
            return this.coroutine.next(value);
        } catch (e) {
            this._state = TaskState.Error;
            throw e;
        }
    }
}
