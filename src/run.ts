import { config } from 'dotenv';
import path from 'node:path';
import { MainSystem } from './MainSystem';
import Anthropic from '@anthropic-ai/sdk';
import { loadEnv } from './config/env';
import { loadTask } from './utils';
import { mcpConnect } from './mcp';
import { AnthropicTask } from './AnthropicTask';

const __dirname = import.meta.dirname;

config({ path: path.resolve(__dirname, '../.env') });

await main();

async function main(): Promise<void> {
    const env = loadEnv(process.env);
    const { client: mcp, tools: mcpTools } = await mcpConnect(env.mcpConfig.filesystem);
    const tools = [...mcpTools, ...Object.values(env.builtInTools)];
    const orchestrator = AnthropicTask.resume(
        loadTask({
            path: env.resolveAgent('orchestrator'),
            parameters: { SOURCE_FILE: env.resolveData('input/test.md'), OUTPUT_DIR: env.resolveData('output') },
            tools,
        }),
    );
    const subTasks = (name: string, parameters: Record<string, string>) => {
        const taskDef = loadTask({ path: env.resolveAgent(name), parameters, tools });

        return AnthropicTask.resume(taskDef);
    };

    await MainSystem.run({ mcp, anthropic: new Anthropic(), tools, subTasks, env }, [orchestrator]);

    await mcp.close();
}
