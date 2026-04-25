export interface Env {
    agentDefPath: string;
    mcpServersPath: string;
    dataPath: string;
}

export function loadEnv(proc = process.env): Env {
    const agentDefPath = proc.AGENT_DEF_PATH;
    const mcpServersPath = proc.MCP_SERVERS_PATH;
    const dataPath = proc.DATA_PATH;

    if (!agentDefPath) {
        throw new Error('Missing env var: AGENT_DEF_PATH');
    }

    if (!mcpServersPath) {
        throw new Error('Missing env var: MCP_SERVERS_PATH');
    }

    if (!dataPath) {
        throw new Error('Missing env var: DATA_PATH');
    }

    return { agentDefPath, mcpServersPath, dataPath };
}
