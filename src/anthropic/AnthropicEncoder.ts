import type { Tool as McpTool } from '@modelcontextprotocol/sdk/types.js';
import type {
    CacheControlEphemeral,
    Message,
    MessageCreateParamsNonStreaming,
    MessageParam,
    Tool,
    ToolResultBlockParam,
    ToolUseBlock,
} from '@anthropic-ai/sdk/resources';
import { Agent, StopReason, TokenUsage, AgentTool, type AgenticTask, ToolCall } from '../core';
import { spawnAgent } from '../config/builtins';
import type { AnthropicTask } from './AnthropicTask';

export class AnthropicEncoder {
    constructor() {}

    toStopReason(response: Message): StopReason {
        if (response.stop_reason === 'end_turn') return StopReason.EndTurn;
        if (response.stop_reason === 'tool_use') return StopReason.ToolUse;
        if (response.stop_reason === 'max_tokens') return StopReason.Continue;
        return StopReason.Unexpected;
    }

    toRefuseReason(response: Message): Error {
        return new Error(`Model refused to respond (stop_reason=${response.stop_reason})`);
    }

    toUsage(response: Message): TokenUsage {
        const input = response.usage.input_tokens;
        const output = response.usage.output_tokens;
        const cacheCreation = response.usage.cache_creation_input_tokens ?? 0;
        const cacheRead = response.usage.cache_read_input_tokens ?? 0;

        return {
            input,
            output,
            cacheCreation,
            cacheRead,
            total: input + output + cacheCreation + cacheRead,
        };
    }

    toToolCalls(task: AgenticTask, response: Message): ToolCall[] {
        return response.content
            .filter((b) => b.type === 'tool_use')
            .map((b) => {
                const block = b as ToolUseBlock;

                if (block.name === spawnAgent.name) {
                    const agentName = block.input['agent'];
                    const parameters = block.input['parameters'] ?? {};

                    return task.createCallAgent(block.id, agentName, parameters);
                }

                return task.createCallTool(block.id, block.name, block.input);
            });
    }

    toModelResponseEntry(response: Message): MessageParam {
        return { role: 'assistant', content: response.content };
    }

    toToolResultEntry(toolResults: ToolResultBlockParam[]): MessageParam {
        return { role: 'user', content: toolResults };
    }

    toMalformedToolCallEntries(response: Message): MessageParam[] {
        throw new Error(`Anthropic does not signal malformed tool calls (stop_reason=${response.stop_reason})`);
    }

    toAnthropicTools(agentTools: AgentTool[], mcpTools: McpTool[]): Tool[] {
        const allowed = new Set(agentTools.flatMap((entry) => entry.actions));

        const tools = mcpTools
            .filter((t) => allowed.has(t.name))
            .map((t) => ({
                name: t.name,
                description: t.description ?? '',
                input_schema: t.inputSchema as Tool['input_schema'],
                cache_control: null
            }));

        if (tools.length > 0) {
            const cacheControl: CacheControlEphemeral = { type: 'ephemeral' };
            tools[tools.length - 1] = { ...tools[tools.length - 1], cache_control: cacheControl };
        }

        return tools;
    }

    createInitialUsage(): TokenUsage {
        return { input: 0, output: 0, cacheCreation: 0, cacheRead: 0, total: 0 };
    }

    createJournal(agent: Agent, prior: readonly MessageParam[]): MessageParam[] {
        if (prior != null && prior.length !== 0) {
            return [...prior];
        }
        const text = agent.description
            ? `Your role: ${agent.description}\n\n${agent.initialMessage}`
            : agent.initialMessage;

        return [{ role: 'user', content: [{ type: 'text', text }] }];
    }

    createRequest(task: AnthropicTask, journal: readonly MessageParam[]): MessageCreateParamsNonStreaming {
        return {
            model: task.agent.model,
            max_tokens: task.agent.maxTokens,
            system: task.agent.prompt,
            tools: task.tools,
            messages: [...journal],
        };
    }

    createToolResultBlock(toolUseId: string, content: unknown): ToolResultBlockParam {
        const text = typeof content === 'string' ? content : JSON.stringify(content);

        return { type: 'tool_result', tool_use_id: toolUseId, content: text };
    }

    createAgentResultBlock(toolUseId: string, content: unknown): ToolResultBlockParam {
        return { type: 'tool_result', tool_use_id: toolUseId, content: JSON.stringify({ result: content }) };
    }

    addUsage(acc: TokenUsage, delta: TokenUsage): TokenUsage {
        const result: TokenUsage = { ...acc };

        for (const key of Object.keys(delta)) {
            result[key] = (acc[key] ?? 0) + (delta[key] ?? 0);
        }

        return result;
    }
}
