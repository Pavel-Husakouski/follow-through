import type { Message, MessageCreateParamsNonStreaming } from '@anthropic-ai/sdk/resources.js';
import { MessageParam, Tool, ToolResultBlockParam } from '@anthropic-ai/sdk/resources';
import { Agent, AgenticTask, CallAgent, CallTool, RawToolResult, StopReason, TaskDefinition, ToolCall } from '../core';
import { Logger } from '../utils';
import { AnthropicEncoder } from './AnthropicEncoder';

interface AnthropicTaskDefinition {
    agent: Agent;
    journal: MessageParam[];
    encoder: AnthropicEncoder;
    tools: Tool[];
}

export class AnthropicTask extends AgenticTask<MessageCreateParamsNonStreaming, Message, MessageParam> {
    readonly agent: Agent;
    readonly encoder: AnthropicEncoder;
    tools: Tool[];

    protected constructor(definition: AnthropicTaskDefinition, logger: Logger) {
        super(definition.agent.name, definition.journal, logger);

        this.agent = definition.agent;
        this.encoder = definition.encoder;
        this.tools = definition.tools;
        this.usage = this.encoder.createInitialUsage();
    }

    static from(definition: TaskDefinition, encoder: AnthropicEncoder, logger: Logger) {
        return AnthropicTask.resume(definition, encoder, logger);
    }

    static resume(definition: TaskDefinition, encoder: AnthropicEncoder, logger: Logger) {
        const tools = encoder.toAnthropicTools(definition.agent.tools, definition.tools);
        const agent = Agent.from(definition.agent, definition.values);
        const journal = encoder.createJournal(agent, definition.journal);

        return new AnthropicTask({ agent, journal, encoder, tools }, logger);
    }

    protected toStopReason(response: Message): StopReason {
        return this.encoder.toStopReason(response);
    }

    protected onMalformedToolCall(response: Message) {
        this.journal.push(...this.encoder.toMalformedToolCallEntries(response));
    }

    protected onUnexpected(response: Message) {
        this.logger.error('Unexpected response from model:', JSON.stringify(response));
    }

    protected onContinue(response: Message) {
        const usage = this.encoder.toUsage(response);

        this.logger.log(`[model] truncated, continuing, usage: ${JSON.stringify(usage)}`);
    }

    protected toRefuseReason(response: Message): unknown {
        this.logger.error('[model] refused:', JSON.stringify(response));

        return this.encoder.toRefuseReason(response);
    }

    protected onToolResult(call: ToolCall, raw: RawToolResult) {
        const result = call.toResultEntry(raw);

        this.journal.push(this.encoder.toToolResultEntry(result));
    }

    protected toToolCalls(response: Message): ToolCall[] {
        return this.encoder.toToolCalls(this, response);
    }

    protected onModelResponse(response: Message) {
        this.journal.push(this.encoder.toModelResponseEntry(response));
        const deltaUsage = this.encoder.toUsage(response);
        this.usage = this.encoder.addUsage(this.usage, deltaUsage);

        this.logger.log(`[model] delta usage:`, JSON.stringify(deltaUsage));
    }

    protected createRequest(): MessageCreateParamsNonStreaming {
        return this.encoder.createRequest(this, this.journal);
    }

    onEndTurn(_response: Message) {
        this.logger.log('Tokens', JSON.stringify(this.usage));
    }

    toToolResultEntry(toolUseId: string, content: unknown): ToolResultBlockParam {
        return this.encoder.createToolResultBlock(toolUseId, content);
    }

    toAgentResultEntry(toolUseId: string, content: unknown): ToolResultBlockParam {
        return this.encoder.createAgentResultBlock(toolUseId, content);
    }

    createCallTool(id: string, name: string, input: unknown): CallTool {
        return CallTool.from(this, name, input as Record<string, unknown>, id);
    }

    createCallAgent(id: string, agentName: string, parameters: Record<string, string>): CallAgent | null {
        return CallAgent.from(this, agentName, parameters, id);
    }
}
