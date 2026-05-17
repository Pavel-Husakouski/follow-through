# Copilot Memory

> This file is a persistent knowledge base maintained by GitHub Copilot.
> It is updated after significant exploration or changes to the codebase.
> **Rule: update this file at the end of every session that includes a code change.**
> _Last updated: 2026-05-17 (session 33)_

---

## Project Purpose

A **multi-agent orchestration runtime** that drives Anthropic (Claude) agents cooperatively.
Agents are defined as YAML files, they communicate with external tools via MCP (Model Context Protocol),
and they can spawn child agents at runtime.

---

## Architecture

```
run.ts
  └─ System.run(resources, [orchestratorTask])
       └─ System  (cooperative scheduler — owns full loop)
            ├─ task.step(result)  →  SystemCall (CallModel | CallTool | CallAgent)
            ├─ onSystemCall()    →  call.execute(system) — command pattern
            └─ result fed back into task.step(result)

AnthropicDriver (implements Driver<…>)
  └─ toSystemCalls(response) per tool_use block → CallAgent | CallTool
     AgenticTask.agenticLoop() yields each individually, collects results
     then driver.toToolResultEntries()
```

### Key layers

- `src/run.ts` — Entry point. Wires env, MCP, Anthropic client, defines `subTasks` factory inline, creates `Resources`, kicks off orchestrator via `System.run()`. Exports `loadDefinition()` helper.
- `src/resources.ts` — `Resources` class implementing `SystemResources`. Constructor accepts `SystemResourcesInit`. Handles `callModel` (delegates to `call.task.callModel`), `callTool` (MCP dispatch with error handling), `callAgent` (constructs sub-task via `subTasks` factory, registers it with `system.newTask()`, awaits `subTask.result`). `subTasks` is a property (function) set from init args.
- `src/core/AgenticTask.ts` — Generic abstract base class `AgenticTask<TRequest, TResponse, TJournalEntry, TToolResult>`. Owns `TaskState` enum (`Idle`, `Running`, `Ready`, `Blocked`, `Done`, `Error`), `TokenUsage` interface, completion deferred (`result: Promise<TResponse>` with `complete()`/`fail()`), and the **full `agenticLoop()` generator** (moved up from the Anthropic layer). Constructor: `(name, journal, logger)`. Abstract methods: `classify()`, `onUnexpected()`, `onToolResults()`, `toSystemCalls()`, `onModelResponse()`, `createMessage()`, `onEndTurn()`, `toToolResult()`, `callModel()`.
- `src/core/Driver.ts` — Generic `Driver` interface with 6 type parameters `<TRequest, TResponse, TAgent, TJournalEntry, TToolCall, TToolResult>`. Defines the protocol contract: `callModel`, `kickoff`, `createMessage`, `classify`, `toSystemCalls`, `toResponseEntry`, `toToolResultEntries`, `formatToolResult`, `formatAgentResult`, `onUnexpected`, usage helpers. Lives in `core/` — no Anthropic imports.
- `src/core/System.ts` — Pure cooperative scheduler. Private constructor + `static run()` factory. Owns `taskList`, `resultMap`, `idCounter`, `MAX_STEPS`, `run()` loop, `nextTask()`, `onLoopEnd()` hook. `onSystemCall()` uses command pattern: `call.execute(this)`. `resources` is public to allow `Calls.ts` to access `system.resources.callXxx(call, system)`. No I/O logic — fully delegated to `SystemResources`.
- `src/core/SystemCall.ts` — Abstract base: `abstract execute(system: System): Promise<any>`.
- `src/core/Calls.ts` — `ToolCall extends SystemCall` (abstract `formatResult(driver, content)`). `CallAgent` holds `agentName`, `parameters`, `toolUseId`; `execute` calls `system.resources.callAgent(this, system)`. `CallTool<TToolCall>` holds `name`, `args`, `raw`; `execute` calls `system.resources.callTool(this, system)`. `CallModel` holds `task` + `message`; `execute` calls `system.resources.callModel(this, system)`. `RawToolResult` = `{ call: ToolCall, content: unknown }`.
- `src/core/Definitions.ts` — `AgentToolDefinition` (`{ mcp: string, actions: string[] }`), `AgentDefinition` (with `parameters: Record<string, string>`, `tools: AgentToolDefinition[]`), `TaskDefinition`.
- `src/core/mcp.ts` — Connects to MCP filesystem server, lists available tools. Uses `stderr: 'pipe'`.
- `src/core/index.ts` — Barrel export for all core modules.
- `src/anthropic/AnthropicTask.ts` — Anthropic-specific task extending `AgenticTask<MessageCreateParamsNonStreaming, Message, MessageParam, ToolResultBlockParam>`. Holds `agent: AnthropicAgent` and `driver: AnthropicDriverContract`. Two static factories: `from(definition, logger)` and `resume(definition, logger)`. All abstract methods delegate to the driver.
- `src/anthropic/AnthropicDriver.ts` — Class implementing `Driver<MessageCreateParamsNonStreaming, Message, AnthropicAgent, MessageParam, ToolUseBlock, ToolResultBlockParam>`. Owns Anthropic SDK client. Instance methods for all protocol logic. Private `createCallAgent()` encapsulates spawn_agent detection. `toAnthropicTools()` filters MCP tools by `AgentToolDefinition` actions.
- `src/anthropic/AnthropicAgent.ts` — Agent config value object. `AnthropicAgent.from(agentDef, tools, parameters)` uses `substituteParameters()` for prompt interpolation. Holds `initialMessage` default.
- `src/anthropic/index.ts` — Barrel export for Anthropic modules.
- `src/config/builtins.ts` — `spawn_agent` synthetic MCP tool definition.
- `src/config/env.ts` — Reads `.env`, resolves paths; exposes `noopDelay`, `mcpConfig`, `builtInTools`. `ServerConfig` interface.
- `src/utils/index.ts` — Re-exports `Logger`, `DotLogger` from `./Logger`, plus `promises` and `parameters`.
- `src/utils/Logger.ts` — `Logger` interface + `DotLogger` implementation. `waiting()` writes `.` inline, `log()`/`error()` flush dot line first.
- `src/utils/parameters.ts` — `substituteParameters(prompt, params)` and `resolveParameters(inputBlock, inputArgs)`.
- `src/utils/promises.ts` — `isResolved(promise)` via `Promise.race` with a sentinel symbol.

