import type { MessageParam, Tool } from '@anthropic-ai/sdk/resources/messages/messages';
import type { Tool as McpTool } from '@modelcontextprotocol/sdk/types.js';

export class Agent {
    name: string;
    description: string;
    model: string;
    maxTokens: number;
    tools: Tool[];
    prompt: string;

    constructor(params: {
        name: string;
        description: string;
        model: string;
        maxTokens: number;
        tools: Tool[];
        prompt: string;
    }) {
        this.name = params.name;
        this.description = params.description;
        this.model = params.model;
        this.maxTokens = params.maxTokens;
        this.tools = params.tools;
        this.prompt = params.prompt;
    }

    static from(agentDef: any, mcpTools: McpTool[], inputs: Record<string, string>): Agent {
        const name = agentDef.name;
        const description = agentDef.description;
        const model = agentDef.model;
        const maxTokens = agentDef.max_tokens;
        const tools = toAnthropicTools(agentDef.tools, mcpTools);
        const prompt = agentDef.prompt.replace(/\{\{(\w+)}}/g, (_: any, k: string) => inputs[k] ?? `{{${k}}}`);

        return new Agent({ name, description, model, maxTokens, tools, prompt });
    }

    toKickoff(initialMessage: string): string {
        return this.description ? `Your role: ${this.description}\n\n${initialMessage}` : initialMessage;
    }

    createMessage(messages: MessageParam[]) {
        return {
            model: this.model,
            max_tokens: this.maxTokens,
            system: this.prompt,
            tools: this.tools,
            messages,
        };
    }
}

function toAnthropicTools(agentTools: any, mcpTools: McpTool[]): Tool[] {
    const allowed = new Set(agentTools[0].actions);

    return mcpTools
        .filter((t) => allowed.has(t.name))
        .map((t) => ({
            name: t.name,
            description: t.description ?? '',
            input_schema: t.inputSchema as Tool['input_schema'],
        }));
}
