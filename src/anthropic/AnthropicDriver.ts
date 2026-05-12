import type { Tool as McpTool } from '@modelcontextprotocol/sdk/types.js';
import { Message, MessageParam, Tool, ToolUseBlock } from '@anthropic-ai/sdk/resources';
import { SystemCall } from '../core/SystemCall';
import { CallAgent, CallModel, CallTool } from '../core/Calls';
import { spawnAgent } from '../config/builtins';
import { AnthropicAgent } from './AnthropicAgent';
import { AgentToolDefinition } from '../core/Definitions';
import Anthropic from '@anthropic-ai/sdk';
import { Logger } from '../utils';
import { Driver } from '../core/Driver';

export class AnthropicDriver implements Driver {
    private anthropic = new Anthropic();

    constructor(private logger: Logger) {}

    onToolUse(journal: MessageParam[], response: Message, results: any) {
        journal.push({ role: 'user', content: results.flat() });
    }

    onUsage(usage: { input: number; output: number }, message: Message) {
        usage.input += message.usage.input_tokens;
        usage.output += message.usage.output_tokens;
    }

    getUsage(message: Message) {
        return {
            input: message.usage.input_tokens,
            output: message.usage.output_tokens,
            total: message.usage.input_tokens + message.usage.output_tokens,
        };
    }

    onResponse(journal: MessageParam[], message) {
        journal.push({ role: 'assistant', content: message.content });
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

    createMessage(agent: AnthropicAgent, journal: MessageParam[]) {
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
