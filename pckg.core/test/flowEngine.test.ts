import { test } from 'node:test';
import assert from 'node:assert/strict';
import { access, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { AgenticTask, TaskState, TokenUsage } from '../src/core/AgenticTask.js';
import { CallAgent, CallTool, RawToolResult } from '../src/core/Calls.js';
import { StopReason } from '../src/core/Definitions.js';
import { SystemCall } from '../src/core/SystemCall.js';
import { System, SystemResources } from '../src/core/System.js';
import { TaskFactory } from '../src/core/TaskFactory.js';
import { OpTask } from '../src/core/OpTask.js';
import {
    defineFlow,
    ensureDir,
    listFiles,
    parallel,
    readText,
    sequence,
    step,
    writeText,
} from '../src/core/FlowDsl.js';
import { Logger } from '../src/utils/index.js';

const logger: Logger = {
    log() {},
    error() {},
    waiting() {},
    hidden() {},
};

class StubTask extends AgenticTask<any, string, any> {
    readonly values: Record<string, string>;

    constructor(
        name: string,
        values: Record<string, string>,
        private readonly response: string,
        taskLogger: Logger,
    ) {
        super(name, [], taskLogger);

        this.values = values;
        this.usage = { input: 0, output: 0, cacheCreation: 0, cacheRead: 0, tokensProcessed: 0 };
    }

    *agenticLoop(): Generator<SystemCall, void, any> {
        this._state = TaskState.Done;
        this.complete(this.response);
    }

    toResultText(response: string): string {
        return response;
    }

    protected toStopReason(_response: string): StopReason {
        return StopReason.EndTurn;
    }

    protected toRefuseReason(_response: string): unknown {
        return new Error('refused');
    }

    protected toToolCalls(_response: string): CallTool[] {
        return [];
    }

    protected onUnexpected(_response: string): void {}

    protected onContinue(_response: string): void {}

    protected onMalformedToolCall(_response: string): void {}

    protected onBatchToolResult(_calls: CallTool[], _results: RawToolResult[]): void {}

    protected onModelResponse(_response: string): void {}

    protected onEndTurn(_response: string): void {}

    protected createRequest(): any {
        return null;
    }

    createCallTool(_id: string, _name: string, _input: unknown): CallTool {
        throw new Error('not used');
    }

    createCallAgent(_id: string, _agentName: string, _parameters: Record<string, string>): CallAgent {
        throw new Error('not used');
    }

    toToolResultEntry(_toolUseId: string, _content: unknown): any {
        return null;
    }

    toAgentResultEntry(_toolUseId: string, _content: unknown): any {
        return null;
    }
}

class StubTaskFactory implements TaskFactory {
    private readonly tasks: AgenticTask[] = [];

    constructor(private readonly responses: Record<string, string> = {}) {}

    create(name: string, values: Record<string, string>, taskLogger: Logger): AgenticTask {
        const task = new StubTask(name, values, this.responses[name] ?? '', taskLogger);

        this.tasks.push(task);

        return task;
    }

    tasksFor(): AgenticTask[] {
        return this.tasks;
    }

    usage(): TokenUsage {
        return { input: 0, output: 0, cacheCreation: 0, cacheRead: 0, tokensProcessed: 0 };
    }
}

function driversFor(dataPath: string): SystemResources {
    return {
        env: { dataPath, noopDelay: 0 },
        callTool: async (): Promise<RawToolResult> => ({ content: null }),
        callModel: async () => null,
    };
}

function systemFor(dir: string, factory: TaskFactory): System {
    return System.from(driversFor(dir), factory, logger);
}

async function withTempDir(run: (dir: string) => Promise<void>): Promise<void> {
    const dir = await mkdtemp(path.join(tmpdir(), 'flow-engine-'));

    try {
        await run(dir);
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
}

test('runs ops in sequence and resolves references', async () => {
    await withTempDir(async (dir) => {
        const source = path.join(dir, 'source.txt');
        const copy = path.join(dir, 'copy.txt');

        await writeFile(source, 'hello', 'utf8');

        const plan = defineFlow('ops', {}, () => {
            const read = readText({ path: source });

            return sequence(read, writeText({ path: copy, text: read.out.text }));
        });

        const result = await systemFor(dir, new StubTaskFactory()).runRootFlow(plan.flow, {}, logger);

        assert.equal(result.stopped, false);
        assert.equal(await readFile(copy, 'utf8'), 'hello');
        assert.equal(result.outputs['readText-1'].text, 'hello');
    });
});

test('runs parallel branches', async () => {
    await withTempDir(async (dir) => {
        const first = path.join(dir, 'a.txt');
        const second = path.join(dir, 'b.txt');

        const plan = defineFlow('parallel', {}, () =>
            parallel(writeText({ path: first, text: 'a' }), writeText({ path: second, text: 'b' })),
        );

        await systemFor(dir, new StubTaskFactory()).runRootFlow(plan.flow, {}, logger);

        assert.equal(await readFile(first, 'utf8'), 'a');
        assert.equal(await readFile(second, 'utf8'), 'b');
    });
});

test('stopWhen aborts the enclosing flow', async () => {
    await withTempDir(async (dir) => {
        const after = path.join(dir, 'after.txt');
        const validator = step('validator');

        const plan = defineFlow('stop', {}, () =>
            sequence(
                validator({ SOURCE_FILE: 'source.md' }, { stopWhen: 'PIPELINE_STOP' }),
                writeText({ path: after, text: 'after' }),
            ),
        );

        const factory = new StubTaskFactory({ validator: 'PIPELINE_STOP' });
        const result = await systemFor(dir, factory).runRootFlow(plan.flow, {}, logger);

        assert.equal(result.stopped, true);
        assert.equal(result.reason, 'PIPELINE_STOP');
        await assert.rejects(access(after));
    });
});

test('runs agent leaves through the scheduler', async () => {
    await withTempDir(async (dir) => {
        const plan = defineFlow('agent', {}, () => step('helper')({}));
        const factory = new StubTaskFactory({ helper: 'done' });

        const result = await systemFor(dir, factory).runRootFlow(plan.flow, {}, logger);

        assert.equal(result.stopped, false);
        assert.equal(factory.tasksFor().length, 1);
    });
});

test('rejects op paths outside DATA_PATH', async () => {
    await withTempDir(async (dir) => {
        const plan = defineFlow('escape', {}, () => ensureDir({ path: '../escape' }));

        await assert.rejects(
            () => systemFor(dir, new StubTaskFactory()).runRootFlow(plan.flow, {}, logger),
            /escapes DATA_PATH/,
        );
    });
});

test('interpolates flow parameters at run time', async () => {
    await withTempDir(async (dir) => {
        const plan = defineFlow('interpolate', { OUTPUT_DIR: 'string' }, ({ OUTPUT_DIR }) =>
            ensureDir({ path: OUTPUT_DIR }),
        );

        const target = path.join(dir, 'nested');
        const result = await systemFor(dir, new StubTaskFactory()).runRootFlow(
            plan.flow,
            { OUTPUT_DIR: target },
            logger,
        );

        assert.equal(result.stopped, false);
        await access(target);
    });
});

test('exposes op outputs in the flow result', async () => {
    await withTempDir(async (dir) => {
        await writeFile(path.join(dir, 'a.txt'), 'a', 'utf8');
        await writeFile(path.join(dir, 'b.txt'), 'b', 'utf8');

        const plan = defineFlow('list', {}, () => listFiles({ dir }));
        const result = await systemFor(dir, new StubTaskFactory()).runRootFlow(plan.flow, {}, logger);

        assert.deepEqual(result.outputs['listFiles-1'].files, ['a.txt', 'b.txt']);
    });
});

test('runs an op as a scheduled task', async () => {
    await withTempDir(async (dir) => {
        const op = { id: 'mkdir', op: 'ensureDir', args: { path: 'nested' } };
        const task = new OpTask('mkdir', op, { path: 'nested' }, { dataPath: dir, logger });
        const system = systemFor(dir, new StubTaskFactory());

        await system.run([task]);

        assert.deepEqual(await task.result, { path: path.join(dir, 'nested') });
        await access(path.join(dir, 'nested'));
    });
});

test('starts a task only after its dependencies complete', async () => {
    await withTempDir(async (dir) => {
        const write = new OpTask(
            'write',
            { id: 'write', op: 'writeText', args: { path: 'a.txt', text: 'a' } },
            { path: 'a.txt', text: 'a' },
            { dataPath: dir, logger },
        );
        const read = new OpTask(
            'read',
            { id: 'read', op: 'readText', args: { path: 'a.txt' } },
            { path: 'a.txt' },
            { dataPath: dir, logger },
        );
        const system = systemFor(dir, new StubTaskFactory());

        system.schedule(read, [write]);
        system.schedule(write);

        assert.equal(read.state, TaskState.Idle);

        await system.run([]);

        assert.deepEqual(await read.result, { text: 'a' });
    });
});

test('waits for all dependencies', async () => {
    await withTempDir(async (dir) => {
        const first = new OpTask(
            'first',
            { id: 'first', op: 'ensureDir', args: { path: 'first' } },
            { path: 'first' },
            { dataPath: dir, logger },
        );
        const second = new OpTask(
            'second',
            { id: 'second', op: 'ensureDir', args: { path: 'second' } },
            { path: 'second' },
            { dataPath: dir, logger },
        );
        const third = new OpTask(
            'third',
            { id: 'third', op: 'ensureDir', args: { path: 'third' } },
            { path: 'third' },
            { dataPath: dir, logger },
        );
        const system = systemFor(dir, new StubTaskFactory());

        system.schedule(third, [first, second]);
        system.schedule(second);
        system.schedule(first);

        await system.run([]);

        await access(path.join(dir, 'first'));
        await access(path.join(dir, 'second'));
        await access(path.join(dir, 'third'));
    });
});

test('starts immediately when a dependency already completed', async () => {
    await withTempDir(async (dir) => {
        const first = new OpTask(
            'first',
            { id: 'first', op: 'ensureDir', args: { path: 'first' } },
            { path: 'first' },
            { dataPath: dir, logger },
        );
        const system = systemFor(dir, new StubTaskFactory());

        system.schedule(first);
        await system.run([]);

        const second = new OpTask(
            'second',
            { id: 'second', op: 'listFiles', args: { dir: 'first' } },
            { dir: 'first' },
            { dataPath: dir, logger },
        );

        system.schedule(second, [first]);
        await system.run([]);

        assert.deepEqual(await second.result, { files: [] });
    });
});

test('reports unresolved dependencies', async () => {
    await withTempDir(async (dir) => {
        const never = new OpTask(
            'never',
            { id: 'never', op: 'ensureDir', args: { path: 'never' } },
            { path: 'never' },
            { dataPath: dir, logger },
        );
        const waiting = new OpTask(
            'waiting',
            { id: 'waiting', op: 'ensureDir', args: { path: 'waiting' } },
            { path: 'waiting' },
            { dataPath: dir, logger },
        );
        const system = systemFor(dir, new StubTaskFactory());

        system.schedule(waiting, [never]);

        await assert.rejects(() => system.run([]), /Unresolved task dependencies/);
    });
});

test('resolves references produced by parallel branches', async () => {
    await withTempDir(async (dir) => {
        const plan = defineFlow('parallel-ref', {}, () => {
            const write = writeText({ path: path.join(dir, 'a.txt'), text: 'a' }, { id: 'write' });
            const read = readText({ path: write.out.path }, { id: 'read' });

            return sequence(parallel(write, ensureDir({ path: path.join(dir, 'other') })), read);
        });

        const result = await systemFor(dir, new StubTaskFactory()).runRootFlow(plan.flow, {}, logger);

        assert.equal(result.outputs['read'].text, 'a');
    });
});

test('rejects duplicate step ids across parallel branches', async () => {
    await withTempDir(async (dir) => {
        const plan = defineFlow('dup', {}, () =>
            parallel(ensureDir({ path: 'a' }, { id: 'same' }), ensureDir({ path: 'b' }, { id: 'same' })),
        );

        await assert.rejects(
            () => systemFor(dir, new StubTaskFactory()).runRootFlow(plan.flow, {}, logger),
            /Duplicate flow step id: same/,
        );
    });
});
