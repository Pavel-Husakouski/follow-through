import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { createInterface } from 'node:readline/promises';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import type { Agent } from './core/Agent';
import type { FlowDefinition } from './core/Flow';
import { System } from './core/System';
import type { TaskFactory } from './core/TaskFactory';
import { Drivers } from './drivers';
import { ProviderTaskFactory } from './provider';
import { loadBrief, requireBriefValues } from './config/brief';
import type { Brief } from './config/brief';
import { buildCatalog } from './config/catalog';
import { loadAgents } from './config/definitions';
import { loadEnv } from './config/env';
import { loadFlow } from './config/flows';
import { formatFlow } from './config/planFormat';
import { builtInTemplates } from './templates';
import { BufferedLogger, ConsoleSink, saveTaskLog } from './utils';
import type { Logger } from './utils';

const MAX_REPAIR_ATTEMPTS = 2;

interface Options {
    inputFile?: string;
    planFile?: string;
    assumeYes: boolean;
}

interface PlannerFiles {
    briefFile: string;
    catalogFile: string;
    planFile: string;
    errorsFile: string;
}

async function main(): Promise<void> {
    const options = parseArgs(process.argv.slice(2));
    const logger = new ConsoleSink();

    if (options.inputFile == null && options.planFile == null) {
        logger.error('Usage: plan <input-file> [--yes]');
        logger.error('       plan --plan <plan.yaml> [--yes]');
        process.exit(1);
    }

    const env = loadEnv(process.env);
    const agents = loadAgents(env.agentDefPath);
    const { client, tools } = await Drivers.mcpConnect(env.mcpConfig.filesystem);
    const drivers = Drivers.from(env, client);
    const factory = ProviderTaskFactory.from(env, agents, tools);
    const system = System.from(drivers, factory, logger);
    const runLogger = new BufferedLogger(logger);

    try {
        if (options.planFile != null) {
            await runStoredPlan(system, factory, agents, options.planFile, options.assumeYes, runLogger, logger);
            return;
        }

        await runNewPlan(
            system,
            factory,
            agents,
            env.dataPath,
            options.inputFile,
            options.assumeYes,
            runLogger,
            logger,
        );
    } finally {
        await client.close();
    }
}

async function runNewPlan(
    system: System,
    factory: TaskFactory,
    agents: Record<string, Agent>,
    dataPath: string,
    inputFile: string,
    assumeYes: boolean,
    runLogger: BufferedLogger,
    logger: Logger,
): Promise<void> {
    const runDir = createRunDir(dataPath, logger);
    const sourceFile = path.join(runDir, 'input.txt');
    const outputDir = path.join(runDir, 'output');
    const briefFile = path.join(runDir, 'brief.json');
    const catalogFile = path.join(runDir, 'catalog.json');
    const planFile = path.join(runDir, 'plan.yaml');
    const errorsFile = path.join(runDir, 'plan-errors.txt');

    writeFileSync(sourceFile, readFileSync(path.resolve(inputFile), { encoding: 'utf8' }), { encoding: 'utf8' });
    writeFileSync(catalogFile, JSON.stringify(buildCatalog(agents, builtInTemplates(agents)), null, 2), {
        encoding: 'utf8',
    });
    writeFileSync(errorsFile, 'none', { encoding: 'utf8' });

    await runTask(
        system,
        'intake',
        {
            INPUT_FILE: sourceFile,
            SOURCE_FILE: sourceFile,
            OUTPUT_DIR: outputDir,
            BRIEF_FILE: briefFile,
        },
        runLogger,
    );

    const brief = loadBrief(briefFile);

    if (brief.status === 'needs_input') {
        printQuestions(brief, logger);
        writeArtifacts(runDir, runLogger, factory);
        return;
    }

    const plan = await planWithRepair(
        system,
        agents,
        { briefFile, catalogFile, planFile, errorsFile },
        runLogger,
        logger,
    );

    await executePlan(system, factory, plan, brief, runDir, assumeYes, runLogger, logger);
}

async function runStoredPlan(
    system: System,
    factory: TaskFactory,
    agents: Record<string, Agent>,
    planPath: string,
    assumeYes: boolean,
    runLogger: BufferedLogger,
    logger: Logger,
): Promise<void> {
    const planFile = path.resolve(planPath);
    const runDir = path.dirname(planFile);
    const plan = loadFlow(planFile, agents);
    const brief = loadBrief(path.join(runDir, 'brief.json'));

    await executePlan(system, factory, plan, brief, runDir, assumeYes, runLogger, logger);
}

