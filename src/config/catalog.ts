import { Agent } from '../core/Agent';
import { FlowDefinition, ValueType } from '../core/Flow';
import { flowOps } from '../core/FlowOps';

export interface AgentCatalogEntry {
    name: string;
    description: string;
    parameters: Record<string, string>;
}

export interface OpCatalogEntry {
    name: string;
    description: string;
    inputs: Record<string, ValueType>;
    outputs: Record<string, ValueType>;
    optionalInputs?: string[];
    allowedValues?: Record<string, string[]>;
}

export interface TemplateCatalogEntry {
    name: string;
    parameters: Record<string, string>;
    flow: FlowDefinition['flow'];
}

export interface Catalog {
    agents: AgentCatalogEntry[];
    ops: OpCatalogEntry[];
    templates: TemplateCatalogEntry[];
}

export function buildCatalog(agents: Record<string, Agent>, templates: FlowDefinition[]): Catalog {
    return {
        agents: Object.entries(agents).map(([name, agent]) => ({
            name,
            description: agent.description,
            parameters: agent.parameters ?? {},
        })),
        ops: Object.entries(flowOps).map(([name, definition]) => ({
            name,
            description: definition.description,
            inputs: definition.inputs,
            outputs: definition.outputs,
            ...(definition.optionalInputs == null ? {} : { optionalInputs: definition.optionalInputs }),
            ...(definition.allowedValues == null ? {} : { allowedValues: definition.allowedValues }),
        })),
        templates: templates.map((template) => ({
            name: template.name,
            parameters: template.parameters,
            flow: template.flow,
        })),
    };
}
