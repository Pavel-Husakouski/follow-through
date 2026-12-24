# Copilot Memory

> This file is a persistent knowledge base maintained by GitHub Copilot.
> It is updated after significant exploration or changes to the codebase.
> **Rule: update this file at the end of every session that includes a code change.**
> _Last updated: 2026-12-24 (session 53)_

---

## Project Purpose

A **multi-agent orchestration runtime** that drives agents cooperatively through an
OpenAI-compatible provider (LiteLLM). Agents are defined as YAML files, they communicate
with external tools via MCP (Model Context Protocol), and they can spawn child agents at runtime.
The project/repo and npm packages were renamed from `sentenza` to `follow-through` (session 53). The runtime is packaged as npm workspaces: `@beeff/follow-through` (`pckg.core/`) is the reusable
library, and `pckg.test/` is the discussion-analysis app plus its integration tests.

### Current direction

Decision [006](decisions/006-orchestrator-as-planner.md) makes **plan-once** the default for
free-form user input: an intake agent produces a typed brief, a planner agent selects and
parameterizes an approved flow template, the plan is validated and confirmed, and
`System.runFlow` executes it deterministically. The LLM is the planner, not the execution
loop. Flows distinguish agent leaves (prompt-driven) from deterministic ops with typed
input/output contracts; op outputs are consumed through references. Decision
[007](decisions/007-flow-as-task-graph.md) replaces the interim flow engine
(`runFlow`/`runRootFlow`/`pendingFlows`) with a task graph executed by `System.run`;
the migration is incremental. The first approved template (`discussion-analysis`) and the
agent/op/template catalog are in place. Stages 5-6 add `intake`, `planner`, brief validation
and the `npm run plan` CLI. Stage 7 passed: both pipelines produced the same 9 output files;
the new flow used 71,092 processed tokens vs 101,899 for the old orchestrator, with no
`spawn_agent` routing calls. The first slice is specified in
[`plans/000-plan-once-vertical-slice.md`](plans/000-plan-once-vertical-slice.md)
and targets `an-inspector-parsed-parallel` expressed as a flow.

---

## Architecture

The runtime is an npm workspace with two packages: the reusable library
`@beeff/follow-through` (`pckg.core/`) and the discussion-analysis app plus its tests
(`pckg.test/`). The root package only orchestrates scripts.

### Repo root

- `TASKS.md` — task list for upcoming features
- `AGENTS.md` — project instructions (`CLAUDE.md` is a one-line pointer to it)
- `decisions/` — ADR-style decision records
- `plans/` — implementation plans (`000-plan-once-vertical-slice.md`)
- `MEMORY.md` — this file
- `package.json` — private workspace root (`workspaces: pckg.core, pckg.test`)
- `README.md` — root readme with the Lee Van Cleef homage and image reference
- `img/` — readme images (`lee_van_cleef.jpeg`)

### Packages

- `pckg.core/` — `@beeff/follow-through`: protocol-agnostic engine, flow DSL/ops,
  OpenAI-compatible provider, logging and publishing utilities. Built to `lib/`
  via `tsconfig.build.json`; package unit tests live in `pckg.core/test/`.
- `pckg.test/` — `@beeff/follow-through-test` (private): agents, data, CLI entry points,
  plan/config helpers, templates, scripts and integration tests. Imports the
  library through `@beeff/follow-through` (built `lib/`), never through `src/`.
  `npm run build` bundles `src/run.ts` (app + library + runtime deps) with esbuild
  into a single ESM file `dist/run.js` (inline sourcemap); `npm start` runs that
  bundle via `node --env-file=../.env`.

### Entry point (`pckg.test/src/run.ts`, `pckg.test/src/drivers.ts`)

`pckg.test/src/run.ts` is the primary app entry. `pckg.test/scripts/build.mjs` bundles it with
esbuild (`bundle`, `platform: node`, `format: esm`, `target: node20`, inline sourcemap) into
`pckg.test/dist/run.js`; a `createRequire` banner keeps CJS dependencies working inside the ESM
bundle. `npm start` runs `node --env-file=../.env dist/run.js`. `plan.ts` and `scripts/check-mcp.ts`
still run from source via `tsx`.

