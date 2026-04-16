import { SystemCall } from './SystemCall';
import { CallModel, CallTool } from '../SystemCall';
import { StepByStep } from './StepByStep';

export abstract class Task<M> implements StepByStep {
    protected initialMessage = 'Execute your task.';

    abstract onInit(): void;

    abstract onResponse(message: M): void;

    abstract onUsage(usage: M): void;

    async *step(): AsyncGenerator<SystemCall> {
        this.onInit();

        while (true) {
            const response: M = await (yield CallModel.from(this.createMessage()));

            this.onResponse(response);
            this.onUsage(response);

            if (this.isEndTurn(response)) {
                this.onEndTurn(response);

                break;
            }

            if (this.isToolUse(response)) {
                const results = await (yield CallTool.from(response));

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
}
