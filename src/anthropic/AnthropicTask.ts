import type { Message, MessageCreateParamsNonStreaming } from '@anthropic-ai/sdk/resources.js';
import { MessageParam, Tool, ToolResultBlockParam } from '@anthropic-ai/sdk/resources';
import { Agent, AgenticTask, CallAgent, CallTool, RawToolResult, StopReason, TaskDefinition, ToolCall } from '../core';
import { Logger } from '../utils';
import { AnthropicDriver } from './AnthropicDriver';

interface AnthropicTaskDefinition {
    agent: Agent;
    journal: MessageParam[];
    driver: AnthropicDriver;
    tools: Tool[];
}

export class AnthropicTask extends AgenticTask<
    MessageCreateParamsNonStreaming,
    Message,
    MessageParam,
    ToolResultBlockParam
> {
    readonly agent: Agent;
    readonly driver: AnthropicDriver;
    tools: Tool[];

    protected constructor(definition: AnthropicTaskDefinition, logger: Logger) {
        super(definition.agent.name, definition.journal, logger);

        this.agent = definition.agent;
        this.driver = definition.driver;
        this.tools = definition.tools;
        this.usage = this.driver.createInitialUsage();
    }

    static from(definition: TaskDefinition, driver: AnthropicDriver, logger: Logger) {
        return AnthropicTask.resume(definition, driver, logger);
    }

    static resume(definition: TaskDefinition, driver: AnthropicDriver, logger: Logger) {
        const tools = driver.toAnthropicTools(definition.agent.tools, definition.tools);
        const agent = Agent.from(definition.agent, definition.values);
        const journal = driver.createJournal(agent, definition.journal);

        return new AnthropicTask({ agent, journal, driver, tools }, logger);
    }

    protected toStopReason(response: Message): StopReason {
        return this.driver.toStopReason(response);
    }

    protected onMalformedToolCall(response: Message) {
        this.journal.push(...this.driver.toMalformedToolCallEntries(response));
    }

    protected onUnexpected(response: Message) {
        this.logger.error('Unexpected response from model:', JSON.stringify(response));
    }

    protected onContinue(response: Message) {
        const usage = this.driver.toUsage(response);

        this.logger.log(`[model] truncated, continuing, usage: ${JSON.stringify(usage)}`);
    }

    protected toRefuseReason(response: Message): unknown {
        this.logger.error('[model] refused:', JSON.stringify(response));

        return this.driver.toRefuseReason(response);
    }

    protected onToolResult(call: ToolCall, raw: RawToolResult) {
        const result = call.toResultEntry(raw);

        this.journal.push(this.driver.toToolResultEntry(result));
    }

    protected toToolCalls(response: Message): ToolCall[] {
        return this.driver.toToolCalls(this, response);
    }

    protected onModelResponse(response: Message) {
        this.journal.push(this.driver.toModelResponseEntry(response));
        const deltaUsage = this.driver.toUsage(response);
        this.usage = this.driver.addUsage(this.usage, deltaUsage);

        this.logger.log(`[model] usage:`, JSON.stringify(this.usage));
    }

    protected createRequest(): MessageCreateParamsNonStreaming {
        return this.driver.createRequest(this, this.journal);
    }

    onEndTurn(_response: Message) {
        this.logger.log('Tokens', JSON.stringify(this.usage));
    }

    toToolResultEntry(toolUseId: string, content: unknown): ToolResultBlockParam {
        return this.driver.createToolResultBlock(toolUseId, content);
    }

    toAgentResultEntry(toolUseId: string, content: unknown): ToolResultBlockParam {
        return this.driver.createAgentResultBlock(toolUseId, content);
    }

    createCallTool(id: string, name: string, input: unknown): CallTool {
        return CallTool.from(this, name, input as Record<string, unknown>, id);
    }

    createCallAgent(id: string, agentName: string, parameters: Record<string, string>): CallAgent | null {
        return CallAgent.from(this, agentName, parameters, id);
    }
}
