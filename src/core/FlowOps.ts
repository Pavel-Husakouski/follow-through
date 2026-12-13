import { ValueType } from './Flow';

export interface OpDefinition {
    description: string;
    inputs: Record<string, ValueType>;
    outputs: Record<string, ValueType>;
    optionalInputs?: string[];
    allowedValues?: Record<string, string[]>;
}

export const flowOps: Record<string, OpDefinition> = {
    ensureDir: {
        description: 'Create a directory and any missing parents.',
        inputs: { path: 'string' },
        outputs: { path: 'string' },
    },
    writeText: {
        description: 'Write text to a file; the optional format validates the content.',
        inputs: { path: 'string', text: 'string', format: 'string' },
        outputs: { path: 'string' },
        optionalInputs: ['format'],
        allowedValues: { format: ['text', 'markdown', 'json'] },
    },
    readText: {
        description: 'Read a file as text.',
        inputs: { path: 'string' },
        outputs: { text: 'string' },
    },
    listFiles: {
        description: 'List files in a directory.',
        inputs: { dir: 'string' },
        outputs: { files: 'string[]' },
    },
    copy: {
        description: 'Copy a file.',
        inputs: { from: 'string', to: 'string' },
        outputs: { to: 'string' },
    },
    move: {
        description: 'Move a file.',
        inputs: { from: 'string', to: 'string' },
        outputs: { to: 'string' },
    },
    remove: {
        description: 'Remove a file.',
        inputs: { path: 'string' },
        outputs: { path: 'string' },
    },
};
