import path from 'node:path';
import { readdirSync, readFileSync } from 'node:fs';
import yaml from 'js-yaml';
import { Tool as McpTool } from '@modelcontextprotocol/sdk/types';
import { Agent, TaskDefinition } from '../core';

export function loadAgents(agentsPath: string): Record<string, Agent> {
    const agents: Record<string, Agent> = {};

    for (const file of readdirSync(agentsPath)) {
        if (!file.endsWith('.yaml')) continue;

        const name = path.basename(file, '.yaml');
        agents[name] = read(path.resolve(agentsPath, file));
    }

    return agents;
}

export function toDefinition(agent: Agent, values: Record<string, string>, tools: McpTool[]): TaskDefinition {
    return { agent, tools, values: Agent.toValues(agent.parameters, values), journal: [] };
}

function read(filename: string): Agent {
    return yaml.load(readFileSync(filename, { encoding: 'utf8' })) as Agent;
}