### Agent YAML files (`agents/`)

Loaded at runtime: `orchestrator.yaml`, `parser.yaml`, `summarizer.yaml`, `move-files.yaml`, `validator.yaml`, `auditor.yaml`, `audit-splitter.yaml`, `position-analyst.yaml`, `tactics-analyst.yaml`, `synthesizer.yaml`. Each defines: `name`, `description`, `model`, `max_tokens`, `tools` (list of `{ mcp, actions }` objects), `parameters` (typed parameter declarations), `prompt` (with `{{PARAM}}` interpolation). `validator.md`, `auditor.md`, `audit-splitter.md`, `position-analyst.md`, `tactics-analyst.md`, and `synthesizer.md` have been converted to `.yaml`.

---

## Generator / Coroutine Model

`AgenticTask.agenticLoop()` is a JS generator: `Generator<SystemCall, void, StepInput<TResponse>>`

The loop lives in the base class. It calls abstract methods (`createMessage`, `classify`, `toSystemCalls`, `onModelResponse`, `onEndTurn`, `toToolResult`, `onToolResults`) which subclasses implement by delegating to their `Driver`.

`AgenticTask.step(value)` calls `this.coAgenticLoop.next(value)` and returns the `IteratorResult`.

```
step() yields CallModel   →  System dispatches via call.execute(system) → task.callModel(call)
step() yields CallTool     →  System dispatches via call.execute(system) → system.callTool()
step() yields CallAgent    →  System dispatches via call.execute(system) → system.callAgent()

Each SystemCall.execute() calls the appropriate System method.
ToolCall.formatResult(driver, content) converts raw results back to protocol-specific types.
```

The scheduler (`System.run`) keeps a `resultMap: Map<AgenticTask, Promise<any>>`.
Each loop iteration calls `nextTask()` to find a task whose stored promise is resolved,
then feeds the result back via `task.step(result)`.

---

## Known Design Issues

### High priority
1. ~~**`setTimeout(1000)` runs on every iteration**~~ — **Fixed (session 3)**: safety-net delay moved into `nextTask()`. When no ready task is found, `nextTask()` calls `await setTimeout(env.noopDelay)` before returning `null`. `onLoopEnd()` hook exists but is currently a no-op. `RunOptions` no longer carries a delay field.
2. ~~**`null` type mismatches** — `Task.id: number = null` and `Task.coroutine: Generator<...> = null` need `| null` under `strictNullChecks`.~~ Note: `strictNullChecks` is intentionally not enabled.

### Medium priority
3. ~~**`spawnAgent` is fire-and-forget**~~ — **Fixed (session 9)**: added `result: Promise<TResponse>` deferred to base class; `callAgent` awaits `subTask.result`.
4. **`MAX_STEPS = 100` is global** across all concurrent tasks, not per-task. With N tasks it degrades quickly.
5. ~~**`Waiting` state has dual meaning**~~ — **Fixed (session 20)**: Split into `Ready` and `Blocked`. `nextTask()` uses explicit state branches.

