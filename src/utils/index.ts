import { Tool as McpTool } from '@modelcontextprotocol/sdk/types.js';
import { readFileSync } from 'fs';
import yaml from 'js-yaml';
import { TaskDefinition } from '../Definitions';

export function doNothing() {}

const PENDING = Symbol('pending');

export async function isResolved(stored: Promise<any>) {
    const result = await Promise.race([stored, Promise.resolve(PENDING)]);

    return result !== PENDING;
}

export function resolveParameters(
    inputBlock: Record<string, string> | undefined,
    inputArgs: Record<string, string>,
): Record<string, string> {
    if (!inputBlock) return {};

    const inputs: Record<string, string> = {};
    for (const key of Object.keys(inputBlock)) {
        const value = inputArgs[key];
        if (!value) throw new Error(`Agent requires input "${key}" but it was not provided`);
        inputs[key] = value;
    }
    return inputs;
}
