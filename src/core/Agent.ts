export interface AgentTool {
    mcp: string;
    actions: string[];
}

export class Agent {
    name: string;
    description: string;
    model: string;
    maxTokens: number;
    tools: AgentTool[];
    prompt: string;
    parameters: Record<string, string>;
    initialMessage?: string = 'Execute your task.';
    values: Record<string, string>;

    constructor(params: Agent) {
        this.name = params.name;
        this.description = params.description;
        this.model = params.model;
        this.maxTokens = params.maxTokens;
        this.tools = params.tools;
        this.prompt = params.prompt;
        this.parameters = params.parameters;
    }

    static from(agentDef: Agent, values: Record<string, string>): Agent {
        const name = agentDef.name;
        const description = agentDef.description;
        const model = agentDef.model;
        const maxTokens = agentDef.maxTokens;
        const parameters = agentDef.parameters;
        const prompt = Agent.substituteParameters(agentDef.prompt, values);
        const tools = agentDef.tools;

        return new Agent({ name, description, model, maxTokens, tools, prompt, parameters, values });
    }

    static substituteParameters(prompt: string, parameters: Record<string, string>) {
        return prompt.replace(/\{\{(\w+)}}/g, (_: any, k: string) => parameters[k] ?? `{{${k}}}`);
    }

    static toValues(
        inputBlock: Record<string, string> | undefined,
        inputArgs: Record<string, string>,
    ): Record<string, string> {
        if (!inputBlock) return {};

        const inputs: Record<string, string> = {};
        for (const key of Object.keys(inputBlock)) {
            const value = inputArgs[key];
            if (!value) throw new Error(`Agent requires input "${key}" but it was not provided`);
            inputs[key] = value;
        }
        return inputs;
    }
}
