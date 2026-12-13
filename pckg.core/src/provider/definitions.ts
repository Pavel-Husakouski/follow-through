import type { Tool as McpTool } from '@modelcontextprotocol/sdk/types.js';
import { Agent, TaskDefinition } from '../core/index.js';

export function toDefinition(agent: Agent, values: Record<string, string>, tools: McpTool[]): TaskDefinition {
    return { agent, tools, values: Agent.toValues(agent.parameters, values), journal: [] };
}
