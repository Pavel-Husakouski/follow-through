import type { Tool as McpTool } from '@modelcontextprotocol/sdk/types.js';
import type {
    ChatCompletion,
    ChatCompletionCreateParamsNonStreaming,
    ChatCompletionMessageFunctionToolCall,
    ChatCompletionMessageParam,
    ChatCompletionSystemMessageParam,
    ChatCompletionTool,
    ChatCompletionToolMessageParam,
} from 'openai/resources/chat';
import { Agent, StopReason, TokenUsage, AgentTool, type AgenticTask, ToolCall } from '../core/index.js';
import { spawnAgent } from './builtins.js';
import type { ProviderTask } from './ProviderTask.js';

export class ProviderEncoder {
    toStopReason(response: ChatCompletion): StopReason {
        const reason = response.choices[0]?.finish_reason;

        if (reason === 'stop') return StopReason.EndTurn;
        if (reason === 'tool_calls') return StopReason.ToolUse;
        if (reason === 'length') return StopReason.Continue;
        if (reason === 'content_filter') return StopReason.Refused;
        return StopReason.Unexpected;
    }

    toRefuseReason(response: ChatCompletion): Error {
        return new Error(`Model refused to respond (finish_reason=${response.choices[0]?.finish_reason})`);
    }

    toUsage(response: ChatCompletion): TokenUsage {
        const usage = response.usage;
        const input = usage?.prompt_tokens ?? 0;
        const output = usage?.completion_tokens ?? 0;
        const cacheRead = usage?.prompt_tokens_details?.cached_tokens ?? 0;

        return {
            input,
            output,
            cacheCreation: 0,
            cacheRead,
            tokensProcessed: input + output,
        };
    }

    toToolCalls(task: AgenticTask, response: ChatCompletion): ToolCall[] {
        return (response.choices[0]?.message?.tool_calls ?? [])
            .filter((call): call is ChatCompletionMessageFunctionToolCall => call.type === 'function')
            .map((call) => {
                const input = JSON.parse(call.function.arguments);

                if (call.function.name === spawnAgent.name) {
                    return task.createCallAgent(call.id, input['agent'], input['parameters'] ?? {});
                }

                return task.createCallTool(call.id, call.function.name, input);
            });
    }

    toModelResponseEntry(response: ChatCompletion): ChatCompletionMessageParam {
        const message = response.choices[0].message;

        return {
            role: 'assistant',
            content: message.content,
            tool_calls: message.tool_calls,
        };
    }

    toResultText(response: ChatCompletion): string {
        return response.choices[0]?.message?.content ?? '';
    }

    toMalformedToolCallEntries(response: ChatCompletion): ChatCompletionMessageParam[] {
        throw new Error(`Malformed tool call (finish_reason=${response.choices[0]?.finish_reason})`);
    }

    toOpenAiTools(agentTools: AgentTool[], mcpTools: McpTool[]): ChatCompletionTool[] {
        const allowed = new Set(agentTools.flatMap((entry) => entry.actions));

        return mcpTools
            .filter((tool) => allowed.has(tool.name))
            .map((tool) => ({
                type: 'function',
                function: {
                    name: tool.name,
                    description: tool.description ?? '',
                    parameters: tool.inputSchema as unknown as Record<string, unknown>,
                },
            }));
    }

    createInitialUsage(): TokenUsage {
        return { input: 0, output: 0, cacheCreation: 0, cacheRead: 0, tokensProcessed: 0 };
    }

    createJournal(agent: Agent, prior: readonly ChatCompletionMessageParam[]): ChatCompletionMessageParam[] {
        if (prior != null && prior.length !== 0) {
            return [...prior];
        }

        const text = agent.description
            ? `Your role: ${agent.description}\n\n${agent.initialMessage}`
            : agent.initialMessage;

        return [{ role: 'user', content: text }];
    }

    createRequest(
        task: ProviderTask,
        journal: readonly ChatCompletionMessageParam[],
    ): ChatCompletionCreateParamsNonStreaming {
        const systemMessage: ChatCompletionSystemMessageParam = { role: 'system', content: task.agent.prompt };

        return {
            model: task.slotConfig.model,
            messages: [systemMessage, ...journal],
            tools: task.tools,
        };
    }

    createToolResultEntry(toolCallId: string, content: unknown): ChatCompletionToolMessageParam {
        const text = typeof content === 'string' ? content : JSON.stringify(content);

        return { role: 'tool', tool_call_id: toolCallId, content: text };
    }

    createAgentResultEntry(toolCallId: string, content: unknown): ChatCompletionToolMessageParam {
        return { role: 'tool', tool_call_id: toolCallId, content: JSON.stringify({ result: content }) };
    }

    addUsage(acc: TokenUsage, delta: TokenUsage): TokenUsage {
        const result: TokenUsage = { ...acc };

        for (const key of Object.keys(delta)) {
            result[key] = (acc[key] ?? 0) + (delta[key] ?? 0);
        }

        return result;
    }
}
