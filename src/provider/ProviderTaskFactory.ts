import { Tool as McpTool } from '@modelcontextprotocol/sdk/types';
import { Agent, AgenticTask, TaskFactory, TokenUsage } from '../core';
import { Logger } from '../utils';
import { toDefinition } from '../config/definitions';
import { ProviderEncoder } from './ProviderEncoder';
import { ProviderTask } from './ProviderTask';
import { Env } from '../config/env';
import { SlotConfig } from '../config/models';

class TaskLedger {
    readonly tasks: ProviderTask[] = [];

    add(task: ProviderTask): ProviderTask {
        this.tasks.push(task);
        return task;
    }

    with(logger: Logger): ProviderTask[] {
        return this.tasks.filter((task) => task.logger === logger);
    }
}

export class ProviderTaskFactory implements TaskFactory {
    private readonly ledger = new TaskLedger();

    constructor(
        private readonly agents: Record<string, Agent>,
        private readonly tools: McpTool[],
        private readonly resolveSlot: (slot: string) => SlotConfig,
    ) {}

    create(name: string, values: Record<string, string>, logger: Logger): ProviderTask {
        const agent = this.agents[name];

        if (agent == null) {
            throw new Error(`Unknown agent: ${name}`);
        }

        const slotConfig = this.resolveSlot(agent.model);

        return this.ledger.add(ProviderTask.from(toDefinition(agent, values, this.tools), logger, slotConfig));
    }

    usage(tasks: AgenticTask[] = this.ledger.tasks): TokenUsage {
        const encoder = new ProviderEncoder();

        return tasks.reduce((acc, task) => encoder.addUsage(acc, task.usage), encoder.createInitialUsage());
    }

    tasksFor(logger: Logger): ProviderTask[] {
        return this.ledger.with(logger);
    }

    static from(env: Env, agents: Record<string, Agent>, mcpTools: McpTool[]): TaskFactory {
        const tools = [...mcpTools, ...Object.values(env.builtInTools)];

        return new ProviderTaskFactory(agents, tools, env.resolveSlot);
    }
}
