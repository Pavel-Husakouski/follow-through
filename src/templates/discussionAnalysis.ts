import { Agent } from '../core/Agent';
import { FlowDefinition } from '../core/Flow';
import { defineFlow, ensureDir, parallel, sequence, steps } from '../core/FlowDsl';

const REQUIRED_AGENTS = [
    'validator',
    'parser',
    'summarizer',
    'profiler',
    'tactician',
    'auditor',
    'audit-splitter',
    'compiler',
];

export function discussionAnalysis(agents: Record<string, Agent>): FlowDefinition {
    for (const name of REQUIRED_AGENTS) {
        if (agents[name] == null) {
            throw new Error(`Template "discussion-analysis" requires agent "${name}"`);
        }
    }

    const agentSteps = steps(agents);
    const { validator, parser, summarizer, profiler, tactician, auditor, compiler } = agentSteps;
    const auditSplitter = agentSteps['audit-splitter'];

    return defineFlow(
        'discussion-analysis',
        { SOURCE_FILE: 'string', OUTPUT_DIR: 'string' },
        ({ SOURCE_FILE, OUTPUT_DIR }) => {
            const parsed = `${OUTPUT_DIR}/parsed.md`;

            return sequence(
                ensureDir({ path: OUTPUT_DIR }, { id: 'prepare' }),
                validator(
                    { SOURCE_FILE, TARGET_FILE: `${OUTPUT_DIR}/validation.md` },
                    { id: 'validate', stopWhen: 'PIPELINE_STOP' },
                ),
                parser({ SOURCE_FILE, TARGET_FILE: parsed }, { id: 'parse' }),
                parallel(
                    summarizer({ SOURCE_FILE: parsed, TARGET_FILE: `${OUTPUT_DIR}/summary.md` }, { id: 'summarize' }),
                    profiler({ SOURCE_FILE: parsed, TARGET_FILE: `${OUTPUT_DIR}/positions.md` }, { id: 'positions' }),
                    tactician({ SOURCE_FILE: parsed, TARGET_FILE: `${OUTPUT_DIR}/tactics.md` }, { id: 'tactics' }),
                    auditor({ SOURCE_FILE: parsed, TARGET_FILE: `${OUTPUT_DIR}/audit.md` }, { id: 'audit' }),
                ),
                auditSplitter({ SOURCE_FILE: `${OUTPUT_DIR}/audit.md`, OUTPUT_DIR }, { id: 'split' }),
                compiler({ SOURCE_FILE, OUTPUT_DIR }, { id: 'compile' }),
            );
        },
    );
}
