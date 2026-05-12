import type { Message, MessageCreateParamsNonStreaming, TextBlock, ToolUseBlock } from '@anthropic-ai/sdk/resources.js';
import { AnthropicAgent } from './AnthropicAgent';
import { CallAgent, CallModel, CallTool } from './Calls';
import { SystemCall } from './core/SystemCall';
import { Task, TaskState } from './core/Task';
import { TaskDefinition } from './Definitions';
import { spawnAgent } from './config/builtins';
import { MessageParam } from '@anthropic-ai/sdk/resources';

export class AnthropicTask extends Task<MessageCreateParamsNonStreaming, Message, MessageParam> {
    private agent: AnthropicAgent;
    private usage = { input: 0, output: 0 };

    protected id: number = null;
    protected coroutine: Generator<SystemCall, void, Message> = null;

    protected constructor(params: { agent: AnthropicAgent; journal: MessageParam[] }) {
        super(params.agent.name, params.journal);

        this.agent = params.agent;
    }

    static resume(args: TaskDefinition, journal?: MessageParam[], initialMessage = 'Execute your task.') {
        const agent = AnthropicAgent.from(args.agent, args.tools, args.parameters);
        const resolvedJournal = journal ?? [
            { role: 'user', content: [{ type: 'text', text: agent.toKickoff(initialMessage) }] },
        ];

        return new AnthropicTask({ agent, journal: resolvedJournal });
    }

    *coLoop(): Generator<SystemCall, void, Message> {
        this._state = TaskState.Running;

        while (true) {
            this._state = TaskState.Waiting;
            const response: Message = yield CallModel.from(this.createMessage());
            this._state = TaskState.Running;

            this.onResponse(response);
            this.onUsage(response);

            if (this.isEndTurn(response)) {
                this.onEndTurn(response);
                this._state = TaskState.Done;

                break;
            }

            if (this.isToolUse(response)) {
                const calls = this.toSystemCalls(response);
                const results: any[] = [];

                for (const call of calls) {
                    this._state = TaskState.Waiting;
                    const result = yield call;
                    this._state = TaskState.Running;

                    results.push(result);
                }

                this.onToolUse(response, results.flat());

                continue;
            }

            this.onUnexpectedResponse(response);
        }
    }

    start(id: number): this {
        if (this.coroutine != null) {
            throw new Error(`[${this.id}] Pipeline broke - task has begun already!`);
        }

        this.id = id;
        this._state = TaskState.Waiting;
        this.coroutine = this.coLoop();

        return this;
    }

    step(value: Message) {
        if (this.coroutine == null) {
            throw new Error(`[${this.id}] Pipeline broke - task has not been started!`);
        }

        try {
            return this.coroutine.next(value);
        } catch (e) {
            this._state = TaskState.Error;
            this.fail(e);
            throw e;
        }
    }

    journalJson() {
        return JSON.stringify(this.journal, null, 2);
    }

    onUsage(message: Message) {
        this.usage.input += message.usage.input_tokens;
        this.usage.output += message.usage.output_tokens;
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

        this.complete(response);
    }

    isEndTurn(response: Message) {
        return response.stop_reason === 'end_turn';
    }

    isToolUse(response: Message) {
        return response.stop_reason === 'tool_use';
    }

    toSystemCalls(response: Message): SystemCall[] {
        return response.content
            .filter((b) => b.type === 'tool_use')
            .map((b) => {
                const block = b as ToolUseBlock;
                return CallAgent.from(block, spawnAgent.name) ?? CallTool.from(block);
            });
    }

    onToolUse(response: Message, results: any) {
        this.journal.push({ role: 'user', content: results });
    }

    onUnexpectedResponse(response: Message): never {
        throw new Error(`Unexpected stop reason: ${response.stop_reason}`);
    }
}
