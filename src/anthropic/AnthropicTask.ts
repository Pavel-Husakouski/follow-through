import type { Message, MessageCreateParamsNonStreaming } from '@anthropic-ai/sdk/resources.js';
import { AnthropicAgent } from './AnthropicAgent';
import { AgenticTask, CallModel, SystemCall, TaskDefinition } from '../core';
import { MessageParam, ToolResultBlockParam } from '@anthropic-ai/sdk/resources';
import { Logger } from '../utils';
import { AnthropicDriver } from './AnthropicDriver';

interface AnthropicTaskDefinition {
    agent: AnthropicAgent;
    journal: MessageParam[];
    driver: AnthropicDriver;
}

export class AnthropicTask extends AgenticTask<
    MessageCreateParamsNonStreaming,
    Message,
    MessageParam,
    ToolResultBlockParam
> {
    readonly agent: AnthropicAgent;
    readonly driver: AnthropicDriver;

    protected constructor(definition: AnthropicTaskDefinition, logger: Logger) {
        super(definition.agent.name, definition.journal, logger);

        this.agent = definition.agent;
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

    callModel(call: CallModel) {
        return this.driver.callModel(call);
    }

    protected isEndTurn(response: Message) {
        return this.driver.isEndTurn(response);
    }

    protected onUnexpectedResponse(response: Message) {
        this.driver.onUnexpectedResponse(response);
    }

    protected onToolResults(response: Message, results: ToolResultBlockParam[]) {
        this.driver.onToolResults(this.journal, results, response);
    }

    protected toSystemCalls(response: Message): SystemCall[] {
        const calls = this.driver.toSystemCalls(response);
        return calls;
    }

    protected isToolUse(response: Message): boolean {
        return this.driver.isToolUse(response);
    }

    protected onModelResponse(response: Message) {
        this.driver.onModelResponse(this.journal, response);

        const usage = this.driver.getUsage(response);

        this.onUsage(usage);
    }

    protected createMessage(): MessageCreateParamsNonStreaming {
        const message = this.driver.createMessage(this.agent, this.journal);

        return message;
    }

    onEndTurn(response: Message) {
        const usage = this.usage;

        this.logger.log(
            `Tokens — input: ${usage.input}, output: ${usage.output}, total: ${usage.input + usage.output}`,
        );

        this.complete(response);
    }

    private onUsage(usage: { input: number; output: number; total: number }) {
        this.usage.input += usage.input;
        this.usage.output += usage.output;
        this.usage.total += usage.total;
    }
}
