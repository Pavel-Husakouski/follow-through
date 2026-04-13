import type { MessageParam, TextBlock, Message, Usage } from '@anthropic-ai/sdk/resources.js';
import { Agent } from './Agent';
import { StepByStep } from './StepByStep';
import { CallModel, SystemCall, ToolUse } from './SystemCall';

export class Task implements StepByStep {
    private agent;
    private usage = { input: 0, output: 0 };
    journal: MessageParam[] = [];
    private initialMessage = 'Execute your task.';

    constructor(params: { agent: Agent; initialMessage?: string }) {
        this.agent = params.agent;
        this.initialMessage = params.initialMessage ?? this.initialMessage;
    }

    onUsage(usage: Usage) {
        this.usage.input += usage.input_tokens;
        this.usage.output += usage.output_tokens;
    }

    onInit() {
        const text = this.agent.toKickoff(this.initialMessage);

        this.journal.push({ role: 'user', content: [{ type: 'text', text }] });
    }

    onResponse(message: Message) {
        process.stdout.write('\n');

        this.onUsage(message.usage);

        this.journal.push({ role: 'assistant', content: message.content });
    }

    async *step(): AsyncGenerator<SystemCall> {
        this.onInit();

        while (true) {
            const response: Message = yield CallModel.from(this.agent.createMessage(this.journal));

            this.onResponse(response);

            if (response.stop_reason === 'end_turn') {
                this.onEndTurn(response);

                break;
            }

            if (response.stop_reason === 'tool_use') {
                const results = yield ToolUse.from(response);

                this.onToolUse(response, results);

                continue;
            }

            throw new Error(`Unexpected stop reason: ${response.stop_reason}`);
        }
    }

    private onEndTurn(response: Message) {
        const text = response.content
            .filter((b) => b.type === 'text')
            .map((b: TextBlock) => b.text)
            .join('\n');

        console.log('Result:', text);
        console.log(
            `Tokens — input: ${this.usage.input}, output: ${this.usage.output}, total: ${this.usage.input + this.usage.output}`,
        );
    }

    private onToolUse(response: Message, results: any) {
        this.journal.push({ role: 'user', content: results });
    }
}
