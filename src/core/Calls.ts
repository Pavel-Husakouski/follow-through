import { SystemCall } from './SystemCall';
import { AgenticTask } from './AgenticTask';

export class CallAgent extends SystemCall {
    protected constructor(
        public agentName: string,
        public parameters: Record<string, string>,
        public toolUseId: string,
    ) {
        super();
    }

    static isIt(call: unknown): call is CallAgent {
        return call instanceof CallAgent;
    }

    static from(agentName: string, parameters: Record<string, string>, id: string) {
        return new CallAgent(agentName, parameters, id);
    }
}

export class CallTool extends SystemCall {
    protected constructor(public message: any) {
        super();
    }

    static from(message: any) {
        return new CallTool(message);
    }

    static isIt(call: unknown): call is CallTool {
        return call instanceof CallTool;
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

    static isIt(call: unknown): call is CallModel {
        return call instanceof CallModel;
    }
}
