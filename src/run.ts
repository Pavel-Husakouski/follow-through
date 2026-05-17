import { config } from 'dotenv';
import path from 'node:path';
import { AgentDefinition, AgenticTask, mcpConnect, System, TaskDefinition } from './core';
import { loadEnv } from './config/env';
import { DotLogger, resolveParameters } from './utils';
import { AnthropicDriver, AnthropicTask } from './anthropic';
import { readFileSync } from 'fs';
import yaml from 'js-yaml';
import { Tool as McpTool } from '@modelcontextprotocol/sdk/types';
import Anthropic from '@anthropic-ai/sdk';
import { Resources } from './resources';
import { writeFileSync } from 'node:fs';

const __dirname = import.meta.dirname;

config({ path: path.resolve(__dirname, '../.env') });

const env = loadEnv(process.env);

const logger = new DotLogger();

await main();

async function main(): Promise<void> {
    const { client: mcp, tools: mcpTools } = await mcpConnect(env.mcpConfig.filesystem);
    const tools = [...mcpTools, ...Object.values(env.builtInTools)];
    const driver = new AnthropicDriver(new Anthropic(), logger);
    const taskList = new Array<AgenticTask>();
    const subTasks = (name: string, parameters: Record<string, string>) => {
        const taskDef = loadDefinition(name, parameters, tools);
        const task =  AnthropicTask.from(taskDef, driver, logger);

        taskList.push(task);

        return task;
    };
    const resources = new Resources({ mcp, tools, env, logger, subTasks });
    const root = AnthropicTask.from(
        loadDefinition(
            'synthesizer',
            {
                SOURCE_FILE: env.resolveData('input/y.txt'),
                OUTPUT_DIR: env.resolveData('output'),
            },
            tools,
        ),
        driver,
        logger,
    );

    taskList.push(root);

    await System.run(resources, [root]);

    await mcp.close();

    writeFileSync(env.resolveData('output/log.txt'), logger.toString());

    const usage = taskList.reduce((acc, task) => driver.addUsage(acc, task.usage), driver.initialUsage());

    logger.log(`Done! Total token usage: ${JSON.stringify(usage)}`);
}

export function loadDefinition(name: string, parameters: Record<string, string>, tools: McpTool[]): TaskDefinition {
    const agent = read(resolveAgent(name, env.agentDefPath));

    return { agent, tools, parameters: resolveParameters(agent.parameters, parameters), journal: [] };
}

function read(filename: string): AgentDefinition {
    return yaml.load(readFileSync(filename, { encoding: 'utf8' })) as AgentDefinition;
}

function resolveAgent(name: string, agentPath: string) {
    return path.resolve(agentPath, `${name}.yaml`);
}
