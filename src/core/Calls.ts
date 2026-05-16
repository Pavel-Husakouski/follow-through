import { SystemCall } from './SystemCall';
import { AgenticTask } from './AgenticTask';
import type { System } from './System';
import type { Driver } from './Driver';

export interface RawToolResult {
    call: ToolCall;
    content: unknown;
}

export abstract class ToolCall extends SystemCall {
    abstract formatResult(driver: Driver, content: unknown): unknown;
}

export class CallAgent extends ToolCall {
    protected constructor(
        public agentName: string,
        public parameters: Record<string, string>,
        public toolUseId: string,
    ) {
        super();
    }

    static from(agentName: string, parameters: Record<string, string>, id: string) {
        return new CallAgent(agentName, parameters, id);
    }

    execute(system: System) {
        return system.resources.callAgent(this, system);
    }

    formatResult(driver: Driver, content: unknown) {
        return driver.formatAgentResult(this.toolUseId, content);
    }
}

export class CallTool<TToolCall = unknown> extends ToolCall {
    protected constructor(
        public readonly name: string,
        public readonly args: Record<string, unknown>,
        public readonly raw: TToolCall,
    ) {
        super();
    }

    static from<T>(name: string, args: Record<string, unknown>, raw: T) {
        return new CallTool<T>(name, args, raw);
    }

    execute(system: System) {
        return system.resources.callTool(this, system);
    }

    formatResult(driver: Driver, content: unknown) {
        return driver.formatToolResult(this, content);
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
        return system.resources.callModel(this, system);
    }
}