`run.ts` is a thin bootstrap: it does the IO (`mcpConnect`, `loadAgents`), assembles the tool
list (`mcpTools + env.builtInTools`), builds a `ProviderTaskFactory` (typed as the core
`TaskFactory`), wires a `Drivers` via `Drivers.from(env, mcp)`, creates the root tasks (via
`factory.create`), runs them with `System.run(...)`, calls `drivers.close()`, and writes
per-root logs/usage.

`pckg.test/src/plan.ts` is the plan-once CLI (`npm run plan -- <input-file> [--yes]` or
`--plan <run>/plan.yaml`). It creates `DATA_PATH/runs/<id>`, copies the input to `input.txt`,
writes `catalog.json`, runs `intake`, validates `brief.json`, runs `planner` with a bounded
repair loop, validates `plan.yaml`, prints the flow tree, asks for confirmation, executes
with `System.runFlow`, and writes `usage.json`, `log.txt` and task journals. A stored plan can
be re-run from its directory without intake or planner.

`Drivers` (`pckg.test/src/drivers.ts`) is the model-side I/O boundary, implementing `SystemResources`.
`Drivers.from(env, mcp)` just stores `env` and the mcp client. It exposes `close()` (closes
mcp) plus the two call methods the scheduler dispatches to: `callModel` (OpenAI
chat/completions via built-in `fetch` to `${task.slotConfig.baseUrl}/chat/completions` with a
bearer `task.slotConfig.apiKey`, non-streaming JSON) and `callTool` (`mcp.callTool`). It holds
no factory and knows nothing about sub-agent spawning. The per-task `baseUrl`/`apiKey` come
from `slotConfig`, resolved once per task (see `provider/models`).

`ProviderTaskFactory` (`pckg.core/src/provider/`) implements the core `TaskFactory`. It is constructed
with a pre-loaded `Record<string, Agent>`, the tool list, and a `resolveSlot` resolver (from
`env`). `create(name, values, logger)` looks the agent up in that record (throws
`Unknown agent: <name>` if absent), resolves the slot's `SlotConfig`
(`{ model, apiKey, baseUrl }`) from `agent.model`, builds a `TaskDefinition` via
`provider/definitions.toDefinition`, and creates a `ProviderTask` carrying that `slotConfig`. It
holds an internal `TaskLedger` recording every created task (root + sub-tasks), and exposes
`tasksFor(logger)` (per-root subtree, keyed on the shared `BufferedLogger`) and `usage(tasks?)`
(token aggregation, news up its own stateless encoder). The factory does NOT hold an encoder.

### Core (`pckg.core/src/core/`)

Protocol-agnostic scheduling and abstractions. No provider imports.

- `System` — cooperative scheduler and the only flow driver. `static from(drivers, factory, logger)`
  + instance `run(initialTasks)`. Owns the task list, a `resultMap` of pending promises, and the
  main loop that picks the next ready task and feeds results via `task.step(result)`.
  `schedule(task, dependsOn)` defers `start` until dependencies complete; `pendingTasks`,
  `dependents` and `completed` implement readiness, and unresolved dependencies are reported
  instead of hanging. `spawn(call)` handles sub-agent spawning; `runAgentTask` runs an agent
  for a flow node and returns its final text. `runFlow` interpolates the plan, compiles it
  with `FlowCompiler`, schedules the graph and runs the loop; `runRootFlow` is a thin alias.
- `TaskFactory` — vendor-neutral interface (`create`/`tasksFor`/`usage`, all in terms of
  `AgenticTask`/`TokenUsage`); `ProviderTaskFactory` implements it. `SystemResources` is just
  `env` + `callTool` + `callModel`.
- `AgenticTask` — generic base class for all agent tasks. Owns the `agenticLoop()` generator
  (JS coroutine) and `TaskState` lifecycle. Implements the `Schedulable` interface
  (`state`/`result`/`start`/`step`) shared with flow op tasks. Subclasses implement abstract
  hooks directly, including `toResultText(response)` used by flows for the final agent text.
