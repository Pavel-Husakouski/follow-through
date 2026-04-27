import type { Message, MessageCreateParamsNonStreaming, MessageParam, TextBlock } from '@anthropic-ai/sdk/resources.js';
import { AnthropicAgent } from './AnthropicAgent';
import { Task } from './core/Task';
import { TaskDefinition } from './Definitions';

export function anthropicTask(args: TaskDefinition) {
    const agent = AnthropicAgent.from(args.agent, args.tools, args.parameters);

    return new AnthropicTask({ agent });
}

export class AnthropicTask extends Task<MessageCreateParamsNonStreaming, Message> {
    private agent: AnthropicAgent;
    private usage = { input: 0, output: 0 };
    private journal: MessageParam[] = [];
    protected initialMessage = 'Execute your task.';

    constructor(params: { agent: AnthropicAgent; initialMessage?: string }) {
        super();
        this.agent = params.agent;
        this.initialMessage = params.initialMessage ?? this.initialMessage;
    }

    journalJson() {
        return JSON.stringify(this.journal, null, 2);
    }

    onUsage(message: Message) {
        this.usage.input += message.usage.input_tokens;
        this.usage.output += message.usage.output_tokens;
    }

    onInit() {
        const text = this.agent.toKickoff(this.initialMessage);

        this.journal.push({ role: 'user', content: [{ type: 'text', text }] });
    }

    createMessage() {
        return this.agent.createMessage(this.journal);
    }

    onResponse(message: Message) {
        process.stdout.write('\n');

        this.journal.push({ role: 'assistant', content: message.content });
    }

    onEndTurn(response: Message) {
        const text = response.content
            .filter((b) => b.type === 'text')
            .map((b: TextBlock) => b.text)
            .join('\n');

        console.log('Result:', text);
        console.log(
            `Tokens — input: ${this.usage.input}, output: ${this.usage.output}, total: ${this.usage.input + this.usage.output}`,
        );
    }

    isEndTurn(response: Message) {
        return response.stop_reason === 'end_turn';
    }

    isToolUse(response: Message) {
        return response.stop_reason === 'tool_use';
    }

    onToolUse(response: Message, results: any) {
        this.journal.push({ role: 'user', content: results });
    }

    onUnexpectedResponse(response: Message): never {
        throw new Error(`Unexpected stop reason: ${response.stop_reason}`);
    }
}
