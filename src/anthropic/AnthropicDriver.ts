import type { Tool as McpTool } from '@modelcontextprotocol/sdk/types.js';
import {
    Message,
    MessageCreateParamsNonStreaming,
    MessageParam,
    Tool,
    ToolResultBlockParam,
    ToolUseBlock,
} from '@anthropic-ai/sdk/resources';
import { AgentToolDefinition, CallAgent, CallModel, CallTool, Driver, SystemCall, TokenUsage } from '../core';
import { spawnAgent } from '../config/builtins';
import { AnthropicAgent } from './AnthropicAgent';
import Anthropic from '@anthropic-ai/sdk';
import { Logger } from '../utils';

export class AnthropicDriver implements Driver<Message, ToolUseBlock, ToolResultBlockParam, MessageParam> {
    private anthropic = new Anthropic();

    constructor(private logger: Logger) {}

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

    onModelResponse(journal: MessageParam[], response: Message) {
        journal.push({ role: 'assistant', content: response.content });
    }

    onUnexpectedResponse(response: Message): never {
        throw new Error(`Unexpected stop reason: ${response.stop_reason}`);
    }

    createCallAgent(toolBlock: ToolUseBlock, spawnAgentToolName: string): CallAgent | null {
        if (toolBlock.name !== spawnAgentToolName) {
            return null;
        }

        const input = toolBlock.input as Record<string, unknown>;
        const agentName = input['agent'] as string;
        const parameters = (input['parameters'] ?? {}) as Record<string, string>;

        return CallAgent.from(agentName, parameters, toolBlock.id);
    }

    toSystemCalls(response: Message): SystemCall[] {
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

    isEndTurn(response: Message) {
        return response.stop_reason === 'end_turn';
    }

    isToolUse(response: Message) {
        return response.stop_reason === 'tool_use';
    }

    createMessage(agent: AnthropicAgent, journal: MessageParam[]): MessageCreateParamsNonStreaming {
        return {
            model: agent.model,
            max_tokens: agent.maxTokens,
            system: agent.prompt,
            tools: agent.tools,
            messages: journal,
        };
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

    toKickoff(agent: AnthropicAgent, journal: readonly MessageParam[]): MessageParam[] {
        if (journal != null && journal.length !== 0) {
            return [...journal];
        }
        const text = agent.description
            ? `Your role: ${agent.description}\n\n${agent.initialMessage}`
            : agent.initialMessage;

        return [{ role: 'user', content: [{ type: 'text', text }] }];
    }

    async callModel(call: CallModel) {
        const stream = this.anthropic.messages.stream(call.message);
        const message = await stream.finalMessage();

        return message;
    }
}
