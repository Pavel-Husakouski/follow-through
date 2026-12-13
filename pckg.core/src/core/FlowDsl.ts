import { Agent } from './Agent.js';
import { FlowDefinition, FlowLeaf, FlowNode, FlowOp, FlowRef, FlowStep, FlowValue, ValueType } from './Flow.js';
import { flowOps } from './FlowOps.js';

export interface AgentStepOptions {
    id?: string;
    stopWhen?: string;
}

export interface OpStepOptions {
    id?: string;
}

export interface StepHandle<O extends Record<string, ValueType> = {}> {
    step: FlowStep;
    out: { [K in keyof O]: FlowRef<O[K]> };
}

export type BuildStep = FlowStep | StepHandle<any>;

export type AgentStepFactory = (
    parameters?: Record<string, FlowValue<'string'>>,
    options?: AgentStepOptions,
) => StepHandle<{}>;

const idCounters = new Map<string, number>();

function nextId(prefix: string, explicit?: string): string {
    if (explicit != null) return explicit;

    const next = (idCounters.get(prefix) ?? 0) + 1;

    idCounters.set(prefix, next);

    return `${prefix}-${next}`;
}

export function resetFlowIds(): void {
    idCounters.clear();
}

export function step(name: string): AgentStepFactory {
    return (parameters = {}, options = {}) => createAgentStep(name, parameters, options);
}

export function steps(agents: Record<string, Agent>): Record<string, AgentStepFactory> {
    return Object.fromEntries(Object.entries(agents).map(([name, agent]) => [name, bindAgent(name, agent)]));
}

export function sequence(...steps: BuildStep[]): FlowNode {
    return { flow: 'sequence', steps: steps.map(unwrap) };
}

export function parallel(...branches: BuildStep[]): FlowNode {
    return { flow: 'parallel', branches: branches.map(unwrap) };
}

export function defineFlow(
    name: string,
    parameters: Record<string, string>,
    build: (values: Record<string, FlowValue<'string'>>) => BuildStep,
): FlowDefinition {
    resetFlowIds();

    const flow = unwrap(build(placeholders(parameters)));

    return { name, parameters, flow };
}

export function op(
    name: string,
    args: Record<string, FlowValue>,
    options: OpStepOptions = {},
): StepHandle<Record<string, ValueType>> {
    return createOpStep(name, args, options);
}

export function ensureDir(
    args: { path: FlowValue<'string'> },
    options?: OpStepOptions,
): StepHandle<{ path: 'string' }> {
    return createOpStep('ensureDir', args, options);
}

export function writeText(
    args: { path: FlowValue<'string'>; text: FlowValue<'string'>; format?: FlowValue<'string'> },
    options?: OpStepOptions,
): StepHandle<{ path: 'string' }> {
    return createOpStep('writeText', args, options);
}

export function readText(args: { path: FlowValue<'string'> }, options?: OpStepOptions): StepHandle<{ text: 'string' }> {
    return createOpStep('readText', args, options);
}

export function listFiles(
    args: { dir: FlowValue<'string'> },
    options?: OpStepOptions,
): StepHandle<{ files: 'string[]' }> {
    return createOpStep('listFiles', args, options);
}

export function copy(
    args: { from: FlowValue<'string'>; to: FlowValue<'string'> },
    options?: OpStepOptions,
): StepHandle<{ to: 'string' }> {
    return createOpStep('copy', args, options);
}

export function move(
    args: { from: FlowValue<'string'>; to: FlowValue<'string'> },
    options?: OpStepOptions,
): StepHandle<{ to: 'string' }> {
    return createOpStep('move', args, options);
}

export function remove(args: { path: FlowValue<'string'> }, options?: OpStepOptions): StepHandle<{ path: 'string' }> {
    return createOpStep('remove', args, options);
}

function bindAgent(name: string, agent: Agent): AgentStepFactory {
    return (parameters = {}, options = {}) => {
        validateAgentParameters(name, agent, parameters);

        return createAgentStep(name, parameters, options);
    };
}

function createAgentStep(
    name: string,
    parameters: Record<string, FlowValue<'string'>>,
    options: AgentStepOptions,
): StepHandle<{}> {
    const leaf: FlowLeaf = {
        id: nextId(name, options.id),
        agent: name,
        parameters,
    };

    if (options.stopWhen !== undefined) leaf.stopWhen = options.stopWhen;

    return { step: leaf, out: {} };
}

function validateAgentParameters(name: string, agent: Agent, parameters: Record<string, FlowValue<'string'>>): void {
    const declared = Object.keys(agent.parameters ?? {});
    const unknown = Object.keys(parameters).filter((key) => !declared.includes(key));

    if (unknown.length > 0) {
        throw new Error(`Agent "${name}" does not declare parameter "${unknown[0]}"`);
    }

    for (const key of declared) {
        if (parameters[key] === undefined) {
            throw new Error(`Agent "${name}" requires parameter "${key}"`);
        }
    }
}

function createOpStep<O extends Record<string, ValueType>>(
    name: string,
    args: Record<string, FlowValue>,
    options: OpStepOptions = {},
): StepHandle<O> {
    const definition = flowOps[name];

    if (definition == null) {
        throw new Error(`Unknown flow op: ${name}`);
    }

    const id = nextId(name, options.id);
    const step: FlowOp = { id, op: name, args };
    const out = Object.fromEntries(
        Object.keys(definition.outputs).map((output) => [output, { ref: `${id}.${output}` }]),
    ) as unknown as StepHandle<O>['out'];

    return { step, out };
}

function placeholders(parameters: Record<string, string>): Record<string, FlowValue<'string'>> {
    return Object.fromEntries(Object.keys(parameters).map((key) => [key, `{{${key}}}`]));
}

function unwrap(value: BuildStep): FlowStep {
    return isStepHandle(value) ? value.step : value;
}

function isStepHandle(value: BuildStep): value is StepHandle<any> {
    return value != null && typeof value === 'object' && 'step' in value && 'out' in value;
}