- `OpTask` / `CallOp` — op leaves are schedulable tasks too. `OpTask extends
  TaskBase<OpOutputs, OpOutputs>`, yields `CallOp`, and resolves with `OpOutputs`;
  `CallOp.execute` runs the registered op. `System` collections are typed as `Schedulable`,
  so agent and op tasks share one scheduler.
- `TaskBase` — shared `Schedulable` mechanics (`state`/`result`/`start`/`step`) for
  non-agent tasks; subclasses implement `taskLoop()`.
- `FlowTasks` — graph task types: `FlowRun` (outputs, `stopped`, `reason`), `FlowOpTask`,
  `FlowAgentTask`, `FlowCompleteTask`, and `CallFlowAgent`. Op and agent tasks resolve
  references at start, write op outputs to the run, and skip when the run is stopped.
- `FlowCompiler` — compiles a plan into `{ task, dependsOn }` entries: sequence edges,
  parallel branch isolation, reference dependencies, and duplicate-ID checks. The completion
  task aggregates `FlowRunResult` after all roots finish.
- `SystemCall` / `Calls` — command pattern. Each `SystemCall` subclass knows how to
  `execute(system)` itself. `CallModel`/`CallTool` dispatch *out* to the driver; `CallAgent`
  dispatches *into* the scheduler (`system.spawn`). `CallBatch` wraps a `ToolCall[]` and fans
  them out via `Promise.all` — one yield dispatches all tool calls in parallel and returns
  `RawToolResult[]`. `ToolCall` adds `toResultEntry(raw)` for converting raw results back to
  protocol-specific journal types.
- `Agent` — agent config value object. Static factories: `from()` (applies `{{PARAM}}` prompt
  interpolation), `toValues()` (validates and maps spawn-time parameters), `substituteParameters()`.
- `Definitions` — `StopReason` enum, `TaskDefinition` value type (`agent`, `tools`, `values`,
  `journal`).
- `Flow` — flow value types: `FlowLeaf` (agent), `FlowOp` (deterministic utility),
  `sequence`/`parallel` nodes, plus typed references (`{ ref: '<stepId>.<output>' }`),
  `interpolateFlow()` and the `isFlowNode`/`isFlowOp` guards. A flow root may be a leaf: a
  single-step flow is just the leaf, with no `single` wrapper.
- `FlowOps` — built-in op registry (`ensureDir`, `writeText`, `readText`, `listFiles`, `copy`,
  `move`, `remove`) with declared input/output `ValueType`s, optional inputs, allowed values,
  and Node `fs` implementations. Every path is resolved and confined to `DATA_PATH`; effects
  are logged.
- `FlowDsl` — function-based authoring. `step(name)`/`steps(agents)` create agent leaves
  (bound `steps` validate declared parameters immediately), `sequence`/`parallel` build
  nodes, op helpers (`ensureDir`, `writeText`, ...) return handles with typed `out` refs, and
  `defineFlow(name, parameters, build)` renders `{{PARAM}}` placeholders into the build
  callback. Auto IDs are `<stepName>-<n>` with a per-name counter reset per `defineFlow`;
  explicit `{ id }` overrides and should be used for steps referenced from shared fragments.

### Provider (`pckg.core/src/provider/`)

OpenAI-format (LiteLLM) implementation of the core abstractions. Types are imported from
`openai/resources/chat` (NOT the `openai` root), type-only (`import type`).

- `ProviderTask` extends `AgenticTask<ChatCompletionCreateParamsNonStreaming, ChatCompletion,
  ChatCompletionMessageParam>`. Two static factories: `from(definition, logger)` (new task)
  and `resume(definition, logger)` (continue existing). Both construct their own stateless
  `ProviderEncoder` internally. `onBatchToolResult` pushes **one `{ role: 'tool',
  tool_call_id, content }` journal entry per tool result** — unlike Anthropic, which grouped N
  blocks into a single user message.
