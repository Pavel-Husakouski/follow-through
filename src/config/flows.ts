import path from 'node:path';
import { readdirSync, readFileSync } from 'node:fs';
import yaml from 'js-yaml';
import { Agent } from '../core/Agent';
import {
    FlowDefinition,
    FlowLeaf,
    FlowNode,
    FlowOp,
    FlowStep,
    FlowValue,
    ParallelFlow,
    ValueType,
    isFlowNode,
    isFlowOp,
} from '../core/Flow';
import { flowOps } from '../core/FlowOps';

interface ValidationContext {
    agents: Record<string, Agent>;
    outputs: Map<string, Record<string, ValueType>>;
    seenIds: Set<string>;
}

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

export function validateFlowDefinition(definition: FlowDefinition, agents: Record<string, Agent>): void {
    if (definition == null || typeof definition !== 'object') {
        throw new Error('Flow definition must be an object');
    }

    if (typeof definition.name !== 'string' || definition.name.length === 0) {
        throw new Error('Flow definition requires a non-empty name');
    }

    validateParameterTypes(definition.parameters ?? {}, `flow "${definition.name}"`);

    const context: ValidationContext = {
        agents,
        outputs: new Map(),
        seenIds: new Set(),
    };

    validateStep(definition.flow, context, `flow "${definition.name}"`);
}

function validateStep(step: FlowStep, context: ValidationContext, location: string): void {
    if (step == null || typeof step !== 'object') {
        throw new Error(`${location}: flow step must be an object`);
    }

    registerId(step, context, location);

    if (isFlowNode(step)) {
        validateNode(step, context, location);
        return;
    }

    if (isFlowOp(step)) {
        validateOp(step, context, location);
        return;
    }

    validateAgentStep(step, context, location);
}

function validateNode(node: FlowNode, context: ValidationContext, location: string): void {
    if (node.flow === 'sequence') {
        validateNonEmpty(node.steps, 'steps', location);
        node.steps.forEach((child, index) => validateStep(child, context, `${location}.steps[${index}]`));
        return;
    }

    validateParallelBranches(node, context, location);
}

function validateParallelBranches(node: ParallelFlow, context: ValidationContext, location: string): void {
    validateNonEmpty(node.branches, 'branches', location);

    const branchOutputs: Array<Map<string, Record<string, ValueType>>> = [];

    node.branches.forEach((child, index) => {
        const branchContext: ValidationContext = {
            agents: context.agents,
            outputs: new Map(context.outputs),
            seenIds: context.seenIds,
        };

        validateStep(child, branchContext, `${location}.branches[${index}]`);
        branchOutputs.push(branchContext.outputs);
    });

    for (const outputs of branchOutputs) {
        for (const [id, output] of outputs) {
            if (!context.outputs.has(id)) context.outputs.set(id, output);
        }
    }
}

function validateOp(op: FlowOp, context: ValidationContext, location: string): void {
    if (typeof op.op !== 'string' || op.op.length === 0) {
        throw new Error(`${location}: op must be a non-empty string`);
    }

    const definition = flowOps[op.op];

    if (definition == null) {
        throw new Error(`${location}: unknown flow op "${op.op}"`);
    }

    if (op.args == null || typeof op.args !== 'object' || Array.isArray(op.args)) {
        throw new Error(`${location}: args must be an object`);
    }

    const optional = new Set(definition.optionalInputs ?? []);

    for (const key of Object.keys(definition.inputs)) {
        if (op.args[key] === undefined && !optional.has(key)) {
            throw new Error(`${location}: missing input "${key}"`);
        }
    }

    for (const key of Object.keys(op.args)) {
        if (!(key in definition.inputs)) {
            throw new Error(`${location}: unknown input "${key}"`);
        }
    }

    for (const [key, value] of Object.entries(op.args)) {
        validateValue(value, definition.inputs[key], context, `${location}.args[${key}]`);

        const allowed = definition.allowedValues?.[key];

        if (allowed != null && typeof value === 'string' && !allowed.includes(value)) {
            throw new Error(`${location}: input "${key}" must be one of: ${allowed.join(', ')}`);
        }
    }

    if (op.id != null) {
        context.outputs.set(op.id, definition.outputs);
    }
}

function validateAgentStep(step: FlowLeaf, context: ValidationContext, location: string): void {
    if (typeof step.agent !== 'string' || step.agent.length === 0) {
        throw new Error(`${location}: agent must be a non-empty string`);
    }

    const agent = context.agents[step.agent];

    if (agent == null) {
        throw new Error(`${location}: unknown agent "${step.agent}"`);
    }

    if (step.stopWhen !== undefined && typeof step.stopWhen !== 'string') {
        throw new Error(`${location}: stopWhen must be a string`);
    }

    const parameters = step.parameters ?? {};

    if (typeof parameters !== 'object' || Array.isArray(parameters)) {
        throw new Error(`${location}: parameters must be an object`);
    }

    const declared = agent.parameters ?? {};

    for (const key of Object.keys(parameters)) {
        if (!(key in declared)) {
            throw new Error(`${location}: agent "${step.agent}" does not declare parameter "${key}"`);
        }
    }

    for (const key of Object.keys(declared)) {
        if (parameters[key] === undefined) {
            throw new Error(`${location}: agent "${step.agent}" requires parameter "${key}"`);
        }
    }

    for (const [key, value] of Object.entries(parameters)) {
        validateValue(value, 'string', context, `${location}.parameters[${key}]`);
    }
}

function validateValue(value: FlowValue, expected: ValueType, context: ValidationContext, location: string): void {
    if (typeof value === 'string') return;

    if (value == null || typeof value !== 'object' || typeof value.ref !== 'string') {
        throw new Error(`${location}: value must be a string or a flow reference`);
    }

    const match = /^([^.]+)\.([^.]+)$/.exec(value.ref);

    if (match == null) {
        throw new Error(`${location}: malformed reference "${value.ref}"`);
    }

    const stepId = match[1];
    const output = match[2];
    const outputs = context.outputs.get(stepId);

    if (outputs == null) {
        if (context.seenIds.has(stepId)) {
            throw new Error(`${location}: reference "${value.ref}" is not available at this point`);
        }

        throw new Error(`${location}: unknown reference "${value.ref}"`);
    }

    const actual = outputs[output];

    if (actual == null) {
        throw new Error(`${location}: step "${stepId}" has no output "${output}"`);
    }

    if (actual !== expected) {
        throw new Error(`${location}: output "${value.ref}" has type ${actual}, expected ${expected}`);
    }
}

function registerId(step: FlowStep, context: ValidationContext, location: string): void {
    if (step.id == null) return;

    if (typeof step.id !== 'string' || step.id.length === 0) {
        throw new Error(`${location}: id must be a non-empty string`);
    }

    if (context.seenIds.has(step.id)) {
        throw new Error(`${location}: duplicate id "${step.id}"`);
    }

    context.seenIds.add(step.id);
}

function validateNonEmpty(children: FlowStep[], kind: 'steps' | 'branches', location: string): void {
    if (!Array.isArray(children) || children.length === 0) {
        throw new Error(`${location}: ${kind} must be a non-empty array`);
    }
}

function validateParameterTypes(parameters: Record<string, unknown>, location: string): void {
    for (const [key, value] of Object.entries(parameters)) {
        if (typeof value !== 'string') {
            throw new Error(`${location}: parameter "${key}" must be a string`);
        }
    }
}
