import { Tool as McpTool } from '@modelcontextprotocol/sdk/types.js';

export const spawnAgent: McpTool = {
    name: 'spawn_agent',
    description: 'Spawn a sub-agent by name, pass parameters to it, and wait for its result.',
    inputSchema: {
        type: 'object',
        properties: {
            agent: {
                type: 'string',
                description: 'The name of the agent to spawn (must match an agent YAML file name).',
            },
            parameters: {
                type: 'object',
                description: 'Key/value parameters to inject into the agent prompt.',
                additionalProperties: { type: 'string' },
            },
        },
        required: ['agent', 'parameters'],
    } as McpTool['inputSchema'],
};