- `ProviderEncoder` — standalone class (no interface). Handles all OpenAI-specific
  conversions: request building (system message + messages), `toStopReason` (`stop`/`tool_calls`/
  `length`/`content_filter`), `toToolCalls` (`JSON.parse` of `tool_calls[].function.arguments`,
  `spawn_agent` detection), `toOpenAiTools` (`function.parameters`), journal entries, `toUsage`
  (`prompt_tokens`/`completion_tokens`/`prompt_tokens_details.cached_tokens`), and
  `toResultText` (final assistant text for flows). No `cache_control` (that was Anthropic-only).
  `max_tokens` is not sent — the model default applies.

### Library utilities and provider config (`pckg.core/src/utils/`, `pckg.core/src/provider/`)

- `Logger` / `ConsoleSink` / `BufferedLogger` — structured logging; `BufferedLogger` captures a
  per-root line buffer while forwarding live output to a shared sink.
- `promises` — `isResolved()` helper via `Promise.race`
- `saveTaskLog` — writes each task's journal as `{agentName}.json` into an output directory
- `models` — `resolveSlot(env, slot)` (pure) resolves a slot to `{ model, apiKey, baseUrl }`.
  `model` = `LLM_MODEL_<SLOT>` (required, no default); `apiKey`/`baseUrl` =
  `LLM_API_KEY_<SLOT>`/`LLM_BASE_URL_<SLOT>` falling back to global `LLM_API_KEY`/`LLM_BASE_URL`.
  Slot name is uppercased and non-alphanumerics become `_`. Covered by
  `pckg.core/test/resolveSlot.test.ts`.
- `builtins` — `spawn_agent` synthetic tool definition
- `definitions` — `toDefinition(agent, values, tools)`: builds a `TaskDefinition` from a
  pre-loaded agent (pure, no IO)
- `FlowValidation` (`pckg.core/src/FlowValidation.ts`) — `validateFlowDefinition`: validates the
  flow tree against loaded agents and the op registry, rejects unknown or undeclared agent
  parameters, unknown op inputs, duplicate IDs and bad references, and enforces reference
  ordering (a ref must point to an earlier step; parallel branches cannot see siblings)

### App config (`pckg.test/src/config/`)

- `env` — reads process environment (the workspace scripts load `.env` via `--env-file`), exposes
  `agentDefPath`, `mcpServersPath`, `dataPath`, `noopDelay`, `llmBaseUrl`, `llmApiKey`,
  `resolveSlot`, `mcpConfig`, `builtInTools`. Relative paths resolve against the `pckg.test/`
  package root; an absolute path that no longer exists is relocated to `pckg.test/<basename>`,
  so stale absolute paths in `.env` keep working after the workspace move.
  `resolveSlot`/`spawnAgent` are imported from `@beeff/follow-through`.
- `definitions` — `loadAgents(agentsPath)`: lists `*.yaml` files and reads each into a
  `Record<string, Agent>` keyed by filename stem
- `flows` — `loadFlow`/`loadFlows` YAML loaders; re-exports `validateFlowDefinition` from the
  library
- `catalog` — `buildCatalog(agents, templates)`: serializable catalog of agents (name,
  description, parameters), ops (name, description, inputs, outputs) and templates. Op
  implementations are excluded.
- `brief` — `loadBrief`/`validateBrief`/`requireBriefValues`: the intake result is a JSON
  brief with `status` (`ready` or `needs_input`), `summary`, `values` and optional
  `questions`; required plan values are checked against it.
- `planFormat` — `formatFlow` renders a plan as an indented agent/op/sequence/parallel tree
  for confirmation and logs.

### Agent YAML files (`pckg.test/agents/`)

Loaded at runtime. Each defines `name`, `description`, `model` (a slot key: `fast` or
`smart`, resolved to a real model id via `LLM_MODEL_<SLOT>` at task creation), `tools` (list of
`{ mcp, actions }` objects), `parameters`, and `prompt` (with `{{PARAM}}` interpolation).
`maxTokens` was removed — no output limit is sent.

Planning (`smart`): `intake`, `planner`.

Orchestrators (`smart`): `orchestrator`, `an-inspector-direct`, `an-inspector-oneshot`,
`an-inspector-parsed`, `an-inspector-parsed-parallel`.

Workers (`fast`): `parser`, `parser-stripper`, `summarizer`, `profiler`, `tactician`,
`auditor`, `audit-splitter`, `validator`, `compiler`, `move-files`, `cache-loader`.

