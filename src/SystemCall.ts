import { SystemCall } from './core/SystemCall';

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
