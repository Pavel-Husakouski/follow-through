# Copilot Memory

> This file is a persistent knowledge base maintained by GitHub Copilot.
> It is updated after significant exploration or changes to the codebase.
> **Rule: update this file at the end of every session that includes a code change.**
> _Last updated: 2026-06-07 (session 47)_

---

## Project Purpose

A **multi-agent orchestration runtime** that drives Anthropic (Claude) agents cooperatively.
Agents are defined as YAML files, they communicate with external tools via MCP (Model Context Protocol),
and they can spawn child agents at runtime.

---

## Architecture

The runtime has four layers, each in its own directory under `src/`.

### Repo root

- `TASKS.md` — task list for upcoming features: batch call, restart-continue, debates

### Entry point (`src/run.ts`, `src/drivers.ts`)

`run.ts` is a thin bootstrap: it does the IO (`mcpConnect`, `loadAgents`), assembles the tool list (`mcpTools + env.builtInTools`), builds the `AnthropicTaskFactory` (typed as the core `TaskFactory` interface), wires a `Drivers` via `Drivers.from(env, mcp)`, creates the root tasks (via `factory.create`), runs them with `System.run(drivers, logger, factory, roots)`, calls `drivers.close()`, and writes per-root logs/usage.

`Drivers` (`src/drivers.ts`) is the Anthropic-side I/O boundary, implementing `SystemResources`. The synchronous `Drivers.from(env, mcp)` just stores `env` and the mcp client (and constructs the `anthropic` client). It exposes `close()` (closes mcp) plus the two call methods the scheduler dispatches to: `callModel` (Anthropic streaming API, `messages.stream`) and `callTool` (`this.mcp.callTool`). It no longer owns a factory or knows about sub-agent spawning — `callAgent` moved to `System`.

`AnthropicTaskFactory` (`src/anthropic/`) implements the core `TaskFactory` interface and owns the single task-creation path. It is constructed with a pre-loaded `Record<string, Agent>` (no disk access of its own). `create(name, values, logger)` looks the agent up in that record (throws `Unknown agent: <name>` if absent), builds a `TaskDefinition` via `config/definitions.toDefinition`, and creates an `AnthropicTask`. It holds an internal `TaskLedger` recording every created task (root + sub-tasks), and exposes `tasksFor(logger)` (per-root subtree, keyed on the shared `BufferedLogger`) and `usage(tasks?)` (token aggregation, news up its own stateless encoder). The factory does NOT hold an encoder.

### Core (`src/core/`)

Protocol-agnostic scheduling and abstractions. No Anthropic imports.

- `System` — cooperative scheduler. Private constructor + `static run(drivers, logger, factory, initialTasks)` factory. Owns the task list, a `resultMap` of pending promises, a `TaskFactory`, and the main loop that picks the next ready task and feeds results via `task.step(result)`. The `spawn(call: CallAgent)` method (sub-agent spawning: `factory.create` + `newTask` + await `subTask.result`) lives here — it is scheduler work, not vendor I/O, so `CallAgent.execute` dispatches to `system.spawn(this)` rather than out to a driver
- `TaskFactory` — vendor-neutral interface (`create`/`tasksFor`/`usage`, all in terms of `AgenticTask`/`TokenUsage`) that `System` and `run.ts` depend on; `AnthropicTaskFactory` implements it. `SystemResources` is now just `env` + `callTool` + `callModel`
- `AgenticTask` — generic base class for all agent tasks. Owns the `agenticLoop()` generator (JS coroutine) and `TaskState` lifecycle. Subclasses implement abstract hooks directly (no separate Driver interface)
- `SystemCall` / `Calls` — command pattern. Each `SystemCall` subclass knows how to `execute(system)` itself. `CallModel`/`CallTool` dispatch *out* to the driver (`system.drivers.callModel/callTool`); `CallAgent` dispatches *into* the scheduler (`system.spawn(this)`) because spawning is scheduler work, not vendor I/O. `CallBatch` wraps a `ToolCall[]` and fans them out via `Promise.all` — one yield dispatches all tool calls in parallel and returns `RawToolResult[]`. `ToolCall` adds `toResultEntry(raw)` for converting raw results back to protocol-specific types
- `Agent` — agent config value object. Static factories: `from()` (applies `{{PARAM}}` prompt interpolation), `toValues()` (validates and maps spawn-time parameters). Also hosts `substituteParameters()` static helper
- `Definitions` — `StopReason` enum, `TaskDefinition` value type (`agent`, `tools`, `values`, `journal`)
- `TaskFactory` — vendor-neutral task-creation interface (see `System` above)
- `mcp` — MCP filesystem server connection and tool discovery