### Low priority
6. ~~**`doNothing()` calls** in `MainSystem.onCall()` — dead code.~~ **Fixed (session 22)**.
7. **`isResolved` relies on microtask ordering** of `Promise.race` — works in V8 but is technically an implementation detail.
8. ~~**Journal construction coupled to task lifecycle**~~ — **Fixed (sessions 10–12)**: Kickoff construction in `Driver.kickoff()`. `from()`/`resume()` factories on `AnthropicTask`.
9. ~~**Starvation log is noisy**~~ — **Fixed (session 15)**: `DotLogger` handles inline dot output.
10. ~~**Filename typo & namespace structure**~~ — **Fixed (session 18)**: Renamed to `AnthropicDriver.ts`; converted to class.
11. ~~**Leftover commented-out line**~~ — **Fixed (session 18)**.
12. ~~**`@modelcontextprotocol/server-filesystem` startup noise on stderr**~~ — **Fixed (session 19)**: `stderr: 'pipe'` in `mcp.ts`.
13. ~~**`core/Task.ts` imports `Driver` from `AnthropicDriver.ts`** — cross-layer coupling.~~ **Fixed (sessions 22–23)**: `Driver` is now a generic interface in `src/core/Driver.ts` with no Anthropic imports. `AgenticTask` has no direct dependency on the Anthropic layer.
14. ~~**Comment in `System.ts`** lines 118–120~~ — **Fixed (session 30)**: comment removed.
15. ~~**`Classification` is a type alias instead of an enum**~~ — **Fixed (session 24)**: Converted `type Classification = 'end_turn' | 'tool_use' | 'unexpected'` to `enum Classification { EndTurn = 'end_turn', ToolUse = 'tool_use', Unexpected = 'unexpected' }`. Updated all usages in `AgenticTask.ts` (switch cases) and `AnthropicDriver.ts` (return statements).
16. ~~**`Unexpected` classification silently re-loops**~~ — **Fixed (session 25)**: Added explicit termination after `onUnexpected(response)` in `AgenticTask.agenticLoop` — sets `_state = Error`, calls `fail(...)`, returns. Previously the switch case had no terminator and the `while(true)` would re-call the model with an unchanged journal.
17. ~~**`max_tokens` truncation classified as `Unexpected`**~~ — **Fixed (session 26)**: Added `Classification.Continue` enum value. `AnthropicDriver.classify` maps `stop_reason === 'max_tokens'` → `Continue`. Loop branch calls `onContinue(response)` (new abstract hook on `AgenticTask`, delegated to `Driver.onContinue`) then continues — partial response already journaled by `onModelResponse`. `AnthropicDriver.onContinue` logs the truncation event.
18. ~~**No path for content-filter / refusal classifications**~~ — **Fixed (session 27)**: Added `Classification.Refused` enum value. New `Driver.onRefused(response): unknown` returns the failure reason; loop branch calls `onRefused`, sets `Error` state, calls `fail(reason)`, returns. `AnthropicTask.onRefused` delegates to driver; `AnthropicDriver.onRefused` logs and returns a descriptive `Error`. No `classify` change for Anthropic (API doesn't emit refusal stop reasons), but wiring is ready for OpenAI `content_filter`/`refusal` and Gemini `SAFETY`/`RECITATION`/etc.
19. ~~**No retry path for malformed tool calls**~~ — **Fixed (session 28)**: Added `Classification.RetryToolCall` enum value. New `Driver.onMalformedToolCall(response): TJournalEntry[]` returns synthetic error entries to inject into the journal so the model gets feedback. `AgenticTask.onMalformedToolCall` abstract hook; loop branch calls hook then continues. `AnthropicTask.onMalformedToolCall` pushes returned entries; `AnthropicDriver.onMalformedToolCall` throws (API doesn't emit this). Wiring ready for Gemini `MALFORMED_FUNCTION_CALL`.
20. ~~**`agenticLoop` switch not exhaustive**~~ — **Fixed (session 29)**: Hoisted `classify(response)` into a `classification` const and added `default: this.assertExhaustive(classification)` branch. New private helper `assertExhaustive(value: never): never` throws at runtime; TypeScript also fails compilation if any `Classification` enum value is added without a matching `case`. Verified by temporarily removing a case — TS reports `Argument of type 'Classification.X' is not assignable to parameter of type 'never'`.
21. ~~**`synthesizer.yaml` description claimed "parallel analysis" but prompt enforced sequential order**~~ — **Fixed (session 33)**: Updated description to accurately reflect sequential execution.
22. ~~**`synthesizer.yaml` Step 1 referenced `error.md` for validator failure, but validator writes to `validation.md`**~~ — **Fixed (session 33)**: Corrected reference to `{{OUTPUT_DIR}}/validation.md`.
23. ~~**`synthesizer.yaml` report omitted `validation.md` from the Output Files list**~~ — **Fixed (session 33)**: Added `validation.md` as the first entry.
24. **`orchestrator.yaml` is orphaned** — duplicates a subset of the synthesizer pipeline (parse + summarize only); never referenced by any agent. Candidate for removal.
25. **`move-files.yaml` is unused** — not referenced anywhere in the pipeline. Candidate for removal.

---

## Major Refactors (sessions 22–23)

- **`Task` → `AgenticTask`**: Renamed class and file. Now fully generic with 4 type parameters. The `agenticLoop()` generator moved up from `AnthropicTask` into the base class. Abstract template methods define the protocol-specific hooks.
- **`MainSystem` → `System`**: Renamed class and file. Private constructor + `static run()` factory. `onCall()` replaced by command pattern (`call.execute(this)` in `onSystemCall()`). `callModel()` delegates to `call.task.callModel(call)`.
- **`Driver` extracted to `core/Driver.ts`**: No longer an abstract getter on `Task`. Now a standalone generic interface with methods for the full protocol lifecycle (kickoff, createMessage, classify, toSystemCalls, formatToolResult, formatAgentResult, usage tracking, journal entries).
- **`SystemCall` → command pattern**: Each `SystemCall` subclass implements `execute(system)` and calls the corresponding `System` method. `ToolCall` adds `formatResult(driver, content)`.
- **`Calls.ts` restructured**: `CallAgent.from()` takes plain `(agentName, parameters, id)` instead of a `ToolUseBlock`. Spawn-agent detection moved to `AnthropicDriver.createCallAgent()`. `CallTool` became generic `CallTool<TToolCall>`. `RawToolResult` type added.
- **`Definitions.ts` updated**: `AgentToolDefinition` type added (`{ mcp, actions }`). `AgentDefinition.tools` changed from `string[]` to `AgentToolDefinition[]`. `AgentDefinition.parameters` added.
- **`parameters.ts` extracted**: `substituteParameters` and `resolveParameters` split into `src/utils/parameters.ts`.
- **`Resources` extracted to `src/resources.ts`** (session 30): `callModel`, `callTool`, `callAgent` moved out of `System` into a dedicated `Resources` class. `System` is now a pure scheduler. `Calls.ts` dispatches via `system.resources.callXxx(call, system)`, passing `system` so `callAgent` can call `system.newTask()`. `SystemResources` interface updated with these three methods (all taking `system: System` as second arg). `SystemResourcesInit` helper type (omits the call methods) used in `Resources` constructor. `subTasks` is a property on `Resources`, set from init args.

---

## Data Flow (happy path)

```
run.ts
  loadDefinition(orchestrator.yaml)  →  TaskDefinition
  AnthropicTask.from(definition, logger)
    AnthropicDriver.kickoff(agent, [])  →  initial journal
  System.run(resources, [orchestratorTask])
    System.run loop:
      task.step(undefined)          ← first call, no result yet
        agenticLoop(): createMessage() → yield CallModel
      call.execute(system) → task.callModel(call) → driver.callModel() → stream → Message
      task.step(message)
        agenticLoop(): onModelResponse() → journal.push + usage tracking
        classify() → 'tool_use'
        toSystemCalls() → [CallTool, CallAgent, ...]
          yield each call, collect RawToolResult
          toToolResult(raw) → call.formatResult(driver, content)
        onToolResults() → journal.push(driver.toToolResultEntries())
      call.execute(system) → system.callTool() → mcp.callTool() → RawToolResult
      call.execute(system) → system.callAgent() → subTasks factory → newTask → await result
      task.step(result)
        continue loop ...
      classify() → 'end_turn': onEndTurn() → log usage; complete(response)
```

---

## Conventions

- Agent YAML files live in `agents/`, loaded via `resolveAgent(name, env.agentDefPath)`.
- Data files (input/output) live in `data/`, accessed via `env.resolveData(path)`.
- Tool results are always JSON-stringified before being pushed into the conversation journal.
- `spawn_agent` is a **builtin synthetic tool** routed to `CallAgent` by `AnthropicDriver.toSystemCalls()`; never reaches `callTool()`.
- Parameter interpolation in prompts uses `{{PARAM_NAME}}` syntax.
- `AgentToolDefinition` maps MCP server names to action lists (e.g., `{ mcp: "filesystem", actions: ["read_file", "write_file"] }`).
- `SystemCall` subclasses use the command pattern — each knows how to `execute(system)` itself.
- `ToolCall.formatResult(driver, content)` converts raw tool/agent results back to protocol-specific types (e.g., `ToolResultBlockParam` for Anthropic).
