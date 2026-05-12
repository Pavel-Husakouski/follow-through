import { config } from 'dotenv';
import path from 'node:path';
import { MainSystem } from './MainSystem';
import Anthropic from '@anthropic-ai/sdk';
import { loadEnv } from './config/env';
import { resolveParameters } from './utils';
import { mcpConnect } from './mcp';
import { AnthropicTask } from './AnthropicTask';
import { readFileSync } from 'fs';
import yaml from 'js-yaml';
import { AgentDefinition, TaskDefinition } from './Definitions';
import { Tool as McpTool } from '@modelcontextprotocol/sdk/types';

const __dirname = import.meta.dirname;

config({ path: path.resolve(__dirname, '../.env') });

const env = loadEnv(process.env);

await main();

async function main(): Promise<void> {
    const { client: mcp, tools: mcpTools } = await mcpConnect(env.mcpConfig.filesystem);
    const tools = [...mcpTools, ...Object.values(env.builtInTools)];

    // const root = AnthropicTask.resume(
    //     loadTask(
    //         'orchestrator',
    //         {
    //             SOURCE_FILE: env.resolveData('input/test.md'),
    //             OUTPUT_DIR: env.resolveData('output'),
    //         },
    //         tools,
    //     ),
    // );
    const root = AnthropicTask.resume(
        loadTask(
            'parser',
            {
                SOURCE_FILE: env.resolveData('input/test.md'),
                TARGET_FILE: env.resolveData('output/parsed.md'),
            },
            tools,
        ),
    );
    const subTasks = (name: string, parameters: Record<string, string>) => {
        const taskDef = loadTask(name, parameters, tools);

        return AnthropicTask.resume(taskDef);
    };

    await MainSystem.run({ mcp, anthropic: new Anthropic(), tools, subTasks, env }, [root]);

    await mcp.close();
}

export function loadTask(name: string, parameters: Record<string, string>, tools: McpTool[]): TaskDefinition {
    const agent = read(resolveAgent(name, env.agentDefPath));

    return { agent, tools, parameters: resolveParameters(agent.parameters, parameters) };
}

function read(filename: string): AgentDefinition {
    return yaml.load(readFileSync(filename, { encoding: 'utf8' })) as AgentDefinition;
}

function resolveAgent(name: string, agentPath: string) {
    return path.resolve(agentPath, `${name}.yaml`);
}
