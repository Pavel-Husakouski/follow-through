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

export class AnthropicDriver implements Driver {
    private anthropic = new Anthropic();

    constructor(private logger: Logger) {}

    onToolResults(journal: MessageParam[], results: ToolResultBlockParam[], response: Message) {
        journal.push({ role: 'user', content: results });
    }

    getUsage(message: Message): TokenUsage {
        return {
            input: message.usage.input_tokens,
            output: message.usage.output_tokens,
            total: message.usage.input_tokens + message.usage.output_tokens,
        };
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
                return this.createCallAgent(block, spawnAgent.name) ?? CallTool.from(block);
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

    toKickoff(agent: AnthropicAgent, journal: MessageParam[]): MessageParam[] {
        if (journal != null && journal.length !== 0) {
            return journal;
        }
        const text = agent.description
            ? `Your role: ${agent.description}\n\n${agent.initialMessage}`
            : agent.initialMessage;

        return [{ role: 'user', content: [{ type: 'text', text }] }];
    }

    async callModel(call: CallModel) {
        const stream = this.anthropic.messages.stream(call.message);
        const message = await stream.finalMessage();

        this.logger.log(`[model] usage:`, {
            input: message.usage.input_tokens,
            output: message.usage.output_tokens,
        });

        return message;
    }
}
