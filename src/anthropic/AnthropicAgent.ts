import type { Tool } from '@anthropic-ai/sdk/resources';
import { AgentDefinition } from '../core/Definitions';
import { substituteParameters } from '../utils';

export class AnthropicAgent {
    name: string;
    description: string;
    model: string;
    maxTokens: number;
    tools: Tool[];
    prompt: string;
    initialMessage = 'Execute your task.';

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

    static from(agentDef: AgentDefinition, tools: Tool[], parameters: Record<string, string>): AnthropicAgent {
        const name = agentDef.name;
        const description = agentDef.description;
        const model = agentDef.model;
        const maxTokens = agentDef.max_tokens;
        const prompt = substituteParameters(agentDef.prompt, parameters);

        return new AnthropicAgent({ name, description, model, maxTokens, tools, prompt });
    }
}
