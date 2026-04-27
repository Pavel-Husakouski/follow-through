import { ToolUseBlock } from '@anthropic-ai/sdk/resources.js';
import { SystemCall } from './core/SystemCall';

export class CallAgent extends SystemCall {
    protected constructor(
        public agentName: string,
        public parameters: Record<string, string>,
        public toolUseId: string,
    ) {
        super();
    }

    static from(toolBlock: ToolUseBlock, spawnAgentToolName: string): CallAgent | null {
        if (toolBlock.name !== spawnAgentToolName) {
            return null;
        }

        const input = toolBlock.input as Record<string, unknown>;
        const agentName = input['agent'] as string;
        const parameters = (input['parameters'] ?? {}) as Record<string, string>;

        return new CallAgent(agentName, parameters, toolBlock.id);
    }

    static isIt(call: unknown): call is CallAgent {
        return call instanceof CallAgent;
    }
}

export class CallTool extends SystemCall {
    protected constructor(public message: ToolUseBlock) {
        super();
    }

    static from(message: ToolUseBlock) {
        return new CallTool(message);
    }

    static isIt(call: unknown): call is CallTool {
        return call instanceof CallTool;
    }
}

export class CallModel extends SystemCall {
    protected constructor(public message: any) {
        super();
    }

    static from(message: any) {
        return new CallModel(message);
    }

    static isIt(call: unknown): call is CallModel {
        return call instanceof CallModel;
    }
}
