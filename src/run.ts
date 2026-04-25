import { config } from 'dotenv';
import { readFileSync } from 'fs';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { Tool as McpTool } from '@modelcontextprotocol/sdk/types.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import yaml from 'js-yaml';
import path from 'node:path';
import { MainSystem } from './MainSystem';
import { AnthropicTask } from './AnthropicTask';
import { AnthropicAgent } from './AnthropicAgent';
import Anthropic from '@anthropic-ai/sdk';
import { loadEnv } from './env';
import { TaskDefinition } from './Definitions';

const __dirname = import.meta.dirname;

config({ path: path.resolve(__dirname, '../.env') });

export interface ServerConfig {
    name: string;
    command: string;
    args: string[];
}

await main();

function anthropicTask(args: TaskDefinition) {
    const agent = AnthropicAgent.from(args.agent, args.tools, args.parameters);

    return new AnthropicTask({
        agent,
    });
}

function loadTask(args: { path: string; parameters: Record<string, string>; tools: McpTool[] }): TaskDefinition {
    const agent = yaml.load(readFileSync(args.path, { encoding: 'utf8' })) as any;
    const parameters = resolveParameters(agent.parameters, args.parameters);
    const tools = args.tools;

    return { agent, tools, parameters };
}

async function main(): Promise<void> {
    const env = loadEnv(process.env);
    const mcp = await mcpConnect(loadMcpServersConfig(env.mcpServersPath));
    const anthropic = new Anthropic();
    const { tools } = await mcp.listTools();
    const data = (x: string) => path.resolve(env.dataPath, x);
    const agentPath = (name: string) => path.resolve(env.agentDefPath, `${name}.yaml`);

    const parser = anthropicTask(
        loadTask({
            path: agentPath('parser'),
            parameters: { SOURCE_FILE: data('input/test.md'), TARGET_FILE: data('output/parsed.md') },
            tools,
        }),
    );
    const summarizer = anthropicTask(
        loadTask({
            path: agentPath('summarizer'),
            parameters: { SOURCE_FILE: data('output/parsed.md'), TARGET_FILE: data('output/summary.md') },
            tools,
        }),
    );

    await MainSystem.run({ mcp, anthropic }, [parser, summarizer]);

    // console.log('Journal:', task.journalJson());

    await mcp.close();
}

function resolveParameters(
    inputBlock: Record<string, string> | undefined,
    inputArgs: Record<string, string>,
): Record<string, string> {
    if (!inputBlock) return {};

    const inputs: Record<string, string> = {};

    for (const key of Object.keys(inputBlock)) {
        const value = inputArgs[key];

        if (!value) {
            throw new Error(`Agent requires input "${key}" but env var ${key} is not set`);
        }

        inputs[key] = value;
    }

    return inputs;
}

interface McpServersConfig {
    filesystem: ServerConfig;
}

function loadMcpServersConfig(path: string): McpServersConfig {
    return JSON.parse(readFileSync(path, { encoding: 'utf8' }));
}

async function mcpConnect(config: McpServersConfig): Promise<Client> {
    const serverCfg = config.filesystem;
    const transport = new StdioClientTransport({ command: serverCfg.command, args: serverCfg.args });
    const mcp = new Client({ name: 'runner', version: '1.0.0' }, { capabilities: {} });

    await mcp.connect(transport);

    return mcp;
}
