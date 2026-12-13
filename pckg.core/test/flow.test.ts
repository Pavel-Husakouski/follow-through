import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Agent } from '../src/core/Agent.js';
import { FlowDefinition, FlowRef, interpolateFlow } from '../src/core/Flow.js';
import {
    defineFlow,
    ensureDir,
    listFiles,
    op,
    parallel,
    readText,
    sequence,
    step,
    steps,
    writeText,
} from '../src/core/FlowDsl.js';
import { validateFlowDefinition } from '../src/FlowValidation.js';

function fakeAgent(name: string, parameters: Record<string, string> = {}): Agent {
    return { name, description: '', model: 'fast', tools: [], prompt: '', parameters, values: {} } as Agent;
}

const testAgents: Record<string, Agent> = {
    analyst: fakeAgent('analyst', { SOURCE_FILE: 'string', TARGET_FILE: 'string' }),
    helper: fakeAgent('helper'),
};

const { analyst, helper } = steps(testAgents);

function validFlow(): FlowDefinition {
    return defineFlow('test-flow', { SOURCE_FILE: 'string', OUTPUT_DIR: 'string' }, ({ SOURCE_FILE, OUTPUT_DIR }) => {
        const source = readText({ path: SOURCE_FILE }, { id: 'source' });

        return sequence(
            ensureDir({ path: OUTPUT_DIR }, { id: 'prepare' }),
            source,
            analyst({ SOURCE_FILE, TARGET_FILE: `${OUTPUT_DIR}/a.md` }, { id: 'analyse' }),
            parallel(
                helper({}, { id: 'helper' }),
                writeText({ path: `${OUTPUT_DIR}/copy.md`, text: source.out.text }, { id: 'copy' }),
            ),
        );
    });
}

test('accepts a valid flow', () => {
    assert.doesNotThrow(() => validateFlowDefinition(validFlow(), testAgents));
});

test('builds a single-step flow from a leaf', () => {
    const plan = defineFlow('single', {}, () => ensureDir({ path: 'x' }));

    assert.equal((plan.flow as { op: string }).op, 'ensureDir');
});

test('exposes references for op outputs', () => {
    const source = readText({ path: 'x' }, { id: 'source' });

    assert.equal(source.out.text.ref, 'source.text');
});

test('generates readable auto ids per step name', () => {
    const plan = defineFlow('auto-ids', {}, () => {
        const first = readText({ path: 'a' });
        const second = readText({ path: 'b' });
        const other = ensureDir({ path: 'c' });
        const firstHelper = helper({});
        const secondHelper = helper({});

        return sequence(first, second, other, firstHelper, secondHelper);
    });

    const steps = (plan.flow as { steps: Array<{ id: string }> }).steps;

    assert.deepEqual(
        steps.map((step) => step.id),
        ['readText-1', 'readText-2', 'ensureDir-1', 'helper-1', 'helper-2'],
    );
});

test('explicit ids override auto ids and do not consume a counter', () => {
    const plan = defineFlow('explicit-ids', {}, () => {
        const named = readText({ path: 'a' }, { id: 'source' });
        const auto = readText({ path: 'b' });

        return sequence(named, auto);
    });

    const steps = (plan.flow as { steps: Array<{ id: string }> }).steps;

    assert.deepEqual(
        steps.map((step) => step.id),
        ['source', 'readText-1'],
    );
});

test('bound agent steps validate parameters immediately', () => {
    assert.throws(() => analyst({ SOURCE_FILE: 'x' }), /requires parameter "TARGET_FILE"/);
    assert.throws(() => helper({ NOTE: 'x' }), /does not declare parameter "NOTE"/);
});

test('rejects an unknown agent', () => {
    const plan = defineFlow('f', {}, () => step('missing')({}));

    assert.throws(() => validateFlowDefinition(plan, testAgents), /unknown agent "missing"/);
});

test('rejects a missing required agent parameter', () => {
    const plan = defineFlow('f', {}, () => step('analyst')({ SOURCE_FILE: 'x' }));

    assert.throws(() => validateFlowDefinition(plan, testAgents), /requires parameter "TARGET_FILE"/);
});

