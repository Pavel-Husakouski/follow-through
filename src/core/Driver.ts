import { CallModel, CallTool } from './Calls';
import { TokenUsage } from './AgenticTask';

export interface Driver<TResponse = any, TToolCall = any, TToolResult = any, TJournalEntry = any> {
    callModel(call: CallModel): Promise<TResponse>;

    initialUsage(): TokenUsage;
    extractUsage(response: TResponse): TokenUsage;
    addUsage(acc: TokenUsage, response: TResponse): TokenUsage;

    formatToolResult(call: CallTool<TToolCall>, content: unknown): TToolResult;
    formatAgentResult(toolUseId: string, content: unknown): TToolResult;

    toResponseEntry(response: TResponse): TJournalEntry;
    toToolResultEntries(results: TToolResult[], response: TResponse): TJournalEntry[];
}
