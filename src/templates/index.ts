import { Agent } from '../core/Agent';
import { FlowDefinition } from '../core/Flow';
import { discussionAnalysis } from './discussionAnalysis';

export function builtInTemplates(agents: Record<string, Agent>): FlowDefinition[] {
    return [discussionAnalysis(agents)];
}

export { discussionAnalysis };
