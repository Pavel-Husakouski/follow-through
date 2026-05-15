import type { Message, MessageCreateParamsNonStreaming } from '@anthropic-ai/sdk/resources.js';
import { MessageParam, ToolResultBlockParam, ToolUseBlock } from '@anthropic-ai/sdk/resources';
import { AnthropicAgent } from './AnthropicAgent';
import { AgenticTask, CallModel, StopReason, Driver, RawToolResult, TaskDefinition, ToolCall } from '../core';
import { Logger } from '../utils';
import { AnthropicDriver } from './AnthropicDriver';

type AnthropicDriverContract = Driver<
    MessageCreateParamsNonStreaming,
    Message,
    AnthropicAgent,
    MessageParam,
    ToolUseBlock,
    ToolResultBlockParam
>;

interface AnthropicTaskDefinition {
    agent: AnthropicAgent;
    journal: MessageParam[];
    driver: AnthropicDriverContract;
}

export class AnthropicTask extends AgenticTask<
    MessageCreateParamsNonStreaming,
    Message,
    MessageParam,
    ToolResultBlockParam
> {
    readonly agent: AnthropicAgent;
    readonly driver: AnthropicDriverContract;

    protected constructor(definition: AnthropicTaskDefinition, logger: Logger) {
        super(definition.agent.name, definition.journal, logger);

        this.agent = definition.agent;
        this.driver = definition.driver;
        this.usage = this.driver.initialUsage();
    }

    static from(definition: TaskDefinition, driver: AnthropicDriver, logger: Logger) {
        return AnthropicTask.resume(definition, driver, logger);
    }

    static resume(definition: TaskDefinition, driver: AnthropicDriver, logger: Logger) {
        const tools = driver.toAnthropicTools(definition.agent.tools, definition.tools);
        const agent = AnthropicAgent.from(definition.agent, tools, definition.parameters);
        const journal = driver.kickoff(agent, definition.journal);

        return new AnthropicTask({ agent, journal, driver }, logger);
    }

    callModel(call: CallModel) {
        return this.driver.callModel(call);
    }

    protected toStopReason(response: Message): StopReason {
        return this.driver.toStopReason(response);
    }

    protected onMalformedToolCall(response: Message) {
        this.journal.push(...this.driver.onMalformedToolCall(response));
    }

    protected onUnexpected(response: Message) {
        this.logger.error('Unexpected response from model:', JSON.stringify(response));
    }

    protected onContinue(response: Message) {
        this.driver.onContinue(response);
    }

    protected onRefused(response: Message): unknown {
        this.logger.error('[model] refused:', JSON.stringify(response));

        return this.driver.onRefused(response);
    }

    protected onToolResults(response: Message, results: ToolResultBlockParam[]) {
        this.journal.push(...this.driver.toToolResultEntries(results, response));
    }

    protected toSystemCalls(response: Message): ToolCall[] {
        return this.driver.toSystemCalls(response);
    }

    protected onModelResponse(response: Message) {
        this.journal.push(this.driver.toResponseEntry(response));
        this.usage = this.driver.addUsage(this.usage, response);

        this.logger.log(`[model] usage:`, JSON.stringify(this.usage));
    }

    protected createMessage(): MessageCreateParamsNonStreaming {
        return this.driver.createMessage(this.agent, this.journal);
    }

    onEndTurn(_response: Message) {
        this.logger.log('Tokens', JSON.stringify(this.usage));
    }

    protected toToolResult(raw: RawToolResult): ToolResultBlockParam {
        return raw.call.formatResult(this.driver, raw.content) as ToolResultBlockParam;
    }
}
