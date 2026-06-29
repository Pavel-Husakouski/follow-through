// Prove the cache (decision 002-0-prove-the-cache, Stage 0).
//
// Runs a loader once to pull the source into a real journal, then forks N children
// off that journal snapshot with a cache breakpoint stamped on the loader's last
// block. Fork #0 writes the shared prefix; forks #1..N should read it. The proof is
// judged purely on the printed token counters: cacheRead must dominate the fork
// inputs while uncached input stays tiny (the appended instruction only).
//
// Disposable harness. The only production code it relies on is the cache-field
// capture (cacheCreation / cacheRead) already wired into TokenUsage. The fork-journal
// builder lives here on purpose — 002-1/002-2 productize it later; the proof must not.
//
// Usage: npx tsx scripts/prove-cache.ts [source-file] [fork-count]
import { config } from 'dotenv';
import path from 'node:path';
import type { CacheControlEphemeral, MessageParam } from '@anthropic-ai/sdk/resources';
import { AgenticTask, System, TokenUsage } from '../src/core/index.js';
import { loadEnv } from '../src/config/env.js';
import { loadAgents, toDefinition } from '../src/config/definitions.js';
import { ConsoleSink } from '../src/utils/index.js';
import { AnthropicTask, AnthropicTaskFactory } from '../src/anthropic/index.js';
import { Drivers } from '../src/drivers.js';

const __dirname = import.meta.dirname;
config({ path: path.resolve(__dirname, '../.env') });

const env = loadEnv(process.env);

// Decision 002-0-prove-the-cache's workload is data/input/d.txt (~125 KB); in this repo that file is y.txt.
const SOURCE_FILE = process.argv[2] ?? path.resolve(env.dataPath, 'input', 'y.txt');
const FORK_COUNT = process.argv[3] != null ? parseInt(process.argv[3], 10) : 20;

interface Analysis {
    name: string;
    instruction: string;
}

// The four analyses, lifted from the existing agents. Each works off the document
// already in context — no re-read — so the only uncached input is this instruction.
// With FORK_COUNT > 4 they cycle; the cache prefix is identical regardless.
const ANALYSES: Analysis[] = [
    {
        name: 'summary',
        instruction:
            'Using only the document already in context above, write a brief summary: its topic, how the discussion develops, its character, and the central idea. Be concise. Do not read any file.',
    },
    {
        name: 'positions',
        instruction:
            'Using only the document already in context above, list each participant with their core position, key claims (each backed by a short direct quote), and any position shifts. Do not read any file.',
    },
    {
        name: 'tactics',
        instruction:
            "Using only the document already in context above, analyze each participant's argumentation tactics — effective ones and problematic ones or fallacies — each illustrated with a short direct quote. Do not read any file.",
    },
    {
        name: 'audit',
        instruction:
            'Using only the document already in context above, audit each participant for dishonesty, manipulation, and rhetorical abuses. Flag only what a direct quote can prove. Do not read any file.',
    },
];

// Fork-journal builder: clone the loader snapshot, stamp a cache breakpoint on the
// last content block of its last message, and append the fork's instruction. The
// breakpoint turns the shared loader prefix into a cache prefix; the instruction is
// the uncached remainder. Non-mutating, so the loader's journal is untouched.
function buildForkJournal(snapshot: readonly MessageParam[], instruction: string): MessageParam[] {
    const journal = snapshot.map((message) => ({ ...message }));
    const last = journal[journal.length - 1];
    last.content = stampBreakpoint(last.content);

    journal.push({ role: 'user', content: [{ type: 'text', text: instruction }] });

    return journal;
}

function stampBreakpoint(content: MessageParam['content']): MessageParam['content'] {
    const cache_control: CacheControlEphemeral = { type: 'ephemeral' };

    if (typeof content === 'string') {
        return [{ type: 'text', text: content, cache_control }];
    }

    const blocks = content.map((block) => ({ ...block }));
    blocks[blocks.length - 1] = { ...blocks[blocks.length - 1], cache_control } as (typeof blocks)[number];

    return blocks;
}

function show(label: string, usage: TokenUsage): void {
    const { input, output, cacheCreation, cacheRead, total } = usage;
    console.log(
        `${label.padEnd(20)} input=${input}  output=${output}  cacheWrite=${cacheCreation}  cacheRead=${cacheRead}  total=${total}`,
    );
}

async function main(): Promise<void> {
    const logger = new ConsoleSink();
    const { client, tools } = await Drivers.mcpConnect(env.mcpConfig.filesystem);
    const drivers = Drivers.from(env, client);
    const agents = loadAgents(env.agentDefPath);
    const factory = AnthropicTaskFactory.from(env, agents, tools);
    const system = System.from(drivers, factory, logger);

    const values = { SOURCE_FILE };
    const allTools = [...tools, ...Object.values(env.builtInTools)];

    console.log('\n=== prove-cache (004) ===');
    console.log(`source: ${SOURCE_FILE}`);
    console.log(`forks:  ${FORK_COUNT}\n`);

    // 1. Loader — pays full input to read the source (only the tools breakpoint is active).
    const loader = factory.create('cache-loader', values, logger);
    await system.run([loader]);
    show('[loader]', loader.usage);

    // 2. Immutable snapshot of the resolved loader journal (push-only, so a shallow copy is safe).
    const snapshot = [...loader.journal] as MessageParam[];

    // 3. Build the forks off the snapshot — same agent, same values, so system + tools are identical.
    const agent = agents['cache-loader'];
    const forks: AgenticTask[] = Array.from({ length: FORK_COUNT }, (_, i) => {
        const analysis = ANALYSES[i % ANALYSES.length];
        const definition = toDefinition(agent, values, allTools);
        const journal = buildForkJournal(snapshot, analysis.instruction);

        return AnthropicTask.from({ ...definition, journal }, logger) as AgenticTask;
    });

    // 4. Fork #0 first to prime the cache write, then the rest sequentially for the cleanest read.
    console.log('');
    for (let i = 0; i < forks.length; i++) {
        const analysis = ANALYSES[i % ANALYSES.length];
        await system.run([forks[i]]);
        show(`[fork ${i} ${analysis.name}]`, forks[i].usage);
    }

    // 5. Grand total against the baselines.
    console.log('');
    show('[grand total]', factory.usage([loader, ...forks]));

    await client.close();
}

await main();