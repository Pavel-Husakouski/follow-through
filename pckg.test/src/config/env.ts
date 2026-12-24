import path from 'node:path';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { resolveSlot, spawnAgent } from '@beeff/follow-through';

const PACKAGE_NAME = '@beeff/follow-through-test';

const packageRoot = findPackageRoot(path.dirname(fileURLToPath(import.meta.url)));

function findPackageRoot(start: string): string {
    let dir = start;

    while (true) {
        const manifest = path.join(dir, 'package.json');

        if (existsSync(manifest) && readManifestName(manifest) === PACKAGE_NAME) {
            return dir;
        }

        const parent = path.dirname(dir);

        if (parent === dir) return start;

        dir = parent;
    }
}

function readManifestName(manifest: string): string | undefined {
    try {
        return (JSON.parse(readFileSync(manifest, 'utf8')) as { name?: string }).name;
    } catch {
        return undefined;
    }
}

export type Env = ReturnType<typeof loadEnv>;

export function loadEnv(proc = process.env) {
    const { agentDefPath, mcpServersPath, dataPath, noopDelay, llmBaseUrl, llmApiKey } = extractVars(proc);
    const resolvedDataPath = relocate(dataPath);

    return {
        agentDefPath: relocate(agentDefPath),
        mcpServersPath,
        dataPath: resolvedDataPath,
        noopDelay,
        llmBaseUrl,
        llmApiKey,
        resolveSlot: (slot: string) => resolveSlot(proc, slot),
        mcpConfig: {
            filesystem: {
                name: 'filesystem',
                command: 'npx',
                args: ['-y', '@modelcontextprotocol/server-filesystem', resolvedDataPath],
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

function relocate(value: string): string {
    if (!path.isAbsolute(value)) return path.resolve(packageRoot, value);

    if (existsSync(value)) return value;

    const moved = path.resolve(packageRoot, path.basename(value));

    return existsSync(moved) ? moved : value;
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