### Anthropic (`src/anthropic/`)

Claude-specific implementations of the core abstractions.

- `AnthropicTask` extends `AgenticTask` with Anthropic SDK types. Two static factories: `from(definition, logger)` (new task) and `resume(definition, logger)` (continue existing). Both construct their own stateless `AnthropicEncoder` internally — callers no longer thread an encoder through. `onBatchToolResult` collects all `ToolResultBlockParam` blocks from the batch and pushes a single journal entry (one user message with N tool_result blocks, as required by the Anthropic API)
- `AnthropicEncoder` — standalone class (no interface). Handles all Anthropic-specific conversions: request building, `toStopReason`, `toToolCalls`, `spawn_agent` detection, tool filtering by `AgentTool` actions, journal entry creation, usage tracking. Marks the last tool with `cache_control: { type: 'ephemeral' }` to enable Anthropic prompt caching for tool definitions.

### Utilities (`src/utils/`, `src/config/`)

- `Logger` / `DotLogger` — structured logging with inline dot output for waiting states
- `promises` — `isResolved()` helper via `Promise.race`
- `saveTaskLog` — writes each task's journal as `{agentName}.json` into a given output directory
- `env` — reads `.env`, resolves paths, exposes `noopDelay`, `mcpConfig`, `builtInTools`
- `definitions` — `loadAgents(agentsPath)`: lists `*.yaml` files and reads each into a `Record<string, Agent>` keyed by filename stem. `toDefinition(agent, values, tools)`: builds a `TaskDefinition` from a pre-loaded agent (pure, no IO)
- `builtins` — `spawn_agent` synthetic MCP tool definition

### Agent YAML files (`agents/`)

Loaded at runtime. Each defines: `name`, `description`, `model`, `max_tokens`, `tools` (list of `{ mcp, actions }` objects), `parameters`, and `prompt` (with `{{PARAM}}` interpolation).

Current agents: `orchestrator`, `parser`, `parser-stripper`, `summarizer`, `move-files`, `validator`, `auditor`, `audit-splitter`, `position-analyst`, `tactics-analyst`, `synthesizer`, `full-analyst`.

`full-analyst` is a one-shot alternative to `synthesizer`. It spawns only `validator` (same as synthesizer), then reads the source file directly and performs all remaining analysis steps inline (summarize, positions, tactics, audit, split, report) without any parsing or stripping sub-agents.

---

## Generator / Coroutine Model

`AgenticTask.agenticLoop()` is a JS generator: `Generator<SystemCall, void, StepInput<TResponse>>`

The loop lives in the base class. It calls abstract methods (`createRequest`, `toStopReason`, `toToolCalls`, `onModelResponse`, `onEndTurn`, `toToolResultEntry`, `toAgentResultEntry`) which subclasses implement directly.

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

The switch in `agenticLoop` is exhaustive: an unmatched `StopReason` falls into the private `unexpectedStopReason(value: never)` helper which throws at runtime and is a TypeScript compile error.

---

## Known Design Issues

### Medium priority
1. **`MAX_STEPS = 100` is global** across all concurrent tasks, not per-task. With N tasks it degrades quickly.

