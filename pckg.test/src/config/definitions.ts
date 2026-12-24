import path from 'node:path';
import { readdirSync, readFileSync } from 'node:fs';
import yaml from 'js-yaml';
import { Agent } from '@beeff/follow-through';

export function loadAgents(agentsPath: string): Record<string, Agent> {
    const agents: Record<string, Agent> = {};

    for (const file of readdirSync(agentsPath)) {
        if (!file.endsWith('.yaml')) continue;

        const name = path.basename(file, '.yaml');
        agents[name] = read(path.resolve(agentsPath, file));
    }

    return agents;
}

function read(filename: string): Agent {
    return yaml.load(readFileSync(filename, { encoding: 'utf8' })) as Agent;
}
