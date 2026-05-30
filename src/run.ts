import { config } from 'dotenv';
import path from 'node:path';
import { Agent, AgenticTask, mcpConnect, System, TaskDefinition } from './core';
import { loadEnv } from './config/env';
import { BufferedLogger, ConsoleSink, saveTaskLog } from './utils';
import { AnthropicEncoder, AnthropicTask } from './anthropic';
import { readFileSync } from 'fs';
import yaml from 'js-yaml';
import { Tool as McpTool } from '@modelcontextprotocol/sdk/types';
import { Drivers } from './drivers';
import { mkdirSync, writeFileSync } from 'node:fs';

const __dirname = import.meta.dirname;

config({ path: path.resolve(__dirname, '../.env') });

const env = loadEnv(process.env);

await main();

async function main(): Promise<void> {
    const { client: mcp, tools: mcpTools } = await mcpConnect(env.mcpConfig.filesystem);
    const tools = [...mcpTools, ...Object.values(env.builtInTools)];
    const encoder = new AnthropicEncoder();
    const logger = new ConsoleSink();
    const taskList = new Array<AgenticTask>();
    const subTasks = (caller: AgenticTask, name: string, values: Record<string, string>) => {
        const taskDef = loadDefinition(env.agentDefPath, name, values, tools);
        const task = AnthropicTask.from(taskDef, encoder, caller.logger);
        taskList.push(task);
        return task;
    };
    const drivers = new Drivers({ mcp, env, logger, subTasks });

    const rootAgentNames = process.argv.slice(2).length > 0 ? process.argv.slice(2) : ['an-inspector-direct'];

    const roots = rootAgentNames.map(rootAgentName => {
        const outputDir = env.resolveData(rootAgentName);
        mkdirSync(outputDir, { recursive: true });
        const rootLogger = new BufferedLogger(logger);
        const root = AnthropicTask.from(
            loadDefinition(
                env.agentDefPath,
                rootAgentName,
                {
                    SOURCE_FILE: env.resolveData('input/test.md'),
                    OUTPUT_DIR: outputDir,
                },
                tools,
            ),
            encoder,
            rootLogger,
        );
        taskList.push(root);
        return { root, outputDir, rootLogger };
    });

    await System.run(drivers, logger, roots.map(r => r.root));

    await mcp.close();

    for (const { root, outputDir, rootLogger } of roots) {
        const rootTasks = taskList.filter(t => t.logger === rootLogger);
        const rootUsage = rootTasks.reduce((acc, task) => encoder.addUsage(acc, task.usage), encoder.createInitialUsage());
        rootLogger.log(`[${root.name}] token usage: ${JSON.stringify(rootUsage)}`);

        writeFileSync(path.resolve(outputDir, 'log.txt'), rootLogger.toString());
        writeFileSync(path.resolve(outputDir, 'usage.json'), JSON.stringify(rootUsage, null, 2));
        saveTaskLog(rootTasks, outputDir);
    }
    const usage = taskList.reduce((acc, task) => encoder.addUsage(acc, task.usage), encoder.createInitialUsage());
    logger.log(`[System] Total token usage: ${JSON.stringify(usage)}`);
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
