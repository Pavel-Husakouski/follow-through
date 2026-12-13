# Plan-once vertical slice

**Status: stages 1-7 implemented; the flow engine compiles to a task graph per
[decision 007](../decisions/007-flow-as-task-graph.md) (increments 1-4 done); end-to-end
parity passed on `data/input/test.md`.**

> Implements the default from
> [`decisions/006-orchestrator-as-planner.md`](../decisions/006-orchestrator-as-planner.md).
> Goal: prove the path from free-form input to a validated, confirmed,
> deterministically executed flow.

## Goal

Given a free-form text input, produce a structured brief, a validated flow plan
over the existing agent catalog, and execute it end to end. The plan is shown
before execution and persisted afterwards.

The first real pipeline is `an-inspector-parsed-parallel` expressed as a flow.
It must produce the same output files as today's orchestrator version.

## Non-goals

- `parallel_join` and `fork_join`;
- replan boundaries and supervisor nodes;
- dynamic agent generation;
- a UI; a CLI confirmation is enough;
- free composition from leaves; the planner selects and parameterizes approved
  templates;
- porting every existing orchestrator in this slice;
- the `flow` tool-call surface from decision 000.

## Stages

### 1. Flow model, DSL, and validation

- `FlowStep` union in `src/core/Flow.ts`: `FlowLeaf` (agent), `FlowOp`
  (deterministic utility), `SequenceFlow`, `ParallelFlow`. A flow root may be a
  leaf; a single-step flow is just the leaf, with no `single` wrapper.
- Values are `string | FlowRef`; a reference names a step output as
  `{ ref: '<stepId>.<output>' }`. `ValueType` is `string` or `string[]`.
- `FlowOps` registry: each op declares inputs, outputs, optional inputs, and
  allowed values (`ensureDir`, `writeText`, `readText`, `listFiles`, `copy`,
  `move`, `remove`).
- `FlowDsl` authoring layer:
  - `step(name)` / `steps(agents)` create agent leaves; bound `steps` validate
    declared and required parameters immediately;
  - op helpers return handles with typed `out` references;
  - `sequence` / `parallel` build nodes;
  - `defineFlow(name, parameters, build)` renders `{{PARAM}}` placeholders into
    the build callback; IDs are generated as `<stepName>-<n>` (per-name counter,
    reset per `defineFlow`), and an explicit `{ id }` overrides the generated
    one for steps referenced from shared fragments.
- Recursive `interpolateFlow(node, values)` substitutes parameter strings and
  leaves references untouched.
