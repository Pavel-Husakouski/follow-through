import path from 'node:path';
import { copyFile, mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { Logger } from '../utils/index.js';
import { ValueType } from './Flow.js';

export type OpValue = string | string[];
export type OpInputs = Record<string, OpValue>;
export type OpOutputs = Record<string, OpValue>;

export interface OpContext {
    dataPath: string;
    logger: Logger;
}

export interface OpDefinition {
    description: string;
    inputs: Record<string, ValueType>;
    outputs: Record<string, ValueType>;
    optionalInputs?: string[];
    allowedValues?: Record<string, string[]>;
    execute(inputs: OpInputs, context: OpContext): Promise<OpOutputs>;
}

export const flowOps: Record<string, OpDefinition> = {
    ensureDir: {
        description: 'Create a directory and any missing parents.',
        inputs: { path: 'string' },
        outputs: { path: 'string' },
        async execute(inputs, context) {
            const target = resolvePath(asString(inputs.path, 'path'), context.dataPath);

            context.logger.log(`[op] ensureDir ${target}`);
            await mkdir(target, { recursive: true });

            return { path: target };
        },
    },
    writeText: {
        description: 'Write text to a file; the optional format validates the content.',
        inputs: { path: 'string', text: 'string', format: 'string' },
        outputs: { path: 'string' },
        optionalInputs: ['format'],
        allowedValues: { format: ['text', 'markdown', 'json'] },
        async execute(inputs, context) {
            const target = resolvePath(asString(inputs.path, 'path'), context.dataPath);
            const text = asString(inputs.text, 'text');
            const format = inputs.format === undefined ? 'text' : asString(inputs.format, 'format');

            if (!['text', 'markdown', 'json'].includes(format)) {
                throw new Error(`Unsupported writeText format: ${format}`);
            }

            if (format === 'json') JSON.parse(text);

            context.logger.log(`[op] writeText ${target}`);
            await mkdir(path.dirname(target), { recursive: true });
            await writeFile(target, text, 'utf8');

            return { path: target };
        },
    },
    readText: {
        description: 'Read a file as text.',
        inputs: { path: 'string' },
        outputs: { text: 'string' },
        async execute(inputs, context) {
            const target = resolvePath(asString(inputs.path, 'path'), context.dataPath);

            context.logger.log(`[op] readText ${target}`);

            return { text: await readFile(target, 'utf8') };
        },
    },
    listFiles: {
        description: 'List files in a directory.',
        inputs: { dir: 'string' },
        outputs: { files: 'string[]' },
        async execute(inputs, context) {
            const dir = resolvePath(asString(inputs.dir, 'dir'), context.dataPath);

            context.logger.log(`[op] listFiles ${dir}`);

            const entries = await readdir(dir, { withFileTypes: true });
            const files = entries
                .filter((entry) => entry.isFile())
                .map((entry) => entry.name)
                .sort();

            return { files };
        },
    },
    copy: {
        description: 'Copy a file.',
        inputs: { from: 'string', to: 'string' },
        outputs: { to: 'string' },
        async execute(inputs, context) {
            const from = resolvePath(asString(inputs.from, 'from'), context.dataPath);
            const to = resolvePath(asString(inputs.to, 'to'), context.dataPath);

            context.logger.log(`[op] copy ${from} -> ${to}`);
            await mkdir(path.dirname(to), { recursive: true });
            await copyFile(from, to);

            return { to };
        },
    },
    move: {
        description: 'Move a file.',
        inputs: { from: 'string', to: 'string' },
        outputs: { to: 'string' },
        async execute(inputs, context) {
            const from = resolvePath(asString(inputs.from, 'from'), context.dataPath);
            const to = resolvePath(asString(inputs.to, 'to'), context.dataPath);

            context.logger.log(`[op] move ${from} -> ${to}`);
            await mkdir(path.dirname(to), { recursive: true });
            await rename(from, to);

            return { to };
        },
    },
    remove: {
        description: 'Remove a file.',
        inputs: { path: 'string' },
        outputs: { path: 'string' },
        async execute(inputs, context) {
            const target = resolvePath(asString(inputs.path, 'path'), context.dataPath);

            context.logger.log(`[op] remove ${target}`);
            await rm(target, { force: true });

            return { path: target };
        },
    },
};

function asString(value: OpValue | undefined, name: string): string {
    if (typeof value !== 'string') {
        throw new Error(`Op input "${name}" must be a string`);
    }

    return value;
}

function resolvePath(input: string, dataPath: string): string {
    const root = path.resolve(dataPath);
    const resolved = path.resolve(root, input);

    if (resolved !== root && !resolved.startsWith(`${root}${path.sep}`)) {
        throw new Error(`Path escapes DATA_PATH: ${input}`);
    }

    return resolved;
}