### Low priority
2. **`isResolved` relies on microtask ordering** of `Promise.race` — works in V8 but is technically an implementation detail.
3. **`orchestrator.yaml` is orphaned** — duplicates a subset of the synthesizer pipeline (parse + summarize only); never referenced by any agent. Candidate for removal.
4. **`move-files.yaml` is unused** — not referenced anywhere in the pipeline. Candidate for removal.
5. **`AnthropicTask.createCallAgent` return type is `CallAgent | null`** but the implementation always returns `CallAgent`. The `| null` is misleading.
6. ~~**`subTasks` factory in `run.ts` has dual responsibility**~~ — RESOLVED (session 45): extracted `AnthropicTaskFactory` with an explicit `TaskLedger`. Creation and tracking are now named concerns inside the factory; `run.ts` no longer holds a shadow `taskList`. The encoder was also folded into `AnthropicTask.from`. The `subTasks` callback and `SystemResourcesInit` were dropped from core. Final shape (session 45): the factory implements the core `TaskFactory` interface and is built in `run.ts`; `callAgent` became `System.spawn` (the factory's owner), so `Drivers` holds no factory and `SystemResources` is just `env` + `callTool` + `callModel`. IO (`mcpConnect`, `loadAgents`) stays in `run.ts`.

---

## Data Flow (happy path)

```
run.ts
  loadAgents(agentDefPath)            → Record<string, Agent> (read once)
  factory.create('synthesizer', values, logger)
    agents[name] + toDefinition(agent, values, tools)  →  TaskDefinition { agent, tools, values, journal }
    AnthropicTask.from(definition, logger)
      → AnthropicTask.resume(definition, logger)
        encoder = new AnthropicEncoder()  (stateless, internal)
        encoder.toAnthropicTools()    → filtered Tool[] for the agent
        Agent.from(agent, values)     → prompt with {{PARAM}} substituted
        encoder.createJournal(agent)  → initial journal
    ledger.add(task)                  (tracked for usage/journal aggregation)
  mcpConnect + loadAgents (in run.ts) → mcp client, mcp tools, agents record
  tools = [...mcpTools, ...env.builtInTools]
  factory = new AnthropicTaskFactory(agents, tools)   (typed as TaskFactory)
  Drivers.from(env, mcp)              → stores env + mcp + anthropic (no factory, no IO)
  System.run(drivers, logger, factory, [rootTask])
    System.run loop:
      task.step(undefined)              ← first call, no result yet
        agenticLoop(): createRequest()  → yield CallModel
      call.execute(system)
        → drivers.callModel(call)       → anthropic.messages.stream() → Message
      task.step(message)
        agenticLoop():
          onModelResponse()             → journal.push(encoder.toModelResponseEntry())
                                        → encoder.toUsage() + addUsage()
          toStopReason() → StopReason.ToolUse
          toToolCalls()                 → [CallTool, CallAgent, ...]
            yield each call
              → (raw: RawToolResult) = { content }
              call.toResultEntry(raw)   → raw.call.toToolResultEntry/toAgentResultEntry(encoder, raw)
          onToolResult(call, raw)       → journal.push(encoder.toToolResultEntry(result))
      call.execute(system)
        CallTool  → drivers.callTool()  → mcp.callTool() → RawToolResult
        CallAgent → system.spawn(call)
                    → factory.create(name, params, call.task.logger)
                        → AnthropicTask.from() + ledger.add()
                    → system.newTask(subTask) → taskList.unshift + task.start()
                    → await subTask.result  → RawToolResult
      task.step(result)
        continue loop ...
      toStopReason() → StopReason.EndTurn:
        onEndTurn()   → log usage
        complete(response)
        _state = Done
  drivers.close()
  per root:
    factory.tasksFor(rootLogger)     → tasks in this root's subtree
    factory.usage(rootTasks)         → aggregated TokenUsage
    writeFileSync('<root>/log.txt', rootLogger.toString())
    writeFileSync('<root>/usage.json', ...)
    saveTaskLog(rootTasks, '<root>/')  → writes {agentName}.json per task
  factory.usage()                    → total usage across all tasks
```

---

## Conventions

- Agent YAML files live in `agents/`, loaded via `resolveAgent(name, env.agentDefPath)`.
- Data files (input/output) live in `data/`, accessed via `env.resolveData(path)`.
- Tool results are always JSON-stringified before being pushed into the conversation journal.
- `spawn_agent` is a **builtin synthetic tool** routed to `CallAgent` by `AnthropicEncoder.toToolCalls()`; never reaches `callTool()`.
- Parameter interpolation in prompts uses `{{PARAM_NAME}}` syntax. Substitution is done by `Agent.substituteParameters()` inside `Agent.from()`.
- `AgentTool` maps MCP server names to action lists (e.g., `{ mcp: "filesystem", actions: ["read_file", "write_file"] }`).
- `SystemCall` subclasses use the command pattern — each knows how to `execute(system)` itself.
- `ToolCall.toResultEntry(raw)` converts raw tool/agent results back to protocol-specific types (e.g., `ToolResultBlockParam` for Anthropic).

### Naming conventions in `AgenticTask`

Three prefix families, each with a clear role:
- **`to*`** — pure converters/extractors from a response (`toStopReason`, `toRefuseReason`, `toToolCalls`, `toToolResultEntry`, `toAgentResultEntry`)
- **`on*`** — side-effect hooks (logging, journal writes): `onModelResponse`, `onEndTurn`, `onContinue`, `onUnexpected`, `onMalformedToolCall`, `onToolResult`
- **`create*`** — factories producing new objects: `createRequest`, `createCallTool`, `createCallAgent`

### Naming conventions in `AnthropicEncoder`

Same three prefix families:
- **`to*`** — converters: `toStopReason`, `toRefuseReason`, `toUsage`, `toToolCalls`, `toModelResponseEntry`, `toToolResultEntry`, `toMalformedToolCallEntries`, `toAnthropicTools`
- **`create*`** — factories: `createInitialUsage`, `createJournal`, `createRequest`, `createToolResultBlock`, `createAgentResultBlock`
- **`addUsage`** — pure arithmetic, no prefix needed