### Templates (`pckg.test/src/templates/`)

- `discussionAnalysis(agents)` — first approved flow template: `ensureDir`, `validator`
  with `stopWhen: PIPELINE_STOP`, `parser`, `parallel[summarizer, profiler, tactician,
  auditor]`, `audit-splitter`, `compiler`. Requires those agents in the catalog.
- `builtInTemplates(agents)` — returns the approved template set for the catalog.

---

## Generator / Coroutine Model

`AgenticTask.agenticLoop()` is a JS generator: `Generator<SystemCall, void, StepInput<TResponse>>`

The loop lives in the base class. It calls abstract methods (`createRequest`, `toStopReason`,
`toToolCalls`, `onModelResponse`, `onEndTurn`, `toToolResultEntry`, `toAgentResultEntry`)
which subclasses implement directly.

`AgenticTask.step(value)` calls `this.coAgenticLoop.next(value)` and returns the `IteratorResult`.

```
step() yields CallModel   →  System dispatches via call.execute(system) → drivers.callModel(call)
step() yields CallBatch    →  System dispatches via call.execute(system) → Promise.all over all sub-calls
                               CallBatch.execute() fans out: CallTool → drivers.callTool / CallAgent → system.spawn
                               Returns RawToolResult[] — all results in one shot

CallModel/CallTool.execute() call the matching Drivers method; CallAgent.execute() calls system.spawn().
ToolCall.toResultEntry(raw) converts raw tool/agent results back to protocol-specific types.
```

The scheduler (`System.run`) keeps a `resultMap: Map<AgenticTask, Promise<any>>`.
Each loop iteration calls `nextTask()` to find a task whose stored promise is resolved,
then feeds the result back via `task.step(result)`.

The switch in `agenticLoop` is exhaustive: an unmatched `StopReason` falls into the private
`unexpectedStopReason(value: never)` helper which throws at runtime and is a TypeScript compile error.

---

## Known Design Issues

### Medium priority
1. **`MAX_STEPS = 1000` is global** across all concurrent tasks, not per-task. With N tasks it degrades quickly.

### Low priority
2. **`isResolved` relies on microtask ordering** of `Promise.race` — works in V8 but is technically an implementation detail.
3. **`orchestrator.yaml` is orphaned** — duplicates a subset of the an-inspector pipeline (parse + summarize only); never referenced by any agent. Candidate for removal.
4. **`move-files.yaml` is unused** — not referenced anywhere in the pipeline. Candidate for removal.
5. ~~**`AnthropicTask.createCallAgent` return type is `CallAgent | null`**~~ — RESOLVED (session 48): the provider rewrite dropped the misleading `| null`; `ProviderTask.createCallAgent` returns `CallAgent`.
6. ~~**`subTasks` factory in `run.ts` has dual responsibility**~~ — RESOLVED (session 45): extracted a task factory with an explicit `TaskLedger`. Creation and tracking are now named concerns inside the factory; `run.ts` no longer holds a shadow `taskList`. The encoder was folded into `Task.from`. `callAgent` became `System.spawn`, so `Drivers` holds no factory and `SystemResources` is just `env` + `callTool` + `callModel`. IO (`mcpConnect`, `loadAgents`) stays in `run.ts`.
7. ~~**Flow ops are defined but not executable yet**~~ — RESOLVED (session 50): `FlowOps` executes via Node `fs` with `DATA_PATH` confinement; `System.runFlow` resolves references and executes ops.
8. **DSL auto IDs reset per `defineFlow`** — steps created outside the build callback keep older IDs; use explicit `{ id }` for prebuilt or shared steps.
9. ~~**Flow execution still uses the interim dual driver**~~ — RESOLVED (session 50): flows compile into a task graph (`FlowCompiler`, `FlowOpTask`, `FlowAgentTask`, `FlowCompleteTask`) and `System.run` is the only driver; `runFlow`/`runRootFlow` are thin compile-and-run wrappers.

---

## Data Flow (happy path)

