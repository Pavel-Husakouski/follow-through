import { config } from 'dotenv';
import { readFileSync } from 'fs';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import yaml from 'js-yaml';
import path from 'node:path';
import { MainSystem } from './MainSystem';
import { AnthropicTask } from './AnthropicTask';
import { AnthropicAgent } from './AnthropicAgent';
import Anthropic from '@anthropic-ai/sdk';

const __dirname = import.meta.dirname;

config({ path: path.resolve(__dirname, '../.env') });

export interface ServerConfig {
    name: string;
    command: string;
    args: string[];
}

await main(loadContext());

interface RunContext {
    agentDefPath: string;
    mcpServersPath: string;
}

function parser(ctx: RunContext, tools) {
    const agentPath = path.resolve(ctx.agentDefPath, 'parser.yaml');
    const agentDef = yaml.load(readFileSync(agentPath, { encoding: 'utf8' })) as any;
    const inputs = resolveInputs(agentDef.input);
    const agent = AnthropicAgent.from(agentDef, tools, inputs);

    return new AnthropicTask({
        agent,
    });
}

function summarizer(ctx: RunContext, tools) {
    const agentPath = path.resolve(ctx.agentDefPath, 'summarizer.yaml');
    const agentDef = yaml.load(readFileSync(agentPath, { encoding: 'utf8' })) as any;
    const inputs = resolveInputs(agentDef.input);
    const agent = AnthropicAgent.from(agentDef, tools, inputs);

    return new AnthropicTask({
        agent,
    });
}

async function main(ctx: RunContext): Promise<void> {
    const mcpConfig = loadMcpServersConfig(ctx.mcpServersPath);
    const mcp = await mcpConnect(mcpConfig);
    const anthropic = new Anthropic();
    const { tools } = await mcp.listTools();

    await MainSystem.run({ mcp, anthropic }, [parser(ctx, tools), summarizer(ctx, tools)]);

    // console.log('Journal:', task.journalJson());

    await mcp.close();
}

function loadContext(): RunContext {
    const agentDefPath = process.env.AGENT_DEF_PATH;
    const mcpServersPath = process.env.MCP_SERVERS_PATH;

    if (!agentDefPath) {
        throw new Error('Missing env var: AGENT_DEF_PATH');
    }

    if (!mcpServersPath) {
        throw new Error('Missing env var: MCP_SERVERS_PATH');
    }

    return { agentDefPath, mcpServersPath };
}

function resolveInputs(inputBlock: Record<string, string> | undefined): Record<string, string> {
    if (!inputBlock) return {};

    const inputs: Record<string, string> = {};

    for (const key of Object.keys(inputBlock)) {
        const value = process.env[key];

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
