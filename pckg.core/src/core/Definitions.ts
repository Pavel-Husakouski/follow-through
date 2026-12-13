import { Tool as McpTool } from '@modelcontextprotocol/sdk/types.js';
import { Agent } from './Agent.js';

export enum StopReason {
    EndTurn = 'EndTurn',
    ToolUse = 'ToolUse',
    Continue = 'Continue',
    Refused = 'Refused',
    RetryToolCall = 'RetryToolCall',
    Unexpected = 'Unexpected',
}

export interface TaskDefinition {
    agent: Agent;
    tools: McpTool[];
    values: Record<string, string>;
    journal: any[];
}