```
pckg.test/src/run.ts
  loadEnv(process.env)                  → env (incl. llmBaseUrl, llmApiKey)
  loadAgents(env.agentDefPath)          → Record<string, Agent>
  Drivers.mcpConnect(filesystem)        → { client, tools }
  Drivers.from(env, client)             → drivers (env + mcp)
  ProviderTaskFactory.from(env, agents, tools)  → TaskFactory (tools = mcpTools + builtins)
  System.from(drivers, factory, logger)
  system.createTask(name, params, logger)
    → factory.create(name, values, logger)
      → ProviderTask.from(toDefinition(agent, values, tools), logger)
        encoder = new ProviderEncoder()
        encoder.toOpenAiTools()         → filtered ChatCompletionTool[]
        Agent.from(agent, values)       → prompt with {{PARAM}} substituted
        encoder.createJournal(agent)    → initial [{ role: 'user', content }]
  system.run([rootTask])
    loop:
      task.step(result)                 → agenticLoop() yields a SystemCall
      call.execute(system)
        CallModel  → drivers.callModel(call)
                      → fetch(`${llmBaseUrl}/chat/completions`, { bearer, JSON body }) → ChatCompletion
        CallTool   → drivers.callTool(call) → mcp.callTool() → RawToolResult
        CallAgent  → system.spawn(call) → factory.create + schedule + await subTask.result
      agenticLoop():
        onModelResponse()               → journal.push(assistant entry) + addUsage()
        toStopReason() → EndTurn | ToolUse | Continue | Refused | Unexpected
        ToolUse → toToolCalls() → [CallTool, CallAgent, ...] → yield CallBatch
        onBatchToolResult(calls, raws)  → journal.push(...N tool entries)
  per root:
    factory.tasksFor(rootLogger)        → tasks in this root's subtree
    factory.usage(rootTasks)            → aggregated TokenUsage
    write log.txt, usage.json, saveTaskLog → {agentName}.json
  factory.usage()                       → total usage across all tasks
```

---

## Conventions

- Agent YAML files live in `pckg.test/agents/`, loaded via `loadAgents(env.agentDefPath)`.
- Data files (input/output) live in `pckg.test/data/`, accessed via `env.dataPath`.
- Library code lives in `pckg.core/src/`; app code lives in `pckg.test/src/` and imports the
  library only as `@beeff/follow-through`.
- Tool results are JSON-stringified before being pushed into the conversation journal.
- `spawn_agent` is a **builtin synthetic tool** routed to `CallAgent` by `ProviderEncoder.toToolCalls()`; never reaches `callTool()`.
- Parameter interpolation in prompts uses `{{PARAM_NAME}}` syntax. Substitution is done by `Agent.substituteParameters()` inside `Agent.from()`.
- `AgentTool` maps MCP server names to action lists (e.g., `{ mcp: "filesystem", actions: ["read_file", "write_file"] }`).
- `SystemCall` subclasses use the command pattern — each knows how to `execute(system)` itself.
- `ToolCall.toResultEntry(raw)` converts raw tool/agent results back to protocol-specific types (e.g., `ChatCompletionToolMessageParam`).

### Naming conventions in `AgenticTask`

Three prefix families, each with a clear role:
- **`to*`** — pure converters/extractors from a response (`toStopReason`, `toRefuseReason`, `toToolCalls`, `toToolResultEntry`, `toAgentResultEntry`)
- **`on*`** — side-effect hooks (logging, journal writes): `onModelResponse`, `onEndTurn`, `onContinue`, `onUnexpected`, `onMalformedToolCall`, `onBatchToolResult`
- **`create*`** — factories producing new objects: `createRequest`, `createCallTool`, `createCallAgent`

### Naming conventions in `ProviderEncoder`

Same prefix families:
- **`to*`** — converters: `toStopReason`, `toRefuseReason`, `toUsage`, `toToolCalls`, `toModelResponseEntry`, `toMalformedToolCallEntries`, `toOpenAiTools`
- **`create*`** — factories: `createInitialUsage`, `createJournal`, `createRequest`, `createToolResultEntry`, `createAgentResultEntry`
- **`addUsage`** — pure arithmetic, no prefix needed
