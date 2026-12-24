import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Agent, FlowStep } from '@beeff/follow-through';
import { validateFlowDefinition } from '@beeff/follow-through';
import { buildCatalog } from '../src/config/catalog.js';
import { builtInTemplates, discussionAnalysis } from '../src/templates/index.js';

function fakeAgent(name: string, parameters: Record<string, string>): Agent {
    return {
        name,
        description: `${name} agent`,
        model: 'fast',
        tools: [],
        prompt: '',
        parameters,
        values: {},
    } as Agent;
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

test('discussion-analysis is a valid flow', () => {
    const template = discussionAnalysis(agents);

    assert.equal(template.name, 'discussion-analysis');
    assert.deepEqual(template.parameters, { SOURCE_FILE: 'string', OUTPUT_DIR: 'string' });
    assert.doesNotThrow(() => validateFlowDefinition(template, agents));
});

test('discussion-analysis keeps the validator stop and analysis parallel', () => {
    const template = discussionAnalysis(agents);
    const flow = template.flow as unknown as { flow: 'sequence'; steps: FlowStep[] };

    assert.equal(flow.flow, 'sequence');

    const validate = flow.steps[1] as unknown as { id: string; stopWhen: string };
    assert.equal(validate.id, 'validator-1');
    assert.equal(validate.stopWhen, 'PIPELINE_STOP');

    const analysis = flow.steps[3] as unknown as { flow: 'parallel'; branches: Array<{ agent: string }> };
    assert.deepEqual(
        analysis.branches.map((branch) => branch.agent),
        ['summarizer', 'profiler', 'tactician', 'auditor'],
    );
});

test('discussion-analysis rejects a missing agent', () => {
    const incomplete = { ...agents };
    delete incomplete.compiler;

    assert.throws(() => discussionAnalysis(incomplete), /requires agent "compiler"/);
});

test('catalog contains agents, ops and templates', () => {
    const catalog = buildCatalog(agents, builtInTemplates(agents));

    assert.equal(catalog.agents.length, Object.keys(agents).length);
    assert.ok(catalog.ops.some((op) => op.name === 'ensureDir'));
    assert.equal(catalog.templates[0].name, 'discussion-analysis');
    assert.equal('execute' in catalog.ops[0], false);
    assert.doesNotThrow(() => JSON.stringify(catalog));
});
