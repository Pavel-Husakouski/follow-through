import { SystemCall } from './SystemCall';
import { CallModel, CallTool } from '../SystemCall';
import { StepByStep } from './StepByStep';

export enum TaskState {
    Idle = 'idle',
    Running = 'running',
    Waiting = 'waiting',
    Done = 'done',
    Error = 'error',
}

export abstract class Task<M = any> implements StepByStep {
    private id: number = null;
    private _state: TaskState = TaskState.Idle;
    protected initialMessage = 'Execute your task.';
    protected coroutine: Generator<SystemCall, SystemCall, M> = null;

    get state(): TaskState {
        return this._state;
    }

    abstract onInit(): void;

    abstract onResponse(message: M): void;

    abstract onUsage(usage: M): void;

    *step(): Generator<SystemCall> {
        this._state = TaskState.Running;
        this.onInit();

        while (true) {
            this._state = TaskState.Waiting;
            const response: M = yield CallModel.from(this.createMessage());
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

    abstract onEndTurn(response: M): void;

    abstract isEndTurn(response: M): boolean;

    abstract isToolUse(response: M): boolean;

    abstract onToolUse(response: M, results: any): void;

    abstract createMessage(): M;

    abstract onUnexpectedResponse(response: M): never;

    start(id: number): this {
        if (this.coroutine != null) {
            throw new Error(`[${this.id}] Pipeline broke - task has begun already!`);
        }

        this.id = id;
        this._state = TaskState.Waiting;
        this.coroutine = this.step();

        return this;
    }

    next(value: M) {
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
