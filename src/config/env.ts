import path from 'node:path';
import { spawnAgent } from './builtins';

export type Env = ReturnType<typeof loadEnv>;

export function loadEnv(proc = process.env) {
    const { agentDefPath, mcpServersPath, dataPath, safetyNetDelayMs } = extractVars(proc);
    const resolveData = (x: string) => path.resolve(dataPath, x);
    const resolveAgent = (name: string) => path.resolve(agentDefPath, `${name}.yaml`);

    return {
        resolveData,
        resolveAgent,
        agentDefPath,
        mcpServersPath,
        dataPath,
        safetyNetDelayMs,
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
    const safetyNetDelayMs =
        proc.SCHEDULER_SAFETY_DELAY_MS !== undefined ? parseInt(proc.SCHEDULER_SAFETY_DELAY_MS, 10) : undefined;

    if (!agentDefPath) {
        throw new Error('Missing env var: AGENT_DEF_PATH');
    }

    if (!mcpServersPath) {
        throw new Error('Missing env var: MCP_SERVERS_PATH');
    }

    if (!dataPath) {
        throw new Error('Missing env var: DATA_PATH');
    }
    return { agentDefPath, mcpServersPath, dataPath, safetyNetDelayMs };
}
