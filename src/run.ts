import { config } from 'dotenv';
import path from 'node:path';
import { System } from './core/System';
import { loadEnv } from './config/env';
import { DotLogger, resolveParameters } from './utils';
import { mcpConnect } from './core/mcp';
import { AnthropicTask } from './anthropic';
import { readFileSync } from 'fs';
import yaml from 'js-yaml';
import { AgentDefinition, TaskDefinition } from './core/Definitions';
import { Tool as McpTool } from '@modelcontextprotocol/sdk/types';

const __dirname = import.meta.dirname;

config({ path: path.resolve(__dirname, '../.env') });

const env = loadEnv(process.env);
const logger = new DotLogger();

await main();

async function main(): Promise<void> {
    const { client: mcp, tools: mcpTools } = await mcpConnect(env.mcpConfig.filesystem);
    const tools = [...mcpTools, ...Object.values(env.builtInTools)];

    const root = AnthropicTask.from(
        loadDefinition(
            'orchestrator',
            {
                SOURCE_FILE: env.resolveData('input/test.md'),
                OUTPUT_DIR: env.resolveData('output'),
            },
            tools,
        ),
        logger,
    );

    const subTasks = (name: string, parameters: Record<string, string>) => {
        const taskDef = loadDefinition(name, parameters, tools);

        return AnthropicTask.from(taskDef, logger);
    };

    await System.run({ mcp, tools, subTasks, env, logger }, [root]);

    await mcp.close();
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
