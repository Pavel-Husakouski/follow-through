import { config } from 'dotenv';
import path from 'node:path';
import { mcpConnect, System, TaskFactory } from './core';
import { loadEnv } from './config/env';
import { loadAgents } from './config/definitions';
import { BufferedLogger, ConsoleSink, saveTaskLog } from './utils';
import { AnthropicTaskFactory } from './anthropic';
import { Drivers } from './drivers';
import { writeFileSync } from 'node:fs';

const __dirname = import.meta.dirname;

config({ path: path.resolve(__dirname, '../.env') });

const env = loadEnv(process.env);
const logger = new ConsoleSink();

await main();

async function main(): Promise<void> {
    const { client: mcp, tools: mcpTools } = await mcpConnect(env.mcpConfig.filesystem);
    const agents = loadAgents(env.agentDefPath);
    const tools = [...mcpTools, ...Object.values(env.builtInTools)];
    const factory: TaskFactory = new AnthropicTaskFactory(agents, tools);
    const drivers = Drivers.from(env, mcp);

    const rootAgentNames = process.argv.slice(2).length > 0 ? process.argv.slice(2) : ['an-inspector-direct'];

    const roots = rootAgentNames.map((rootAgentName) => {
        const outputDir = path.resolve(env.dataPath, 'output', rootAgentName);
        const parameters = {
            SOURCE_FILE: path.resolve(env.dataPath, 'input', 'y.txt'),
            OUTPUT_DIR: outputDir,
        };
        const rootLogger = new BufferedLogger(logger);
        const root = factory.create(rootAgentName, parameters, rootLogger);

        return { root, outputDir, rootLogger };
    });

    await System.run(
        drivers,
        logger,
        factory,
        roots.map((r) => r.root),
    );

    await drivers.close();

    for (const { root, outputDir, rootLogger } of roots) {
        const rootTasks = factory.tasksFor(rootLogger);
        const rootUsage = factory.usage(rootTasks);
        rootLogger.log(`[${root.name}] token usage: ${JSON.stringify(rootUsage)}`);

        writeFileSync(path.resolve(outputDir, 'log.txt'), rootLogger.toString());
        writeFileSync(path.resolve(outputDir, 'usage.json'), JSON.stringify(rootUsage, null, 2));
        saveTaskLog(rootTasks, outputDir);
    }

    logger.log(`[System] Total token usage: ${JSON.stringify(factory.usage())}`);
}
