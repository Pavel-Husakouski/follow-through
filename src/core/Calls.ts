import { SystemCall } from './SystemCall';
import { AgenticTask } from './AgenticTask';
import type { System } from './System';

export class CallAgent extends SystemCall {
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
        return system.callAgent(this);
    }
}

export class CallTool extends SystemCall {
    protected constructor(public message: any) {
        super();
    }

    static from(message: any) {
        return new CallTool(message);
    }

    execute(system: System) {
        return system.callTool(this);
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

    execute(_system: System) {
        return this.task.callModel(this);
    }
}
