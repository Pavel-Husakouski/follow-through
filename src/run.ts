import { config } from 'dotenv';
import path from 'node:path';
import { Agent, AgenticTask, System, TaskFactory } from './core';
import { Env, loadEnv } from './config/env';
import { loadAgents } from './config/definitions';
import { BufferedLogger, ConsoleSink, Logger, saveTaskLog } from './utils';
import { AnthropicTaskFactory } from './anthropic';
import { Drivers } from './drivers';
import { writeFileSync } from 'node:fs';

const __dirname = import.meta.dirname;

config({ path: path.resolve(__dirname, '../.env') });

const env = loadEnv(process.env);

async function main(): Promise<void> {
    const logger = new ConsoleSink();
    const rootAgentNames = process.argv.slice(2).length > 0 ? process.argv.slice(2) : null;

    if (!rootAgentNames) {
        logger.error('Usage: run <agent-name> [agent-name...]');

        process.exit(1);
    }

    const agents = loadAgents(env.agentDefPath);
    const specs: RootAgentSpecs[] = rootAgentNames.map((name) => {
        const outputDir = path.resolve(env.dataPath, 'output', name);
        const parameters = {
            SOURCE_FILE: path.resolve(env.dataPath, 'input', 'test.md'),
            OUTPUT_DIR: outputDir,
        };

        return { name, parameters, outputDir };
    });

    await run(specs, agents, env, logger);
}

async function run(specs: RootAgentSpecs[], agents: Record<string, Agent>, env: Env, logger: Logger) {
    const { client: mcpClient, tools: mcpTools } = await Drivers.mcpConnect(env.mcpConfig.filesystem);
    const drivers = Drivers.from(env, mcpClient);
    const factory: TaskFactory = AnthropicTaskFactory.from(env, agents, mcpTools);
    const system = System.from(drivers, logger, factory);

    const roots = specs.map((spec) => {
        const rootLogger = new BufferedLogger(logger);
        const root = system.createTask(spec.name, spec.parameters, rootLogger);

        return { ...spec, root, rootLogger };
    });

    await system.run(roots.map((r) => r.root));

    for (const root of roots) {
        dump(root, factory);
    }

    logger.log(`[System] Total token usage: ${JSON.stringify(factory.usage())}`);

    await mcpClient.close();
}

interface RootAgentSpecs {
    name: string;
    parameters: Record<string, string>;
    outputDir: string;
}

type RootRun = RootAgentSpecs & { root: AgenticTask; rootLogger: BufferedLogger };

function dump({ root, outputDir, rootLogger }: RootRun, factory: TaskFactory) {
    const rootTasks = factory.tasksFor(rootLogger);
    const rootUsage = factory.usage(rootTasks);
    rootLogger.log(`[${root.name}] token usage: ${JSON.stringify(rootUsage)}`);

    writeFileSync(path.resolve(outputDir, 'log.txt'), rootLogger.toString());
    writeFileSync(path.resolve(outputDir, 'usage.json'), JSON.stringify(rootUsage, null, 2));
    saveTaskLog(rootTasks, outputDir);
}

await main();