- Validator:
  - known node types and required fields;
  - referenced agents exist in the loaded catalog;
  - agent parameters are declared and required ones are supplied;
  - op (and ops' arguments) exist in the registry, required inputs are present,
    unknown inputs are rejected, allowed values are checked;
  - references point to an earlier step with a declared output of the expected
    type;
  - IDs are unique; parallel branches cannot reference siblings;
  - `steps` and `branches` are non-empty.
- Validation errors are actionable and can be fed back to the planner.

### 2. Engine

> Superseded by [decision 007](../decisions/007-flow-as-task-graph.md): flow nodes become
> tasks and run on the existing scheduler. This section describes the interim engine.

- `System.runFlow(step)`:
  - agent leaf: `createTask` + `schedule` + `await`;
  - op leaf: execute the deterministic op, no model call and no token usage;
  - `sequence`: run steps in order;
  - `parallel`: schedule branches, `Promise.all`, discard payloads.
- Resolve `FlowRef` values after the producing step completes; a resolved
  `string[]` is serialized before it enters a string-only position.
- Op execution: Node `fs` only, no shell, no arbitrary MCP tools; every path is
  resolved and confined to `DATA_PATH`. Non-idempotent effects are logged for
  replay.
- Normalize an agent leaf result to its final message text. Today `task.result`
  is the whole `ChatCompletion`.
- Root flow execution with a keep-alive counter, so `System.run` does not exit
  while an active flow has not yet scheduled its leaves.
- Conditional stop: a step-level `stopWhen` (for the first slice, matching the
  validator's `PIPELINE_STOP`) aborts the enclosing flow. This mirrors today's
  orchestrator behaviour; a structured status contract can replace it later.
- `needs_input`: a plan-level outcome that halts before planning.
- Logging: every node logs its path, agent or op, and completion.

### 3. Leaves required by the first pipeline

- `preparer` is replaced by the `ensureDir` op.
- `compiler` - read `positions.md`, list `audit-*.md`, write `report.md`; it
  remains an agent because the report content requires judgement. A later
  deterministic version can use `readText`/`listFiles`/`writeText`.
- Reuse unchanged: `validator`, `parser`, `summarizer`, `profiler`,
  `tactician`, `auditor`, `audit-splitter`.

### 4. Catalog and the first template

- Build the catalog from the loaded agent YAMLs: name, description, parameters.
- Add the built-in ops to the catalog with their descriptions and contracts.
- Add one approved template, `discussion-analysis`, equivalent to
  `an-inspector-parsed-parallel`: `ensureDir`, `validator`, `parser`,
  `parallel[summarizer, profiler, tactician, auditor]`, `audit-splitter`,
  `compiler`.
- The catalog passed to the planner contains agents, ops, and templates. The
  planner selects a template and binds its parameters.

### 5. Intake and planner

- `intake` (smart): free-form input -> brief. It must surface missing data
  instead of inventing it.
- `planner` (smart): brief + catalog -> plan. Output is validated; on failure
  the planner receives the errors and retries within a bound.
- Both run as agent tasks over files in the run directory, so their outputs are
  inspectable:
  - `<run>/input.txt` - raw input;
  - `<run>/brief.json` - structured brief;
  - `<run>/catalog.json` - agents and templates;
  - `<run>/plan.yaml` - the produced plan.

### 6. CLI: confirmation, execution, persistence

- Create a run directory under `DATA_PATH` (for example `data/runs/<run-id>`).
- Run `intake`, then `planner`.
- Validate `plan.yaml`; on failure, rerun the planner with the errors, bounded.
- Print the plan as a readable tree with agents and bound parameters, then ask
  for confirmation. A `--yes` flag skips the prompt for automation.
- On confirmation, build root values from the brief and execute the plan with
  `runFlow`.
- Keep the plan and brief in the run directory for audit and replay.
- Re-running a stored plan must not call intake or planner.

### 7. Verification

- Unit tests:
  - interpolation over nested nodes, leaving references intact;
  - validation: unknown agent, undeclared or missing agent parameter, unknown
    op, missing or unknown op input, duplicate ID, bad reference, reference type
    mismatch, reference to a later step, parallel branch referencing a sibling;
  - `stopWhen` aborts the flow.
- Op execution tests: path confinement, idempotent `ensureDir`, and reference
  resolution from an op output.
- End-to-end: same input through the old `an-inspector-parsed-parallel`
  orchestrator and the new flow; compare the output file set and structure.
- Usage: `usage.json` includes intake, planner, and every leaf; no orchestrator
  routing calls.
- Logs: execution shows a node path, not model turns.

## Acceptance criteria

- A free-form input produces a brief and a plan.
- An invalid plan is rejected before any worker is called.
- The user sees the plan before execution and can abort.
- The flow produces the same output files as the existing pipeline on the same
  input.
- The plan is stored and readable.
- A stored plan can be re-executed without intake or planner calls.
- Token accounting includes every stage and shows no orchestrator routing calls.

## Rollout

- Keep the existing orchestrator YAMLs until the flow version reaches parity.
- Run both on the same inputs and compare outputs.
- Remove a replaced orchestrator only after parity is confirmed.
- Update `MEMORY.md` at the end of each code change, per `AGENTS.md`.

## Risks

- The planner emits an invalid or incomplete plan. Mitigation: templates, schema
  validation, bounded repair, and a fixed catalog.
- Free-form input is ambiguous. Mitigation: `needs_input` from intake; no
  execution on an ambiguous brief.
- Extracting setup and compilation changes token accounting and prompts.
  Mitigation: parity run against the old pipeline.
- The global `MAX_STEPS` budget may interact with flow execution. Mitigation:
  measure in the end-to-end run and revisit if it becomes the limiting factor.
- The `stopWhen` string match for `PIPELINE_STOP` is brittle. Mitigation: it
  mirrors current behaviour; replace with a structured status once the slice is
  stable.
- Ops are a side-effect surface. Mitigation: fixed registry, no shell, no
  arbitrary MCP tools, and every path confined to `DATA_PATH`.
- References can make the plan a dataflow graph. Mitigation: only earlier-step
  references in this slice; parallel branches are isolated and cannot see
  siblings.

## Stage 7 result (2026-12-13)

Both pipelines ran on `data/input/test.md` and exited 0.

- Same 9 output files: `audit-alice.md`, `audit-bob.md`, `audit.md`, `parsed.md`,
  `positions.md`, `report.md`, `summary.md`, `tactics.md`, `validation.md`.
- New usage: input 60,973, output 10,119, cacheRead 37,632, total 71,092.
- Old usage: input 91,017, output 10,882, cacheRead 78,463, total 101,899.
- The new run had no `spawn_agent` calls; it executed `ensureDir` plus 8 agent leaves.
- Task journals and `intake`/`planner` outputs are stored in the run directory.
- Content-level differences are model variance: audit violation subheadings differ, and
  the old `tactics.md` contains an extra unrequested `## Exchange-level observation`.
- Logging follow-up: the plan tree and node IDs are now written to `log.txt`; the
  stage-7 run itself printed the tree to the console log.
