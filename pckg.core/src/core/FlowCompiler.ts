import { Schedulable } from './AgenticTask.js';
import { FlowLeaf, FlowNode, FlowOp, FlowStep, FlowValue, isFlowNode, isFlowOp } from './Flow.js';
import { FlowAgentTask, FlowCompleteTask, FlowOpTask, FlowRun } from './FlowTasks.js';
import { Logger } from '../utils/index.js';

export interface CompiledTask {
    readonly task: Schedulable;
    readonly dependsOn: Schedulable[];
}

export interface CompiledFlow {
    readonly tasks: CompiledTask[];
    readonly completion: FlowCompleteTask;
    readonly run: FlowRun;
}

export class FlowCompiler {
    private readonly tasks: CompiledTask[] = [];
    private readonly run = new FlowRun();

    constructor(
        private readonly dataPath: string,
        private readonly logger: Logger,
    ) {}

    compile(step: FlowStep): CompiledFlow {
        const producers = new Map<string, Schedulable>();
        const completionTasks = this.compileStep(step, [], producers);
        const completion = new FlowCompleteTask(this.run);

        this.tasks.push({ task: completion, dependsOn: completionTasks });

        return { tasks: this.tasks, completion, run: this.run };
    }

    private compileStep(step: FlowStep, incoming: Schedulable[], producers: Map<string, Schedulable>): Schedulable[] {
        if (isFlowNode(step)) {
            return this.compileNode(step, incoming, producers);
        }

        if (isFlowOp(step)) {
            return this.compileOp(step, incoming, producers);
        }

        return this.compileAgent(step, incoming, producers);
    }

    private compileNode(node: FlowNode, incoming: Schedulable[], producers: Map<string, Schedulable>): Schedulable[] {
        if (node.flow === 'sequence') {
            let dependencies = incoming;

            for (const child of node.steps) {
                dependencies = this.compileStep(child, dependencies, producers);
            }

            return dependencies;
        }

        return this.compileParallel(node.branches, incoming, producers);
    }

    private compileParallel(
        branches: FlowStep[],
        incoming: Schedulable[],
        producers: Map<string, Schedulable>,
    ): Schedulable[] {
        const completions: Schedulable[] = [];
        const inherited = new Set(producers.keys());
        const baseProducers = new Map(producers);

        for (const branch of branches) {
            const branchProducers = new Map(baseProducers);

            completions.push(...this.compileStep(branch, incoming, branchProducers));
            this.mergeProducers(producers, branchProducers, inherited);
        }

        return completions;
    }

    private compileOp(op: FlowOp, incoming: Schedulable[], producers: Map<string, Schedulable>): Schedulable[] {
        const task = new FlowOpTask(op, this.run, { dataPath: this.dataPath, logger: this.logger });
        const dependsOn = this.withReferences(op.args, incoming, producers);

        this.tasks.push({ task, dependsOn });

        if (op.id != null) {
            if (producers.has(op.id)) {
                throw new Error(`Duplicate flow step id: ${op.id}`);
            }

            producers.set(op.id, task);
        }

        return [task];
    }

    private compileAgent(leaf: FlowLeaf, incoming: Schedulable[], producers: Map<string, Schedulable>): Schedulable[] {
        const task = new FlowAgentTask(leaf, this.run, this.logger);
        const dependsOn = this.withReferences(leaf.parameters, incoming, producers);

        this.tasks.push({ task, dependsOn });

        return [task];
    }

    private withReferences(
        values: Record<string, FlowValue>,
        incoming: Schedulable[],
        producers: Map<string, Schedulable>,
    ): Schedulable[] {
        const dependencies = [...incoming];

        for (const value of Object.values(values)) {
            if (typeof value === 'string') continue;

            const producer = producers.get(referenceStepId(value.ref));

            if (producer == null) {
                throw new Error(`Unknown flow reference: ${value.ref}`);
            }

            dependencies.push(producer);
        }

        return Array.from(new Set(dependencies));
    }

    private mergeProducers(
        target: Map<string, Schedulable>,
        source: Map<string, Schedulable>,
        inherited: Set<string>,
    ): void {
        for (const [id, task] of source) {
            if (inherited.has(id)) continue;

            if (target.has(id)) {
                throw new Error(`Duplicate flow step id: ${id}`);
            }

            target.set(id, task);
        }
    }
}

function referenceStepId(reference: string): string {
    const match = /^([^.]+)\.([^.]+)$/.exec(reference);

    if (match == null) {
        throw new Error(`Malformed flow reference: ${reference}`);
    }

    return match[1];
}
