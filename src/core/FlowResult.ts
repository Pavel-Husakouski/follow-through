export type FlowOutputs = Record<string, string | string[]>;

export interface FlowRunResult {
    stopped: boolean;
    reason?: string;
    outputs: Record<string, FlowOutputs>;
}
