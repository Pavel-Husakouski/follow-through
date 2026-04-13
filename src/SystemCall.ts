import Anthropic from '@anthropic-ai/sdk';

export class SystemCall {}

export class ToolUse extends SystemCall {
    protected constructor(public response: Anthropic.Messages.Message) {
        super();
    }

    static from(response: Anthropic.Messages.Message) {
        return new ToolUse(response);
    }
}

export class CallModel extends SystemCall {
    protected constructor(public message: Anthropic.Messages.MessageStreamParams) {
        super();
    }

    static from(message: Anthropic.Messages.MessageStreamParams) {
        return new CallModel(message);
    }
}
