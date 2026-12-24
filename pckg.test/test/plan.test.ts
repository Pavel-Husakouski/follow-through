import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Agent } from '@beeff/follow-through';
import { requireBriefValues, validateBrief } from '../src/config/brief.js';
import type { Brief } from '../src/config/brief.js';
import { formatFlow } from '../src/config/planFormat.js';
import { discussionAnalysis } from '../src/templates/index.js';

function fakeAgent(name: string, parameters: Record<string, string>): Agent {
    return { name, description: '', model: 'fast', tools: [], prompt: '', parameters, values: {} } as Agent;
}

const agents: Record<string, Agent> = {
    validator: fakeAgent('validator', { SOURCE_FILE: 'string', TARGET_FILE: 'string' }),
    parser: fakeAgent('parser', { SOURCE_FILE: 'string', TARGET_FILE: 'string' }),
    summarizer: fakeAgent('summarizer', { SOURCE_FILE: 'string', TARGET_FILE: 'string' }),
    profiler: fakeAgent('profiler', { SOURCE_FILE: 'string', TARGET_FILE: 'string' }),
    tactician: fakeAgent('tactician', { SOURCE_FILE: 'string', TARGET_FILE: 'string' }),
    auditor: fakeAgent('auditor', { SOURCE_FILE: 'string', TARGET_FILE: 'string' }),
    'audit-splitter': fakeAgent('audit-splitter', { SOURCE_FILE: 'string', OUTPUT_DIR: 'string' }),
    compiler: fakeAgent('compiler', { SOURCE_FILE: 'string', OUTPUT_DIR: 'string' }),
};

test('validates a ready brief', () => {
    const brief: Brief = {
        status: 'ready',
        summary: 'Analyze the discussion.',
        values: { SOURCE_FILE: '/data/input.txt', OUTPUT_DIR: '/data/output' },
        questions: [],
    };

    assert.doesNotThrow(() => validateBrief(brief));
});

test('validates a needs_input brief', () => {
    const brief: Brief = {
        status: 'needs_input',
        summary: 'The request is unclear.',
        values: { SOURCE_FILE: '/data/input.txt', OUTPUT_DIR: '/data/output' },
        questions: ['Which transcript should be analyzed?'],
    };

    assert.doesNotThrow(() => validateBrief(brief));
});

test('rejects an invalid brief status', () => {
    const brief = { status: 'other', summary: 'x', values: {} } as unknown as Brief;

    assert.throws(() => validateBrief(brief), /status must be/);
});

test('rejects non-string brief values', () => {
    const brief = { status: 'ready', summary: 'x', values: { SOURCE_FILE: 42 } } as unknown as Brief;

    assert.throws(() => validateBrief(brief), /must be a string/);
});

test('requires all plan values in the brief', () => {
    const brief: Brief = {
        status: 'ready',
        summary: 'x',
        values: { SOURCE_FILE: '/data/input.txt' },
    };

    assert.throws(() => requireBriefValues(brief, ['SOURCE_FILE', 'OUTPUT_DIR']), /OUTPUT_DIR/);
});

test('formats a plan as a readable tree', () => {
    const template = discussionAnalysis(agents);
    const text = formatFlow(template.flow);

    assert.match(text, /^sequence/m);
    assert.match(text, /op ensureDir id=ensureDir-1/);
    assert.match(text, /agent validator id=validator-1/);
    assert.match(text, /parallel/);
    assert.match(text, /agent compiler id=compiler-1/);
});
