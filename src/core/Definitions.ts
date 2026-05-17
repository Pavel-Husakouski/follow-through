import { Tool as McpTool } from '@modelcontextprotocol/sdk/types.js';
import { TokenUsage } from './AgenticTask';

export interface AgentToolDefinition {
    mcp: string;
    actions: string[];
}

export interface AgentDefinition {
    name: string;
    description: string;
    model: string;
    max_tokens: number;
    tools: AgentToolDefinition[];
    parameters: Record<string, string>;
    prompt: string;
}

export interface TaskDefinition {
    agent: AgentDefinition;
    tools: McpTool[];
    parameters: Record<string, string>;
    journal: any[];
}
