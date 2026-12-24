import type { Agent, FlowDefinition } from '@beeff/sentenza';
import { discussionAnalysis } from './discussionAnalysis.js';

export function builtInTemplates(agents: Record<string, Agent>): FlowDefinition[] {
    return [discussionAnalysis(agents)];
}

export { discussionAnalysis };