test('rejects an undeclared agent parameter', () => {
    const plan = defineFlow('f', {}, () => step('helper')({ NOTE: 'x' }));

    assert.throws(() => validateFlowDefinition(plan, testAgents), /does not declare parameter "NOTE"/);
});

test('rejects an unknown op at build time', () => {
    assert.throws(() => defineFlow('f', {}, () => op('bogus', {})), /Unknown flow op: bogus/);
});

test('rejects an unknown op during plan validation', () => {
    const plan = {
        name: 'f',
        parameters: {},
        flow: { op: 'bogus', args: {} },
    } as FlowDefinition;

    assert.throws(() => validateFlowDefinition(plan, testAgents), /unknown flow op "bogus"/);
});

test('rejects a missing op input', () => {
    const plan = defineFlow('f', {}, () => readText({} as any));

    assert.throws(() => validateFlowDefinition(plan, testAgents), /missing input "path"/);
});

test('rejects an unknown op input', () => {
    const plan = defineFlow('f', {}, () => readText({ path: 'x', extra: 'y' } as any));

    assert.throws(() => validateFlowDefinition(plan, testAgents), /unknown input "extra"/);
});

test('rejects an unknown reference', () => {
    const plan = defineFlow('f', {}, () => writeText({ path: 'x', text: { ref: 'missing.text' } }));

    assert.throws(() => validateFlowDefinition(plan, testAgents), /unknown reference "missing.text"/);
});

test('rejects a reference to a later step', () => {
    const plan = defineFlow('f', {}, () => {
        const read = readText({ path: 'x' }, { id: 'read' });
        const write = writeText({ path: 'y', text: read.out.text }, { id: 'write' });

        return sequence(write, read);
    });

    assert.throws(() => validateFlowDefinition(plan, testAgents), /unknown reference "read.text"/);
});

test('rejects a parallel branch referencing a sibling', () => {
    const plan = defineFlow('f', {}, () => {
        const read = readText({ path: 'x' }, { id: 'read' });
        const write = writeText({ path: 'y', text: read.out.text }, { id: 'write' });

        return parallel(read, write);
    });

    assert.throws(
        () => validateFlowDefinition(plan, testAgents),
        /reference "read.text" is not available at this point/,
    );
});

test('rejects a reference type mismatch', () => {
    const plan = defineFlow('f', {}, () => {
        const files = listFiles({ dir: 'x' }, { id: 'files' });
        const write = writeText({ path: 'y', text: files.out.files as unknown as FlowRef<'string'> }, { id: 'write' });

        return sequence(files, write);
    });

    assert.throws(
        () => validateFlowDefinition(plan, testAgents),
        /output "files.files" has type string\[\], expected string/,
    );
});

test('rejects duplicate ids', () => {
    const plan = defineFlow('f', {}, () =>
        sequence(ensureDir({ path: 'a' }, { id: 'same' }), ensureDir({ path: 'b' }, { id: 'same' })),
    );

    assert.throws(() => validateFlowDefinition(plan, testAgents), /duplicate id "same"/);
});

test('interpolates strings and keeps references without mutating the plan', () => {
    const plan = defineFlow(
        'test-flow',
        { SOURCE_FILE: 'string', OUTPUT_DIR: 'string' },
        ({ SOURCE_FILE, OUTPUT_DIR }) => {
            const source = readText({ path: SOURCE_FILE }, { id: 'source' });

            return sequence(
                source,
                writeText({ path: `${OUTPUT_DIR}/copy.md`, text: source.out.text, format: 'text' }, { id: 'copy' }),
            );
        },
    );

    const result = interpolateFlow(plan.flow, { SOURCE_FILE: '/in/source.md', OUTPUT_DIR: '/out' });

    assert.deepEqual(result, {
        flow: 'sequence',
        steps: [
            { id: 'source', op: 'readText', args: { path: '/in/source.md' } },
            {
                id: 'copy',
                op: 'writeText',
                args: { path: '/out/copy.md', text: { ref: 'source.text' }, format: 'text' },
            },
        ],
    });

    const original = plan.flow as unknown as { steps: [{ args: { path: string } }] };
    assert.equal(original.steps[0].args.path, '{{SOURCE_FILE}}');
});
