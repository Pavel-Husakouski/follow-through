import path from 'node:path';
import { readdirSync, readFileSync } from 'node:fs';
import yaml from 'js-yaml';
import { Agent, FlowDefinition, validateFlowDefinition } from '@beeff/follow-through';

export { validateFlowDefinition };

export function loadFlow(filename: string, agents: Record<string, Agent>): FlowDefinition {
    const definition = yaml.load(readFileSync(filename, { encoding: 'utf8' })) as FlowDefinition;

    validateFlowDefinition(definition, agents);

    return definition;
}

export function loadFlows(flowsPath: string, agents: Record<string, Agent>): Record<string, FlowDefinition> {
    const flows: Record<string, FlowDefinition> = {};

    for (const file of readdirSync(flowsPath)) {
        if (!file.endsWith('.yaml')) continue;

        const name = path.basename(file, '.yaml');
        flows[name] = loadFlow(path.resolve(flowsPath, file), agents);
    }

    return flows;
}
