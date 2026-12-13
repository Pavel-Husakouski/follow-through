import { Agent } from './Agent.js';

export type ValueType = 'string' | 'string[]';

export interface FlowRef<T extends ValueType = ValueType> {
    ref: string;
    readonly valueType?: T;
}

export type FlowValue<T extends ValueType = ValueType> = string | FlowRef<T>;

export interface FlowLeaf {
    id?: string;
    agent: string;
    parameters: Record<string, FlowValue<'string'>>;
    stopWhen?: string;
}

export interface FlowOp {
    id?: string;
    op: string;
    args: Record<string, FlowValue>;
}

export interface SequenceFlow {
    id?: string;
    flow: 'sequence';
    steps: FlowStep[];
}

export interface ParallelFlow {
    id?: string;
    flow: 'parallel';
    branches: FlowStep[];
}

export type FlowNode = SequenceFlow | ParallelFlow;

export type FlowStep = FlowLeaf | FlowOp | FlowNode;

export interface FlowDefinition {
    name: string;
    parameters: Record<string, string>;
    flow: FlowStep;
}

export function isFlowNode(step: FlowStep): step is FlowNode {
    return step != null && ((step as FlowNode).flow === 'sequence' || (step as FlowNode).flow === 'parallel');
}

export function isFlowOp(step: FlowStep): step is FlowOp {
    return step != null && typeof (step as FlowOp).op === 'string';
}

export function isFlowLeaf(step: FlowStep): step is FlowLeaf {
    return step != null && typeof (step as FlowLeaf).agent === 'string';
}

export function interpolateFlow(step: FlowStep, values: Record<string, string>): FlowStep {
    if (isFlowNode(step)) {
        if (step.flow === 'sequence') {
            return { ...step, steps: step.steps.map((child) => interpolateFlow(child, values)) };
        }

        return { ...step, branches: step.branches.map((child) => interpolateFlow(child, values)) };
    }

    if (isFlowOp(step)) {
        return { ...step, args: interpolateValues(step.args, values) };
    }

    return { ...step, parameters: interpolateValues(step.parameters, values) };
}

function interpolateValues<T extends ValueType>(
    values: Record<string, FlowValue<T>>,
    parameters: Record<string, string>,
): Record<string, FlowValue<T>> {
    return Object.fromEntries(
        Object.entries(values ?? {}).map(([key, value]) => [
            key,
            typeof value === 'string' ? Agent.substituteParameters(value, parameters) : value,
        ]),
    ) as Record<string, FlowValue<T>>;
}
