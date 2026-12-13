import type {
    ChatCompletion,
    ChatCompletionCreateParamsNonStreaming,
    ChatCompletionMessageParam,
    ChatCompletionTool,
    ChatCompletionToolMessageParam,
} from 'openai/resources/chat';
import {
    Agent,
    AgenticTask,
    CallAgent,
    CallTool,
    RawToolResult,
    StopReason,
    TaskDefinition,
    ToolCall,
} from '../core/index.js';
import { Logger } from '../utils/index.js';
import { ProviderEncoder } from './ProviderEncoder.js';
import { SlotConfig } from './models.js';

interface ProviderTaskDefinition {
    agent: Agent;
    journal: ChatCompletionMessageParam[];
    encoder: ProviderEncoder;
    tools: ChatCompletionTool[];
    slotConfig: SlotConfig;
}

export class ProviderTask extends AgenticTask<
    ChatCompletionCreateParamsNonStreaming,
    ChatCompletion,
    ChatCompletionMessageParam
> {
    readonly agent: Agent;
    readonly encoder: ProviderEncoder;
    readonly slotConfig: SlotConfig;
    tools: ChatCompletionTool[];

    protected constructor(definition: ProviderTaskDefinition, logger: Logger) {
        super(definition.agent.name, definition.journal, logger);

        this.agent = definition.agent;
        this.encoder = definition.encoder;
        this.tools = definition.tools;
        this.slotConfig = definition.slotConfig;
        this.usage = this.encoder.createInitialUsage();
    }

    static from(definition: TaskDefinition, logger: Logger, slotConfig: SlotConfig) {
        return ProviderTask.resume(definition, logger, slotConfig);
    }

    static resume(definition: TaskDefinition, logger: Logger, slotConfig: SlotConfig) {
        const encoder = new ProviderEncoder();
        const tools = encoder.toOpenAiTools(definition.agent.tools, definition.tools);
        const agent = Agent.from(definition.agent, definition.values);
        const journal = encoder.createJournal(agent, definition.journal);

        return new ProviderTask({ agent, journal, encoder, tools, slotConfig }, logger);
    }

    protected toStopReason(response: ChatCompletion): StopReason {
        return this.encoder.toStopReason(response);
    }

    protected onMalformedToolCall(response: ChatCompletion) {
        this.journal.push(...this.encoder.toMalformedToolCallEntries(response));
    }

    protected onUnexpected(response: ChatCompletion) {
        this.logger.error('Unexpected response from model:', JSON.stringify(response));
    }

    protected onContinue(response: ChatCompletion) {
        const usage = this.encoder.toUsage(response);

        this.logger.log(`[model] truncated, continuing, usage: ${JSON.stringify(usage)}`);
    }

    protected toRefuseReason(response: ChatCompletion): unknown {
        this.logger.error('[model] refused:', JSON.stringify(response));

        return this.encoder.toRefuseReason(response);
    }

    protected onBatchToolResult(calls: ToolCall[], raws: RawToolResult[]) {
        const entries = calls.map((call, i) => call.toResultEntry(raws[i]) as ChatCompletionToolMessageParam);

        this.journal.push(...entries);
    }

    protected toToolCalls(response: ChatCompletion): ToolCall[] {
        return this.encoder.toToolCalls(this, response);
    }

    protected onModelResponse(response: ChatCompletion) {
        this.journal.push(this.encoder.toModelResponseEntry(response));

        const deltaUsage = this.encoder.toUsage(response);
        this.usage = this.encoder.addUsage(this.usage, deltaUsage);

        this.logger.log(`[model] delta usage:`, JSON.stringify(deltaUsage));
    }

    protected createRequest(): ChatCompletionCreateParamsNonStreaming {
        return this.encoder.createRequest(this, this.journal);
    }

    onEndTurn(_response: ChatCompletion) {
        this.logger.log('Tokens', JSON.stringify(this.usage));
    }

    toResultText(response: ChatCompletion): string {
        return this.encoder.toResultText(response);
    }

    toToolResultEntry(toolCallId: string, content: unknown): ChatCompletionToolMessageParam {
        return this.encoder.createToolResultEntry(toolCallId, content);
    }

    toAgentResultEntry(toolCallId: string, content: unknown): ChatCompletionToolMessageParam {
        return this.encoder.createAgentResultEntry(toolCallId, content);
    }

    createCallTool(id: string, name: string, input: unknown): CallTool {
        return CallTool.from(this, name, input as Record<string, unknown>, id);
    }

    createCallAgent(id: string, agentName: string, parameters: Record<string, string>): CallAgent {
        return CallAgent.from(this, agentName, parameters, id);
    }
}
