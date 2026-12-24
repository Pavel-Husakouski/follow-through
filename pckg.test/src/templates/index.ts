import type { Agent, FlowDefinition } from '@beeff/follow-through';
import { discussionAnalysis } from './discussionAnalysis.js';

export function builtInTemplates(agents: Record<string, Agent>): FlowDefinition[] {
    return [discussionAnalysis(agents)];
}

export { discussionAnalysis };
