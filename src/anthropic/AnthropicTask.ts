import type { Message, MessageCreateParamsNonStreaming } from '@anthropic-ai/sdk/resources.js';
import { AnthropicAgent } from './AnthropicAgent';
import { CallModel } from '../core/Calls';
import { SystemCall } from '../core/SystemCall';
import { Task, TaskState } from '../core/Task';
import { TaskDefinition } from '../core/Definitions';
import { MessageParam } from '@anthropic-ai/sdk/resources';
import { Logger } from '../utils';
import { AnthropicDriver } from './AnthropicDriver';

interface AnthropicTaskDefinition {
    agent: AnthropicAgent;
    journal: MessageParam[];
    driver: AnthropicDriver;
}

export class AnthropicTask extends Task<MessageCreateParamsNonStreaming, Message, MessageParam> {
    readonly agent: AnthropicAgent;
    readonly usage = { input: 0, output: 0 };
    readonly logger: Logger;
    readonly driver: AnthropicDriver;

    protected id: number = null;
    protected coAgenticLoop: Generator<SystemCall, void, Message> = null;

    protected constructor(definition: AnthropicTaskDefinition, logger: Logger) {
        super(definition.agent.name, definition.journal);

        this.agent = definition.agent;
        this.logger = logger;
        this.driver = definition.driver;
    }

    static from(definition: TaskDefinition, logger: Logger) {
        return AnthropicTask.resume(definition, logger);
    }

    static resume(definition: TaskDefinition, logger: Logger) {
        const driver = new AnthropicDriver(logger);
        const tools = driver.toAnthropicTools(definition.agent.tools, definition.tools);
        const agent = AnthropicAgent.from(definition.agent, tools, definition.parameters);
        const journal = driver.toKickoff(agent, definition.journal);

        return new AnthropicTask({ agent, journal, driver }, logger);
    }

    *agenticLoop(): Generator<SystemCall, void, Message> {
        this._state = TaskState.Running;

        while (true) {
            this._state = TaskState.Blocked;
            const message = this.driver.createMessage(this.agent, this.journal);
            const response: Message = yield CallModel.from(this, message);
            this._state = TaskState.Running;

            this.driver.onResponse(this.journal, response);
            this.driver.onUsage(this.usage, response);

            if (this.driver.isEndTurn(response)) {
                this.onEndTurn(response);
                this._state = TaskState.Done;

                break;
            }

            if (this.driver.isToolUse(response)) {
                const calls = this.driver.toSystemCalls(response);
                const results: any[] = [];

                for (const call of calls) {
                    this._state = TaskState.Blocked;
                    const result = yield call;
                    this._state = TaskState.Running;

                    results.push(result);
                }

                this.driver.onToolUse(this.journal, response, results);

                continue;
            }

            this.driver.onUnexpectedResponse(response);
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

    step(value: Message) {
        if (this.coAgenticLoop == null) {
            throw new Error(`[${this.id}] Pipeline broke - task has not been started!`);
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

    onEndTurn(response: Message) {
        const usage = this.driver.getUsage(response);

        this.logger.log(`Tokens — input: ${usage.input}, output: ${usage.output}, total: ${usage.total}`);

        this.complete(response);
    }
}
