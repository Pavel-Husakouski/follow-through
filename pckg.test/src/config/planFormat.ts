import type { FlowStep, FlowValue } from '@beeff/follow-through';
import { isFlowNode, isFlowOp } from '@beeff/follow-through';

export function formatFlow(step: FlowStep): string {
    return formatStep(step, 0).join('\n');
}

function formatStep(step: FlowStep, depth: number): string[] {
    const indent = '  '.repeat(depth);

    if (isFlowNode(step)) {
        if (step.flow === 'sequence') {
            return [`${indent}sequence`, ...step.steps.flatMap((child) => formatStep(child, depth + 1))];
        }

        return [`${indent}parallel`, ...step.branches.flatMap((child) => formatStep(child, depth + 1))];
    }

    if (isFlowOp(step)) {
        return [`${indent}op ${step.op}${formatId(step.id)}${formatValues(step.args)}`];
    }

    return [
        `${indent}agent ${step.agent}${formatId(step.id)}${formatValues(step.parameters)}${formatStop(step.stopWhen)}`,
    ];
}

function formatId(id?: string): string {
    return id == null ? '' : ` id=${id}`;
}

function formatStop(stopWhen?: string): string {
    return stopWhen == null ? '' : ` stopWhen=${JSON.stringify(stopWhen)}`;
}

function formatValues(values: Record<string, FlowValue>): string {
    const entries = Object.entries(values).map(([key, value]) => `${key}=${formatValue(value)}`);

    return entries.length === 0 ? '' : ` ${entries.join(', ')}`;
}

function formatValue(value: FlowValue): string {
    return typeof value === 'string' ? JSON.stringify(value) : `<${value.ref}>`;
}
