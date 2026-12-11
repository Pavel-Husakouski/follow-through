import { spawnAgent } from './builtins';
import { resolveSlot } from './models';

export type Env = ReturnType<typeof loadEnv>;

export function loadEnv(proc = process.env) {
    const { agentDefPath, mcpServersPath, dataPath, noopDelay, llmBaseUrl, llmApiKey } = extractVars(proc);

    return {
        agentDefPath,
        mcpServersPath,
        dataPath,
        noopDelay,
        llmBaseUrl,
        llmApiKey,
        resolveSlot: (slot: string) => resolveSlot(proc, slot),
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
    const llmBaseUrl = proc.LLM_BASE_URL;
    const llmApiKey = proc.LLM_API_KEY;

    if (!agentDefPath) {
        throw new Error('Missing env var: AGENT_DEF_PATH');
    }

    if (!mcpServersPath) {
        throw new Error('Missing env var: MCP_SERVERS_PATH');
    }

    if (!dataPath) {
        throw new Error('Missing env var: DATA_PATH');
    }

    if (!llmBaseUrl) {
        throw new Error('Missing env var: LLM_BASE_URL');
    }

    if (!llmApiKey) {
        throw new Error('Missing env var: LLM_API_KEY');
    }
    return { agentDefPath, mcpServersPath, dataPath, noopDelay, llmBaseUrl, llmApiKey };
}