async function planWithRepair(
    system: System,
    agents: Record<string, Agent>,
    files: PlannerFiles,
    runLogger: BufferedLogger,
    logger: Logger,
): Promise<FlowDefinition> {
    let lastError = 'unknown error';

    for (let attempt = 0; attempt <= MAX_REPAIR_ATTEMPTS; attempt++) {
        await runTask(
            system,
            'planner',
            {
                BRIEF_FILE: files.briefFile,
                CATALOG_FILE: files.catalogFile,
                PLAN_FILE: files.planFile,
                ERRORS_FILE: files.errorsFile,
            },
            runLogger,
        );

        try {
            return loadFlow(files.planFile, agents);
        } catch (error) {
            lastError = (error as Error).message;

            writeFileSync(files.errorsFile, lastError, { encoding: 'utf8' });
            logger.error(`Plan attempt ${attempt + 1} failed: ${lastError}`);
        }
    }

    throw new Error(`Planner did not produce a valid plan: ${lastError}`);
}

async function executePlan(
    system: System,
    factory: TaskFactory,
    plan: FlowDefinition,
    brief: Brief,
    runDir: string,
    assumeYes: boolean,
    runLogger: BufferedLogger,
    logger: Logger,
): Promise<void> {
    requireBriefValues(brief, Object.keys(plan.parameters ?? {}));

    logger.log(`Plan: ${plan.name}`);
    logger.log(formatFlow(plan.flow));

    if (!assumeYes && !(await confirm())) {
        logger.log('Plan not executed.');
        writeArtifacts(runDir, runLogger, factory);
        return;
    }

    const result = await system.runFlow(plan.flow, brief.values, runLogger);

    logger.log(result.stopped ? `Flow stopped: ${result.reason ?? 'stopped'}` : 'Flow completed.');

    writeArtifacts(runDir, runLogger, factory);
}

async function runTask(system: System, name: string, values: Record<string, string>, logger: Logger) {
    const task = system.createTask(name, values, logger);

    await system.run([task]);

    return task;
}

function createRunDir(dataPath: string, logger: Logger): string {
    const runId = `${new Date().toISOString().replace(/[:.]/g, '-')}-${randomUUID().slice(0, 8)}`;
    const runDir = path.resolve(dataPath, 'runs', runId);

    mkdirSync(runDir, { recursive: true });
    logger.log(`Run directory: ${runDir}`);

    return runDir;
}

function writeArtifacts(runDir: string, runLogger: BufferedLogger, factory: TaskFactory): void {
    const tasks = factory.tasksFor(runLogger);
    const usage = factory.usage(tasks);

    writeFileSync(path.join(runDir, 'usage.json'), JSON.stringify(usage, null, 2), { encoding: 'utf8' });
    writeFileSync(path.join(runDir, 'log.txt'), runLogger.toString(), { encoding: 'utf8' });
    saveTaskLog(tasks, runDir);
}

function printQuestions(brief: Brief, logger: Logger): void {
    logger.log(`Intake needs more input: ${brief.summary}`);

    for (const question of brief.questions ?? []) {
        logger.log(`- ${question}`);
    }
}

async function confirm(): Promise<boolean> {
    const rl = createInterface({ input: process.stdin, output: process.stdout });

    try {
        const answer = await rl.question('Execute this plan? [y/N] ');

        return /^y(es)?$/i.test(answer.trim());
    } finally {
        rl.close();
    }
}

function parseArgs(args: string[]): Options {
    const options: Options = { assumeYes: false };

    for (let index = 0; index < args.length; index++) {
        const arg = args[index];

        if (arg === '--yes' || arg === '-y') {
            options.assumeYes = true;
            continue;
        }

        if (arg === '--plan') {
            options.planFile = args[++index];

            if (options.planFile == null) {
                throw new Error('--plan requires a file path');
            }

            continue;
        }

        if (options.inputFile == null) {
            options.inputFile = arg;
            continue;
        }

        throw new Error(`Unexpected argument: ${arg}`);
    }

    return options;
}

main().catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
});
