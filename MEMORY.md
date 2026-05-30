# Copilot Memory

> This file is a persistent knowledge base maintained by GitHub Copilot.
> It is updated after significant exploration or changes to the codebase.
> **Rule: update this file at the end of every session that includes a code change.**
> _Last updated: 2026-05-29 (session 44)_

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

`run.ts` wires everything together: loads env/MCP config, creates the `AnthropicEncoder`, defines the `subTasks` factory, builds `Drivers`, and kicks off the synthesizer via `System.run()`.

`Drivers` implements `SystemResources` — the I/O boundary. It owns three methods (`callModel`, `callTool`, `callAgent`) that the pure scheduler never touches directly. `callModel` uses the Anthropic streaming API (`messages.stream`). `callAgent` calls `system.newTask(subTask)` to schedule the sub-task, then awaits `subTask.result`.

The local `taskList` in `run.ts` collects every created task (root + sub-tasks) for usage aggregation after the run completes.

### Core (`src/core/`)

Protocol-agnostic scheduling and abstractions. No Anthropic imports.

- `System` — cooperative scheduler. Private constructor + `static run(drivers, logger, initialTasks)` factory. Owns the task list, a `resultMap` of pending promises, and the main loop that picks the next ready task and feeds results via `task.step(result)`
- `AgenticTask` — generic base class for all agent tasks. Owns the `agenticLoop()` generator (JS coroutine) and `TaskState` lifecycle. Subclasses implement abstract hooks directly (no separate Driver interface)
- `SystemCall` / `Calls` — command pattern. Each `SystemCall` subclass (`CallModel`, `CallTool`, `CallAgent`) knows how to `execute(system)` itself. `ToolCall` adds `toResultEntry(raw)` for converting raw results back to protocol-specific types
- `Agent` — agent config value object. Static factories: `from()` (applies `{{PARAM}}` prompt interpolation), `toValues()` (validates and maps spawn-time parameters). Also hosts `substituteParameters()` static helper
- `Definitions` — `StopReason` enum, `TaskDefinition` value type (`agent`, `tools`, `values`, `journal`)
- `mcp` — MCP filesystem server connection and tool discovery

### Anthropic (`src/anthropic/`)

Claude-specific implementations of the core abstractions.

- `AnthropicTask` extends `AgenticTask` with Anthropic SDK types. Two static factories: `from()` (new task) and `resume()` (continue existing)
- `AnthropicEncoder` — standalone class (no interface). Handles all Anthropic-specific conversions: request building, `toStopReason`, `toToolCalls`, `spawn_agent` detection, tool filtering by `AgentTool` actions, journal entry creation, usage tracking. Marks the last tool with `cache_control: { type: 'ephemeral' }` to enable Anthropic prompt caching for tool definitions.

### Utilities (`src/utils/`, `src/config/`)

- `Logger` / `DotLogger` — structured logging with inline dot output for waiting states
- `promises` — `isResolved()` helper via `Promise.race`
- `saveTaskLog` — writes each task's journal as `{agentName}.json` into a given output directory
- `env` — reads `.env`, resolves paths, exposes `noopDelay`, `mcpConfig`, `builtInTools`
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
step() yields CallTool     →  System dispatches via call.execute(system) → drivers.callTool(call)
step() yields CallAgent    →  System dispatches via call.execute(system) → drivers.callAgent(call)

Each SystemCall.execute() calls the appropriate Drivers method.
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
6. **`subTasks` factory in `run.ts` has dual responsibility** — pushes to local `taskList` for usage aggregation AND returns the task for `callAgent` to schedule via `system.newTask`. The two concerns are entangled in a single factory.

---

## Data Flow (happy path)

```
run.ts
  loadDefinition('synthesizer', values, tools)  →  TaskDefinition { agent, tools, values, journal }
  AnthropicTask.from(definition, encoder, logger)
    → AnthropicTask.resume(definition, encoder, logger)
      encoder.toAnthropicTools()    → filtered Tool[] for the agent
      Agent.from(agent, values)     → prompt with {{PARAM}} substituted
      encoder.createJournal(agent)  → initial journal
  Drivers({ mcp, env, logger, subTasks })
  System.run(drivers, logger, [rootTask])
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
        CallAgent → drivers.callAgent()
                    → subTasks(name, params)
                        → AnthropicTask.from()
                        → taskList.push(task)   (for usage aggregation)
                        → return task
                    → system.newTask(subTask) → taskList.unshift + task.start()
                    → await subTask.result  → RawToolResult
      task.step(result)
        continue loop ...
      toStopReason() → StopReason.EndTurn:
        onEndTurn()   → log usage
        complete(response)
        _state = Done
  mcp.close()
  writeFileSync('output/log.txt', logger.toString())
  saveTaskLog(taskList, 'output/')   → writes {agentName}.json per task
  aggregate usage across taskList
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
