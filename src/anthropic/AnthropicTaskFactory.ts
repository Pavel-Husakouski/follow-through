import { Tool as McpTool } from '@modelcontextprotocol/sdk/types';
import { Agent, AgenticTask, TaskFactory, TokenUsage } from '../core';
import { Logger } from '../utils';
import { toDefinition } from '../config/definitions';
import { AnthropicEncoder } from './AnthropicEncoder';
import { AnthropicTask } from './AnthropicTask';
import { Env } from '../config/env';

class TaskLedger {
    readonly tasks: AnthropicTask[] = [];

    add(task: AnthropicTask): AnthropicTask {
        this.tasks.push(task);
        return task;
    }

    with(logger: Logger): AnthropicTask[] {
        return this.tasks.filter((task) => task.logger === logger);
    }
}

export class AnthropicTaskFactory implements TaskFactory {
    private readonly ledger = new TaskLedger();

    constructor(
        private readonly agents: Record<string, Agent>,
        private readonly tools: McpTool[],
    ) {}

    create(name: string, values: Record<string, string>, logger: Logger): AnthropicTask {
        const agent = this.agents[name];

        if (agent == null) {
            throw new Error(`Unknown agent: ${name}`);
        }

        return this.ledger.add(AnthropicTask.from(toDefinition(agent, values, this.tools), logger));
    }

    usage(tasks: AgenticTask[] = this.ledger.tasks): TokenUsage {
        const encoder = new AnthropicEncoder();

        return tasks.reduce((acc, task) => encoder.addUsage(acc, task.usage), encoder.createInitialUsage());
    }

    tasksFor(logger: Logger): AnthropicTask[] {
        return this.ledger.with(logger);
    }

    static from(env: Env, agents: Record<string, Agent>, mcpTools: McpTool[]): TaskFactory {
        const tools = [...mcpTools, ...Object.values(env.builtInTools)];

        return new AnthropicTaskFactory(agents, tools);
    }
}
