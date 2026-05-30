import { config } from 'dotenv';
import path from 'node:path';
import { Agent, AgenticTask, mcpConnect, System, TaskDefinition } from './core';
import { loadEnv } from './config/env';
import { DotLogger, saveTaskLog } from './utils';
import { AnthropicEncoder, AnthropicTask } from './anthropic';
import { readFileSync } from 'fs';
import yaml from 'js-yaml';
import { Tool as McpTool } from '@modelcontextprotocol/sdk/types';
import { Drivers } from './drivers';
import { writeFileSync } from 'node:fs';
import { Tool } from '@anthropic-ai/sdk/resources';

const __dirname = import.meta.dirname;

config({ path: path.resolve(__dirname, '../.env') });

const env = loadEnv(process.env);

const logger = new DotLogger();

await main();

async function main(): Promise<void> {
    const { client: mcp, tools: mcpTools } = await mcpConnect(env.mcpConfig.filesystem);
    const tools = [...mcpTools, ...Object.values(env.builtInTools)];
    const encoder = new AnthropicEncoder();
    const taskList = new Array<AgenticTask>();
    const subTasks = (name: string, values: Record<string, string>) => {
        const taskDef = loadDefinition(env.agentDefPath, name, values, tools);
        const task = AnthropicTask.from(taskDef, encoder, logger);

        taskList.push(task);

        return task;
    };
    const drivers = new Drivers({ mcp, env, logger, subTasks });
    const root = AnthropicTask.from(
        loadDefinition(
            env.agentDefPath,
            'synthesizer',
            {
                SOURCE_FILE: env.resolveData('input/y.txt'),
                OUTPUT_DIR: env.resolveData('output2'),
            },
            tools,
        ),
        encoder,
        logger,
    );

    taskList.push(root);

    await System.run(drivers, logger, [root]);

    await mcp.close();

    writeFileSync(env.resolveData('output/log.txt'), logger.toString());

    saveTaskLog(taskList, env.resolveData('output'));

    const usage = taskList.reduce((acc, task) => encoder.addUsage(acc, task.usage), encoder.createInitialUsage());

    logger.log(`Done! Total token usage: ${JSON.stringify(usage)}`);
}

export function loadDefinition(
    agentsPath: string,
    name: string,
    values: Record<string, string>,
    tools: McpTool[],
): TaskDefinition {
    const agent = read(resolveAgent(name, agentsPath));

    return { agent, tools, values: Agent.toValues(agent.parameters, values), journal: [] };
}

function read(filename: string): Agent {
    return yaml.load(readFileSync(filename, { encoding: 'utf8' })) as Agent;
}

function resolveAgent(name: string, agentPath: string) {
    return path.resolve(agentPath, `${name}.yaml`);
}
