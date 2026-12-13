import { SystemCall } from './SystemCall.js';
import { AgenticTask } from './AgenticTask.js';
import type { System } from './System.js';

export interface RawToolResult {
    content: unknown;
}

export abstract class ToolCall extends SystemCall {
    abstract toResultEntry(raw: RawToolResult): unknown;
}

export class CallAgent extends ToolCall {
    protected constructor(
        public readonly task: AgenticTask,
        public agentName: string,
        public parameters: Record<string, string>,
        public toolUseId: string,
    ) {
        super();
    }

    static from(task: AgenticTask, agentName: string, parameters: Record<string, string>, id: string) {
        return new CallAgent(task, agentName, parameters, id);
    }

    execute(system: System) {
        return system.spawn(this);
    }

    toResultEntry(raw: RawToolResult) {
        return this.task.toAgentResultEntry(this.toolUseId, raw.content);
    }
}

export class CallTool extends ToolCall {
    protected constructor(
        public readonly task: AgenticTask,
        public readonly name: string,
        public readonly args: Record<string, unknown>,
        public readonly toolUseId: string,
    ) {
        super();
    }

    static from(task: AgenticTask, name: string, args: Record<string, unknown>, id: string) {
        return new CallTool(task, name, args, id);
    }

    execute(system: System) {
        return system.drivers.callTool(this, system);
    }

    toResultEntry(raw: RawToolResult) {
        return this.task.toToolResultEntry(this.toolUseId, raw.content);
    }
}

export class CallBatch extends SystemCall {
    protected constructor(public readonly calls: ToolCall[]) {
        super();
    }

    static from(calls: ToolCall[]) {
        return new CallBatch(calls);
    }

    execute(system: System): Promise<RawToolResult[]> {
        return Promise.all(this.calls.map((call) => call.execute(system)));
    }
}

export class CallModel extends SystemCall {
    protected constructor(
        readonly task: AgenticTask,
        public message: any,
    ) {
        super();
    }

    static from(task: AgenticTask, message: any) {
        return new CallModel(task, message);
    }

    execute(system: System) {
        return system.drivers.callModel(this, system);
    }
}
