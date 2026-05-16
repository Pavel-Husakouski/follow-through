import type { Tool as McpTool } from '@modelcontextprotocol/sdk/types.js';
import type {
    Message,
    MessageCreateParamsNonStreaming,
    MessageParam,
    Tool,
    ToolResultBlockParam,
    ToolUseBlock,
} from '@anthropic-ai/sdk/resources';
import { AgentToolDefinition, CallAgent, CallModel, CallTool, StopReason, Driver, ToolCall, TokenUsage } from '../core';
import { spawnAgent } from '../config/builtins';
import { AnthropicAgent } from './AnthropicAgent';
import type Anthropic from '@anthropic-ai/sdk';
import { Logger } from '../utils';

export class AnthropicDriver implements Driver<
    MessageCreateParamsNonStreaming,
    Message,
    AnthropicAgent,
    MessageParam,
    ToolUseBlock,
    ToolResultBlockParam
> {
    constructor(
        private anthropic: Anthropic,
        private logger: Logger,
    ) {}

    async callModel(call: CallModel): Promise<Message> {
        this.logger.hidden(`[callModel] ${call.task.name} ${JSON.stringify(call.message, null, 2)}`);
        const stream = this.anthropic.messages.stream(call.message);

        stream.on('message', (message) => {
           this.logger.hidden(`[stream] ${JSON.stringify(message, null, 2)}`);
        });


        return stream.finalMessage();
    }

    initialUsage(): TokenUsage {
        return { input: 0, output: 0, total: 0 };
    }

    extractUsage(response: Message): TokenUsage {
        return {
            input: response.usage.input_tokens,
            output: response.usage.output_tokens,
            total: response.usage.input_tokens + response.usage.output_tokens,
        };
    }

    addUsage(acc: TokenUsage, response: Message): TokenUsage {
        const delta = this.extractUsage(response);
        const result: TokenUsage = { ...acc };
        for (const key of Object.keys(delta)) {
            result[key] = (acc[key] ?? 0) + (delta[key] ?? 0);
        }
        return result;
    }

    kickoff(agent: AnthropicAgent, prior: readonly MessageParam[]): MessageParam[] {
        if (prior != null && prior.length !== 0) {
            return [...prior];
        }
        const text = agent.description
            ? `Your role: ${agent.description}\n\n${agent.initialMessage}`
            : agent.initialMessage;

        return [{ role: 'user', content: [{ type: 'text', text }] }];
    }

    createMessage(agent: AnthropicAgent, journal: readonly MessageParam[]): MessageCreateParamsNonStreaming {
        return {
            model: agent.model,
            max_tokens: agent.maxTokens,
            system: agent.prompt,
            tools: agent.tools,
            messages: [...journal],
        };
    }

    toStopReason(response: Message): StopReason {
        if (response.stop_reason === 'end_turn') return StopReason.EndTurn;
        if (response.stop_reason === 'tool_use') return StopReason.ToolUse;
        if (response.stop_reason === 'max_tokens') return StopReason.Continue;
        return StopReason.Unexpected;
    }

    toSystemCalls(response: Message): ToolCall[] {
        return response.content
            .filter((b) => b.type === 'tool_use')
            .map((b) => {
                const block = b as ToolUseBlock;
                return (
                    this.createCallAgent(block, spawnAgent.name) ??
                    CallTool.from(block.name, block.input as Record<string, unknown>, block)
                );
            });
    }

    toResponseEntry(response: Message): MessageParam {
        return { role: 'assistant', content: response.content };
    }

    toToolResultEntries(results: ToolResultBlockParam[], _response: Message): MessageParam[] {
        return [{ role: 'user', content: results }];
    }

    formatToolResult(call: CallTool<ToolUseBlock>, content: unknown): ToolResultBlockParam {
        const text = typeof content === 'string' ? content : JSON.stringify(content);
        return { type: 'tool_result', tool_use_id: call.raw.id, content: text };
    }

    formatAgentResult(toolUseId: string, content: unknown): ToolResultBlockParam {
        return { type: 'tool_result', tool_use_id: toolUseId, content: JSON.stringify({ result: content }) };
    }

    onContinue(response: Message): void {
        this.logger.log(`[model] truncated at max_tokens (${response.usage.output_tokens} out); continuing`);
    }

    onRefused(response: Message): Error {
        return new Error(`Model refused to respond (stop_reason=${response.stop_reason})`);
    }

    onMalformedToolCall(response: Message): MessageParam[] {
        throw new Error(`Anthropic does not signal malformed tool calls (stop_reason=${response.stop_reason})`);
    }

    toAnthropicTools(agentTools: AgentToolDefinition[], mcpTools: McpTool[]): Tool[] {
        const allowed = new Set(agentTools.flatMap((entry) => entry.actions));

        return mcpTools
            .filter((t) => allowed.has(t.name))
            .map((t) => ({
                name: t.name,
                description: t.description ?? '',
                input_schema: t.inputSchema as Tool['input_schema'],
            }));
    }

    private createCallAgent(toolBlock: ToolUseBlock, spawnAgentToolName: string): CallAgent | null {
        if (toolBlock.name !== spawnAgentToolName) {
            return null;
        }

        const input = toolBlock.input as Record<string, unknown>;
        const agentName = input['agent'] as string;
        const parameters = (input['parameters'] ?? {}) as Record<string, string>;

        return CallAgent.from(agentName, parameters, toolBlock.id);
    }
}
