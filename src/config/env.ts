import path from 'node:path';
import { spawnAgent } from './builtins';

export type Env = ReturnType<typeof loadEnv>;

export function loadEnv(proc = process.env) {
    const { agentDefPath, mcpServersPath, dataPath, noopDelay } = extractVars(proc);
    const resolveData = (x: string) => path.resolve(dataPath, x);

    return {
        resolveData,
        agentDefPath,
        mcpServersPath,
        dataPath,
        noopDelay,
        mcpConfig: {
            filesystem: {
                name: 'filesystem',
                command: 'npx',
                args: ['-y', '@modelcontextprotocol/server-filesystem', dataPath],
            },
        },
        builtInTools: {
            spawnAgent,
        },
    };
}

export interface ServerConfig {
    name: string;
    command: string;
    args: string[];
}

function extractVars(proc: typeof process.env) {
    const agentDefPath = proc.AGENT_DEF_PATH;
    const mcpServersPath = proc.MCP_SERVERS_PATH;
    const dataPath = proc.DATA_PATH;
    const noopDelay = proc.SCHEDULER_NOOP_DELAY !== undefined ? parseInt(proc.SCHEDULER_NOOP_DELAY) : 1000;

    if (!agentDefPath) {
        throw new Error('Missing env var: AGENT_DEF_PATH');
    }

    if (!mcpServersPath) {
        throw new Error('Missing env var: MCP_SERVERS_PATH');
    }

    if (!dataPath) {
        throw new Error('Missing env var: DATA_PATH');
    }
    return { agentDefPath, mcpServersPath, dataPath, noopDelay };
}
