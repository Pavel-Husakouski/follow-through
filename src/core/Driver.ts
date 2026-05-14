import { CallModel, CallTool, ToolCall } from './Calls';
import { TokenUsage } from './AgenticTask';

export type Classification = 'end_turn' | 'tool_use' | 'unexpected';

export interface Driver<
    TRequest = any,
    TResponse = any,
    TAgent = any,
    TJournalEntry = any,
    TToolCall = any,
    TToolResult = any,
> {
    callModel(call: CallModel): Promise<TResponse>;

    initialUsage(): TokenUsage;
    extractUsage(response: TResponse): TokenUsage;
    addUsage(acc: TokenUsage, response: TResponse): TokenUsage;

    kickoff(agent: TAgent, prior: readonly TJournalEntry[]): TJournalEntry[];
    createMessage(agent: TAgent, journal: readonly TJournalEntry[]): TRequest;
    classify(response: TResponse): Classification;
    toSystemCalls(response: TResponse): ToolCall[];

    toResponseEntry(response: TResponse): TJournalEntry;
    toToolResultEntries(results: TToolResult[], response: TResponse): TJournalEntry[];

    formatToolResult(call: CallTool<TToolCall>, content: unknown): TToolResult;
    formatAgentResult(toolUseId: string, content: unknown): TToolResult;

    onUnexpected(response: TResponse): never;
}
